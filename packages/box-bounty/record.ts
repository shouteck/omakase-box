// The bounty record: what a command read of one bounty. It comes from GitHub, or, while a post has not finished, from its
// one file under Git's common folder (keep.ts). Nothing here is a copy that could disagree with GitHub.

import { BountyRefused } from './errors.js';
import { allRecords,readStored,writeStored,setStoreCodec } from './keep.js';
import { unreadable } from './bounty-file.js';

// Reading a bounty this process has not read asks GitHub. The reader lives in a module that needs this one, so it
// registers itself at load. A bare import of this module alone throws rather than silently skipping it: the package's
// surface is index.ts, which loads both.
let recordRebuilder: ((repoRoot: string, id: string) => BountyRecord | null) | undefined;
export function setRecordRebuilder(rebuild: (repoRoot: string, id: string) => BountyRecord | null): void { recordRebuilder = rebuild; }
setStoreCodec(parsed => asRecord(parsed));

/** `posting`: a post that has not finished. The others say how the bounty stands on GitHub. */
export type BountyStage = 'posting' | 'posted' | 'accepted' | 'closed';
const STAGES: ReadonlySet<string> = new Set<BountyStage>(['posting', 'posted', 'accepted', 'closed']);
export const isOpenStage = (stage: BountyStage): boolean => stage !== 'closed';

/** The accepted solution as GitHub states it. */
export interface Acceptance { readonly n: number; readonly commit: string; readonly solver: string }

export interface BountyRecord {
  readonly schemaVersion: 1;
  readonly kind: 'box-bounty-record';
  readonly id: string; // bt-<12 hex>
  readonly title: string;
  /** The reward this bounty states, in whole dollars (BT11a, BT103), bound at posting; a bounty keeps it for life. */
  reward?: { readonly amount: number };
  stage: BountyStage;
  readonly content?: { readonly task: { readonly file: string; readonly text: string }; readonly tool: string };
  readonly createdAt: string;
  /** When GitHub says the issue was opened. */
  postedAt?: string;
  accepted?: Acceptance;
  /** As `status` read them: merged solutions none of which is accepted, open ones already in this copy's branch, and
      whether GitHub shows the accepted one merged. */
  merged?: import('./merged-solutions.js').MergedPull[];
  inMain?: { readonly n: number; readonly commit: string }[];
  landed?: boolean;
  /** An account other than the poster's may have edited the issue. */
  editedByOther?: boolean;
  github: import('./gh.js').GitHubPublication;
}

export interface ListedBounty {
  /** Null when the file exists but cannot be read as a record — status still
      names it rather than silently dropping it. */
  readonly record: BountyRecord | null;
  readonly file: string;
}

export const refName = (id: string): string => `refs/box-bounty/${id}`;

/** The one way a command saves a record: keep.ts writes a file only for a post that has not finished. */
export const saveRecord = (repoRoot: string, record: BountyRecord): void => {
  writeStored(repoRoot, record);
};

// A record file can arrive through a merged solution or a tampered checkout, so the shapes of what the tool prints or acts
// on are checked on read: a file that fails them is not a record this tool wrote, and reads as corrupt (BT9).
const asRecord = (parsed: unknown): BountyRecord | null => {
  const record = parsed as BountyRecord;
  const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object';
  const stamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
  const sha = /^[0-9a-f]{40}$/;
  if (!object(record) || record.kind !== 'box-bounty-record' || !/^bt-[a-f\d]{12}$/.test(String(record.id))) return null;
  if (!STAGES.has(record.stage) || typeof record.createdAt !== 'string' || !stamp.test(record.createdAt)) return null;
  if (record.content !== undefined) {
    const text = (value: unknown): boolean => object(value) && typeof value['file'] === 'string' && typeof value['text'] === 'string';
    if (!object(record.content) || !text(record.content.task) || typeof record.content.tool !== 'string') return null;
  }
  if (record.reward !== undefined && (!object(record.reward) || !Number.isSafeInteger(record.reward.amount) || record.reward.amount < 0 || Object.keys(record.reward).some(key => key !== 'amount'))) return null;
  const github = record.github;
  if (!object(github)) return null;
  if (typeof github.repository !== 'string' || !/^[A-Za-z\d_.-]+\/[A-Za-z\d_.-]+$/.test(github.repository) || typeof github.commit !== 'string' || !sha.test(github.commit)) return null;
  if (typeof github.body !== 'string') return null;
  if (typeof github.branch !== 'string' || !/^[\x21-\x7e]{1,120}$/.test(github.branch) || github.branch.includes('..')) return null;
  return record;
};

export function loadRecord(repoRoot: string, id: string): BountyRecord {
  const stored = readStored(repoRoot, id);
  if (stored.state === 'missing') {
    // BT102: a bounty another copy posted becomes a record once GitHub agrees with it, or the read refuses by name.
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

export function listRecords(repoRoot: string): ListedBounty[] {
  return allRecords(repoRoot);
}

export function openRecords(repoRoot: string): BountyRecord[] {
  return listRecords(repoRoot).flatMap(entry => entry.record !== null && isOpenStage(entry.record.stage) ? [entry.record] : []);
}
