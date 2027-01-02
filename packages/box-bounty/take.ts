// `take` (PF25, BT115): a solver agent takes a bounty and gets a folder to work in. Taking writes nothing to GitHub: the
// bounty is read from the board's public detail, the bounty branch is cloned (a public clone, in Git's foreign mode: no
// hook, filter or merge driver runs), and the local branch box-solve/<id> is made there at the bounty branch's present tip. No fork, push, commit or pull
// request is made until `submit`. The tool never runs the poster's code: the agent runs tests in the workspace.
// The one thing kept of a take is take.json inside the clone's .git: written once, never updated.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { issueStateOf } from './accept.js';
import { ownPull, type OwnPull } from './attempt.js';
import { boardUnreachable, countOr, readBountyDetail } from './board.js';
import { BountyRefused } from './errors.js';
import { gitFromGitHub, isObject, READABLE_LOGIN, readOnlyApi, remoteBranchSha, remoteUrl, signedAccount } from './gh.js';
import { git, mergeBase } from './git.js';
import { repositoryAddress } from './repository.js';

/** What a take keeps, and the folder it is kept in. */
export interface Taken {
  readonly id: string; readonly repository: string; readonly baseCommit: string; readonly issue: number;
  /** The account that posted the bounty, as the website said when it was taken: `status` names it when the website cannot be read now. */
  readonly poster: string;
  readonly workspace: string;
}

export const ID = /^bt-[a-f\d]{12}$/;
const takes = (): string => join(homedir(), 'omakase-box');
/** The one folder a bounty is taken in. */
export const workFolder = (id: string): string => join(takes(), id);

const unreadableTake = (id: string, folder: string): BountyRefused => new BountyRefused('taken-record-unreadable',
  `the record of ${id} in ${folder} does not read; nothing changed`);

/** The take in <home folder>/omakase-box/<id>, or null when that folder holds none. The solver works on a stranger's code
    there, so nothing is read through a link and every value is checked. */
export function loadTaken(id: string): Taken | null {
  if (!ID.test(id)) return null;
  const folder = workFolder(id);
  const entry = (path: string) => lstatSync(path, { throwIfNoEntry: false });
  const dotGit = join(folder, '.git');
  const kept = join(dotGit, 'omakase-box');
  const file = join(kept, 'take.json');
  try {
    const clone = entry(dotGit);
    if (clone === undefined) return null;
    if (!clone.isDirectory()) throw new Error('.git');
    const inside = entry(kept);
    if (inside === undefined) return null;
    if (!inside.isDirectory()) throw new Error('folder');
    const found = entry(file);
    if (found === undefined) return null;
    if (!found.isFile()) throw new Error('file');
    const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!isObject(value)) throw new Error('shape');
    const { repository, baseCommit, issue, poster } = value;
    if (value['id'] !== id || typeof repository !== 'string' || repositoryAddress(repository) !== repository.toLowerCase()
      || typeof baseCommit !== 'string' || !/^[a-f\d]{40}$/.test(baseCommit) || typeof issue !== 'number' || !Number.isSafeInteger(issue) || issue < 1
      || typeof poster !== 'string' || !READABLE_LOGIN.test(poster)) throw new Error('shape');
    return { id, repository, baseCommit, issue, poster, workspace: folder };
  } catch { throw unreadableTake(id, folder); }
}

/** The takes in the folders under <home folder>/omakase-box, by id. Anything else there is left out. */
export function takenBounties(): Taken[] {
  if (!existsSync(takes())) return [];
  return readdirSync(takes()).sort().flatMap(name => {
    try { return loadTaken(name) ?? []; }
    catch (error) { if (error instanceof BountyRefused) return []; throw error; }
  });
}

/** What the board says about a bounty, read once. `issueNumber` is the issue the bounty is posted on (null when the board names none). */
export interface Facts { readonly repository: string; readonly bountyBranch: string; readonly reward: number; readonly paysOnMerge: boolean; readonly owner: string; readonly open: boolean;
  readonly title: string; readonly issueNumber: number | null;
  /** The accepted pull request, as the board names it; null when none is, or the issue is closed. */
  readonly accepted: number | null }

/** The accepted pull request of a bounty that can still be solved: its issue is open as far as the board knows. */
export const acceptedWhileOpen = (bounty: Record<string, unknown>): number | null =>
  bounty['state'] === 'accepted' && typeof bounty['closed_at'] !== 'string' && isObject(bounty['accepted']) ? countOr(bounty['accepted']['pull_request']) : null;
/** A fact and nothing more: whether to go on is the solver's decision. */
export const acceptedFact = (n: number | null): string[] => n === null ? [] : [`#${n} is already accepted.`];

/** The bounty's `links.issue`, only as a github.com issue address of the bounty's own repository; else null. */
export function issueLink(bounty: Record<string, unknown>): { readonly url: string; readonly number: number } | null {
  const name = isObject(bounty['repository']) && typeof bounty['repository']['name'] === 'string' ? bounty['repository']['name'] : '';
  const url = isObject(bounty['links']) && typeof bounty['links']['issue'] === 'string' ? bounty['links']['issue'] : '';
  const start = `https://github.com/${name}/issues/`;
  if (repositoryAddress(name) === null || !url.startsWith(start)) return null;
  const digits = url.slice(start.length);
  return /^[1-9]\d{0,8}$/.test(digits) ? { url, number: Number(digits) } : null;
}

/** Why a bounty cannot be solved any more, as `take`, `submit` and `status` say it. */
export const BRANCH_GONE = 'its branch was deleted on GitHub';
/** What the website knows of one it keeps only for its payment: not which of the two. */
export const NOT_ON_GITHUB = 'its project is private, or its issue was deleted';
export const noLonger = (id: string, why: string): string => `${id} is no longer available: ${why}`;

/** What is gone, once GitHub answered that the issue or the project is not there. GitHub answers the same for a private project
    as for a deleted one. */
export function whatIsGone(root: string, repository: string): string {
  try { readOnlyApi(root, `repos/${repository}`); return 'its issue was deleted'; }
  catch (error) {
    if (!(error instanceof BountyRefused)) throw error;
    return error.reason === 'github-repository-missing' ? 'its project is private or was deleted' : 'GitHub does not show its issue or its project';
  }
}

/** A GitHub read of a bounty's issue or project: one that is not there refuses as no longer available, any other failure by its own name. */
export function onGitHub<T>(root: string, id: string, repository: string, ending: string, read: () => T): T {
  try { return read(); }
  catch (error) {
    if (error instanceof BountyRefused && error.reason === 'github-repository-missing') throw new BountyRefused('bounty-not-open', `${noLonger(id, whatIsGone(root, repository))}; ${ending}`);
    throw error;
  }
}

/** Before a solver's copy or push: without the bounty branch there is nothing to solve, and no pull request can be opened. */
export function branchOrRefuse(root: string, id: string, repository: string, ending: string): void {
  if (remoteBranchSha(root, repository, `box-bounty/${id}`) === null) throw new BountyRefused('bounty-not-open', `${noLonger(id, BRANCH_GONE)}; ${ending}`);
}

export function bountyFacts(id: string): Facts {
  const read = readBountyDetail(id);
  if ('failed' in read && read.down === true) throw boardUnreachable();
  if ('failed' in read && read.notListed === true) throw new BountyRefused('board-unread', `${id} is not on Omakase Box: it was taken down or is not listed yet; nothing changed`);
  if ('failed' in read) throw new BountyRefused('board-unread', `${id} could not be read from Omakase Box: ${read.failed}; nothing was taken`);
  const b = isObject(read.detail['bounty']) ? read.detail['bounty'] : {};
  if (b['id'] === id && b['gone'] === true) throw new BountyRefused('bounty-not-open', `${noLonger(id, NOT_ON_GITHUB)}; nothing changed`);
  const repository = isObject(b['repository']) && typeof b['repository']['name'] === 'string' ? repositoryAddress(b['repository']['name']) : null;
  const answer = isObject(b['answer']) ? b['answer'] : {};
  const reward = isObject(b['reward']) ? b['reward']['amount'] : undefined;
  const owner = b['poster'];
  // The bounty's title is the poster's words on the board (poster_says), never a top-level field.
  const title = isObject(b['poster_says']) ? b['poster_says']['title'] : undefined;
  if (b['id'] !== id || repository === null || answer['branch'] !== `box-bounty/${id}`
    || typeof reward !== 'number' || !Number.isSafeInteger(reward) || reward < 0 || typeof b['automatic_payment'] !== 'boolean' || typeof owner !== 'string'
    || typeof title !== 'string' || title.trim() === '') {
    throw new BountyRefused('board-unread', `Omakase Box's answer for ${id} did not read as a bounty; nothing was taken`);
  }
  const issue = b['issue_number'];
  return {
    repository, bountyBranch: answer['branch'] as string, reward, paysOnMerge: b['automatic_payment'], owner,
    open: b['state'] === 'open' || b['state'] === 'solutions-waiting', title,
    // The board's answer names the issue as a link; its number is read from there when no field carries it.
    issueNumber: typeof issue === 'number' && Number.isSafeInteger(issue) && issue > 0 ? issue : issueLink(b)?.number ?? null,
    accepted: acceptedWhileOpen(b)
  };
}

export interface TakeResult {
  readonly kind: 'taken'; readonly repository: string; readonly branch: string; readonly bountyBranch: string; readonly baseCommit: string;
  readonly workspace: string; readonly reward: number; readonly accepted: number | null; readonly lines: readonly string[];
}

const existsRefusal = (id: string): BountyRefused => {
  const folder = workFolder(id);
  let taken: Taken | null = null;
  try { taken = loadTaken(id); } catch (error) { if (!(error instanceof BountyRefused)) throw error; }
  return taken === null
    ? new BountyRefused('workspace-exists', `${folder} already exists, and the workspace must be a new folder; nothing was taken`)
    : new BountyRefused('already-taken', `${id} is already taken, in ${folder}; nothing changed`);
};

/** A read of GitHub that `take` can do without when there is no usable sign-in: null then. Any other failed read refuses. */
function ifSignedIn<T>(read: () => T): T | null {
  try { return read(); }
  catch (error) {
    if (error instanceof BountyRefused && ['github-not-signed-in', 'github-cli-missing', 'github-cli-too-old'].includes(error.reason)) return null;
    throw error;
  }
}

/** The signed-in account's open pull request for the bounty, or null. Without a usable sign-in there is none to continue;
    any other failed read refuses, so a submitted solution is not passed over unread. */
const openSubmission = (repository: string, id: string): (OwnPull & { readonly headRepository: string }) | null => ifSignedIn(() => {
  const pull = ownPull(tmpdir(), repository, id, signedAccount(tmpdir()));
  return pull?.state === 'open' && pull.headRepository !== null ? { ...pull, headRepository: pull.headRepository } : null;
});

export function takeBounty(id: string): TakeResult {
  if (!ID.test(id)) throw new BountyRefused('bounty-id-invalid', `"${id.slice(0, 40)}" is not a bounty id; nothing was taken`);
  const workspace = workFolder(id);
  if (existsSync(workspace)) throw existsRefusal(id);
  const facts = bountyFacts(id);
  if (!facts.open && facts.accepted === null) throw new BountyRefused('bounty-not-open', `${id} is no longer open on Omakase Box; nothing was taken`);
  // The take keeps the issue and the poster, so an answer without them is not a bounty that can be taken.
  if (facts.issueNumber === null || !READABLE_LOGIN.test(facts.owner)) throw new BountyRefused('board-unread', `Omakase Box's answer for ${id} did not read as a bounty; nothing was taken`);
  // An accepted solution stops nobody, a closed issue does. The website stops following the issue of a paid bounty, so GitHub is asked.
  const { accepted, issueNumber } = facts;
  if (accepted !== null && onGitHub(tmpdir(), id, facts.repository, 'nothing was taken', () => ifSignedIn(() => issueStateOf(tmpdir(), facts.repository, issueNumber))) === 'closed') {
    throw new BountyRefused('bounty-not-open', `${id} is closed on GitHub; nothing was taken`);
  }
  const submitted = onGitHub(tmpdir(), id, facts.repository, 'nothing was taken', () => openSubmission(facts.repository, id));
  branchOrRefuse(tmpdir(), id, facts.repository, 'nothing was taken');
  const root = dirname(workspace);
  // What this run makes is removed again if the take fails halfway (BT117); nothing else is ever removed.
  const madeRoot = !existsSync(root);
  mkdirSync(root, { recursive: true });
  // The checkout folder is made here, alone: mkdir refuses an existing one (EEXIST) and removes nothing. Two takes at one
  // moment cannot both make it, and only a folder this run made is removed below.
  try { mkdirSync(workspace); }
  catch (error) {
    if (madeRoot) { try { rmdirSync(root); } catch { /* not empty: left as it is */ } }
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw existsRefusal(id);
    throw error;
  }
  try {
    // A public clone of the bounty branch only, in Git's foreign mode: no hook, filter or merge driver runs. Git clones into an empty folder.
    gitFromGitHub(root, ['clone', '--quiet', '--no-tags', '--single-branch', '--branch', facts.bountyBranch, remoteUrl(facts.repository), workspace]);
    const tip = git(workspace, ['rev-parse', 'HEAD']);
    const branch = `box-solve/${id}`;
    // With a submission open, the local branch starts at that pull request's head, so `submit` updates it; the solver's work
    // is then counted from where it left the bounty branch.
    if (submitted !== null) gitFromGitHub(workspace, ['fetch', '--quiet', '--no-tags', remoteUrl(submitted.headRepository), `refs/heads/${submitted.headBranch}`]);
    git(workspace, ['switch', '--quiet', '-c', branch, ...(submitted === null ? [] : ['FETCH_HEAD'])]);
    const base = submitted === null ? tip : mergeBase(workspace, tip, 'HEAD') ?? tip;
    mkdirSync(join(workspace, '.git', 'omakase-box'), { recursive: true });
    writeFileSync(join(workspace, '.git', 'omakase-box', 'take.json'), `${JSON.stringify({ id, repository: facts.repository, baseCommit: base, issue: facts.issueNumber, poster: facts.owner }, null, 2)}\n`);
    return { kind: 'taken', repository: facts.repository, branch, bountyBranch: facts.bountyBranch, baseCommit: base, workspace, reward: facts.reward, accepted, lines: [
      `Taken: ${id}`,
      ...acceptedFact(accepted),
      ...(submitted === null ? [] : [`Continues your pull request #${submitted.number}.`]),
      `Folder: ${workspace}`,
      'This is a stranger\'s code. Work only in this folder, with no credentials in reach.'
    ] };
  } catch (error) {
    if (existsSync(workspace)) rmSync(workspace, { recursive: true, force: true });
    if (madeRoot) { try { rmdirSync(root); } catch { /* not empty: left as it is */ } }
    throw error;
  }
}
