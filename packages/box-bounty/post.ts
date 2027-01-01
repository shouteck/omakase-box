// `omakase-box post`: the one way a bounty is made. The task is read and the website is asked whether it is already open;
// only then is anything made: the branch, the issue, and the website's listing. A post ends in one of two ways, posted and
// listed or not posted: a step that fails is undone. Nothing is kept here.
import { randomBytes, createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { basename, isAbsolute, relative, resolve } from 'node:path';
import { setIssueState } from './accept.js';
import { boardAddress, refuseUnlessAllowed, tellChanged, tellPosted, type SameTask } from './board.js';
import { BountyRefused } from './errors.js';
import { canonicalFolder } from './folder.js';
import { formatFor } from './format.js';
import { api, ensureLabel, invalid, isObject, issueNumber, publicRepository, pushOrRefuse, remoteBranchSha, remoteGit, signedAccount, signedAccountId, type GitHubPublication } from './gh.js';
import { gitOutcome } from './git.js';
import { ISSUE_BODY_MAX, renderBountyIssue } from './issue.js';
import { taskKeyText } from './task-text.js';
import { namedReward } from './money.js';
import { showPath } from './notice.js';
import { notIncluded, planGitHub, type GitHubPlan } from './publish-plan.js';
import { saveRecord, type BountyRecord } from './record.js';
import { packageVersion } from '../box-cli/src/version.js';

// BT72: the label stored on every new record (never published): the real package name and version, from the one place the
// build stamps it. Read when a record is written, never at load, so a command that writes none does not depend on the
// package file.
export const toolVersion = (): string => `omakase-box@${packageVersion()}`;

export function resolveRepoRoot(repoPath: string, command?: string): string {
  const repo = resolve(repoPath);
  // One rev-parse answers the checkout root and the shared store path. Every CLI command already pays the first;
  // remembering the second keeps BT96 from adding one Git start to each one-shot command.
  const top = gitOutcome(repo, ['rev-parse', '--show-toplevel']);
  const topmost = top.stdout.trimEnd().split('\n')[0] ?? '';
  if (top.status !== 0 || topmost === '') {
    const verb = command !== undefined ? `omakase-box ${command}` : 'omakase-box';
    throw new BountyRefused('not-a-repository', `${repo} is not inside a Git checkout — ${verb} needs a repository to work in`);
  }
  return canonicalFolder(topmost);
}

// What a bounty title is made of (BT14, F4): one short line. A leading markdown '#' is dropped, the text stops at the
// first sentence, and it is kept to TITLE_LIMIT characters — an issue titled by a whole paragraph read worse than one cut
// to a sentence.
export const TITLE_LIMIT = 80;
export function deriveTitle(raw: string): string {
  let title = raw.trim().replace(/^#+\s*/, '').trim();
  const sentence = /^(.+?[.!?])(?:\s|$)/.exec(title);
  if (sentence !== null) title = sentence[1]!;
  return title.length > TITLE_LIMIT ? `${title.slice(0, TITLE_LIMIT).trimEnd()}…` : title;
}

export interface PostOptions {
  /** The checkout's root. */
  readonly root: string;
  /** `--task`: a file, or '-' for standard input. */
  readonly taskPath: string;
  /** `--reward`, as typed. */
  readonly reward?: string;
}

/** The title of a task: what its first line that is not blank says. */
export const titleOfTask = (task: string): string => deriveTitle(task.split('\n').map(line => line.trim()).find(line => line !== '')!);

interface Request {
  readonly root: string;
  readonly reward: number;
  readonly task: { readonly file: string; readonly text: string };
  readonly title: string;
  readonly repository: string;
  readonly account: string;
}

// The task file's name as the record keeps it: repository-relative inside the repository, its base name outside.
export function readTaskFile(root: string, path: string): { file: string; text: string } {
  const empty = (what: string): never => { throw new BountyRefused('missing-task', `${what}; a bounty needs real task content`); };
  if (path === '-') {
    const text = readFileSync(0, 'utf8');
    return text.trim() === '' ? empty('standard input is empty') : { file: 'standard input', text };
  }
  const absolute = resolve(path);
  if (!statSync(absolute, { throwIfNoEntry: false })?.isFile()) throw new BountyRefused('missing-task', `file ${showPath(path)} does not exist`);
  const real = canonicalFolder(absolute); // BT64: the same spelling as the root, or a file inside reads as outside
  const offset = relative(root, real).split('\\').join('/');
  const inside = !(offset === '' || offset.startsWith('../') || offset === '..' || isAbsolute(offset));
  const text = readFileSync(absolute, 'utf8');
  return text.trim() === '' ? empty(`file ${showPath(path)} is empty`) : { file: inside ? offset : basename(real), text };
}

// GitHub's own ceiling, the tool's bar (BT49): its validation answers "body is too long (maximum is 65536 characters)",
// counting Unicode code points, so a character here is one code point. Checked before anything is pushed, so the size is
// named instead of a failed create.
const characters = (text: string): number => [...text].length;
function assertBodyFits(count: number, task: number): void {
  if (count > ISSUE_BODY_MAX) invalid('issue-too-large', `the issue body would be at least ${count} characters (the task text is ${task}) and GitHub takes at most ${ISSUE_BODY_MAX}; nothing was posted`);
}

function readRequest(options: PostOptions): Request {
  const reward = namedReward(options.reward);
  const { root } = options;
  const task = readTaskFile(root, options.taskPath);
  const title = titleOfTask(task.text);
  const length = characters(task.text.trim());
  assertBodyFits(length, length);
  const repository = publicRepository(root);
  return { root, reward, task, title, repository, account: signedAccount(root) };
}

export interface OpenBounty {
  readonly id: string;
  readonly issue: { readonly number: number; readonly url: string };
  readonly reward: number | null;
  readonly commit: string | null;
}

/** The same task at another reward: posting again changes nothing, so it is refused, with the solutions that wait. */
function refuseOtherReward(id: string, standing: number, waiting: number): never {
  const also = waiting === 0 ? '' : ` with ${waiting} ${waiting === 1 ? 'solution' : 'solutions'} waiting`;
  throw new BountyRefused('already-open', `${id} is already open for $${standing}${also}; nothing was posted; the reward of an open bounty cannot change`);
}

export const alreadyOpenLines = (found: OpenBounty): string[] => [
  `${found.id} — already open${found.reward === null ? '' : ` for $${found.reward}`} — ${found.issue.url}`
];

export type PostResult =
  | { readonly outcome: 'posted'; readonly record: BountyRecord; readonly notIncluded: number }
  /** `left`: a line for each thing this run made and could not take away again. */
  | { readonly outcome: 'already-open'; readonly repository: string; readonly found: OpenBounty; readonly left: readonly string[] };

/** The website's open bounty of this task, as the command shows it; another reward, or an accepted solution, refuses. */
function shown(request: Request, { id, issue, reward, commit, accepted, solutions }: SameTask): PostResult {
  if (accepted) throw new BountyRefused('already-open', `${id} has an accepted solution and is not closed yet; nothing was posted`);
  if (reward !== request.reward) refuseOtherReward(id, reward, solutions);
  const found = { id, issue: { number: issue, url: `https://github.com/${request.repository}/issues/${issue}` }, reward, commit };
  return { outcome: 'already-open', repository: request.repository, found, left: [] };
}

// The record a new issue is made from: its title and body are rendered here.
function newRecord(request: Request, id: string): BountyRecord {
  const { root, repository } = request;
  const plan: GitHubPlan = planGitHub(root, repository, id);
  const createdAt = new Date().toISOString();
  const branch = `box-bounty/${id}`;
  const publication: GitHubPublication = {
    repository, account: request.account, branch, title: '', body: '',
    commit: plan.head, base: plan.base, pushed: plan.pushed, state: 'preparing', issue: null, pending: null
  };
  const record: BountyRecord = {
    schemaVersion: 1, kind: 'box-bounty-record', id, title: request.title, createdAt, reward: { amount: request.reward }, stage: 'posted',
    content: { task: request.task, tool: toolVersion() }, github: publication
  };
  // What a stranger reads on GitHub: the task, then how to answer.
  const issue = renderBountyIssue({ format: formatFor(record), title: record.title, task: request.task.text, board: boardAddress() });
  assertBodyFits(characters(issue.body), characters(request.task.text.trim()));
  record.github = { ...publication, title: issue.title, body: issue.body };
  return record;
}

const realPause = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
let pause: (ms: number) => void = realPause;
/** Tests replace the pause between two tellings of the website; null restores the real wait. */
export function setPostPauseForTests(replacement: ((ms: number) => void) | null): void { pause = replacement ?? realPause; }

/** How long, and how often, the website is told of a new issue until it lists it. */
const LISTING_MS = 60_000;
const AGAIN_MS = 5000;

/** Tells the website until it lists the bounty (null), or answers the open bounty that has the same task. Throws when it
    refuses it, or has not listed it within a minute. */
function untilListed(record: BountyRecord): SameTask | null {
  const { repository, issue } = record.github;
  const begun = performance.now();
  let paused = 0;
  const left = (): number => LISTING_MS - Math.max(performance.now() - begun, paused);
  for (;;) {
    const answer = tellPosted(record.id, repository, issue!.number, Math.max(left(), 1000));
    if (answer === 'listed') return null;
    if (answer === 'above-maximum') throw new BountyRefused('above-maximum', 'Not posted: above your maximum per bounty (omakasebox.dev/me)');
    if (answer !== 'not-yet') return answer;
    if (left() <= AGAIN_MS) throw new BountyRefused('board-unread', 'Not posted: Omakase Box did not list it within a minute');
    pause(AGAIN_MS);
    paused += AGAIN_MS;
  }
}

/** GitHub's answers that say nothing was created. After any other failed create, an issue may be there. */
const NOT_CREATED: ReadonlySet<string> = new Set(['github-rejected', 'github-not-signed-in', 'github-permission-denied', 'github-repository-missing', 'github-rate-limited', 'github-cli-missing', 'github-cli-unsafe']);

/** The issue of a new record. `unknown.issue`: the create was sent and what came of it is not known. */
function createIssue(root: string, record: BountyRecord, unknown: { issue: boolean }): void {
  const publication = record.github;
  const { repository } = publication;
  ensureLabel(root, repository);
  let created: unknown;
  unknown.issue = true;
  try { created = api(root, `repos/${repository}/issues`, { title: publication.title, body: publication.body, labels: ['box-bounty'] }); }
  catch (error) {
    if (error instanceof BountyRefused && NOT_CREATED.has(error.reason)) unknown.issue = false;
    throw error;
  }
  publication.issue = issueNumber(created, repository);
  unknown.issue = false;
  publication.state = 'posted';
  publication.issueState = 'open';
  const labels = isObject(created) && Array.isArray(created['labels']) ? created['labels'] : [];
  if (!labels.some(entry => isObject(entry) && entry['name'] === 'box-bounty')) invalid('github-response-invalid', 'the box-bounty label did not land on the issue');
}

/** Takes away what this run made: its issue is closed, the website told of that, and its branch removed. Returns a line for each that is still there. */
function undo(root: string, record: BountyRecord): string[] {
  const { repository, branch, commit, issue } = record.github;
  const left: string[] = [];
  if (issue !== null) {
    try { setIssueState(root, repository, issue.number, 'closed'); }
    catch { left.push(`The issue is still open: ${issue.url}`); }
    // It may have been saved after all.
    tellChanged(record.id);
  }
  const stays = `The branch ${branch} is left on ${repository}`;
  let tip: string | null;
  try { tip = remoteBranchSha(root, repository, branch); }
  catch { return [...left, `The branch ${branch} may be left on ${repository}`]; }
  // Moved by someone else: theirs now.
  if (tip !== null && tip !== commit) left.push(stays);
  if (tip === commit) {
    try { remoteGit(root, repository, ['push', `--force-with-lease=refs/heads/${branch}:${commit}`, `:refs/heads/${branch}`]); }
    catch { left.push(stays); }
  }
  return left;
}

/** The branch, the issue and the listing of a new bounty. On a failed step, or when the website holds another open bounty
    of this task, what this run made is taken away again. */
function make(request: Request, left: number): PostResult {
  const { root } = request;
  const record = newRecord(request, `bt-${randomBytes(6).toString('hex')}`);
  const { repository, branch, commit } = record.github;
  const unknown = { issue: false };
  const ending = (remaining: readonly string[]): string[] => [...unknown.issue ? ['An issue may be open on GitHub; Omakase Box does not list it.'] : [], ...remaining];
  let open: SameTask | null = null;
  try {
    pushOrRefuse(root, repository, `${commit}:refs/heads/${branch}`);
    record.github.state = 'branch-pushed';
    createIssue(root, record, unknown);
    saveRecord(root, record);
    if (boardAddress() !== '') open = untilListed(record);
  } catch (error) {
    const end = ending(undo(root, record));
    if (!(error instanceof BountyRefused)) throw error;
    throw new BountyRefused(error.reason, end.length === 0 ? `${error.message}; nothing is open` : [error.message, ...end].join('\n'));
  }
  if (open === null) return { outcome: 'posted', record, notIncluded: left };
  // Another post of this task was saved first: as if the first question had found it.
  const remaining = undo(root, record);
  try {
    const result = shown(request, open);
    return result.outcome === 'already-open' ? { ...result, left: remaining } : result;
  } catch (error) {
    if (!(error instanceof BountyRefused) || remaining.length === 0) throw error;
    throw new BountyRefused(error.reason, [error.message, ...remaining].join('\n'));
  }
}

export function postBounty(options: PostOptions): PostResult {
  const request = readRequest(options);
  const left = notIncluded(request.root, request.task.file);
  if (boardAddress() !== '') {
    const open = refuseUnlessAllowed(() => signedAccountId(request.root), {
      reward: request.reward, repository: request.repository,
      task: createHash('sha256').update(taskKeyText(request.task.text)).digest('hex')
    });
    if (open !== null) return shown(request, open);
  }
  return make(request, left);
}
