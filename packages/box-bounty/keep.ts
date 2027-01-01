// The bounties this process holds: read from GitHub by each command and kept in its memory alone. Nothing of a bounty is
// written to this computer; the lock of a command that changes one is (bounty-file.ts).
import { atCommandStart } from './git.js';
import { bountyFolder, withBountyLock } from './bounty-file.js';
import type { BountyRecord, ListedBounty } from './record.js';

let codec: ((parsed: unknown) => BountyRecord | null) | undefined;
export function setStoreCodec(validate: (parsed: unknown) => BountyRecord | null): void { codec = validate; }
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

export interface StoredRead {
  readonly record: BountyRecord | null;
  readonly state: 'ok' | 'missing';
}

const parse = (id: string, text: string): BountyRecord | null => {
  try {
    const record = wired()(JSON.parse(text));
    return record !== null && record.id === id ? record : null;
  } catch { return null; }
};

export function readStored(root: string, id: string): StoredRead {
  const held = remembered(folderOf(root)).get(id);
  const record = held === undefined ? null : parse(id, held);
  return record === null ? { record: null, state: 'missing' } : { record, state: 'ok' };
}

export const storedRaw = (root: string, id: string): string | null => {
  const { record } = readStored(root, id);
  return record === null ? null : `${JSON.stringify(record, null, 2)}\n`;
};

export function writeStored(root: string, record: BountyRecord): void {
  remembered(folderOf(root)).set(record.id, JSON.stringify(record));
}

export function forgetRecord(root: string, id: string): void { remembered(folderOf(root)).delete(id); }

export const recordIds = (root: string): string[] => [...remembered(folderOf(root)).keys()].sort();

export const recordExists = (root: string, id: string): boolean => readStored(root, id).state !== 'missing';

/** Every bounty this process holds. */
export function allRecords(root: string): ListedBounty[] {
  return recordIds(root)
    .flatMap((id): ListedBounty[] => {
      const { record } = readStored(root, id);
      return record === null ? [] : [{ record }];
    })
    .sort((a, b) => a.record.createdAt.localeCompare(b.record.createdAt));
}

export const locked = <T>(root: string, id: string, work: () => T, what?: string): T => /^bt-[a-f\d]{12}$/.test(id) ? withBountyLock(folderOf(root), id, work, what) : work();
