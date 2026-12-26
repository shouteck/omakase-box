// The bounty record: what a command knows of one bounty. It is read from GitHub, or, while its work is unfinished, from
// its one file under Git's common folder (keep.ts).
//
// The record is a state machine over the journey's stages, not scattered booleans: `stage` is the current state and
// `events` appends one entry per transition.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename,dirname,join,resolve } from 'node:path';
import { canonicalPath } from './folder.js';
import { BountyRefused } from './errors.js';
import { allRecords,readStored,writeStored,setStoreCodec } from './keep.js';
import { bountyFolder, unreadable } from './bounty-file.js';
import { gitOutcome,gitRefsWrite } from './git.js';
import { publishListed,publishLists } from './never-ship.js';
import { payOutcomeShape,payToFactShape } from './pay.js';
import type { PayToFact } from './pay.js';

// Every record read first runs the merged-solution scan, and every write
// resyncs the open surfaces (the OPEN line, the instruction blocks). Both
// implementations live in modules that need this one — importing them here
// would close a cycle through this file, so they register at their own
// module's load (BT25; the listener-seam shape setMergeNoticeListener uses).
// A bare import of this module alone throws rather than silently skipping a
// trigger: the package's surface is index.ts, which loads both.
let recordRebuilder: ((repoRoot: string, id: string) => BountyRecord | null) | undefined;
export function setRecordRebuilder(rebuild: (repoRoot: string, id: string) => BountyRecord | null): void { recordRebuilder = rebuild; }
// The store validates record bytes through this module's own asRecord and
// classifies stages through isOpenStage — registered here at load because
// store.ts cannot import this module (this module imports it).
setStoreCodec({ validate: parsed => asRecord(parsed), isOpen: stage => isOpenStage(stage as BountyStage) });

// `undone` stays: nothing moves a record into it any more, but real records
// carry it and status shows them as the old ended records they are. Every
// other word retired designs wrote is converted or refused at load, inside
// asRecord (BT23).
export type OpenStage = 'drafted' | 'confirmed' | 'waiting' | 'posted' | 'taken' | 'answered';
export type EndedStage = 'applied' | 'rejected' | 'withdrawn' | 'undone';
export type BountyStage = OpenStage | EndedStage;

const OPEN_STAGES: ReadonlySet<BountyStage> = new Set(['drafted', 'confirmed', 'waiting', 'posted', 'taken', 'answered']);
const ENDED_STAGES: ReadonlySet<BountyStage> = new Set(['applied', 'rejected', 'withdrawn', 'undone']);
export const isOpenStage = (stage: BountyStage): stage is OpenStage => OPEN_STAGES.has(stage);

export interface StageEvent {
  readonly stage: BountyStage;
  readonly at: string;
  readonly destination?: string; // recorded on the `posted` event
  readonly reason?: string; // recorded on `rejected` and, on older records, on a `posted` return: the named failure class
  readonly solution?: MergedPull; // the pull request this transition merged
  readonly payee?: string; // on an ending read from GitHub: who opened the merged pull request
  readonly command?: string; // the command that drove it — apply, look, close, merged — so history says what ended the bounty. Records written before BT7c can still name removed commands; status prints them remapped to what replaced them.
  readonly merge?: string; // the commit the command made (the apply or merged land; on older records the reversal)
  readonly landing?: string;
  /** Recorded on `applied` when the merge landed outside the tool and the
      owner's decision asked to be asked (BT13): the owner was not asked
      before that merge — stated in the closing output, status and the pay
      message. A tool-driven apply carries no mark: it either ran under
      `allowed` or was released by the owner's `allow`. */
  /** Recorded on `applied`: the solution's own changed/added/deleted paths
      the landed merge commit does not touch — only some of the solution was
      kept (BT13). */
  readonly partial?: readonly string[];
}

/** The solution a merge took: its pull request, the commit merged, who sent it, and what its description said about payment. */
export interface MergedPull {
  readonly pr: number;
  readonly commit: string;
  readonly author: string;
  readonly readAt: string;
  readonly payTo: PayToFact;
}

// A held action (BT8): while the owner's decision is "ask"/"off" or nothing
// is written, a post — and, for the outside close, any decision — becomes a
// named waiting state instead of running. `for` says what waits; `to` and
// `choice` keep the intended post so the owner's one answer can complete it;
// `hits` are the secret-scan findings a publish is held on (file and line,
// never the value). `shown` (BT8c) records what the owner was shown would be
// published: an owner's `allow <bounty>` releases the wait only while what
// would be published still matches it — a drift refuses by name.
export interface WaitingFor {
  readonly for: 'post' | 'close' | 'merge';
  readonly reason: 'owner-allow' | 'owner-ask' | 'owner-off' | 'owner-reward' | 'secrets' | 'untracked-file';
  readonly at: string;
  readonly to?: string;
  readonly choice?: { readonly withChanges: boolean; readonly include: readonly string[] };
  readonly hits?: readonly { readonly path: string; readonly line: number; readonly rule: string; readonly commit?: string }[];
  readonly shown?: {
    readonly base: string;
    readonly head: string;
    readonly tip: string;
    readonly pushed: readonly string[];
    readonly include: readonly string[];
    readonly leftHome: number;
    readonly untracked: number;
  };
  /** The owner's one answer on this wait (BT8c), bound to the `shown` it was
      made under. `allow <bounty>` writes it before rerunning the held post;
      a wait the rerun uncovers — the scan's hold — carries it forward for
      the same action and destination, so a later `post` on the same
      published state reuses it. What would be published drifting drops it:
      the answer was for something else. */
  readonly answered?: {
    readonly at: string;
    readonly shown?: WaitingFor['shown'];
  };
  /** What a held merge is bound to (BT13): which attempt, at which commit,
      merged into which branch state. `allow` releases it only while all
      three still match what the owner was shown. */
  readonly merge?: { readonly n: number; readonly commit: string; readonly head: string };
}

// One pre-publish scan finding kept on the record (BT8c): what was flagged,
// where the scan ran, and what happened — the bounty went out (the content
// changed or the flagged path is on safe to publish) or it ended without
// posting. Old records retain their already-written settlement text.
// `settled` starts null while the finding is live; settling rewrites only
// that marker — the hits themselves are never edited.
export interface ScanFinding {
  readonly at: string;
  readonly where: 'create' | 'post';
  readonly hits: readonly { readonly path: string; readonly line: number; readonly rule: string; readonly commit?: string }[];
  settled: string | null;
}

// Record a scan finding, once per distinct hit set — a rerun of the same
// held post does not pile up copies.
export function recordScanFinding(record: BountyRecord, hits: readonly { readonly path: string; readonly line: number; readonly rule: string; readonly commit?: string }[], where: 'create' | 'post'): void {
  const key = JSON.stringify(hits.map(hit => [hit.path, hit.line, hit.rule]));
  const live = (record.scanFindings ?? []).find(finding => finding.settled === null);
  if (live !== undefined && JSON.stringify(live.hits.map(hit => [hit.path, hit.line, hit.rule])) === key) return;
  record.scanFindings = [...(record.scanFindings ?? []), { at: new Date().toISOString(), where, hits: [...hits], settled: null }];
}

// Settle every live finding with what happened — the bounty went out, or it
// ended without posting. The wording claims only what was verified: a GitHub
// post ran the scan again, so it can say the flagged content changed.
// When every flagged path is on safe to publish the record says
// the list's state — a local file write, so who wrote it is not claimed.
export function settleScanFindings(repoRoot: string, record: BountyRecord, settled: 'went-out' | 'ended'): void {
  const live = (record.scanFindings ?? []).filter(finding => finding.settled === null);
  if (live.length === 0) return;
  let text: string;
  if (settled === 'ended') text = 'the bounty ended — nothing was published';
  else {
    const safe = publishLists(repoRoot).safe;
    if (live.every(finding => finding.hits.every(hit => publishListed(safe, hit.path)))) {
      text = 'the flagged path is on safe to publish — the bounty went out';
    } else {
      text = 'the flagged content changed — the bounty went out';
    }
  }
  for (const finding of live) finding.settled = text;
}

// Which answer of the owner's allowed a post (BT8): the standing decision
// ("allowed", at a level) or the owner's one-bounty answer ("once"). The
// decision's own write time rides along, so the record says which written
// answer allowed it and when that answer was made.
export interface AllowedBy {
  readonly decision: 'allowed' | 'once';
  readonly level: 'project' | 'default' | 'this-bounty';
  readonly decisionAt: string | null;
  readonly usedAt: string;
}

export interface BountyRecord {
  resume?: ResumeContext;
  readonly schemaVersion: 1;
  readonly kind: 'box-bounty-record';
  readonly id: string; // bt-<12 hex>, the same id bounty.json carries
  readonly title: string;
  /** The reward this bounty states, in whole dollars (BT11a, BT103). Named
      on the draft by `create --reward` and bound at posting. A bounty keeps
      it for life. Absent on a draft that names none
      and on records posted before BT11a, which read as $0. */
  reward?: { readonly amount: number };
  stage: BountyStage; // the latest event's stage, denormalized for a one-glance read
  readonly content?: { readonly task: { readonly file: string; readonly text: string }; readonly note: { readonly file: string; readonly text: string } | null; readonly tool: string };
  readonly createdAt: string;
  events: StageEvent[];
  /** Set while an action is held on a recorded state (a take waiting on its owner-set switch); status shows it. Cleared when the action runs. */
  waiting?: WaitingFor;
  /** Every pre-publish scan finding — what was flagged and what happened.
      Written at create (informational) and at a held post; status shows it. */
  scanFindings?: ScanFinding[];
  /** Recorded on the posted event: which answer of the owner's allowed it. */
  allowedBy?: AllowedBy;
  github?: import('./gh.js').GitHubPublication;
  /** The GitHub preview the owner confirmed. Approvals written since BT6a also
      carry the approved plan — the base/tip commits, the commits published
      for the first time, the work-in-progress lists and the choices — so
      `post` publishes exactly what was approved or refuses by name. */
  githubApproval?: {
    readonly repository: string;
    readonly preview: string;
    readonly base?: string;
    readonly head?: string;
    readonly tip?: string;
    readonly tipTree?: string;
    readonly title?: string;
    readonly body?: string;
    readonly pushed?: readonly { readonly sha: string; readonly subject: string }[];
    readonly wipCommit?: string;
    readonly wip?: { readonly changed: readonly string[]; readonly added: readonly string[]; readonly deleted: readonly string[] } | null;
    readonly include?: readonly string[];
    readonly withChanges?: boolean;
    /** What the preview said stays home — a drift here means the working state
        moved since approval and the preview no longer tells the truth. */
    readonly leftHome?: number;
    readonly untracked?: number;
  };
  /** Set when this record was rebuilt from GitHub on a machine that did not
      post it (BT52). It grants nothing: permission is
      this machine's owner settings, read at each action. `reward` (BT102) is
      whether an account other than the poster's may have edited the issue
      when it was read from GitHub. A `setting` field a record written before
      BT103 may carry is read past and never written. Absent on records
      adopted before BT102. */
  adopted?: { readonly at: string; readonly reward?: { readonly editedByOther: boolean } };
}

export interface ListedBounty {
  /** Null when the file exists but cannot be read as a record — status still
      names it rather than silently dropping it. */
  readonly record: BountyRecord | null;
  readonly file: string;
}

export interface RecordSeed {
  readonly resume?: ResumeContext;
  readonly id: string;
  readonly title: string;
  /** The reward the draft names (BT103); absent when it names none. */
  readonly reward?: { readonly amount: number };
  readonly content: { readonly task: { readonly file: string; readonly text: string }; readonly note: { readonly file: string; readonly text: string } | null; readonly tool: string };
  readonly createdAt: string;
  readonly scanFindings?: ScanFinding[];
}

export type ResumeContext = { readonly kind: 'not-recorded' } | {
  readonly kind: 'recorded'; readonly branch: string; readonly commit: string;
  readonly changed: readonly string[];
};
export const refName = (id: string): string => `refs/box-bounty/${id}`;

// The commit a diff or document measures the bounty's solutions against: the resume context's recorded commit — and only
// when it is a real hash, because the context's '(no commits yet)' sentinel is display text, never a commit (BT26; the
// empty tree stands in for null).
export const baseCommitOf = (record: BountyRecord): string | null =>
  record.resume?.kind === 'recorded' && /^[0-9a-f]{40}$/.test(record.resume.commit) ? record.resume.commit : null;

/** The one way a command saves a record: keep.ts writes or removes its file. */
export const appendEvents = (repoRoot: string, record: BountyRecord): void => {
  writeStored(repoRoot, record);
};

const asRecord = (parsed: unknown): BountyRecord | null => {
  // The extra names below belong to records retired designs wrote: they are
  // read, converted to today's shape or dropped right here — the one place a
  // file becomes a record — so no other code ever mentions them (BT23).
  const record = parsed as BountyRecord & {
    answer?: unknown;
    attempts?: unknown;
    conflicts?: unknown;
    replies?: unknown;
    level?: unknown;
  };
  if (record === null || typeof record !== 'object') return null;
  if (record.kind !== 'box-bounty-record' || typeof record.id !== 'string') return null;
  if (typeof record.stage !== 'string' || !Array.isArray(record.events)) return null;
  if (record.scanFindings !== undefined && !Array.isArray(record.scanFindings)) return null;
  const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object';
  const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(entry => typeof entry === 'string');
  if (record.resume !== undefined && (!object(record.resume) || record.resume.kind !== 'not-recorded' && (record.resume.kind !== 'recorded' || typeof record.resume.branch !== 'string' || typeof record.resume.commit !== 'string' || !strings(record.resume.changed)))) return null;
  if (record.content !== undefined) {
    const text = (value: unknown): boolean => object(value) && typeof value['file'] === 'string' && typeof value['text'] === 'string';
    if (!object(record.content) || !text(record.content.task) || record.content.note !== null && !text(record.content.note) || typeof record.content.tool !== 'string') return null;
  }
  record.resume ??= { kind: 'not-recorded' };
  // BT113: the note a record kept before this wave is read past: the resume keeps only what the tool needs to reach the work.
  if (record.resume.kind === 'recorded') record.resume = { kind: 'recorded', branch: record.resume.branch, commit: record.resume.commit, changed: record.resume.changed };
  // Every field the tool prints back out of a record — the open-bounties
  // line, status headers, merge-recognition
  // notices — is a fixed-shape fact the tool itself wrote. A record file can
  // arrive through a merged solution or a tampered checkout, so these shapes
  // are checked on read: a file that fails them is not a record this tool
  // wrote, it reads as corrupt, and its fields are never trusted text (BT9).
  const stamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
  const sha = /^[0-9a-f]{40}$/;
  const printable = /^[\x21-\x7e]{1,120}$/; // printable ASCII, no space — the shape Git refnames share
  const safeBranch = (branch: string) => branch === '(detached HEAD)' || printable.test(branch) && !branch.includes('..');
  if (!/^bt-[a-f\d]{12}$/.test(record.id)) return null;
  if (record.adopted !== undefined && (!object(record.adopted) || typeof record.adopted.at !== 'string' || !stamp.test(record.adopted.at))) return null;
  if (record.adopted?.reward !== undefined && (!object(record.adopted.reward) || typeof record.adopted.reward.editedByOther !== 'boolean')) return null;
  if (typeof record.createdAt !== 'string' || !stamp.test(record.createdAt)) return null;
  for (const event of record.events) {
    if (event === null || typeof event !== 'object') return null;
    if (!OPEN_STAGES.has(event.stage) && !ENDED_STAGES.has(event.stage)) return null;
    if (event.merge !== undefined && (typeof event.merge !== 'string' || !sha.test(event.merge))) return null;
    if (event.landing !== undefined && (typeof event.landing !== 'string' || !sha.test(event.landing) || event.stage !== 'applied' || event.command !== 'merged')) return null;
    if (event.solution !== undefined && (!object(event.solution) || !Number.isSafeInteger(event.solution.pr) || event.solution.pr < 1 || typeof event.solution.commit !== 'string' || !sha.test(event.solution.commit) || typeof event.solution.author !== 'string' || typeof event.solution.readAt !== 'string' || !payToFactShape(event.solution.payTo))) return null;
    if (event.reason !== undefined && typeof event.reason !== 'string') return null;
    if (event.partial !== undefined && (!Array.isArray(event.partial) || !strings(event.partial))) return null;
  }
  if (!OPEN_STAGES.has(record.stage) && !ENDED_STAGES.has(record.stage)) return null;
  if (record.resume.kind === 'recorded' && !safeBranch(record.resume.branch)) return null;
  if (record.reward !== undefined && (!object(record.reward) || typeof record.reward.amount !== 'number' || !Number.isSafeInteger(record.reward.amount) || record.reward.amount < 0 || Object.keys(record.reward).some(key => key !== 'amount'))) return null;
  // A draft may name its reward (`create --reward`, BT103); a bound reward
  // comes with the GitHub publication. A pre-wave approval predates rewards
  // entirely: it states $0 whatever this field says, so a record carrying
  // both is not one the tool wrote — it reads corrupt rather than lend a
  // forged amount to a public render (BT11a fix round).
  if (record.reward !== undefined && record.githubApproval !== undefined) return null;
  delete record.answer;
  delete record.attempts;
  delete record.conflicts;
  delete record.replies;
  delete record.level;
  const github = record.github;
  if (github !== undefined) {
    if (github === null || typeof github !== 'object') return null;
    if (typeof github.repository !== 'string' || !/^[A-Za-z\d_.-]+\/[A-Za-z\d_.-]+$/.test(github.repository) || typeof github.commit !== 'string' || !sha.test(github.commit)) return null;
    // The bound reward lives inside the posted body's format block — a body
    // that is not a string was never written by this tool, so nothing parses
    // a number out of it (BT11a fix round).
    if (typeof github.body !== 'string') return null;
    if (github.formatRead !== undefined && !['absent', 'invalid', 'matches-record', 'differs-from-record'].includes(github.formatRead)) return null;
    if (github.formatRepair !== undefined && !['updated', 'preserved-invalid', 'update-failed'].includes(github.formatRepair)) return null;
    if (github.formatReadAt !== undefined && (typeof github.formatReadAt !== 'string' || !stamp.test(github.formatReadAt))) return null;
    if (github.formatUnavailableAt !== undefined && github.formatUnavailableAt !== null && (typeof github.formatUnavailableAt !== 'string' || !stamp.test(github.formatUnavailableAt))) return null;
    if (github.branch !== undefined && (typeof github.branch !== 'string' || !safeBranch(github.branch))) return null;
    for (const list of [github.availablePullRequests]) {
      if (list === undefined) continue;
      if (!Array.isArray(list)) return null;
      for (const pr of list) {
        if (pr === null || typeof pr !== 'object' || !Number.isInteger(pr.n) || pr.n < 1 || typeof pr.commit !== 'string' || !sha.test(pr.commit) || typeof pr.at !== 'string') return null;
        if (pr.payTo !== undefined && !payToFactShape(pr.payTo)) return null;
      }
    }
    if (github.outside !== undefined && (github.outside === null || typeof github.outside !== 'object'
      || github.outside.issueState !== 'open' && github.outside.issueState !== 'closed'
      || typeof github.outside.at !== 'string' || !stamp.test(github.outside.at)
      || typeof github.outside.answers !== 'string')) return null;
    if (github.unavailableAt !== undefined && github.unavailableAt !== null && (typeof github.unavailableAt !== 'string' || !stamp.test(github.unavailableAt))) return null;
    if (github.unavailableReason !== undefined && github.unavailableReason !== null && typeof github.unavailableReason !== 'string') return null;
    if (github.pay !== undefined && !payOutcomeShape(github.pay)) return null;
  }
  return record;
};

export function loadRecord(repoRoot: string, id: string): BountyRecord {
  const stored = readStored(repoRoot, id);
  if (stored.state === 'missing') {
    // BT102: a bounty another copy posted becomes a local record once GitHub agrees with it, or the read refuses by name.
    if (recordRebuilder === undefined) throw new Error('box-bounty wiring: reading an unknown record asks GitHub — rebuild.js registers it at load; import the package index');
    const rebuilt = recordRebuilder(repoRoot, id);
    if (rebuilt !== null) return rebuilt;
    throw new BountyRefused('unknown-bounty', `no bounty ${id} — this project has no record for it; next: omakase-box status lists the bounties this project knows`);
  }
  if (stored.record === null) {
    throw unreadable(stored.path ?? `${id}.json`);
  }
  return stored.record;
}

// `bounty create` calls this to write the record at stage `drafted`. Nothing
// is pinned: the create-time capture serves the scan and the note while
// `create` runs and nothing reads it after.
export function writeNewRecord(repoRoot: string, seed: RecordSeed): { record: BountyRecord; path: string } {
  const record: BountyRecord = {
    schemaVersion: 1,
    kind: 'box-bounty-record',
    id: seed.id,
    title: seed.title,
    resume: seed.resume ?? { kind: 'not-recorded' },
    ...(seed.reward !== undefined ? { reward: seed.reward } : {}),
    stage: 'drafted',
    content: seed.content,
    createdAt: seed.createdAt,
    ...(seed.scanFindings !== undefined && seed.scanFindings.length > 0 ? { scanFindings: seed.scanFindings } : {}),
    events: [{ stage: 'drafted', at: seed.createdAt }]
  };
  writeStored(repoRoot, record);
  const path = join(bountyFolder(repoRoot), `${seed.id}.json`);
  return { record, path };
}

export function listRecords(repoRoot: string): ListedBounty[] {
  return allRecords(repoRoot);
}

export function openRecords(repoRoot: string): BountyRecord[] {
  return listRecords(repoRoot).flatMap(entry => entry.record !== null && isOpenStage(entry.record.stage) ? [entry.record] : []);
}

/** The ended bounties this process holds or keeps a file of, the latest first. */
export function endedRecords(repoRoot: string): BountyRecord[] {
  return listRecords(repoRoot).flatMap(entry => entry.record !== null && !isOpenStage(entry.record.stage) ? [entry.record] : [])
    .sort((a, b) => (b.events.at(-1)?.at ?? '').localeCompare(a.events.at(-1)?.at ?? ''));
}

// Appends one stage event and persists — history is appended, never rewritten.
// `reason` records why a `rejected` transition happened (and, on older records,
// why a `posted` one went back); `destination` records where `posted` went;
// `attempt`, `command` and `merge` say which attempt a transition was about,
// which command drove it and which commit it made — so the history alone says
// what ended the bounty and on which attempt.
export const transitionTo = (repoRoot: string, record: BountyRecord, stage: BountyStage, extra?: { destination?: string; reason?: string; solution?: MergedPull; payee?: string; command?: string; merge?: string; landing?: string; partial?: readonly string[] }): void => {
  record.events.push({
    stage,
    at: new Date().toISOString(),
    ...(extra?.destination !== undefined ? { destination: extra.destination } : {}),
    ...(extra?.reason !== undefined ? { reason: extra.reason } : {}),
    ...(extra?.solution !== undefined ? { solution: extra.solution } : {}),
    ...(extra?.payee !== undefined ? { payee: extra.payee } : {}),
    ...(extra?.command !== undefined ? { command: extra.command } : {}),
    ...(extra?.merge !== undefined ? { merge: extra.merge } : {}),
    ...(extra?.landing !== undefined ? { landing: extra.landing } : {}),
    ...(extra?.partial !== undefined && extra.partial.length > 0 ? { partial: [...extra.partial] } : {})
  });
  record.stage = stage;
  if (stage !== 'waiting') delete record.waiting; // a landed action is no longer held
  appendEvents(repoRoot, record);
};

const toPosix = (path: string): string => path.split('\\').join('/');

// The canonical path a not-yet-existing target will land at: walk up to the
// nearest EXISTING ancestor, realpath it, then re-append the missing tail. A
// junction at any existing level resolves to its real location, so task-file
// classification uses the actual location even when the final file is missing.
export function canonicalForNew(target: string): string {
  return canonicalPath(target);
}

