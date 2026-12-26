// `take` (PF25, BT115): a solver agent takes a bounty and gets a folder to work in. Taking writes nothing to GitHub: the
// bounty is read from the board's public detail, the bounty branch is cloned (a public clone, in Git's foreign mode: no
// hook, filter or merge driver runs), and the local branch box-solve/<id> is made there. No fork, push, commit or pull
// request is made until `submit`. The tool never runs the poster's code: the agent runs tests in the workspace.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { readBountyDetail } from './board.js';
import { BountyRefused } from './errors.js';
import { api, invalid, isObject, remoteUrl } from './gh.js';
import { git } from './git.js';
import { repositoryAddress } from './repository.js';
import { settingsDir, writeToolFile } from './settings.js';

export type TakenStage = 'taken' | 'submitted' | 'withdrawn';
export interface Taken {
  readonly id: string; readonly repository: string; readonly stage: TakenStage; readonly at: string;
  /** Where the work is pushed: the solver's fork, or the repository itself. Set by `submit`; a take made with the older tool has it too. */
  readonly target?: string; readonly branch?: string; readonly bountyBranch?: string; readonly baseCommit?: string;
  readonly workspace?: string; readonly pullRequest?: { readonly number: number; readonly url: string };
  readonly reward?: number;
  /** The account that posted the bounty, as the board said when it was taken: `status` names it when the board cannot be read now. */
  readonly poster?: string;
  /** The issue the bounty is posted on, read at take. `submit` and `status` ask GitHub about it; a take made before this was kept has none, and the board's answer is read then. */
  readonly issue?: number;
}

export const ID = /^bt-[a-f\d]{12}$/;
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
    const taken = rest as unknown as Taken;
    // BT117: a take whose folder is gone, with nothing submitted, is given up: it counts as never taken, and nothing is deleted here.
    if (taken.stage === 'taken' && taken.workspace !== undefined && !existsSync(taken.workspace)) return null;
    return taken;
  } catch { throw new BountyRefused('taken-record-unreadable', `the record of ${id} at ${takenFile(id)} does not read; nothing changed; next: remove that file and take the bounty again`); }
}
export const takenIds = (): string[] => existsSync(takenDir()) ? readdirSync(takenDir()).flatMap(name => /^(bt-[a-f\d]{12})\.json$/.exec(name)?.[1] ?? []) : [];

/** What the board says about a bounty, read once. `issueNumber` is the issue the bounty is posted on (null when the board names none). */
export interface Facts { readonly repository: string; readonly bountyBranch: string; readonly baseCommit: string; readonly reward: number; readonly paysOnMerge: boolean; readonly owner: string; readonly open: boolean;
  readonly title: string; readonly issueNumber: number | null;
  /** PF32: a bounty an owner listed from the board on an existing issue: answered against the default branch, the pull request's description closing the issue. */
  readonly closesIssue: string | null }

export function bountyFacts(id: string): Facts {
  const read = readBountyDetail(id);
  if ('failed' in read) throw new BountyRefused('board-unread', `${id} could not be read from the board: ${read.failed}; nothing was taken; next: check the id with omakase-box discover`);
  const b = isObject(read.detail['bounty']) ? read.detail['bounty'] : {};
  const repository = isObject(b['repository']) && typeof b['repository']['name'] === 'string' ? repositoryAddress(b['repository']['name']) : null;
  const answer = isObject(b['answer']) ? b['answer'] : {};
  const reward = isObject(b['reward']) ? b['reward']['amount'] : undefined;
  const owner = isObject(b['owner']) ? b['owner']['login'] : undefined;
  // The bounty's title is the poster's words on the board (poster_says), never a top-level field.
  const title = isObject(b['poster_says']) ? b['poster_says']['title'] : undefined;
  const listed = b['way_in'] === 'listed' && typeof answer['closes_issue'] === 'string' && /^Fixes #\d{1,9}$/.test(answer['closes_issue']) && typeof answer['branch'] === 'string' && /^[\w./-]{1,255}$/.test(answer['branch']);
  if (b['id'] !== id || repository === null || (!listed && answer['branch'] !== `box-bounty/${id}`) || typeof answer['base_commit'] !== 'string' || !/^[a-f\d]{40}$/.test(answer['base_commit'])
    || typeof reward !== 'number' || !Number.isSafeInteger(reward) || reward < 0 || typeof b['pays_on_merge'] !== 'boolean' || typeof owner !== 'string'
    || typeof title !== 'string' || title.trim() === '') {
    throw new BountyRefused('board-unread', `the board's answer for ${id} did not read as a bounty; nothing was taken; next: check the id with omakase-box discover`);
  }
  const issue = b['issue_number'];
  // The board's answer names the issue as a link (links.issue) on the bounty's repository; its number is read from there when no field carries it.
  const linked = isObject(b['links']) && typeof b['links']['issue'] === 'string' ? b['links']['issue'] : '';
  const fromLink = (): number | null => {
    const name = isObject(b['repository']) && typeof b['repository']['name'] === 'string' ? b['repository']['name'] : '';
    const start = `https://github.com/${name}/issues/`;
    if (name === '' || !linked.startsWith(start)) return null;
    const digits = linked.slice(start.length);
    return /^[1-9]\d{0,8}$/.test(digits) ? Number(digits) : null;
  };
  return {
    repository, bountyBranch: answer['branch'] as string, baseCommit: answer['base_commit'], reward, paysOnMerge: b['pays_on_merge'], owner,
    open: b['state'] === 'open' || b['state'] === 'solutions-waiting', title,
    issueNumber: typeof issue === 'number' && Number.isSafeInteger(issue) && issue > 0 ? issue : fromLink(),
    closesIssue: listed ? answer['closes_issue'] as string : null
  };
}

export interface TakeOptions {
  /** The folder the checkout is made in: the clone itself, and it must not exist yet. Without it the checkout is
      <home folder>/omakase-box/<id> (BT117). A relative folder is recorded as a full path. */
  readonly into?: string;
}
export type TakeResult = { readonly kind: 'taken'; readonly taken: Taken; readonly lines: readonly string[] };

/** A bounty is taken once while its folder exists. A taken bounty whose folder is gone is taken again. */
function eligibleTake(id: string): { readonly facts: Facts } {
  if (!ID.test(id)) throw new BountyRefused('bounty-id-invalid', `"${id.slice(0, 40)}" is not a bounty id; nothing was taken; next: an id from omakase-box discover, such as bt-0123456789ab`);
  const existing = loadTaken(id);
  if (existing?.workspace !== undefined && existsSync(existing.workspace)) {
    throw new BountyRefused('already-taken', `${id} is already taken, in ${existing.workspace}; nothing changed; next: work there, or delete the folder to give up`);
  }
  const facts = bountyFacts(id);
  if (!facts.open) throw new BountyRefused('bounty-not-open', `${id} is no longer open on the board; nothing was taken; next: omakase-box discover for open ones`);
  return { facts };
}

/** The checkout a take makes: the folder itself, by default <home folder>/omakase-box/<id> (BT117), or the `--into` folder. */
export const defaultWorkspace = (id: string): string => join(homedir(), 'omakase-box', id);
const workspaceFor = (id: string, into: string | undefined): string => into === undefined ? defaultWorkspace(id) : resolve(into);
const existsRefusal = (workspace: string): BountyRefused => new BountyRefused('workspace-exists',
  `${workspace} already exists, and the workspace must be a new folder; nothing was taken; next: remove that folder, or name a folder that does not exist with --into`);

/** The preview writes nothing and asks GitHub nothing: the board's answer is what it shows. */
export function previewTake(id: string, options: TakeOptions = {}) {
  const { facts } = eligibleTake(id);
  const folder = workspaceFor(id, options.into);
  if (existsSync(folder)) throw existsRefusal(folder);
  const branch = `box-solve/${id}`;
  return {
    id, taken: false as const, repository: facts.repository, bountyBranch: facts.bountyBranch, branch, baseCommit: facts.baseCommit,
    // The document's field keeps its contract: null when no --into names a folder; the text lines show the folder the take would use.
    workspace: options.into === undefined ? null : folder, reward: facts.reward,
    lines: [
      `${id} — take preview`,
      `repository: ${facts.repository}`,
      `branch: ${branch}, made from ${facts.bountyBranch} at ${facts.baseCommit}`,
      `commit: ${facts.baseCommit}`,
      `folder: ${folder}`,
      `reward: ${facts.reward > 0 ? `$${facts.reward}` : 'none'}`,
      'nothing is written to GitHub. Taking clones the public repository and makes the branch on this computer.',
      'preview only — nothing was taken. Run again without --preview to take it.'
    ]
  };
}

export function takeBounty(id: string, options: TakeOptions = {}): TakeResult {
  const { facts } = eligibleTake(id);
  const workspace = workspaceFor(id, options.into);
  const root = dirname(workspace);
  // What this run makes is removed again if the take fails halfway (BT117); nothing else is ever removed.
  const madeRoot = !existsSync(root);
  mkdirSync(root, { recursive: true });
  // The checkout folder is made here, alone: mkdir refuses an existing one (EEXIST) and removes nothing. Two takes at one
  // moment cannot both make it, and only a folder this run made is removed below.
  try { mkdirSync(workspace); }
  catch (error) {
    if (madeRoot) { try { rmdirSync(root); } catch { /* not empty: left as it is */ } }
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw existsRefusal(workspace);
    throw error;
  }
  try {
    // A public clone of the bounty branch only, in Git's foreign mode: no hook, filter or merge driver runs. Git clones into an empty folder.
    git(root, ['clone', '--quiet', '--no-tags', '--single-branch', '--branch', facts.bountyBranch, remoteUrl(facts.repository), workspace]);
    const base = git(workspace, ['rev-parse', 'HEAD']);
    if (facts.closesIssue === null && base !== facts.baseCommit) throw new BountyRefused('bounty-branch-moved', `${facts.bountyBranch} is at ${base.slice(0, 12)} on GitHub, not the ${facts.baseCommit.slice(0, 12)} the board lists; nothing was taken; next: wait for the board to read the bounty again, then take it`);
    const branch = `box-solve/${id}`;
    git(workspace, ['switch', '--quiet', '-c', branch]);
    const taken: Taken = { id, repository: facts.repository, stage: 'taken', at: new Date().toISOString(), branch, bountyBranch: facts.bountyBranch, baseCommit: base, workspace, reward: facts.reward, poster: facts.owner,
      ...(facts.issueNumber === null ? {} : { issue: facts.issueNumber }) };
    saveTaken(taken);
    return { kind: 'taken', taken, lines: [
      `Taken: ${id}`,
      `Folder: ${workspace}`,
      'This is a stranger\'s code. Work only in this folder, with no credentials in reach.',
      `next: commit your work there, then omakase-box submit ${id}`
    ] };
  } catch (error) {
    if (existsSync(workspace)) rmSync(workspace, { recursive: true, force: true });
    if (madeRoot) { try { rmdirSync(root); } catch { /* not empty: left as it is */ } }
    throw error;
  }
}

/** `close` on a bounty taken with the older tool, which opened a draft, or on one already submitted: the pull request is closed. */
export function closeTaken(id: string): string {
  const taken = loadTaken(id);
  if (taken === null) throw new BountyRefused('not-taken', `${id} is not a bounty you took; nothing changed; next: omakase-box close inside the checkout that posted it, if it is yours`);
  if (taken.stage === 'withdrawn') return `${id} — already withdrawn; nothing to do`;
  // Before submit the attempt is only this computer's record: it is forgotten here, and nothing is written to GitHub.
  if (taken.pullRequest === undefined) {
    saveTaken({ ...taken, stage: 'withdrawn', at: new Date().toISOString() });
    return `Withdrawn: ${id}`;
  }
  const closed = api(taken.workspace !== undefined && existsSync(taken.workspace) ? taken.workspace : tmpdir(), `repos/${taken.repository}/pulls/${taken.pullRequest.number}`, { state: 'closed' }, 'PATCH');
  if (!isObject(closed) || closed['state'] !== 'closed') return invalid('github-response-invalid', `GitHub did not say pull request #${taken.pullRequest.number} is closed; the attempt stays taken; next: close it on GitHub at ${taken.pullRequest.url}, then run omakase-box close ${id} again`);
  saveTaken({ ...taken, stage: 'withdrawn', at: new Date().toISOString() });
  return `${id} — withdrawn: pull request #${taken.pullRequest.number} closed. The branch ${taken.branch} on ${taken.target} and the workspace at ${taken.workspace} are yours to keep or remove.`;
}

