// What this computer keeps of a bounty: one file, only while its work is unfinished (bounty-file.ts). Every other bounty is
// read from GitHub each time and lives in this process's memory alone.
import { atCommandStart, git, gitOutcome } from './git.js';
import { bountyFileIds, bountyFolder, readBountyFile, removeBountyFile, unreadable, withBountyLock, writeBountyFile } from './bounty-file.js';
import { publicationRef } from './refs.js';
import type { BountyRecord, ListedBounty } from './record.js';

let codec: { readonly validate: (parsed: unknown) => BountyRecord | null; readonly isOpen: (stage: string) => boolean } | undefined;
export function setStoreCodec(next: { readonly validate: (parsed: unknown) => BountyRecord | null; readonly isOpen: (stage: string) => boolean }): void { codec = next; }
const wired = (): NonNullable<typeof codec> => {
  if (codec === undefined) throw new Error('box-bounty wiring: kept records are checked through record.ts — import the package index');
  return codec;
};

const folders = new Map<string, string>();
const folderOf = (root: string): string => {
  let folder = folders.get(root);
  if (folder === undefined) { folder = bountyFolder(root); folders.set(root, folder); }
  return folder;
};

/** By folder, so every worktree of a clone reads the same. */
const memory = new Map<string, Map<string, string>>();
const remembered = (folder: string): Map<string, string> => {
  let records = memory.get(folder);
  if (records === undefined) { records = new Map(); memory.set(folder, records); }
  return records;
};

/** A process of the command line is one command. A process that runs several (a test) forgets what it read between them. */
export function forgetRecords(): void { memory.clear(); folders.clear(); }
atCommandStart(forgetRecords);

// The work is unfinished: a draft, a post that stopped, or an apply or close whose part on GitHub is not done.
function unfinished(record: BountyRecord): boolean {
  const publication = record.github;
  const open = wired().isOpen(record.stage);
  if (publication === undefined) return open;
  // A block that could not be rewritten is GitHub work still to do: `close` run again writes it.
  if (publication.pending !== null || publication.formatRepair === 'update-failed') return true;
  return open ? publication.state !== 'posted' || record.stage === 'drafted' : publication.state !== 'closed';
}

// What GitHub said about an open bounty is read again each time and never written.
const READ_EACH_TIME = ['outside', 'questions', 'availablePullRequests', 'formatRead', 'formatReadAt', 'formatUnavailableAt', 'unavailableAt', 'unavailableReason'] as const;
function kept(record: BountyRecord): Record<string, unknown> {
  if (record.github === undefined) return record as unknown as Record<string, unknown>;
  const publication: Record<string, unknown> = { ...record.github };
  for (const name of READ_EACH_TIME) delete publication[name];
  return { ...record, github: publication };
}

export interface StoredRead {
  readonly record: BountyRecord | null;
  readonly state: 'ok' | 'corrupt' | 'missing';
  /** Of an unreadable file, so it can be named. */
  readonly path?: string;
}

const parse = (id: string, text: string): BountyRecord | null => {
  try {
    const record = wired().validate(JSON.parse(text));
    return record !== null && record.id === id ? record : null;
  } catch { return null; }
};

export function readStored(root: string, id: string): StoredRead {
  if (!/^bt-[a-f\d]{12}$/.test(id)) return { record: null, state: 'missing' };
  const folder = folderOf(root);
  const held = remembered(folder).get(id);
  if (held !== undefined) return { record: parse(id, held), state: 'ok' };
  const file = readBountyFile(folder, id);
  if (file.state === 'missing') return { record: null, state: 'missing' };
  const record = file.state === 'read' ? parse(id, JSON.stringify(file.value)) : null;
  return record === null ? { record: null, state: 'corrupt', path: file.path } : { record, state: 'ok' };
}

export const storedRaw = (root: string, id: string): string | null => {
  const { record } = readStored(root, id);
  return record === null ? null : `${JSON.stringify(record, null, 2)}\n`;
};

/** Memory always; the file while the work is unfinished, and no file once it is done. */
export function writeStored(root: string, record: BountyRecord): void {
  const folder = folderOf(root);
  const before = readBountyFile(folder, record.id);
  if (unfinished(record)) writeBountyFile(folder, record.id, kept(record));
  else if (before.state !== 'missing') {
    removeBountyFile(folder, record.id);
    // A ref held the commit of a post while there was a file to finish it from.
    if (before.state === 'read' && wasAPost(before.value)) dropPostedRef(root, record.id);
  }
  remembered(folder).set(record.id, JSON.stringify(record));
}

const wasAPost = (value: Record<string, unknown>): boolean =>
  value['github'] !== undefined && Array.isArray(value['events']) && !value['events'].some(event => (event as { stage?: unknown }).stage === 'posted');

function dropPostedRef(root: string, id: string): void {
  if (gitOutcome(root, ['rev-parse', '-q', '--verify', publicationRef(id)]).status === 0) git(root, ['update-ref', '-d', publicationRef(id)]);
}

export function dropStored(root: string, id: string): void {
  const folder = folderOf(root);
  removeBountyFile(folder, id);
  remembered(folder).delete(id);
}

export function forgetRecord(root: string, id: string): void { remembered(folderOf(root)).delete(id); }

export function recordIds(root: string): string[] {
  const folder = folderOf(root);
  return [...new Set([...bountyFileIds(folder), ...remembered(folder).keys()])].sort();
}

export const recordExists = (root: string, id: string): boolean => readStored(root, id).state !== 'missing';

/** Every bounty this process holds or this clone keeps a file of; an unreadable file is listed with its path. */
export function allRecords(root: string): ListedBounty[] {
  return recordIds(root)
    .map((id): ListedBounty => {
      const read = readStored(root, id);
      return { record: read.record, file: read.record === null ? read.path ?? `${id}.json` : `${id}.json` };
    })
    .sort((a, b) => (a.record?.createdAt ?? a.file).localeCompare(b.record?.createdAt ?? b.file));
}

export function refuseUnreadable(root: string, id: string): void {
  const read = readStored(root, id);
  if (read.state === 'corrupt') throw unreadable(read.path ?? `${id}.json`);
}

export const locked = <T>(root: string, id: string, work: () => T): T => /^bt-[a-f\d]{12}$/.test(id) ? withBountyLock(folderOf(root), id, work) : work();
