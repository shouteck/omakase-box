// The JSON documents for `status --json`, `look --json` and `config --json`
// (BT19). Each is one object printed on standard output and nothing else:
// `"schema"` is the first key — a changed field meaning needs `@2` — times
// are ISO 8601, amounts whole dollars, commits full hashes, and an absent
// fact is null, never a missing key. Text written by someone else — a pull
// request description, an issue comment — appears only inside `fromOthers`,
// marked as theirs; it is never the tool's own words. Every field a stranger
// wrote is named in the document's closing `foreignFields` list (BT43).
//
// Every document is built from the same typed facts the text views read —
// the record, the settings, the GitHub refresh — never by parsing the text.
// Building one starts no process the text read would not start: the GitHub
// refresh, the comments read, the merged-solution scan and the once-only
// notices all run for `omakase-box status` in its text form too, and the
// repository's one `git config` read is shared through the command pins.
// What a text view prints as a line — an owner's notice, a merge
// recognised, an acting-on line — goes to the `notice` callback instead,
// so the document stays the only thing on standard output.

import { boundAmount } from './format.js';
import type { GitHubPublication } from './gh.js';
import { issueComments,refreshGitHubFormat,refreshGitHubStatus } from './collect.js';
import { dryMergeOnto } from './git.js';
import { discoverInstructions,instructionNotices } from './instructions.js';
import type { LookResult } from './look.js';
import type { previewTake } from './take.js';
import { publishLists } from './never-ship.js';
import { adoptOpenShared } from './adopt.js';
import { BountyRefused } from './errors.js';
import { applicableAttempts,attemptsOf,baseCommitOf,isOpenStage,listRecords,loadRecord,appendEvents,trackedRecordFiles } from './record.js';
import { promisedTotal } from './money.js';
import { boardAddress,boardFact,boardTold,payingOf } from './board.js';
import { endedElsewhere,paymentOf,unsureOf } from './pay.js';
import { appliedRevert,bountyAge,endedNextStep,nextStep,notNext,staleReminderLines,validAt } from './render.js';
import { sharedEnded,sharedOpen,sharedRead } from './store.js';
import { APPLY_FOREIGN_FIELDS,CLOSE_FOREIGN_FIELDS,CREATE_FOREIGN_FIELDS,LOOK_FOREIGN_FIELDS,POST_PREVIEW_FOREIGN_FIELDS,STATUS_FOREIGN_FIELDS,TAKE_FOREIGN_FIELDS } from './untrusted.js';
import type { ForeignField } from './untrusted.js';
import { refreshSharedMemory } from './chain.js';
import type { Attempt,BountyRecord,ScanFinding,StageEvent,WaitingFor } from './record.js';
import { actingOn,askMergeNoticeLine,loadSettings,loadState,localFirstMergeLine,readDecision,readInstructions,repoReward,repositoryIdentity,rewardNoticeLine,saidOnce,settingsFile } from './settings.js';

type JsonObject = Record<string, unknown>;

// ---- shared field builders ----------------------------------------------

// A scan hit names file, line and rule — never the flagged text itself.
const scanHit = (hit: { readonly path: string; readonly line: number; readonly rule: string; readonly commit?: string }): JsonObject => ({
  path: hit.path,
  line: hit.line,
  rule: hit.rule,
  commit: hit.commit ?? null
});

const waitingEntry = (waiting: WaitingFor): JsonObject => ({
  for: waiting.for,
  reason: waiting.reason,
  since: waiting.at,
  to: waiting.to ?? null,
  hits: waiting.hits?.map(scanHit) ?? null
});

const scanFindingEntry = (finding: ScanFinding): JsonObject => ({
  at: finding.at,
  where: finding.where,
  hits: finding.hits.map(scanHit),
  settled: finding.settled
});

// Every event field rides one object shape, so a reader can walk the
// history without knowing which transitions carry which facts.
const eventEntry = (event: StageEvent): JsonObject => ({
  stage: event.stage,
  at: event.at,
  command: event.command ?? null,
  attempt: event.attempt ?? null,
  destination: event.destination ?? null,
  reason: event.reason ?? null,
  merge: event.merge ?? null,
  landing: event.landing ?? null,
  unasked: event.unasked === true,
  partial: event.partial ?? null,
  // `paid` facts only — null on every transition event.
  amount: event.amount ?? null,
  by: event.by ?? null,
  withdrawn: event.withdrawn === true
});

const solutionEntry = (record: BountyRecord, attempt: Attempt): JsonObject => ({
  n: attempt.n,
  pullRequest: attempt.pullRequest ?? null,
  collected: attempt.at,
  seen: attempt.seenAt !== undefined,
  author: attempt.author ?? null,
  commit: attempt.commit,
  outcome: attempt.outcome,
  changed: attempt.changed ?? null,
  added: attempt.added ?? null,
  deleted: attempt.deleted ?? null,
  conflicts: attempt.conflicts ?? null,
  // Replayed inside status the recorded `next:` line is dropped — the
  // bounty's own `next` field is stated once from what is true now, the
  // same filter the text view applies (the pass's BT19 finding).
  report: attempt.report.filter(notNext),
  payTo: attempt.payTo?.state ?? null,
  merged: record.events.some(event => event.stage === 'applied' && event.attempt === attempt.n)
});

const pullRequestEntry = (pr: NonNullable<GitHubPublication['availablePullRequests']>[number], publication: GitHubPublication, attempts: readonly Attempt[]): JsonObject => ({
  n: pr.n,
  commit: pr.commit,
  author: pr.author ?? null,
  seenAt: publication.seenPullRequests?.find(seen => seen.n === pr.n && seen.commit === pr.commit)?.at ?? null,
  payTo: pr.payTo?.state ?? null,
  collectedAs: attempts.find(attempt => attempt.pullRequest === pr.n && attempt.commit === pr.commit)?.n ?? null,
  // BT56: only when set, so a document for an old record is unchanged.
  ...(pr.onBranch === true ? { onBranch: true } : {}),
  // BT67: likewise only when recorded.
  ...(pr.firstSight !== undefined ? { firstSight: { local: pr.firstSight.local, remote: pr.firstSight.remote } } : {})
});

const githubEntry = (publication: GitHubPublication, attempts: readonly Attempt[]): JsonObject => ({
  repository: publication.repository,
  account: publication.account,
  branch: publication.branch,
  commit: publication.commit,
  kind: publication.kind ?? null,
  // `state` is the issue's recorded state, open or closed, as the shape
  // names it; `lifecycle` is the publication's own stage.
  state: publication.issue === null ? null : publication.outside?.issueState ?? null,
  lifecycle: publication.state,
  issue: publication.issue === null ? null : { number: publication.issue.number, url: publication.issue.url },
  // The issue-format comparison cache — what `status --full` prints as the
  // "GitHub format block" lines; the document carries the recorded facts.
  formatRead: publication.formatRead ?? null,
  formatReadAt: publication.formatReadAt ?? null,
  formatUnavailableAt: publication.formatUnavailableAt ?? null,
  formatRepair: publication.formatRepair ?? null,
  pending: publication.pending,
  pullRequests: publication.availablePullRequests?.map(pr => pullRequestEntry(pr, publication, attempts)) ?? null,
  comments: publication.questions === undefined ? null : {
    count: publication.questions.count,
    latestAt: publication.questions.latestAt,
    unnamed: publication.questions.unnamed ?? 0,
    fromPoster: publication.questions.fromPoster ?? 0
  },
  unavailable: publication.unavailableAt === undefined || publication.unavailableAt === null ? null : {
    at: publication.unavailableAt,
    reason: publication.unavailableReason ?? null
  },
  closedNote: publication.closedNote ?? null,
  pay: publication.pay === undefined ? null : {
    pr: publication.pay.pr,
    solver: publication.pay.solver,
    link: publication.pay.link,
    testMode: publication.pay.testMode,
    editedBy: publication.pay.editedBy,
    readFailed: publication.pay.readFailed === true,
    unattributed: publication.pay.unattributed ?? null
  }
});

// The saved job context `renderResume` prints: the branch, the commit the
// work stood on, the files still in flight and any note the agent saved.
// A record from before contexts existed carries `not-recorded` — null here.
const resumeEntry = (record: BountyRecord): JsonObject | null =>
  record.resume?.kind === 'recorded'
    ? { branch: record.resume.branch, commit: record.resume.commit, changed: [...record.resume.changed], note: record.resume.note, noteStayedOnPostingMachine: record.adopted !== undefined }
    : null;

// The fresh "current code now" read the text status runs under --full (or
// for a record with no publication): whether the leading applicable attempt
// would merge onto the current branch right now. `solutions[].conflicts` is
// the collection-time fact; this is the live one. Open records only — the
// text view never merges for an ended bounty.
const mergeNowEntry = (repoRoot: string, record: BountyRecord, attempts: readonly Attempt[]): JsonObject | null => {
  if (!isOpenStage(record.stage)) return null;
  const applicable = applicableAttempts(attempts);
  if (applicable.length === 0) return null;
  const fresh = dryMergeOnto(repoRoot, applicable[0]!.commit);
  return {
    attempt: applicable[0]!.n,
    result: fresh.kind,
    conflicts: fresh.kind === 'conflict' ? [...fresh.paths] : null,
    detail: fresh.kind === 'untestable' ? fresh.detail : null
  };
};

// One bounty entry — the full fact set either view knows, so `status --json`
// is `status --full`'s facts without the prose. `next` is decided by the
// caller: open bounties take `nextStep`, the asked-for or last-ended record
// takes the saved-job line when nothing is open — the text view's own rule.
const bountyEntry = (repoRoot: string, record: BountyRecord, next: string | null): JsonObject => {
  const attempts = attemptsOf(record);
  const payment = paymentOf(record);
  const board = boardFact(repoRoot, record);
  // The two age facts (BT35) belong to open bounties — an ended record's
  // wait is over, so both stay null there; on an open record a source time
  // that does not parse also reads null, never a non-ISO echo.
  const age = isOpenStage(record.stage) ? bountyAge(record) : { openedAt: null, lastActivityAt: null };
  return {
    id: record.id,
    title: record.title,
    why: record.why ?? null,
    stage: record.stage,
    createdAt: record.createdAt,
    openedAt: age.openedAt,
    lastActivityAt: age.lastActivityAt,
    // Old records carry the snapshot's base commit; records made now keep no
    // snapshot, so the resume context's recorded commit stands in — it is the
    // same HEAD `create` captured. baseCommitOf is the one read: the
    // '(no commits yet)' display sentinel is not a commit.
    baseCommit: baseCommitOf(record),
    reward: boundAmount(record) ?? null,
    // The payment fact (BT36): null when nothing is owed — `owed` is what
    // stands unpaid (0 once the owner's paid record lands), `solver` whom
    // the record names to pay, `paidAt` the recorded time or null.
    // Null too when this copy cannot say it is owed (BT102).
    payment: payment === null || unsureOf(record) !== null ? null : {
      owed: payment.paidAt === null ? payment.amount : 0,
      solver: payment.solver,
      paidAt: payment.paidAt === null ? null : validAt(payment.paidAt)
    },
    // What the board says (PF5): null with the board off or outside what
    // status speaks about.
    board: board as unknown as JsonObject | null,
    owed_now: payment === null || payment.paidAt !== null ? null : {
      amount: payment.amount,
      currency: 'USD',
      solver: payment.solver,
      // PF64: who pays, as the payment line says it.
      way: payingOf(repoRoot, record)?.way ?? (unsureOf(record) === null ? 'owner' : 'unknown'),
      payment_link: record.github?.pay?.link ?? null,
      record_payment: endedElsewhere(record) ? null : `omakase-box config set paid ${record.id}`,
      note: 'The owner records payment after paying directly. This is the owner’s word, not provider verification.'
    },
    job: record.partOf ?? record.job?.file ?? null,
    resume: resumeEntry(record),
    waiting: record.waiting === undefined ? null : waitingEntry(record.waiting),
    github: record.github === undefined ? null : githubEntry(record.github, attempts),
    landingChecks: record.landingChecks?.map(check => ({ ...check })) ?? [],
    allowedBy: record.allowedBy === undefined ? null : {
      decision: record.allowedBy.decision,
      level: record.allowedBy.level,
      decisionAt: record.allowedBy.decisionAt,
      usedAt: record.allowedBy.usedAt
    },
    scanFindings: (record.scanFindings ?? []).map(scanFindingEntry),
    solutions: attempts.map(attempt => solutionEntry(record, attempt)),
    mergeNow: mergeNowEntry(repoRoot, record, attempts),
    events: record.events.map(eventEntry),
    next,
    corrupt: false
  };
};

// A file whose JSON no longer reads as a record: status names it rather than
// dropping it — the full key set stays, every fact null, `corrupt` says why.
const corruptEntry = (file: string): JsonObject => ({
  id: file.replace(/\.json$/, ''),
  title: null,
  why: null,
  stage: null,
  createdAt: null,
  openedAt: null,
  lastActivityAt: null,
  baseCommit: null,
  reward: null,
  payment: null,
  board: null,
  job: null,
  resume: null,
  waiting: null,
  github: null,
  landingChecks: [],
  allowedBy: null,
  scanFindings: [],
  solutions: [],
  mergeNow: null,
  events: [],
  next: null,
  corrupt: true
});

// ---- status --------------------------------------------------------------

export interface StatusDocumentOptions {
  readonly id?: string;
  readonly comments?: boolean;
}

// Reads exactly what `renderStatus` reads: the owner decision first (its
// refusal must land before any refresh, as in the text path), the records —
// which runs the merged-solution scan — the GitHub refresh per open record,
// then the seen-marking writes the text view performs while rendering.
export function statusDocument(repoRoot: string, options: StatusDocumentOptions, notice: (line: string) => void): JsonObject {
  // BT32: `status --json` is one of the five commands that refresh shared memory.
  refreshSharedMemory(repoRoot);
  adoptOpenShared(repoRoot, options.id).forEach(notice);
  const ownerRead = readDecision(repoRoot);
  const { amount, limit } = repoReward(repoRoot);
  // BT32: a shared-only id is answered from the imported chain row exactly
  // as the text view does — the record the fold built, marked shared.
  let single: BountyRecord | undefined;
  if (options.id !== undefined) {
    try { single = loadRecord(repoRoot, options.id); }
    catch (error) {
      if (!(error instanceof BountyRefused)) throw error;
      single = sharedRead(repoRoot, options.id) ?? undefined;
      if (single === undefined) throw error;
    }
  }
  // Shared rows join the read the same way the text view merges them: local
  // records govern an id they know; chain-only bounties show read-only.
  const sharedEntries = single === undefined
    ? [...sharedOpen(repoRoot), ...sharedEnded(repoRoot)].map(record => ({ record, file: `${record.id}.json` }))
    : [];
  const listed = [...(single !== undefined ? [{ record: single, file: `${single.id}.json` }] : listRecords(repoRoot)), ...sharedEntries];
  for (const entry of listed) {
    // A shared record's facts are the chain's — never GitHub-refreshed and
    // never persisted back: the shared table is the only writable copy.
    if (entry.record !== null && entry.record.shared === true) continue;
    if (entry.record !== null && isOpenStage(entry.record.stage)) refreshGitHubStatus(repoRoot, entry.record);
    // The document always carries the --full fact set, so an ended record's
    // issue-format comparison is refreshed here exactly as --full does.
    else if (entry.record !== null) refreshGitHubFormat(repoRoot, entry.record);
  }
  const open = listed.filter(entry => entry.record !== null && isOpenStage(entry.record.stage));
  const ended = listed.filter(entry => entry.record !== null && !isOpenStage(entry.record.stage));
  const corrupt = listed.filter(entry => entry.record === null);
  // The job to go back to stays on show after a bounty ends — for the
  // bounty asked for by id, or else the one that ended last, and only when
  // nothing is open: the text view's own rule, same words.
  const lastEnded = [...ended].sort((a, b) => (a.record!.events.at(-1)?.at ?? '').localeCompare(b.record!.events.at(-1)?.at ?? '')).at(-1)?.record ?? null;

  const bounties: JsonObject[] = [];
  for (const entry of open) {
    const record = entry.record!;
    // The document is captured before the seen-marking writes, so `seen`
    // reads what the text view printed this run.
    const data = bountyEntry(repoRoot, record, nextStep(record));
    if (options.comments === true) {
      // --comments reads what other accounts wrote, bound to this bounty's
      // own issue first — the same read the text view makes, kept under
      // `fromOthers` so their words are never the tool's.
      data['fromOthers'] = record.github !== undefined && record.github.issue !== null
        ? issueComments(repoRoot, record).map(comment => ({ from: comment.author, fromPoster: comment.fromPoster, at: comment.at, text: comment.body }))
        : [];
    } else {
      data['fromOthers'] = null;
    }
    bounties.push(data);
    if (record.shared === true) continue; // a shared row carries no seen state — the chain is the fact
    if (record.github?.outside !== undefined) {
      record.github.seenPullRequests = [...record.github.seenPullRequests ?? [], ...record.github.availablePullRequests?.filter(pr => !record.github?.seenPullRequests?.some(seen => seen.n === pr.n && seen.commit === pr.commit)) ?? []];
      appendEvents(repoRoot, record, 'seen-marked');
    }
    const attempts = attemptsOf(record);
    if (attempts.length > 0) {
      record.attempts = attempts.map(attempt => attempt.seenAt === undefined ? { ...attempt, seenAt: new Date().toISOString() } : attempt);
      appendEvents(repoRoot, record, 'seen-marked');
    }
  }
  for (const entry of ended) {
    const record = entry.record!;
    const detailed = options.id !== undefined || record === lastEnded;
    bounties.push(bountyEntry(repoRoot, record, detailed && open.length === 0 ? endedNextStep(record) : null));
  }
  for (const entry of corrupt) bounties.push(corruptEntry(entry.file));

  // The notices the text view interleaves, emitted here to stderr: the
  // reward read's said-once line, each recognised-merge fact and the
  // instruction-file notices — same wording, same once-only semantics.
  if (amount > 0 && saidOnce(repoRoot, 'reward-is-a-promise')) {
    notice("a promise in the owner's name, which they pay; the owner sets it in omakase-box config");
  }
  for (const [address, firstMerge] of Object.entries(loadState().firstMerges)) {
    if (listed.some(entry => entry.record?.events.some(event => event.stage === 'applied' && event.merge === firstMerge.commit))) {
      notice(`first outside solution merged in ${address}: commit ${firstMerge.commit} at ${firstMerge.at}`);
    }
  }
  const localMerge = localFirstMergeLine(repoRoot);
  if (localMerge !== null) notice(localMerge);
  const rewardNotice = rewardNoticeLine();
  if (rewardNotice !== null) notice(rewardNotice);
  const askNotice = askMergeNoticeLine();
  if (askNotice !== null) notice(askNotice);
  for (const line of instructionNotices(repoRoot)) notice(line);
  // The once-said long-wait lines ride stderr exactly as the text view
  // prints them — said once per bounty whichever form sees it first (BT35).
  for (const line of staleReminderLines(repoRoot, open.map(entry => entry.record!))) notice(line);

  let repository: string | null = null;
  try { repository = repositoryIdentity(repoRoot); } catch { /* an unreadable remote set is null, not a refusal — the decision above already read what it could */ }
  const trackedFiles = trackedRecordFiles(repoRoot).length;
  return {
    schema: 'box-bounty/status@1',
    repository,
    acting: actingOn(repoRoot),
    owner: {
      decision: ownerRead.decision,
      denied: ownerRead.denied === true,
      decisionAt: ownerRead.at,
      decisionLevel: ownerRead.level,
      reward: amount,
      rewardLimit: limit,
      // The "open bounties here promise $N" half of the reward line —
      // this checkout's open-bounty total, the same count the text prints.
      promised: promisedTotal(open.map(entry => entry.record!))
    },
    // The `records:` line as a fact (BT28): whether `.box/bounties/` is
    // tracked in Git, and how many files — the warning's trigger.
    records: { tracked: trackedFiles > 0, trackedFiles },
    // PF5: the board's address, and what it has not been told yet and why.
    board: { address: boardAddress() === '' ? null : boardAddress(), notTold: boardTold(repoRoot).pending, reason: boardTold(repoRoot).reason },
    bounties,
    // BT43, additive: which fields hold a stranger's words, and whose.
    foreignFields: STATUS_FOREIGN_FIELDS
  };
}

// ---- look ----------------------------------------------------------------

// From the LookResult `lookBounty` returned — the same record, attempt and
// diff the text view prints; nothing is recomputed here.
export function lookDocument(result: LookResult): JsonObject {
  const attempt = result.attempt;
  const changeOf = (path: string): string =>
    attempt.changed?.includes(path) ? 'changed'
      : attempt.added?.includes(path) ? 'added'
        : attempt.deleted?.includes(path) ? 'deleted'
          : 'changed';
  return {
    schema: 'box-bounty/look@1',
    id: result.record.id,
    n: attempt.n,
    pullRequest: attempt.pullRequest ?? null,
    collected: result.collected,
    author: attempt.author ?? null,
    commit: attempt.commit,
    files: result.files.map(path => ({ path, change: changeOf(path) })),
    report: [...attempt.report],
    payTo: attempt.payTo?.state ?? null,
    large: result.large,
    diff: result.diff,
    // BT49, additive: null, or why `diff` is null even under --full.
    tooLarge: result.tooLarge === null ? null : { ...result.tooLarge },
    // The pull request's own description, recorded credential-redacted at
    // collection: the solver's words, marked as theirs. Null on attempts
    // recorded before the description was kept.
    fromOthers: attempt.description === undefined ? null : { from: attempt.author ?? null, text: attempt.description },
    // BT43, additive: every field above that holds the solver's words,
    // each named with `source: "solver"`.
    foreignFields: LOOK_FOREIGN_FIELDS
  };
}

// ---- config ---------------------------------------------------------------

// The settings the text config prints, as facts: the file, the all-projects
// row, every repository entry with its history, this repository's read,
// the instruction settings and discovered files, the two publish lists,
// the promised total and what waits on the owner.
export function configDocument(repoRoot: string | null, notice: (line: string) => void): JsonObject {
  const settings = loadSettings();
  const repositories: JsonObject = {};
  for (const [key, entry] of Object.entries(settings.repositories)) {
    repositories[key] = {
      decision: entry.bounty === null ? 'denied' : entry.bounty,
      addedAt: entry.changes[0]?.at ?? entry.at,
      changedAt: entry.at,
      reward: entry.reward?.amount ?? 0,
      rewardLimit: entry.rewardLimit?.amount ?? null,
      history: entry.changes.map(change => ({ decision: change.bounty === null ? 'denied' : change.bounty, at: change.at }))
    };
  }

  let thisRepository: string | null = null;
  let decision: string | null = null;
  let denied = false;
  let decisionAt: string | null = null;
  let decisionLevel: string | null = null;
  let reward = 0;
  let rewardLimit: number | null = null;
  if (repoRoot !== null) {
    // A remote set the identity read cannot settle is a fact for the owner,
    // not a refusal — the text view prints it as the repository's line;
    // here it rides stderr and the field stays null.
    try { thisRepository = repositoryIdentity(repoRoot); }
    catch (error) { notice(`this repository could not be identified: ${error instanceof BountyRefused ? `${error.reason}: ${error.message}` : String(error)}`); }
    if (thisRepository !== null) {
      try {
        const read = readDecision(repoRoot);
        decision = read.decision;
        denied = read.denied === true;
        decisionAt = read.at;
        decisionLevel = read.level;
        const money = repoReward(repoRoot);
        reward = money.amount;
        rewardLimit = money.limit;
      } catch (error) { notice(`this repository's permission could not be read: ${error instanceof BountyRefused ? `${error.reason}: ${error.message}` : String(error)}`); }
    }
  }

  let instructions: JsonObject | null = null;
  let lists: JsonObject | null = null;
  let promised: number | null = null;
  let trackedFiles: number | null = null;
  const waiting: JsonObject[] = [];
  if (repoRoot !== null) {
    const choice = readInstructions(repoRoot);
    instructions = {
      enabled: choice.enabled,
      file: choice.file ?? null,
      found: discoverInstructions(repoRoot).map(file => ({ path: file.path, refused: file.refusal ?? null }))
    };
    const publish = publishLists(repoRoot);
    lists = { safeToPublish: [...publish.safe], neverPublish: [...publish.never] };
    trackedFiles = trackedRecordFiles(repoRoot).length;
    const listed = listRecords(repoRoot);
    promised = promisedTotal(listed.filter(entry => entry.record !== null && isOpenStage(entry.record.stage)).map(entry => entry.record!));
    for (const entry of listed) {
      if (entry.record?.stage === 'waiting' && entry.record.waiting !== undefined) {
        waiting.push({ id: entry.record.id, ...waitingEntry(entry.record.waiting) });
      }
    }
  }

  const rewardNotice = rewardNoticeLine();
  if (rewardNotice !== null) notice(rewardNotice);
  const askNotice = askMergeNoticeLine();
  if (askNotice !== null) notice(askNotice);
  const toolState = loadState();
  for (const migration of toolState.migrations) {
    notice(`migration ${migration.at}: ${JSON.stringify(migration.path)} ${migration.detail}; re-add: omakase-box allow ${migration.repository ?? '<owner/name>'}`);
  }
  for (const [key, firstMerge] of Object.entries(toolState.firstMerges)) {
    notice(`first outside solution merged in ${key}: commit ${firstMerge.commit} at ${firstMerge.at}; see: omakase-box status --full`);
  }
  if (repoRoot !== null) {
    const localMerge = localFirstMergeLine(repoRoot);
    if (localMerge !== null) notice(localMerge);
    for (const line of instructionNotices(repoRoot, false)) notice(line);
  }

  return {
    schema: 'box-bounty/config@1',
    settingsFile: settingsFile(),
    allProjects: settings.default?.bounty ?? null,
    allProjectsChangedAt: settings.default?.at ?? null,
    repositories,
    thisRepository,
    decision,
    denied,
    decisionAt,
    decisionLevel,
    reward,
    rewardLimit,
    promised,
    instructions,
    publishLists: lists,
    waiting,
    // The `records:` line as a fact (BT28) — null outside a checkout.
    records: trackedFiles === null ? null : { tracked: trackedFiles > 0, trackedFiles },
    // PF5: the board's address; null when every call to it is off.
    board: boardAddress() === '' ? null : boardAddress(),
    // PF24: the owner's word on solving; null when nothing is written (off).
    solving: (() => { const solving = loadSettings().solving; return solving === undefined ? null : { mode: solving.mode, floor: solving.floor, paysOnMergeOnly: solving.paysOnMergeOnly, skip: [...solving.skip], at: solving.at }; })()
  };
}


// ---- BT61: one document for every refusal and usage error -----------------

/** The text before and after the last "; next: " every refusal carries (BT40). The message and the step are plain strings:
    JSON.stringify does the escaping, so a path or a name a stranger chose stays exactly the characters it was. */
export function splitNext(message: string): { readonly message: string; readonly next: string | null } {
  const at = message.lastIndexOf('; next: ');
  return at < 0 ? { message, next: null } : { message: message.slice(0, at), next: message.slice(at + '; next: '.length) };
}

/** `box-bounty/refusal@1`: what a refusal or a usage error is under --json. `refused` is the name the text view prints
    (`<command> refused (<name>)`), or "usage" for a usage error (exit 2) and "failed" for an unexpected failure (exit 1);
    `usage` holds the usage lines of a usage error and is null otherwise. */
export function refusalDocument(command: string, refused: string, message: string, exitCode: number, usage: readonly string[] | null = null): JsonObject {
  const split = splitNext(message);
  return { schema: 'box-bounty/refusal@1', command, refused, message: split.message, next: split.next, exitCode, usage: usage === null ? null : [...usage] };
}

// ---- BT61: one document per command ---------------------------------------
//
// `box-bounty/<command>@1` for create, post, apply, close, take, submit, allow, deny, hook, describe and help (setup's is in
// setup.ts). Each carries `schema` first, the bounty `id` where there is one, the facts the command's text states (built from
// the value the command's function returned, never by parsing the printed text), the tool's own `lines` (so a program has the
// text as data too) and `notices`: the lines the text view prints on the side (a merge recognised, an acting-on line, an
// instruction notice), which under --json go here and never to standard output. Text a stranger wrote appears nowhere in
// these: a solution's pull request text is `look --json`'s `fromOthers`, and these documents hold only the tool's own words.

const commandDocument = (command: string, facts: JsonObject, lines: readonly string[], notices: readonly string[], foreign: readonly ForeignField[] = []): JsonObject =>
  ({ schema: `box-bounty/${command}@1`, ...facts, lines: [...lines], notices: [...notices], foreignFields: [...foreign] });

interface ScanHitLike { readonly path: string; readonly line: number; readonly rule: string; readonly commit?: string }

/** `create`: what was drafted. `waitsForOwner` is the owner's decision when a GitHub post would wait, else null. */
export function createDocument(
  result: {
    readonly id: string;
    readonly plan: {
      readonly repoRoot: string; readonly title: string; readonly titleShortened: boolean; readonly task: { readonly file: string };
      readonly scan: { readonly hits: readonly ScanHitLike[]; readonly binary: readonly string[] };
      readonly ruleRemovals: readonly { readonly rule: string; readonly removed: unknown }[];
    };
  },
  facts: { readonly record: string; readonly reward: number; readonly waitsForOwner: string | null; readonly next: string },
  lines: readonly string[], notices: readonly string[]
): JsonObject {
  const { plan } = result;
  return commandDocument('create', {
    id: result.id, repoRoot: plan.repoRoot, record: facts.record, title: plan.title, titleShortened: plan.titleShortened, taskFile: plan.task.file,
    scan: { hits: plan.scan.hits.map(scanHit), notScanned: [...plan.scan.binary] },
    neverShipRemoved: plan.ruleRemovals.map(entry => ({ rule: entry.rule, removed: entry.removed })),
    reward: facts.reward, waitsForOwner: facts.waitsForOwner, next: facts.next
  }, lines, notices, CREATE_FOREIGN_FIELDS);
}

/** `post --preview`: what a post would publish, nothing posted. */
export function postPreviewDocument(
  id: string,
  facts: {
    readonly repository: string; readonly title: string; readonly body: string; readonly base: string; readonly head: string; readonly tip: string;
    readonly pushed: readonly { readonly sha: string; readonly subject: string }[]; readonly wip: unknown; readonly include: readonly string[];
    readonly withChanges: boolean; readonly untracked: unknown;
  },
  lines: readonly string[], notices: readonly string[]
): JsonObject {
  return commandDocument('post-preview', {
    id, posted: false, repository: facts.repository, branch: `box-bounty/${id}`, title: facts.title, issueBody: facts.body, base: facts.base, head: facts.head, tip: facts.tip,
    pushed: facts.pushed.map(commit => ({ sha: commit.sha, subject: commit.subject })), wip: facts.wip ?? null, include: [...facts.include],
    withChanges: facts.withChanges, untracked: facts.untracked ?? null
  }, lines, notices, POST_PREVIEW_FOREIGN_FIELDS);
}

/** `post`: the issue and the branch now public. */
export function postDocument(record: BountyRecord, destination: string, lines: readonly string[], notices: readonly string[]): JsonObject {
  const github = record.github;
  return commandDocument('post', {
    id: record.id, posted: true, destination, repository: github?.repository ?? null, branch: github?.branch ?? null,
    base: github?.base ?? github?.commit ?? null, commit: github?.commit ?? null,
    issue: github?.issue === null || github?.issue === undefined ? null : { number: github.issue.number, url: github.issue.url },
    reward: boundAmount(record) ?? null, scanBinary: github?.scanBinary === undefined ? [] : [...github.scanBinary], stage: record.stage,
    next: `omakase-box status reads the pull requests; omakase-box look ${record.id} <number> collects one and shows its change`
  }, lines, notices);
}

/** `apply`: a solution merged, or a refusal to merge it because it conflicts. */
export function applyDocument(
  result: {
    readonly outcome: string; readonly record: BountyRecord; readonly attempt: number; readonly mergeCommit?: string | null | undefined;
    readonly conflicts?: readonly string[] | null | undefined; readonly clean?: readonly string[] | null | undefined; readonly commits?: readonly string[] | null | undefined; readonly base?: string | null | undefined;
  },
  facts: {
    readonly notOnGitHub: { readonly upstream: string | null; readonly ahead: number | null; readonly publish: string | null } | null;
    readonly pending: string | null; readonly closedNote: string | null; readonly payMessage: readonly string[];
    readonly firstMergeNotice: string | null; readonly job: string; readonly next: string | null;
  },
  lines: readonly string[], notices: readonly string[]
): JsonObject {
  const list = (value: readonly string[] | null | undefined): string[] | null => (value === null || value === undefined ? null : [...value]);
  return commandDocument('apply', {
    id: result.record.id, outcome: result.outcome, attempt: result.attempt, mergeCommit: result.mergeCommit ?? null, stage: result.record.stage,
    conflicts: list(result.conflicts), clean: list(result.clean), commitsTouchingConflicts: list(result.commits), base: result.base ?? null,
    firstMergeNotice: facts.firstMergeNotice, pay: [...facts.payMessage], github: { pending: facts.pending, closedNote: facts.closedNote },
    notOnGitHub: facts.notOnGitHub, resume: resumeEntry(result.record),
    revert: result.outcome === 'applied' ? appliedRevert(result.record) : null,
    job: facts.job, next: facts.next
  }, lines, notices, APPLY_FOREIGN_FIELDS);
}

/** `close`: a bounty ended with nothing merged (or already ended). */
export function closeDocument(
  result: { readonly outcome: string; readonly record: BountyRecord },
  facts: { readonly reason: string | null; readonly pay: readonly string[]; readonly pending: string | null; readonly closedNote: string | null; readonly job: string },
  lines: readonly string[], notices: readonly string[]
): JsonObject {
  return commandDocument('close', {
    id: result.record.id, outcome: result.outcome, stage: result.record.stage, reason: facts.reason, pay: [...facts.pay],
    github: { pending: facts.pending, closedNote: facts.closedNote }, job: facts.job
  }, lines, notices, CLOSE_FOREIGN_FIELDS);
}

export function takePreviewDocument(facts: ReturnType<typeof previewTake>, notices: readonly string[]): JsonObject {
  const { lines, ...data } = facts;
  return commandDocument('take-preview', data, lines, notices, TAKE_FOREIGN_FIELDS);
}

/** `take`: the attempt started. */
export function takeDocument(
  result: {
    readonly kind: string; readonly lines: readonly string[];
    readonly taken?: {
      readonly repository: string; readonly stage: string; readonly target?: string; readonly branch?: string; readonly bountyBranch?: string; readonly baseCommit?: string;
      readonly workspace?: string; readonly pullRequest?: { readonly number: number; readonly url: string }; readonly reward?: number; readonly ownBounty?: boolean;
    };
  },
  id: string, notices: readonly string[]
): JsonObject {
  const taken = result.taken;
  return commandDocument('take', {
    id, outcome: result.kind, repository: taken?.repository ?? null, stage: taken?.stage ?? null, target: taken?.target ?? null, branch: taken?.branch ?? null,
    bountyBranch: taken?.bountyBranch ?? null, baseCommit: taken?.baseCommit ?? null, workspace: taken?.workspace ?? null,
    pullRequest: taken?.pullRequest === undefined ? null : { number: taken.pullRequest.number, url: taken.pullRequest.url },
    reward: taken?.reward ?? null, ownBounty: taken?.ownBounty ?? null
  }, result.lines, notices, TAKE_FOREIGN_FIELDS);
}

/** `submit`: the draft is ready for the poster's review. */
export function submitDocument(
  result: { readonly id: string; readonly outcome: string; readonly pullRequest: number; readonly url: string; readonly changedFiles: number; readonly target: string | null; readonly branch: string | null; readonly text: string },
  notices: readonly string[]
): JsonObject {
  return commandDocument('submit', {
    id: result.id, outcome: result.outcome, pullRequest: { number: result.pullRequest, url: result.url }, changedFiles: result.changedFiles, target: result.target, branch: result.branch
  }, result.text.split('\n'), notices, TAKE_FOREIGN_FIELDS);
}

/** `allow` and `deny`: the owner's word on a repository (or on one waiting bounty), read from the settings the command left. */
export function ownerDocument(
  command: 'allow' | 'deny',
  facts: { readonly kind: 'repository' | 'bounty'; readonly repository: string | null; readonly id: string | null; readonly decision: string | null; readonly reward: number | null; readonly rewardLimit: number | null },
  lines: readonly string[], notices: readonly string[]
): JsonObject {
  return commandDocument(command, { ...facts }, lines, notices);
}

/** Commands whose text is the content: `describe`, `help` and `hook`. `facts` says which view and which action. */
export function textDocument(command: 'describe' | 'help' | 'hook', facts: JsonObject, lines: readonly string[], notices: readonly string[]): JsonObject {
  return commandDocument(command, facts, lines, notices);
}

/** `close <id>` on a bounty this account took: the attempt withdrawn on GitHub. */
export function closeAttemptDocument(id: string, text: string, notices: readonly string[]): JsonObject {
  return commandDocument('close', { id, outcome: 'attempt-withdrawn' }, text.split('\n'), notices, TAKE_FOREIGN_FIELDS);
}
