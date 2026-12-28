// One JSON file per unfinished bounty. The caller names the folder, <git-common-dir>/omakase-box, so every worktree of a
// clone sees the same. A write is a temporary file renamed into place. A command that changes a bounty holds its lock.
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { BountyRefused } from './errors.js';
import { gitOutcome } from './git.js';

const ID = /^bt-[a-f\d]{12}$/;
const RENAME_MS = 1_000;

export function bountyFolder(root: string): string {
  const common = gitOutcome(root, ['rev-parse', '--git-common-dir']);
  if (common.status !== 0 || common.stdout.trim() === '') throw new BountyRefused('not-a-repository', `${root} is not inside a Git checkout; next: run the command inside one`);
  return join(resolve(root, common.stdout.trim()), 'omakase-box');
}

const fileOf = (folder: string, id: string): string => {
  if (!ID.test(id)) throw new BountyRefused('bounty-id-invalid', 'that is not a bounty id; nothing was changed; next: omakase-box status');
  return join(folder, `${id}.json`);
};

export type BountyFile =
  | { readonly state: 'missing' }
  | { readonly state: 'unreadable'; readonly path: string }
  | { readonly state: 'read'; readonly path: string; readonly value: Record<string, unknown> };

/** A file that does not read, or that names another bounty, is unreadable: it is named and left as it is. */
export function readBountyFile(folder: string, id: string): BountyFile {
  const path = fileOf(folder, id);
  let text: string;
  try { text = readFileSync(path, 'utf8'); }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { state: 'missing' } : { state: 'unreadable', path }; }
  try {
    const value: unknown = JSON.parse(text);
    if (value !== null && typeof value === 'object' && !Array.isArray(value) && (value as Record<string, unknown>)['id'] === id) return { state: 'read', path, value: value as Record<string, unknown> };
  } catch { /* not JSON */ }
  return { state: 'unreadable', path };
}

export const unreadable = (path: string): BountyRefused =>
  new BountyRefused('record-corrupt', `${path} does not read; it was left as it is; next: repair or move that file, then run the command again`);

const writeFailed = (path: string, error: unknown): BountyRefused =>
  new BountyRefused('record-write-failed', `${path} could not be written (${(error as NodeJS.ErrnoException).code ?? 'error'}); next: make that folder writable, then run the command again`);

export function writeBountyFile(folder: string, id: string, value: Readonly<Record<string, unknown>>): void {
  const current = readBountyFile(folder, id);
  if (current.state === 'unreadable') throw unreadable(current.path);
  const path = fileOf(folder, id);
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    chmodSync(temporary, 0o600);
    // On Windows a rename fails while another process holds the target open, so it is tried again for about a second.
    for (const giveUp = Date.now() + RENAME_MS; ;) {
      try { renameSync(temporary, path); return; }
      catch (error) {
        if (Date.now() >= giveUp) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
    }
  } catch (error) {
    try { rmSync(temporary, { force: true }); } catch { /* the refusal below is the news */ }
    throw writeFailed(path, error);
  }
}

export function removeBountyFile(folder: string, id: string): void {
  const current = readBountyFile(folder, id);
  if (current.state === 'unreadable') throw unreadable(current.path);
  try { rmSync(fileOf(folder, id), { force: true }); }
  catch (error) { throw writeFailed(fileOf(folder, id), error); }
}

export const bountyFileIds = (folder: string): string[] => existsSync(folder)
  ? readdirSync(folder).flatMap(name => /^(bt-[a-f\d]{12})\.json$/.exec(name)?.[1] ?? []).sort()
  : [];

const runs = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
};

const held = new Set<string>();

/**
 * Runs `work` holding the bounty's lock. Each process writes its own lock file, named with its id, and only then looks for
 * others: of two that start together at least one sees the other. A lock whose process no longer runs is removed.
 */
export function withBountyLock<T>(folder: string, id: string, work: () => T, what = id): T {
  const own = `${fileOf(folder, id)}.lock-${process.pid}`;
  if (held.has(own)) return work();
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(own, `${process.pid}\n`, { mode: 0o600 });
  } catch (error) { throw writeFailed(own, error); }
  held.add(own);
  try {
    for (const name of readdirSync(folder)) {
      if (!name.startsWith(`${id}.json.lock-`)) continue;
      const pid = Number(name.slice(`${id}.json.lock-`.length));
      if (pid === process.pid || !Number.isSafeInteger(pid) || pid < 1) continue;
      if (runs(pid)) throw new BountyRefused('bounty-busy', `another omakase-box command (process ${pid}) is changing ${what}; nothing was done; next: run the command again when it has finished. If no such command runs, remove ${join(folder, name)}`);
      rmSync(join(folder, name), { force: true });
    }
    return work();
  } finally {
    held.delete(own);
    rmSync(own, { force: true });
  }
}
