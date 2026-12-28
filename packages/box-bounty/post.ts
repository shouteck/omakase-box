// `omakase-box post`: the one way a bounty is made. The task is read, GitHub is asked whether it is already open there, and
// only then is anything written: the record of a post that is not finished, the ref that holds its commit, the branch and
// the issue. Posting the same task again finishes it or shows it, and never makes a second bounty.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { basename, isAbsolute, relative, resolve } from 'node:path';
import { boardAddress, tellBoard } from './board.js';
import { BountyRefused } from './errors.js';
import { canonicalFolder } from './folder.js';
import { formatFor, readFormat } from './format.js';
import { invalid, isObject, issueNumber, pages, publicationRef, publicRepository, signedAccount, type GitHubPublication } from './gh.js';
import { git, gitOutcome } from './git.js';
import { bountyIssueTitle, ISSUE_BODY_MAX, ISSUE_TITLE_MAX, renderBountyIssue, taskWords, wantedIn } from './issue.js';
import { locked } from './keep.js';
import { namedReward } from './money.js';
import { showPath } from './notice.js';
import { notIncluded, notIncludedLine, planGitHub, type GitHubPlan } from './publish-plan.js';
import { sendIssue } from './reconcile.js';
import { appendEvents, listRecords, loadRecord, transitionTo, type BountyRecord } from './record.js';
import { loadSettings } from './settings.js';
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
function readTask(root: string, path: string): { file: string; text: string } {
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

// GitHub's own ceilings, the tool's bar (BT49): its validation answers "body is too long (maximum is 65536 characters)" and
// refuses a title over 256; both count Unicode code points, so a character here is one code point. Checked before anything
// is pushed, so the size is named instead of a failed create.
const characters = (text: string): number => [...text].length;
function assertTitleFits(title: string): void {
  const count = characters(title);
  if (count > ISSUE_TITLE_MAX) invalid('title-too-long', `the issue title, with the tool's prefix, is ${count} characters and GitHub takes at most ${ISSUE_TITLE_MAX}; nothing was posted; next: shorten the first line of the task`);
}
function assertBodyFits(count: number, task: number): void {
  if (count > ISSUE_BODY_MAX) invalid('issue-too-large', `the issue body would be at least ${count} characters (the task text is ${task}) and GitHub takes at most ${ISSUE_BODY_MAX}; nothing was posted; next: split the task or shorten it`);
}

function readRequest(options: PostOptions): Request {
  const reward = namedReward(options.reward);
  loadSettings(); // a settings file that cannot be read is refused before anything is written, never ignored
  const { root } = options;
  const task = readTask(root, options.taskPath);
  const title = deriveTitle(task.text.split('\n').map(line => line.trim()).find(line => line !== '')!);
  assertTitleFits(bountyIssueTitle('bt-000000000000', title));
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
  if (held !== undefined && held.reward?.amount !== request.reward) {
    invalid('post-unfinished', `This task has an unfinished post for $${held.reward?.amount}; nothing was posted; next: omakase-box post --task <file> --reward ${held.reward?.amount}, or omakase-box close ${held.id}`);
  }
  return held;
}

export interface OpenBounty {
  readonly id: string;
  readonly issue: { readonly number: number; readonly url: string };
  /** Null when its format block cannot be read. */
  readonly reward: number | null;
  readonly commit: string | null;
}

/** This task, already open on GitHub as the signed-in account's bounty. A list that cannot be read refuses. */
function openBounty(request: Request): OpenBounty | undefined {
  const wanted = taskWords(request.task.text);
  const open = pages(request.root, `repos/${request.repository}/issues?state=open&labels=box-bounty&creator=${encodeURIComponent(request.account)}`).flatMap(entry => {
    if (!isObject(entry) || entry['pull_request'] !== undefined || entry['state'] !== 'open' || typeof entry['body'] !== 'string'
      || !isObject(entry['user']) || entry['user']['login'] !== request.account) return [];
    const id = [...entry['body'].matchAll(/<!-- box-bounty:(bt-[a-f\d]{12}) -->/g)].at(-1)?.[1];
    if (id === undefined || wantedIn(entry['body']) !== wanted) return [];
    const format = readFormat(entry['body']);
    return [{ id, issue: issueNumber(entry, request.repository), reward: format.kind === 'present' ? format.value.reward.amount : null, commit: format.kind === 'present' ? format.value.workCommit : null }];
  });
  return open.sort((a, b) => b.issue.number - a.issue.number)[0];
}

export const alreadyOpenLines = (found: OpenBounty): string[] => [
  `${found.id} — already open${found.reward === null ? '' : ` for $${found.reward}`} — ${found.issue.url}`,
  `next: omakase-box status ${found.id}`
];

// The record a new post starts from: its title and body are rendered from it (listing), and the publication is frozen.
function newPost(request: Request, id: string): { record: BountyRecord; files: GitHubPlan['publishedFiles'] } {
  const { root, repository } = request;
  const plan: GitHubPlan = planGitHub(root, repository, id);
  const createdAt = new Date().toISOString();
  const branch = `box-bounty/${id}`;
  const publication: GitHubPublication = {
    repository, account: request.account, kind: 'history', branch, title: '', body: '',
    commit: plan.head, base: plan.base, pushed: plan.pushed, state: 'preparing', issue: null, pending: null
  };
  const record: BountyRecord = {
    schemaVersion: 1, kind: 'box-bounty-record', id, title: request.title, createdAt, reward: { amount: request.reward }, stage: 'posting',
    content: { task: request.task, note: null, tool: toolVersion() }, events: [{ stage: 'posting', at: createdAt }], github: publication
  };
  // The listing a stranger reads: the task, how to answer, the stated reward and the licence fact.
  const issue = renderBountyIssue({ format: formatFor(record), title: record.title, task: request.task.text, board: boardAddress(), licence: plan.licence });
  assertTitleFits(issue.title);
  assertBodyFits(characters(issue.body), characters(request.task.text.trim()));
  record.github = { ...publication, title: issue.title, body: issue.body };
  return { record, files: plan.publishedFiles };
}

const newId = (): string => `bt-${randomBytes(6).toString('hex')}`;

/** Push, issue, board: from the record as saved, so a stopped post goes on with the same commit, id, words and reward. */
function publish(root: string, id: string): BountyRecord {
  return locked(root, id, () => {
    sendIssue(root, id);
    const posted = loadRecord(root, id);
    transitionTo(root, posted, 'posted', { destination: posted.github.issue!.url });
    tellBoard(posted, 'posted');
    return posted;
  });
}

export type PostResult =
  | { readonly outcome: 'posted' | 'finished'; readonly record: BountyRecord; readonly notIncluded: number }
  | { readonly outcome: 'already-open'; readonly repository: string; readonly found: OpenBounty };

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
  return inTurn(root, key, () => {
    const left = notIncluded(root, request.task.file);
    const held = unfinishedPost(request);
    if (held !== undefined) return { outcome: 'finished', record: publish(root, held.id), notIncluded: left };
    const found = openBounty(request);
    if (found !== undefined) return { outcome: 'already-open', repository: request.repository, found };
    const { record } = newPost(request, newId());
    git(root, ['update-ref', publicationRef(record.id), record.github.commit]);
    appendEvents(root, record);
    return { outcome: 'posted', record: publish(root, record.id), notIncluded: left };
  });
}

function renderPlanPreview(publication: GitHubPublication, files: GitHubPlan['publishedFiles'], left: number): string {
  const lines: string[] = [];
  const pushed = publication.pushed ?? [];
  lines.push(`GitHub preview: ${publication.repository}, public. Anyone can read the issue and branch.`);
  lines.push(`Branch: ${publication.branch} → ${publication.commit}`);
  lines.push(`Base: commit ${publication.base} — the newest commit on the current branch the repository already has`);
  lines.push('What becomes public that was not:');
  if (pushed.length === 0) lines.push('  nothing new is published');
  else {
    lines.push(`  commits published for the first time (${pushed.length}):`);
    for (const commit of pushed) {
      lines.push(`    ${commit.sha.slice(0, 12)} ${showPath(commit.subject)}`);
      for (const file of files.find(entry => entry.commit === commit.sha)?.files ?? []) lines.push(`      ${file.status} ${JSON.stringify(file.path)}`);
    }
  }
  if (left > 0) lines.push(notIncludedLine(left));
  lines.push(`Issue title: ${publication.title}`);
  lines.push('Issue body:');
  lines.push(publication.body);
  return lines.join('\n');
}

export interface PostPreview {
  readonly outcome: 'new' | 'unfinished' | 'already-open';
  /** Null for a new post: no id exists yet. */
  readonly id: string | null;
  readonly repository: string;
  /** What would become public; null when the bounty is already open. */
  readonly publication: GitHubPublication | null;
  readonly issue: OpenBounty['issue'] | null;
  readonly reward: number | null;
  readonly notIncluded: number;
  readonly lines: readonly string[];
}

const PREVIEW_ONLY = 'preview only — nothing was posted. Run again without --preview to publish it.';

/** What `post` would do, by reads alone. */
export function previewPost(options: PostOptions): PostPreview {
  const request = readRequest(options);
  const { root, repository, reward } = request;
  const left = notIncluded(root, request.task.file);
  const held = unfinishedPost(request);
  if (held !== undefined) {
    return {
      outcome: 'unfinished', id: held.id, repository, publication: held.github, issue: held.github.issue, reward, notIncluded: left,
      lines: [`${held.id} — not finished posting — post finishes it`, renderPlanPreview(held.github, [], left), PREVIEW_ONLY]
    };
  }
  const found = openBounty(request);
  if (found !== undefined) return { outcome: 'already-open', id: found.id, repository, publication: null, issue: found.issue, reward: found.reward, notIncluded: left, lines: alreadyOpenLines(found) };
  // The id is drawn only to measure and render; no id exists until a post writes one.
  const id = newId();
  const { record, files } = newPost(request, id);
  const unnamed = (text: string): string => text.replaceAll(id, '<id>');
  const publication = { ...record.github, branch: unnamed(record.github.branch), title: unnamed(record.github.title), body: unnamed(record.github.body) };
  return { outcome: 'new', id: null, repository, publication, issue: null, reward, notIncluded: left, lines: [renderPlanPreview(publication, files, left), PREVIEW_ONLY] };
}
