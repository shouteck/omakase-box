// K85: a shared master world is built once per machine and run, then only read. Each test still gets its own clone
// (github-fixture.ts cloneWorld); nothing a test writes reaches the master, and the master is never handed out half built.
//
// The folder is named by the build's name and a hash of everything the build reads: the tool build (one bundled file),
// the fixture and support sources that make the world, the build's options, the Node version and the CI run. A new
// CI run therefore never reuses an earlier run's folder.
//
// Build protocol (the folder is written in place, because the world records its own absolute paths):
//   1. The first process to make `<folder>.lock` builds the world into `<folder>`, every folder it makes registered
//      under that root (underSharedRoot), not for removal at exit.
//   2. `complete.json` is written last; only then can any reader use the folder. A build that throws writes
//      `failed.txt` instead and releases the lock.
//   3. Other processes wait for the lock to go, then read `complete.json`, or throw the build's own error from
//      `failed.txt`. A lock still held after LOCK_WAIT_MS fails the test with a timeout error; it is never ignored.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { CLI_DIST, ROOT, underSharedRoot } from './support.js';

const LOCK_WAIT_MS = 300_000;
const SOURCES = [
  'tests/box/bounty/github-fixture.ts',
  'tests/box/bounty/support.ts',
  'tests/box/bounty/remove-tree.ts',
  'tests/box/bounty/master-cache.ts',
];

const memo = new Map<string, unknown>();

export function masterKey(extra: unknown): string {
  const hash = createHash('sha256');
  hash.update(readFileSync(CLI_DIST));
  for (const rel of SOURCES) hash.update(readFileSync(join(ROOT, rel)));
  hash.update(JSON.stringify(extra));
  hash.update(`${process.version}|${process.platform}|${process.arch}`);
  hash.update(`${process.env['GITHUB_RUN_ID'] ?? 'local'}|${process.env['GITHUB_RUN_ATTEMPT'] ?? ''}`);
  return hash.digest('hex').slice(0, 24);
}

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function cacheRoot(): string {
  return realpathSync.native(tmpdir());
}

export function masterFolder(name: string, extra: unknown): string {
  return join(cacheRoot(), 'box-k85-masters', `${name}-${masterKey({ name, extra })}`);
}

// Build `name` once per machine for these `extra` inputs and return what it built. The value must be JSON.
export function sharedMaster<T>(name: string, extra: unknown, build: () => T): T {
  const folder = masterFolder(name, extra);
  const memoKey = folder;
  if (memo.has(memoKey)) return memo.get(memoKey) as T;
  const complete = join(folder, 'complete.json');
  const failed = join(folder, 'failed.txt');
  const lock = `${folder}.lock`;
  const started = Date.now();
  for (;;) {
    if (existsSync(complete)) {
      const value = JSON.parse(readFileSync(complete, 'utf8')) as T;
      memo.set(memoKey, value);
      return value;
    }
    if (existsSync(failed)) throw new Error(`shared ${name} world failed to build in another test: ${readFileSync(failed, 'utf8')}`);
    mkdirSync(dirname(folder), { recursive: true });
    try {
      mkdirSync(lock, { recursive: false });
    } catch (error) {
      // Only "already held" means wait; any other fault is the test's own error.
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (Date.now() - started > LOCK_WAIT_MS) throw new Error(`shared ${name} world still being built after ${LOCK_WAIT_MS} ms; its lock is ${lock}`);
      sleep(50);
      continue;
    }
    try {
      // A partial folder from an earlier crashed build can never be used; clear it under the lock.
      rmSync(folder, { recursive: true, force: true });
      mkdirSync(folder, { recursive: true });
      const value = underSharedRoot(folder, build);
      writeFileSync(complete, JSON.stringify(value));
      memo.set(memoKey, value);
      return value;
    } catch (error) {
      writeFileSync(failed, error instanceof Error ? `${error.message}` : String(error));
      throw error;
    } finally {
      rmSync(lock, { recursive: true, force: true });
    }
  }
}
