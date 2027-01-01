// The lock a command holds while it changes a bounty, in <git-common-dir>/omakase-box, so every worktree of a clone sees
// the same.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { BountyRefused } from './errors.js';
import { gitOutcome } from './git.js';

const ID = /^bt-[a-f\d]{12}$/;

export function bountyFolder(root: string): string {
  const common = gitOutcome(root, ['rev-parse', '--git-common-dir']);
  if (common.status !== 0 || common.stdout.trim() === '') throw new BountyRefused('not-a-repository', `${root} is not inside a Git checkout`);
  return join(resolve(root, common.stdout.trim()), 'omakase-box');
}

const fileOf = (folder: string, id: string): string => {
  if (!ID.test(id)) throw new BountyRefused('bounty-id-invalid', 'that is not a bounty id; nothing was changed');
  return join(folder, `${id}.json`);
};

const writeFailed = (path: string, error: unknown): BountyRefused =>
  new BountyRefused('record-write-failed', `${path} could not be written (${(error as NodeJS.ErrnoException).code ?? 'error'})`);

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
      if (runs(pid)) throw new BountyRefused('bounty-busy', `another omakase-box command (process ${pid}) is changing ${what}; nothing was done (lock: ${join(folder, name)})`);
      rmSync(join(folder, name), { force: true });
    }
    return work();
  } finally {
    held.delete(own);
    rmSync(own, { force: true });
  }
}
