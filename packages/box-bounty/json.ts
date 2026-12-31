// The JSON documents for `status --json`, `look --json`
// (BT19). Each is one object printed on standard output and nothing else:
// `"schema"` is the first key — a changed field meaning needs `@2` — times
// are ISO 8601, amounts whole dollars, commits full hashes, and an absent
// fact is null, never a missing key. Text written by someone else — a pull
// request description — appears only inside `fromOthers`,
// marked as theirs; it is never the tool's own words. Every field a stranger
// wrote is named in the document's closing `foreignFields` list (BT43).
//
// Every document is built from the same typed facts the text views read —
// the record, the settings, the GitHub refresh — never by parsing the text.
// Building one starts no process the text read would not start: the GitHub
// refresh, the pull request listing and the once-only
// notices all run for `omakase-box status` in its text form too, and the
// repository's one `git config` read is shared through the command pins.
// What a text view prints as a line — an owner's notice, a merge
// recognised, an acting-on line — goes to the `notice` callback instead,
// so the document stays the only thing on standard output.

import type { EditResult } from './edit.js';
import { basename } from 'node:path';
import { boundAmount } from './format.js';
import type { GitHubPublication } from './gh.js';
import type { CloseResult } from './close.js';
import { refreshGitHubStatus } from './collect.js';
import type { LookResult } from './look.js';
import type { BountyTask } from './solving.js';
import type { PostResult } from './post.js';
import { readAccountBounties } from './rebuild.js';
import { isOpenStage,listRecords,loadRecord } from './record.js';
import { aboveMaximum,boardAddress,boardFact,closedPayLines,dealUnknown,paymentOf,payingOf,readBoardFacts,onTheWebsite,rewardOf } from './board.js';
import { notAccepted } from './accept.js';
import { bountyAge,nextStep } from './render.js';
import { CLOSE_FOREIGN_FIELDS,LOOK_FOREIGN_FIELDS,STATUS_FOREIGN_FIELDS,TAKE_FOREIGN_FIELDS,TASK_FOREIGN_FIELDS } from './untrusted.js';
import type { ForeignField } from './untrusted.js';
import type { BountyRecord } from './record.js';
import { actingOn, repositoryIdentity } from './repository.js';

type JsonObject = Record<string, unknown>;

// ---- shared field builders ----------------------------------------------

const pullRequestEntry = (pr: NonNullable<GitHubPublication['availablePullRequests']>[number]): JsonObject => ({
  n: pr.n,
  commit: pr.commit,
  author: pr.author ?? null
});

const githubEntry = (publication: GitHubPublication): JsonObject => ({
  repository: publication.repository,
  account: publication.account,
  branch: publication.branch,
  commit: publication.commit,
  // `state` is the issue's state, open or closed; `lifecycle` is how far the post got.
  state: publication.issueState ?? null,
  lifecycle: publication.state,
  issue: publication.issue === null ? null : { number: publication.issue.number, url: publication.issue.url },
  pending: publication.pending,
  pullRequests: publication.availablePullRequests?.map(pullRequestEntry) ?? null,
  unavailable: publication.unavailableAt === undefined || publication.unavailableAt === null ? null : {
    at: publication.unavailableAt,
    reason: publication.unavailableReason ?? null
  }
});

// One bounty entry — the full fact set either view knows, so `status --json` is `status --full`'s facts without the prose.
const bountyEntry = (repoRoot: string, record: BountyRecord): JsonObject => {
  // With no usable answer from the website, every fact of the deal is null.
  const unknown = dealUnknown(repoRoot, record);
  const payment = paymentOf(record);
  const way = payingOf(repoRoot, record)?.way ?? 'unknown';
  const board = boardFact(repoRoot, record);
  // The two age facts (BT35) belong to open bounties — a closed one's wait is over, so both stay null there; on an open
  // record a source time that does not parse also reads null, never a non-ISO echo.
  const age = isOpenStage(record.stage) ? bountyAge(record) : { openedAt: null, lastActivityAt: null };
  return {
    id: record.id,
    title: record.title,
    stage: record.stage,
    createdAt: record.createdAt,
    openedAt: age.openedAt,
    lastActivityAt: age.lastActivityAt,
    // The commit the bounty branch was posted at.
    baseCommit: record.github.commit,
    reward: unknown ? null : rewardOf(record),
    accepted: record.accepted === undefined ? null : { ...record.accepted },
    // The payment fact (BT36): null unless the website says this is owed; the tool keeps no payment record — `owed` is the amount,
    // `solver` whom to pay.
    payment: payment !== null && ['automatic', 'owner'].includes(way) ? { owed: payment.amount, solver: payment.solver } : null,
    // What the board says (PF5): null with the board off or outside what status speaks about.
    board: board as unknown as JsonObject | null,
    owed_now: payment === null ? null : {
      amount: payment.amount,
      currency: 'USD',
      solver: payment.solver,
      // PF64: who pays, as the payment line says it.
      way,
      record_payment: null,
      note: 'The tool records no payment. Payment shown here is Omakase Box’s word, not provider verification.'
    },
    github: githubEntry(record.github),
    notAccepted: unknown ? null : notAccepted(record).map(waiting => ({ ...waiting })),
    next: nextStep(record, aboveMaximum(repoRoot, record), unknown),
    corrupt: false
  };
};

// A file whose JSON no longer reads as a record: status names it rather than
// dropping it — the full key set stays, every fact null, `corrupt` says why.
const corruptEntry = (file: string): JsonObject => ({
  id: basename(file, '.json'),
  title: null,
  stage: null,
  createdAt: null,
  openedAt: null,
  lastActivityAt: null,
  baseCommit: null,
  reward: null,
  accepted: null,
  payment: null,
  board: null,
  owed_now: null,
  github: null,
  notAccepted: [],
  next: null,
  corrupt: true
});

// ---- status --------------------------------------------------------------

export interface StatusDocumentOptions {
  readonly id?: string;
}

// Reads exactly what `renderStatus` reads: the files, the account's listing, the
// GitHub refresh per open record.
export function statusDocument(repoRoot: string, options: StatusDocumentOptions, notice: (line: string) => void): JsonObject {
  const account = options.id === undefined ? readAccountBounties(repoRoot) : undefined;
  account?.lines.forEach(notice);
  const listed = options.id === undefined ? listRecords(repoRoot) : [{ record: loadRecord(repoRoot, options.id), file: `${options.id}.json` }];
  // The website first: its record of an acceptance is what the GitHub read goes by.
  const keepBoardFacts = readBoardFacts(repoRoot, options.id, onTheWebsite(listed));
  for (const entry of listed) if (entry.record !== null && entry.record.stage !== 'posting') refreshGitHubStatus(repoRoot, entry.record);
  keepBoardFacts();
  const records = listed.flatMap(entry => entry.record ?? []);
  const bounties: JsonObject[] = records.map(record => bountyEntry(repoRoot, record));
  for (const entry of listed) if (entry.record === null) bounties.push(corruptEntry(entry.file));

  let repository: string | null = null;
  try { repository = repositoryIdentity(repoRoot); } catch { /* an unreadable remote set is null, not a refusal — the decision above already read what it could */ }
  const closed = (account?.closed ?? []).filter(entry => !records.some(held => held.id === entry.id));
  const paying = closedPayLines(closed.slice(0, 5).map(entry => entry.id));
  const down = paying.down || records.some(record => dealUnknown(repoRoot, record));
  const asked = boardAddress() !== '' && (onTheWebsite(listed).length > 0 || closed.length > 0);
  return {
    schema: 'box-bounty/status@10',
    repository,
    acting: actingOn(repoRoot),
    // PF5: the board's address, and what it has not been told yet and why.
    // `answered`: false when the website gave no usable answer, null when it was not asked.
    board: { address: boardAddress() === '' ? null : boardAddress(), answered: asked ? !down : null },
    bounties,
    // Closed bounties named from the listing alone; `payment` is the website's line while money is owed.
    closed: closed.map(entry => ({ id: entry.id, title: entry.title, closedAt: entry.closedAt, issue: entry.issue, payment: paying.lines.get(entry.id) ?? null })),
    // BT43, additive: which fields hold a stranger's words, and whose.
    foreignFields: STATUS_FOREIGN_FIELDS
  };
}

// ---- look ----------------------------------------------------------------

/** What a `look@3` document is about: one solution, or a bounty's task. */
export type LookKind = 'solution' | 'task';

/** `look <id>`: the task as the website states it, whole. `look@4`: `taskTruncated` is gone; the solution document stays `look@3`. */
export function lookTaskDocument(bounty: BountyTask): JsonObject {
  const kind: LookKind = 'task';
  const { id, reward, paysOnMerge, repository, title, task, issue, page, owner, open, next } = bounty;
  return { schema: 'box-bounty/look@4', kind, id, reward, paysOnMerge, repository, title, task, issue, page, owner, open, next, foreignFields: TASK_FOREIGN_FIELDS };
}

// From the LookResult `lookBounty` returned — the same record, attempt and
// diff the text view prints; nothing is recomputed here.
export function lookDocument(result: LookResult): JsonObject {
  const attempt = result.solution;
  const changeOf = (path: string): string =>
    attempt.changed?.includes(path) ? 'changed'
      : attempt.added?.includes(path) ? 'added'
        : attempt.deleted?.includes(path) ? 'deleted'
          : 'changed';
  const kind: LookKind = 'solution';
  return {
    schema: 'box-bounty/look@3', kind,
    id: result.record.id,
    n: attempt.n,
    pullRequest: attempt.pr,
    author: attempt.author,
    commit: attempt.commit,
    files: result.files.map(path => ({ path, change: changeOf(path) })),
    report: [...attempt.report],
    large: result.large,
    diff: result.diff,
    // BT49, additive: null, or why `diff` is null even under --full.
    tooLarge: result.tooLarge === null ? null : { ...result.tooLarge },
    // The pull request's own description, credential-redacted: the solver's words, marked as theirs.
    fromOthers: { from: attempt.author, text: attempt.description },
    // BT43, additive: every field above that holds the solver's words,
    // each named with `source: "solver"`.
    foreignFields: LOOK_FOREIGN_FIELDS
  };
}

// ---- BT61: one document for every refusal and usage error -----------------

/** The text before and after the last "; next: " every refusal carries (BT40). The message and the step are plain strings:
    JSON.stringify does the escaping, so a path or a name a stranger chose stays exactly the characters it was. */
export function splitNext(message: string): { readonly message: string; readonly next: string | null } {
  const at = message.lastIndexOf('; next: ');
  return at < 0 ? { message, next: null } : { message: message.slice(0, at), next: message.slice(at + '; next: '.length) };
}

/** `box-bounty/refusal@2`: what a refusal or a usage error is under --json. `refused` is the name the text view prints
    (`<command> refused (<name>)`), or "usage" for a usage error (exit 2) and "failed" for an unexpected failure (exit 1);
    `usage` holds the usage lines of a usage error and is null otherwise. */
export function refusalDocument(command: string, refused: string, message: string, exitCode: number, usage: readonly string[] | null = null): JsonObject {
  const split = splitNext(message);
  return { schema: 'box-bounty/refusal@2', command, refused, message: split.message, next: split.next, exitCode, usage: usage === null ? null : [...usage] };
}

// ---- BT61: one document per command ---------------------------------------
//
// `box-bounty/<command>@1` for close, take, submit and help (setup's is in
// setup.ts). Each carries `schema` first, the bounty `id` where there is one, the facts the command's text states (built from
// the value the command's function returned, never by parsing the printed text), the tool's own `lines` (so a program has the
// text as data too) and `notices`: the lines the text view prints on the side (a merge recognised, an acting-on line),
// which under --json go here and never to standard output. Text a stranger wrote appears nowhere in
// these: a solution's pull request text is `look --json`'s `fromOthers`, and these documents hold only the tool's own words.

// post, take and close are @2; every other command's is @1.
const VERSIONS: Readonly<Record<string, number>> = { post: 2, take: 2, close: 2, accept: 2 };
const commandDocument = (command: string, facts: JsonObject, lines: readonly string[], notices: readonly string[], foreign: readonly ForeignField[] = []): JsonObject =>
  ({ schema: `box-bounty/${command}@${VERSIONS[command] ?? 1}`, ...facts, lines: [...lines], notices: [...notices], foreignFields: [...foreign] });

/** `post`: the bounty of this task, now public or already open. */
export function postDocument(result: PostResult, lines: readonly string[], notices: readonly string[]): JsonObject {
  const record = result.outcome === 'already-open' ? null : result.record;
  const id = result.outcome === 'already-open' ? result.found.id : result.record.id;
  const issue = result.outcome === 'already-open' ? result.found.issue : result.record.github.issue!;
  return commandDocument('post', {
    id, outcome: result.outcome, destination: issue.url,
    repository: result.outcome === 'already-open' ? result.repository : result.record.github.repository, branch: `box-bounty/${id}`,
    base: record?.github.base ?? null, commit: record?.github.commit ?? (result.outcome === 'already-open' ? result.found.commit : null),
    issue: { number: issue.number, url: issue.url },
    reward: result.outcome === 'already-open' ? result.found.reward : result.outcome === 'finished' ? rewardOf(result.record) : boundAmount(result.record) ?? null,
    notIncluded: result.outcome === 'already-open' ? null : result.notIncluded,
    next: `omakase-box status ${id}`,
    ...(result.outcome === 'already-open' || result.webhook === null ? {} : { webhook: result.webhook.has })
  }, lines, notices);
}

/** `close`: a bounty ended, with the accepted solution when there was one. */
export function closeDocument(result: CloseResult, lines: readonly string[], notices: readonly string[]): JsonObject {
  const { id, outcome, accepted, recorded, branchKept } = result;
  return commandDocument('close', { id, outcome, accepted: accepted === null ? null : { ...accepted }, recorded, branchKept }, lines, notices, CLOSE_FOREIGN_FIELDS);
}

/** `edit`: whether the issue's task changed, and where it is. */
export function editDocument(result: EditResult, lines: readonly string[], notices: readonly string[]): JsonObject {
  const { id, outcome, url } = result;
  return commandDocument('edit', { id, outcome, url }, lines, notices);
}

/** BT105: `accept`: the bounty, the solution it names, and the lines the command printed. */
export function acceptDocument(facts: JsonObject, lines: readonly string[], notices: readonly string[]): JsonObject {
  return commandDocument('accept', facts, lines, notices);
}

/** `take`: the folder is ready; nothing was written to GitHub (BT115). */
export function takeDocument(
  result: { readonly kind: string; readonly lines: readonly string[]; readonly repository: string; readonly branch: string; readonly bountyBranch: string; readonly baseCommit: string; readonly workspace: string; readonly reward: number },
  id: string, notices: readonly string[]
): JsonObject {
  const { kind, lines, repository, branch, bountyBranch, baseCommit, workspace, reward } = result;
  return commandDocument('take', { id, outcome: kind, repository, branch, bountyBranch, baseCommit, workspace, reward }, lines, notices, TAKE_FOREIGN_FIELDS);
}

/** `submit`: the pull request is ready for the poster's review (BT115: submitted, updated or already submitted). */
export function submitDocument(
  result: { readonly id: string; readonly outcome: string; readonly pullRequest: number; readonly url: string; readonly changedFiles: number; readonly target: string | null; readonly branch: string | null; readonly text: string },
  notices: readonly string[]
): JsonObject {
  return commandDocument('submit', {
    id: result.id, outcome: result.outcome, pullRequest: { number: result.pullRequest, url: result.url }, changedFiles: result.changedFiles, target: result.target, branch: result.branch
  }, result.text.split('\n'), notices, TAKE_FOREIGN_FIELDS);
}

/** The help text is the content. `facts` says which view and which action. */
export function textDocument(command: 'help', facts: JsonObject, lines: readonly string[], notices: readonly string[]): JsonObject {
  return commandDocument(command, facts, lines, notices);
}
