// The bounty record: what a command knows of one bounty. It is read from GitHub, or, while its work is unfinished, from
// its one file under Git's common folder (keep.ts).
//
// The record is a state machine over the journey's stages, not scattered booleans: `stage` is the current state and
// `events` appends one entry per transition.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename,dirname,join,resolve } from 'node:path';
import { BountyRefused } from './errors.js';
import { allRecords,readStored,writeStored,setStoreCodec } from './keep.js';
import { bountyFolder, unreadable } from './bounty-file.js';
import { gitOutcome,gitRefsWrite } from './git.js';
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
  /** Recorded on the posted event: which answer of the owner's allowed it. */
  allowedBy?: AllowedBy;
  github?: import('./gh.js').GitHubPublication;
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
}

export type ResumeContext = { readonly kind: 'not-recorded' } | {
  readonly kind: 'recorded'; readonly branch: string; readonly commit: string;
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
  const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object';
  const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(entry => typeof entry === 'string');
  if (record.resume !== undefined && (!object(record.resume) || record.resume.kind !== 'not-recorded' && (record.resume.kind !== 'recorded' || typeof record.resume.branch !== 'string' || typeof record.resume.commit !== 'string'))) return null;
  if (record.content !== undefined) {
    const text = (value: unknown): boolean => object(value) && typeof value['file'] === 'string' && typeof value['text'] === 'string';
    if (!object(record.content) || !text(record.content.task) || record.content.note !== null && !text(record.content.note) || typeof record.content.tool !== 'string') return null;
  }
  record.resume ??= { kind: 'not-recorded' };
  // BT113: the note a record kept before this wave is read past: the resume keeps only what the tool needs to reach the work.
  if (record.resume.kind === 'recorded') record.resume = { kind: 'recorded', branch: record.resume.branch, commit: record.resume.commit };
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
  appendEvents(repoRoot, record);
};

const toPosix = (path: string): string => path.split('\\').join('/');

