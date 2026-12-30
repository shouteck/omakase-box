// `omakase-box post`: the one way a bounty is made. The task is read, GitHub is asked whether it is already open there, and
// only then is anything written: the record of a post that is not finished, the ref that holds its commit, the branch and
// the issue. Posting the same task again finishes it or shows it, and never makes a second bounty.
import { acceptanceOf } from './accept.js';
import { readWaitingPullRequests } from './collect.js';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { basename, isAbsolute, relative, resolve } from 'node:path';
import { boardAddress, listedReward, refuseUnlessAllowed, rewardOf, tellPosted, websiteDown } from './board.js';
import { BountyRefused } from './errors.js';
import { canonicalFolder } from './folder.js';
import { formatFor, readFormat } from './format.js';
import { invalid, isObject, issueNumber, pages, publicationRef, publicRepository, recoverIssue, signedAccount, signedAccountId, type GitHubPublication } from './gh.js';
import { git, gitOutcome } from './git.js';
import { namedBounties } from './github-bounty.js';
import { ISSUE_BODY_MAX, renderBountyIssue } from './issue.js';
import { holdsTask } from './task-text.js';
import { locked } from './keep.js';
import { namedReward } from './money.js';
import { showPath } from './notice.js';
import { notIncluded, planGitHub, type GitHubPlan } from './publish-plan.js';
import { sendIssue } from './reconcile.js';
import { listRecords, loadRecord, saveRecord, type BountyRecord } from './record.js';
import { addWebhook, type Webhook } from './webhook.js';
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
    throw new BountyRefused('not-a-repository', `${repo} is not inside a Git checkout — ${verb} needs a repository to work in; next: run ${verb} inside a Git checkout`);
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

/** Two posts are of the same task when this reads the same. */
const sameTask = (text: string): string => text.replace(/\r\n/g, '\n').trim();

// The task file's name as the record keeps it: repository-relative inside the repository, its base name outside.
export function readTaskFile(root: string, path: string): { file: string; text: string } {
  const empty = (what: string): never => { throw new BountyRefused('missing-task', `${what}; a bounty needs real task content; next: give the task content on standard input or with --task <file>`); };
  if (path === '-') {
    const text = readFileSync(0, 'utf8');
    return text.trim() === '' ? empty('standard input is empty') : { file: 'standard input', text };
  }
  const absolute = resolve(path);
  if (!statSync(absolute, { throwIfNoEntry: false })?.isFile()) throw new BountyRefused('missing-task', `file ${showPath(path)} does not exist; next: pass a readable file`);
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
  if (count > ISSUE_BODY_MAX) invalid('issue-too-large', `the issue body would be at least ${count} characters (the task text is ${task}) and GitHub takes at most ${ISSUE_BODY_MAX}; nothing was posted; next: split the task or shorten it`);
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

/** The post of this task that stopped on this computer, the latest one. */
function unfinishedPost(request: Request): BountyRecord | undefined {
  const held = listRecords(request.root).flatMap(entry => entry.record ?? []).filter(record => record.stage === 'posting'
    && record.github.repository === request.repository && record.github.account === request.account
    && record.content !== undefined && sameTask(record.content.task.text) === sameTask(request.task.text)).at(-1);
  const amount = held === undefined ? request.reward : rewardOf(held) ?? 0;
  if (held !== undefined && amount !== request.reward) {
    invalid('post-unfinished', `This task has an unfinished post for $${amount}; nothing was posted; next: omakase-box post --task <file> --reward ${amount}, or omakase-box close ${held.id}`);
  }
  return held;
}

export interface OpenBounty {
  readonly id: string;
  readonly issue: { readonly number: number; readonly url: string };
  /** The website's where it lists the bounty, else the issue's; null when neither states one, or the website gave no usable answer. */
  readonly reward: number | null;
  readonly commit: string | null;
}

/** This task, already open on GitHub as the signed-in account's bounty. A list that cannot be read refuses. */
function openBounty(request: Request): OpenBounty | undefined {
  const own = pages(request.root, `repos/${request.repository}/issues?state=open&labels=box-bounty&creator=${encodeURIComponent(request.account)}`).filter(isObject)
    .filter(entry => entry['pull_request'] === undefined && entry['state'] === 'open' && isObject(entry['user']) && entry['user']['login'] === request.account);
  const open = namedBounties(own).flatMap(({ id, issue: entry }) => {
    const body = typeof entry['body'] === 'string' ? entry['body'] : '';
    if (!holdsTask(body, request.task.text)) return [];
    const format = readFormat(body);
    return [{ id, issue: issueNumber(entry, request.repository), reward: format.kind === 'present' ? format.value.reward.amount : null, commit: format.kind === 'present' ? format.value.workCommit : null }];
  });
  const found = open.sort((a, b) => b.issue.number - a.issue.number)[0];
  if (found === undefined) return undefined;
  return { ...found, reward: websiteDown(found.id) ? null : listedReward(found.id, request.repository, found.issue.number) ?? found.reward };
}

/** Whether the open bounty has an accepted solution. What cannot be read is no. */
function hasAccepted(request: Request, found: OpenBounty): boolean {
  const { root, repository, account } = request;
  const branch = `box-bounty/${found.id}`;
  try { return acceptanceOf(root, { id: found.id, repository, number: found.issue.number, poster: { login: account }, branch }) !== null; }
  catch { return false; }
}

/** The same task at another reward: posting again changes nothing, so it is refused, with the solutions that wait. A count
    that cannot be read is left out. */
function refuseOtherReward(request: Request, found: OpenBounty, standing: number): never {
  const { root, repository } = request;
  let waiting = 0;
  try { waiting = readWaitingPullRequests(root, { repository, branch: `box-bounty/${found.id}`, account: request.account }).length; } catch { /* left out */ }
  const also = waiting === 0 ? '' : ` with ${waiting} ${waiting === 1 ? 'solution' : 'solutions'} waiting`;
  throw new BountyRefused('already-open', `${found.id} is already open for $${standing}${also}; nothing was posted; next: to change the reward, run omakase-box close ${found.id}, then post again`);
}

export const alreadyOpenLines = (found: OpenBounty): string[] => [
  `${found.id} — already open${found.reward === null ? '' : ` for $${found.reward}`} — ${found.issue.url}`,
  `next: omakase-box status ${found.id}`
];

// The record a new post starts from: its title and body are rendered from it (listing), and the publication is frozen.
function newPost(request: Request, id: string): BountyRecord {
  const { root, repository } = request;
  const plan: GitHubPlan = planGitHub(root, repository, id);
  const createdAt = new Date().toISOString();
  const branch = `box-bounty/${id}`;
  const publication: GitHubPublication = {
    repository, account: request.account, branch, title: '', body: '',
    commit: plan.head, base: plan.base, pushed: plan.pushed, state: 'preparing', issue: null, pending: null
  };
  const record: BountyRecord = {
    schemaVersion: 1, kind: 'box-bounty-record', id, title: request.title, createdAt, reward: { amount: request.reward }, stage: 'posting',
    content: { task: request.task, tool: toolVersion() }, github: publication
  };
  // What a stranger reads on GitHub: the task, then how to answer.
  const issue = renderBountyIssue({ format: formatFor(record), title: record.title, task: request.task.text, board: boardAddress() });
  assertBodyFits(characters(issue.body), characters(request.task.text.trim()));
  record.github = { ...publication, title: issue.title, body: issue.body };
  return record;
}

const ask = (request: Request, again: string): void => refuseUnlessAllowed(() => signedAccountId(request.root), request.reward, again);

const newId = (): string => `bt-${randomBytes(6).toString('hex')}`;

/** Push, issue: from the record as saved, so a stopped post goes on with the same commit, id, words and reward. */
function publish(root: string, id: string): BountyRecord {
  return locked(root, id, () => {
    sendIssue(root, id);
    const posted = loadRecord(root, id);
    posted.stage = 'posted';
    posted.github.issueState = 'open';
    saveRecord(root, posted);
    return posted;
  });
}

export type PostResult =
  /** `website`: the line saying the website does not list it (yet); null when it does, or none is set. `webhook`: null when
      no website with an https address is set. */
  | { readonly outcome: 'posted' | 'finished'; readonly record: BountyRecord; readonly notIncluded: number; readonly website: string | null; readonly webhook: Webhook | null }
  | { readonly outcome: 'already-open'; readonly repository: string; readonly found: OpenBounty };

type Unannounced = DistributiveOmit<PostResult, 'website' | 'webhook'>;
type DistributiveOmit<T, K extends string> = T extends unknown ? Omit<T, K> : never;

// Two posts of one task on this computer run one after the other: the second waits for the first. The pause is uneven, so
// two that started together and saw each other do not do so again. After TURN_WAIT_MS the lock's own refusal stands.
const TURN_WAIT_MS = 120_000;
function inTurn<T>(root: string, key: string, work: () => T): T {
  const deadline = Date.now() + TURN_WAIT_MS;
  for (;;) {
    let started = false;
    try {
      return locked(root, key, () => { started = true; return work(); }, 'this task\'s post');
    } catch (error) {
      if (started || !(error instanceof BountyRefused) || error.reason !== 'bounty-busy' || Date.now() > deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 + Math.random() * 450);
    }
  }
}

export function postBounty(options: PostOptions): PostResult {
  const request = readRequest(options);
  const { root } = request;
  const key = `bt-${createHash('sha256').update(sameTask(request.task.text)).digest('hex').slice(0, 12)}`;
  const result = inTurn(root, key, (): Unannounced => {
    const left = notIncluded(root, request.task.file);
    const held = unfinishedPost(request);
    if (held !== undefined) {
      // With the issue there, the post is only finished; without it, the website is asked again.
      if (held.github.issue === null && recoverIssue(root, held.github) === null) ask(request, `run the same omakase-box post again, or omakase-box close ${held.id}`);
      return { outcome: 'finished', record: publish(root, held.id), notIncluded: left };
    }
    const found = openBounty(request);
    // With no usable answer from the website, what is accepted is not worked out here.
    if (found !== undefined && !websiteDown(found.id) && hasAccepted(request, found)) {
      throw new BountyRefused('already-open', `${found.id} has an accepted solution and is not closed yet; nothing was posted; next: omakase-box close ${found.id}, then post again`);
    }
    if (found !== undefined && found.reward !== null && found.reward !== request.reward) refuseOtherReward(request, found, found.reward);
    if (found !== undefined) return { outcome: 'already-open', repository: request.repository, found };
    const record = newPost(request, newId());
    // Nothing is written, here or on GitHub, before the website says yes.
    ask(request, 'run the same command again');
    git(root, ['update-ref', publicationRef(record.id), record.github.commit]);
    saveRecord(root, record);
    return { outcome: 'posted', record: publish(root, record.id), notIncluded: left };
  });
  if (result.outcome === 'already-open') return result;
  // Outside the task's turn: the website may take its time, and the post is complete without it.
  const { id, github } = result.record;
  const website = tellPosted(id, github.repository, github.issue!.number);
  // After the website was told, so that it holds the repository when GitHub's first message arrives.
  return { ...result, website, webhook: addWebhook(root, github.repository) };
}

