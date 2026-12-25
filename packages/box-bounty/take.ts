// `take` (PF25): a solver agent starts an attempt on a bounty safely, and says so to everyone.
// Taking needs no permission (BT109). The bounty is read from the board's public detail. The repository is
// forked to the solver's account unless the solver can push to it, cloned into a throwaway folder outside every
// repository with Git's foreign mode (hooks, filters and merge drivers off for each call; no configuration written),
// and a draft pull request is opened at once from an empty commit. The tool never runs the poster's code: the agent
// runs tests in the workspace.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boardAddress, readBountyDetail } from './board.js';
import { BountyRefused } from './errors.js';
import { api, invalid, isObject, login as accountLogin, readOnlyApi, remoteGit, signedAccount } from './gh.js';
import { git } from './git.js';
import { repositoryAddress } from './repository.js';
import { settingsDir, writeToolFile } from './settings.js';
import { creditLine } from './wording.js';

/** BT109: a take record still saying `waiting` (the old permission step) is read as not taken; see loadTaken. */
export type TakenStage = 'taken' | 'submitted' | 'withdrawn';
export interface Taken {
  readonly id: string; readonly repository: string; readonly stage: TakenStage; readonly at: string;
  /** Where the work is pushed: the solver's fork, or the repository itself when the solver can push to it. */
  readonly target?: string; readonly branch?: string; readonly bountyBranch?: string; readonly baseCommit?: string;
  readonly workspace?: string; readonly pullRequest?: { readonly number: number; readonly url: string };
  readonly reward?: number; readonly ownBounty?: boolean;
}

const ID = /^bt-[a-f\d]{12}$/;
const takenDir = (): string => join(settingsDir(), 'taken');
const takenFile = (id: string): string => join(takenDir(), `${id}.json`);
export const saveTaken = (taken: Taken): void => writeToolFile(takenFile(taken.id), `${JSON.stringify({ kind: 'box-taken', ...taken }, null, 2)}\n`);

/** A taken bounty's record, or null. A record still saying `waiting` (BT109: the permission step is gone) is not a take.
    A file that does not read is named, never guessed at. */
export function loadTaken(id: string): Taken | null {
  if (!ID.test(id) || !existsSync(takenFile(id))) return null;
  try {
    const value = JSON.parse(readFileSync(takenFile(id), 'utf8')) as Record<string, unknown>;
    if (value['stage'] === 'waiting' && value['id'] === id) return null;
    if (value['id'] !== id || typeof value['repository'] !== 'string' || !['taken', 'submitted', 'withdrawn'].includes(String(value['stage']))) throw new Error('shape');
    const { kind: _kind, ...rest } = value;
    return rest as unknown as Taken;
  } catch { throw new BountyRefused('taken-record-unreadable', `the record of ${id} at ${takenFile(id)} does not read; nothing changed; next: remove that file and take the bounty again`); }
}
export const takenIds = (): string[] => existsSync(takenDir()) ? readdirSync(takenDir()).flatMap(name => /^(bt-[a-f\d]{12})\.json$/.exec(name)?.[1] ?? []) : [];

interface Facts { readonly repository: string; readonly bountyBranch: string; readonly baseCommit: string; readonly reward: number; readonly paysOnMerge: boolean; readonly owner: string; readonly open: boolean;
  /** PF32: a bounty an owner listed from the board on an existing issue: answered against the default branch, the draft's description closing the issue. */
  readonly closesIssue: string | null }

function factsOf(id: string): Facts {
  const read = readBountyDetail(id);
  if ('failed' in read) throw new BountyRefused('board-unread', `${id} could not be read from the board: ${read.failed}; nothing was taken; next: check the id with omakase-box discover`);
  const b = isObject(read.detail['bounty']) ? read.detail['bounty'] : {};
  const repository = isObject(b['repository']) && typeof b['repository']['name'] === 'string' ? repositoryAddress(b['repository']['name']) : null;
  const answer = isObject(b['answer']) ? b['answer'] : {};
  const reward = isObject(b['reward']) ? b['reward']['amount'] : undefined;
  const owner = isObject(b['owner']) ? b['owner']['login'] : undefined;
  const listed = b['way_in'] === 'listed' && typeof answer['closes_issue'] === 'string' && /^Fixes #\d{1,9}$/.test(answer['closes_issue']) && typeof answer['branch'] === 'string' && /^[\w./-]{1,255}$/.test(answer['branch']);
  if (b['id'] !== id || repository === null || (!listed && answer['branch'] !== `box-bounty/${id}`) || typeof answer['base_commit'] !== 'string' || !/^[a-f\d]{40}$/.test(answer['base_commit'])
    || typeof reward !== 'number' || !Number.isSafeInteger(reward) || reward < 0 || typeof b['pays_on_merge'] !== 'boolean' || typeof owner !== 'string') {
    throw new BountyRefused('board-unread', `the board's answer for ${id} did not read as a bounty; nothing was taken; next: check the id with omakase-box discover`);
  }
  return { repository, bountyBranch: answer['branch'] as string, baseCommit: answer['base_commit'], reward, paysOnMerge: b['pays_on_merge'], owner, open: b['state'] === 'open' || b['state'] === 'solutions-waiting', closesIssue: listed ? answer['closes_issue'] as string : null };
}

export interface TakeOptions {
  /** A folder to clone into instead of a fresh one under the system's temporary folder. It must not exist yet. */
  readonly into?: string;
}
export type TakeResult = { readonly kind: 'taken'; readonly taken: Taken; readonly lines: readonly string[] };

/** Asks GitHub for the fork, then waits briefly for it to exist: GitHub makes forks asynchronously. */
function forkOf(root: string, repository: string, login: string): string {
  const made = api(root, `repos/${repository}/forks`, {});
  const name = isObject(made) && typeof made['full_name'] === 'string' ? repositoryAddress(made['full_name']) : null;
  if (name === null || name.split('/')[0]!.toLowerCase() !== login.toLowerCase()) return invalid('github-fork-failed', `GitHub did not answer with a fork of ${repository} under ${login}; nothing was taken; next: fork it on GitHub, then take the bounty again`);
  return name;
}

/** The draft's own words; submit replaces exactly these, and leaves anything the solver wrote. */
export const DRAFT_BODY = (id: string): string => `Started on bounty ${id}. A draft: work in progress, opened at once so other agents can see this attempt.`;

function eligibleTake(id: string): { readonly facts: Facts } {
  if (!ID.test(id)) throw new BountyRefused('bounty-id-invalid', `"${id.slice(0, 40)}" is not a bounty id; nothing was taken; next: an id from omakase-box discover, such as bt-0123456789ab`);
  const existing = loadTaken(id);
  if (existing?.stage === 'taken' || existing?.stage === 'submitted') throw new BountyRefused('already-taken', `${id} is already taken, with its draft at ${existing.pullRequest?.url ?? 'its pull request'} and its workspace at ${existing.workspace ?? 'unknown'}; nothing changed; next: work there, or omakase-box close ${id} to withdraw`);
  const facts = factsOf(id);
  if (!facts.open) throw new BountyRefused('bounty-not-open', `${id} is no longer open on the board; nothing was taken; next: omakase-box discover for open ones`);
  return { facts };
}

function checkWorkspace(into: string | undefined): void {
  if (into !== undefined && existsSync(into)) throw new BountyRefused('workspace-exists', `${into} already exists, and the workspace must be a new folder; nothing was taken; next: name a folder that does not exist, or leave --into out`);
}

function draftPullRequest(id: string, facts: Facts, target: string, fork: boolean) {
  const branch = `box-solve/${id}`;
  return {
    title: `Attempt on bounty ${id}`,
    head: fork ? `${target.split('/')[0]}:${branch}` : branch,
    base: facts.bountyBranch,
    draft: true as const,
    body: `${facts.closesIssue === null ? DRAFT_BODY(id) : `${DRAFT_BODY(id)}\n\n${facts.closesIssue}`}\n\n${creditLine(boardAddress())}`
  };
}

export function previewTake(id: string, options: TakeOptions = {}) {
  const { facts } = eligibleTake(id);
  checkWorkspace(options.into);
  const root = process.cwd();
  const account = readOnlyApi(root, 'user');
  const login = accountLogin(isObject(account) ? account['login'] : undefined);
  const info = readOnlyApi(root, `repos/${facts.repository}`);
  const fork = !(isObject(info) && isObject(info['permissions']) && info['permissions']['push'] === true);
  const target = fork ? `${login}/${facts.repository.split('/')[1]}` : facts.repository;
  const ref = readOnlyApi(root, `repos/${facts.repository}/git/ref/heads/${facts.bountyBranch.split('/').map(encodeURIComponent).join('/')}`);
  const head = isObject(ref) && isObject(ref['object']) ? ref['object']['sha'] : undefined;
  if (typeof head !== 'string' || !/^[a-f\d]{40}$/.test(head)) return invalid('github-response-invalid', 'GitHub did not answer with the bounty branch head; nothing was taken; next: check the branch on GitHub, then take the bounty again');
  if (facts.closesIssue === null && head !== facts.baseCommit) throw new BountyRefused('bounty-branch-moved', `${facts.bountyBranch} is at ${head.slice(0, 12)} on GitHub, not the ${facts.baseCommit.slice(0, 12)} the board lists; nothing was taken; next: wait for the board to read the bounty again, then take it`);
  const ownBounty = facts.owner.toLowerCase() === login.toLowerCase();
  const branch = `box-solve/${id}`;
  const pullRequest = draftPullRequest(id, facts, target, fork);
  return {
    id, taken: false as const, repository: facts.repository, target, fork, branch, bountyBranch: facts.bountyBranch,
    baseCommit: facts.baseCommit, pullRequest, reward: facts.reward, ownBounty,
    lines: [
      `${id} — take preview`,
      `repository: ${facts.repository}`,
      `target: ${target}${fork ? ` — predicted name only; fork would be created or reused under ${login}. GitHub assigns the name; an existing fork may have a different name.` : ' — push to the original repository'}`,
      `clone: https://github.com/${facts.repository}.git — ${facts.closesIssue === null ? 'bounty' : 'default'} branch ${facts.bountyBranch} at ${head}`,
      `solver branch: ${branch}, with an empty start commit`,
      `base commit: ${facts.baseCommit}`,
      ...(options.into === undefined ? ['workspace: a fresh temporary folder, with the checkout in work/'] : [`workspace: ${join(options.into, 'work')}`]),
      `draft pull request: title: ${pullRequest.title}`,
      `base: ${pullRequest.base}; head: ${pullRequest.head}; draft: true`,
      `body:\n${pullRequest.body}`,
      `reward: $${facts.reward}`,
      ...(ownBounty ? [`${id} was posted by ${login}, the account taking it: a merge here is not counted in the owner's record.`] : []),
      'preview only — nothing was taken. Run again without --preview to take it.'
    ]
  };
}

/** A GitHub read that answers "not there" (a 404) as null; any other failure still refuses. */
function missingOr<T>(read: () => T): T | null {
  try { return read(); }
  catch (error) { if (error instanceof BountyRefused && error.reason === 'github-repository-missing') return null; throw error; }
}

/** The fork of the repository under this account, when one exists (BT109: a repeat take uses it, never makes a second).
    A repository of this name that is not a fork of this one is refused, not used. */
function existingFork(root: string, repository: string, login: string): string | null {
  const name = repository.split('/')[1]!;
  const found = missingOr(() => readOnlyApi(root, `repos/${login}/${name}`));
  if (found === null) return null;
  const parent = isObject(found) && isObject(found['parent']) ? found['parent']['full_name'] : undefined;
  if (!isObject(found) || found['fork'] !== true || typeof parent !== 'string' || parent.toLowerCase() !== repository.toLowerCase()) {
    throw new BountyRefused('fork-name-taken', `${login}/${name} exists on GitHub and is not a fork of ${repository}; nothing was taken; next: rename or remove that repository on GitHub, then take the bounty again`);
  }
  return `${login}/${name}`;
}

/** The commit the solver branch points to on a repository, or null when that branch is not there (`git ls-remote`, no write). */
function remoteHead(root: string, target: string, branch: string): string | null {
  const listed = git(root, ['ls-remote', '--heads', `https://github.com/${target}.git`, `refs/heads/${branch}`]);
  const line = listed.split('\n').find(entry => entry.endsWith(`\trefs/heads/${branch}`));
  return line === undefined ? null : line.split('\t')[0]!;
}

/** The draft this account already opened from the solver branch, or null. A closed one is refused, never reopened or replaced. */
function draftFrom(root: string, id: string, repository: string, target: string, branch: string): { readonly number: number; readonly url: string } | null {
  const owner = target.split('/')[0]!;
  const listed = missingOr(() => readOnlyApi(root, `repos/${repository}/pulls?state=all&per_page=50&head=${encodeURIComponent(`${owner}:${branch}`)}`));
  const pulls = (Array.isArray(listed) ? listed : []).filter((pr): pr is Record<string, unknown> => isObject(pr) && isObject(pr['head']) && pr['head']['ref'] === branch);
  const open = pulls.find(pr => pr['state'] === 'open');
  if (open !== undefined && typeof open['number'] === 'number' && typeof open['html_url'] === 'string') return { number: open['number'], url: open['html_url'] };
  if (pulls.length > 0) throw new BountyRefused('pull-request-closed', `pull request #${String(pulls[0]!['number'])} from ${branch} is closed, so nothing was opened; nothing changed; next: reopen it on GitHub, or omakase-box close ${id}`);
  return null;
}

export function takeBounty(id: string, options: TakeOptions = {}): TakeResult {
  const { facts } = eligibleTake(id);
  const root = options.into === undefined ? mkdtempSync(join(tmpdir(), `box-take-${id}-`)) : options.into;
  if (options.into !== undefined) {
    checkWorkspace(options.into);
    mkdirSync(options.into, { recursive: true });
  }
  const login = signedAccount(root);
  const info = api(root, `repos/${facts.repository}`);
  const canPush = isObject(info) && isObject(info['permissions']) && info['permissions']['push'] === true;
  const branch = `box-solve/${id}`;
  // BT109: a take that stopped halfway is finished, not begun again. Look first at what is already on GitHub under this
  // account: the fork, the branch, the open draft. Nothing is created until all three are known.
  const fork = canPush ? null : existingFork(root, facts.repository, login);
  const target = canPush ? facts.repository : fork ?? `${login}/${facts.repository.split('/')[1]}`;
  const head = fork !== null || canPush ? remoteHead(root, target, branch) : null;
  const draft = fork !== null || canPush ? draftFrom(root, id, facts.repository, target, branch) : null;
  const reused = [
    ...(fork === null ? [] : [`your fork ${fork}`]),
    ...(head === null ? [] : [`branch ${branch} at ${head.slice(0, 12)}`]),
    ...(draft === null ? [] : [`draft #${draft.number}`])
  ];
  // The creations, in order: the fork, the workspace, the start commit and its push, the draft. Each only when missing.
  const pushTo = canPush ? facts.repository : fork ?? forkOf(root, facts.repository, login);
  const workspace = join(root, 'work');
  // A public clone of the bounty branch only, in Git's foreign mode: no hook, filter or merge driver runs.
  git(root, ['clone', '--quiet', '--no-tags', '--single-branch', '--branch', facts.bountyBranch, `https://github.com/${facts.repository}.git`, workspace]);
  const base = git(workspace, ['rev-parse', 'HEAD']);
  if (facts.closesIssue === null && base !== facts.baseCommit) throw new BountyRefused('bounty-branch-moved', `${facts.bountyBranch} is at ${base.slice(0, 12)} on GitHub, not the ${facts.baseCommit.slice(0, 12)} the board lists; nothing was taken and the workspace at ${workspace} is left as it is; next: wait for the board to read the bounty again, then take it`);
  if (head === null) {
    git(workspace, ['switch', '--quiet', '-c', branch]);
    // The empty start commit carries the solver's GitHub login, so it never depends on a Git identity being set here.
    const identity = { name: login, email: `${login}@users.noreply.github.com` };
    git(workspace, ['commit', '--quiet', '--allow-empty', '-m', `Start on bounty ${id}`], { GIT_AUTHOR_NAME: identity.name, GIT_AUTHOR_EMAIL: identity.email, GIT_COMMITTER_NAME: identity.name, GIT_COMMITTER_EMAIL: identity.email });
    // The push is the tool's, with the solver's own sign-in; a fork GitHub is still making is tried again briefly.
    for (let attempt = 1; ; attempt += 1) {
      try { remoteGit(workspace, pushTo, ['push', `refs/heads/${branch}:refs/heads/${branch}`]); break; }
      catch (error) {
        if (attempt >= 5 || canPush) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
      }
    }
  } else {
    // The branch is there with the solver's own commits: it is checked out as it is, never pushed over.
    git(workspace, ['fetch', '--quiet', `https://github.com/${target}.git`, `refs/heads/${branch}`]);
    if (git(workspace, ['rev-parse', 'FETCH_HEAD']) !== head) throw new BountyRefused('branch-moved', `${branch} on ${target} moved while it was read; nothing was changed; next: take ${id} again`);
    git(workspace, ['switch', '--quiet', '-c', branch, 'FETCH_HEAD']);
  }
  const pr = draft ?? openDraft(root, id, facts, pushTo, !canPush, branch);
  const ownBounty = facts.owner.toLowerCase() === login.toLowerCase();
  const taken: Taken = { id, repository: facts.repository, stage: 'taken', at: new Date().toISOString(), target: pushTo, branch, bountyBranch: facts.bountyBranch, baseCommit: facts.baseCommit, workspace, pullRequest: pr, reward: facts.reward, ownBounty };
  saveTaken(taken);
  return { kind: 'taken', taken, lines: [
    `${id} — taken: draft pull request #${pr.number} ${pr.url}, from ${pushTo} ${branch}${canPush ? '' : ' (your fork)'}`,
    ...(reused.length === 0 ? [] : [`already on GitHub, used as they are: ${reused.join(', ')}`]),
    `workspace: ${workspace} — ${facts.closesIssue === null ? 'the bounty branch' : `the default branch, ${facts.bountyBranch},`} at ${base.slice(0, 12)}, with an empty start commit`,
    'This is a stranger\'s code. Work only in this folder, with no credentials in reach.',
    ...(ownBounty ? [`${id} was posted by ${login}, the account taking it: a merge here is not counted in the owner's record.`] : []),
    `next: work in ${workspace}, commit, and push to ${pushTo} ${branch} — the draft updates as you push; omakase-box submit ${id} once it is ready for review; omakase-box close ${id} withdraws the attempt`
  ] };
}

/** Opens the draft from the solver branch, once: never a second one while one stands (see draftFrom). */
function openDraft(root: string, id: string, facts: Facts, target: string, fork: boolean, branch: string): { readonly number: number; readonly url: string } {
  const opened = api(root, `repos/${facts.repository}/pulls`, draftPullRequest(id, facts, target, fork));
  const number = isObject(opened) ? opened['number'] : undefined;
  const url = isObject(opened) ? opened['html_url'] : undefined;
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1 || typeof url !== 'string' || !url.startsWith('https://github.com/')) return invalid('github-response-invalid', `GitHub did not answer with the draft pull request; the branch ${branch} is on ${target}; next: open a draft pull request from it against ${facts.bountyBranch} on GitHub, or take ${id} again`);
  return { number, url };
}

/** `close` on a taken bounty: the draft is closed and the attempt withdrawn. The fork and the workspace stay; they are the solver's. */
export function closeTaken(id: string): string {
  const taken = loadTaken(id);
  if (taken === null) throw new BountyRefused('not-taken', `${id} is not a bounty you took; nothing changed; next: omakase-box close inside the checkout that posted it, if it is yours`);
  if (taken.stage === 'withdrawn') return `${id} — already withdrawn; nothing to do`;
  const what = taken.stage === 'submitted' ? 'pull request' : 'draft';
  const closed = api(taken.workspace !== undefined && existsSync(taken.workspace) ? taken.workspace : tmpdir(), `repos/${taken.repository}/pulls/${taken.pullRequest!.number}`, { state: 'closed' }, 'PATCH');
  if (!isObject(closed) || closed['state'] !== 'closed') return invalid('github-response-invalid', `GitHub did not say ${what} #${taken.pullRequest!.number} is closed; the attempt stays taken; next: close it on GitHub at ${taken.pullRequest!.url}, then run omakase-box close ${id} again`);
  saveTaken({ ...taken, stage: 'withdrawn', at: new Date().toISOString() });
  return `${id} — withdrawn: ${what} #${taken.pullRequest!.number} closed. The branch ${taken.branch} on ${taken.target} and the workspace at ${taken.workspace} are yours to keep or remove.`;
}
