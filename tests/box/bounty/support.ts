import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeEach } from 'vitest';
import { resetRewardNext } from './test-env.js';
import { bountyFolder, closeStores, forgetRecord, recordExists as storeRecordExists, recordIds as storeRecordIds, loadRecord, repositoryIdentity, storedRaw } from '../../../packages/box-bounty/index.js';
import type { BountyRecord } from '../../../packages/box-bounty/index.js';
import { renderStatus as heldText } from '../../../packages/box-bounty/render.js';
import { statusDocument as heldDocument } from '../../../packages/box-bounty/json.js';
import { writeStored } from '../../../packages/box-bounty/keep.js';
import { removeTree } from './remove-tree.js';

// BT59: a token in the shell that runs the tests must not change what the tool does in them: with GH_TOKEN or GITHUB_TOKEN set
// and gh missing, the tool would sign in with it. The tests that use a token set their own.
delete process.env['GH_TOKEN'];
delete process.env['GITHUB_TOKEN'];

export const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
export const CLI_DIST = join(ROOT, 'packages', 'box-cli', 'dist', 'cli.js');
const BS = String.fromCharCode(92);

const runDirectories: string[] = [];
export function runRoot(label: string): string {
  // K50: the folder in its one canonical spelling, which is what the CLI hands the library (resolveRepoRoot). The
  // hosted runners spell a temp folder otherwise (GitHub's Windows: C:UsersRUNNER~1; macOS: /var, a link to
  // /private/var), and a test that gave the library the other spelling failed on them, not on this host.
  // bt64.test.ts makes its own alias spellings on purpose.
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), `box-bt1-${label}-`)));
  runDirectories.push(dir);
  return dir;
}
function cleanupOwned(): void {
  // SQLite connections are cached per checkout: they must close before the
  // folders go, or Windows refuses to delete the still-open WAL files.
  closeStores();
  // K61: a folder Windows still holds is retried for a few seconds, then left in the temp area; other faults still throw.
  for (const dir of runDirectories.splice(0)) removeTree(dir);
}
afterAll(cleanupOwned);
process.once('exit', cleanupOwned);

// No test run reads or tells the live website, and none reads or writes this computer's home folder: the tool keeps a take in
// <home folder>/omakase-box and `status` lists it. Children a test starts inherit both.
process.env['BOX_BOARD_DEFAULT'] = '';
export const testHome = runRoot('home');
process.env['HOME'] = testHome;
process.env['USERPROFILE'] = testHome;
process.env['XDG_CONFIG_HOME'] = join(testHome, '.config');
process.env['APPDATA'] = join(testHome, 'AppData', 'Roaming');
// Create's optional publication preview must never turn a standalone scratch
// fixture into a real GitHub call. Owned stand-in executables live under the
// test root and are registered only while their fixture context is active.
const networkGuard = join(runRoot('BT15-no-network'), 'guard.cjs');
writeFileSync(networkGuard, String.raw`
const cp = require('node:child_process');
const paths = require('node:path');
const original = cp.spawnSync;
cp.spawnSync = function(program, args, options) {
  const path = String(program).split(String.fromCharCode(92)).join('/');
  const values = Array.isArray(args) ? args.map(String) : [];
  const env = options && options.env ? options.env : process.env;
  const registered = env.BT15_GH_PROGRAM;
  const canonical = value => {
    const absolute = paths.resolve(value);
    return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
  };
  const ownedGh = registered !== undefined && paths.isAbsolute(String(program)) && canonical(String(program)) === canonical(registered);
  const realGh = /(?:^|\/)gh(?:\.exe|\.cmd)?$/i.test(path) && !ownedGh;
  const shellGh = /(?:^|\/)(?:cmd(?:\.exe)?|powershell(?:\.exe)?|pwsh(?:\.exe)?|sh|bash)$/i.test(path) && /\bgh(?:\.exe|\.cmd)?\b/i.test(values.join(' '));
  const realGitHub = /(?:^|\/)git(?:\.exe)?$/i.test(path) && values.some(value => ['clone', 'fetch', 'push', 'ls-remote'].includes(value)) && values.some(value => /(?:https:\/\/|git@)github\.com[\/:]/i.test(value));
  if (realGh || shellGh || realGitHub) {
    return { pid: 0, output: [null, '', 'real GitHub disabled in bounty tests'], stdout: '', stderr: 'real GitHub disabled in bounty tests', status: 1, signal: null };
  }
  return original.apply(this, arguments);
};
require('node:module').syncBuiltinESMExports();
`);
createRequire(import.meta.url)(networkGuard);
const previousNodeOptions = process.env['NODE_OPTIONS'];
process.env['NODE_OPTIONS'] = `${previousNodeOptions ?? ''} --require ${networkGuard.replaceAll('\\', '/')}`.trim();
afterAll(() => {
  if (previousNodeOptions === undefined) delete process.env['NODE_OPTIONS'];
  else process.env['NODE_OPTIONS'] = previousNodeOptions;
});
beforeEach(() => {
  resetRewardNext();
  process.env['BOX_BOARD_DEFAULT'] = '';
});
// BT106: nothing asks permission any more. A repository's entry holds its usual reward only, so "allowed" here sets a $0
// usual reward; any other word sets nothing.
export function ownerSays(repoRoot: string, decision: string, level: 'project' | 'default' = 'project'): void {
  void level;
  if (decision !== 'allowed') return;
  if (git(repoRoot, ['remote']).trim() === '') git(repoRoot, ['remote', 'add', 'origin', `https://github.com/tests/${repoRoot.split(/[\\/]/).slice(-2, -1)[0]}.git`]);
  const address = repositoryIdentity(repoRoot);
}

// A deterministic fixture identity on every call: the suite must not depend on
// the host's global config — CI runners carry none, so merge/commit/revert
// calls without their own -c died with "Committer identity unknown" there.
// `-c` applies in order, so a call site's own `-c user.name=` still wins.
export function git(repo: string, args: string[]): string {
  const result = spawnSync('git', ['-c', `safe.directory=${repo.replaceAll('\\', '/')}`, '-c', 'user.name=bt-test', '-c', 'user.email=bt-test@test.invalid', '-C', repo, ...args], { encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

export function write(repo: string, rel: string, content: string): void {
  const target = join(repo, ...rel.split('/'));
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

// A small Git repository built at run time in the OS temp folder — a fixture cannot
// carry a .git. `files` maps repo-relative posix paths to contents; everything is
// committed, then `mutate` runs against the live tree before the test drives on.
export function makeRepo(files: Record<string, string>, mutate?: (repo: string) => void): string {
  const repo = join(runRoot('repo'), 'repo');
  mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-b', 'main', '-q']);
  // Deterministic eol: scratch repos behave like a raw-bytes checkout whatever
  // the host's global autocrlf says. Tests that want autocrlf set it on the
  // repo themselves (the product code runs under the repo's own config).
  git(repo, ['config', 'core.autocrlf', 'false']);
  // A plain merge in a test runs under the owner's own Git identity; a machine that runs the suite may have none.
  git(repo, ['config', 'user.name', 'Owner']);
  git(repo, ['config', 'user.email', 'owner@test.invalid']);
  for (const [rel, content] of Object.entries(files)) write(repo, rel, content);
  git(repo, ['add', '-A']);
  git(repo, ['-c', 'user.name=bt1-test', '-c', 'user.email=bt1@test.invalid', 'commit', '-qm', 'base']);
  mutate?.(repo);
  return repo;
}

export interface RepoFingerprint {
  readonly head: string;
  readonly indexSha256: string;
  readonly status: string;
  readonly files: Record<string, string>;
}

// Byte-for-byte proof that creating a bounty changed nothing: HEAD, the real index
// bytes, `git status` and every working-tree file's content. `.box/` is excluded:
// BT2 makes create write the bounty record at `.box/bounties/<id>.json` inside the
// repository on purpose — everything else must still be untouched.
export function fingerprint(repo: string): RepoFingerprint {
  const files: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const target = join(dir, entry.name);
      if (entry.isDirectory() && entry.name !== '.git' && entry.name !== '.box') walk(target);
      else if (entry.isFile()) files[target.slice(repo.length + 1).split(BS).join('/')] = createHash('sha256').update(readFileSync(target)).digest('hex');
    }
  };
  walk(repo);
  return {
    head: git(repo, ['rev-parse', 'HEAD']),
    indexSha256: createHash('sha256').update(readFileSync(join(repo, '.git', 'index'))).digest('hex'),
    status: git(repo, ['status', '--porcelain']).split('\n').filter(line => !line.slice(3).startsWith('.box/')).join('\n'),
    files
  };
}

export function listTree(dir: string): string[] {
  const files: string[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const target = join(current, entry.name);
      if (entry.isDirectory()) walk(target);
      else files.push(target.slice(dir.length + 1).split(BS).join('/'));
    }
  };
  walk(dir);
  return files.sort();
}

// ─── Record access (BT30) ────────────────────────────────────────────────
// Tests reach a bounty record only through these helpers — this file is the
// one place under tests/box/bounty/ that names the records folder or a
// record's path (record-access.test.ts guards it). Each body does exactly
// what the call sites did; BT31 reimplements them when records leave JSON
// files, and the tests keep passing unchanged.

// The records folder's repository-relative spelling — for the few places a
// test must compare text that names it (CLI output, Git paths).
export const RECORDS_DIR_REL = '.box/bounties';
export const recordsDir = (repo: string): string => join(repo, '.box', 'bounties');
export const recordFilePath = (repo: string, id: string): string => join(bountyFolder(repo), `${id}.json`);
// A tool file that lives beside the records (OPEN, FIRST_MERGE, hook-told.json, …).
export const boxFile = (repo: string, name: string): string => join(recordsDir(repo), name);

// Nothing of a bounty is kept on the computer. These read what this process holds (a command run here leaves the bounty it
// read), else the bounty is read from GitHub, as a command reads it; writing plants what this process holds next.
export const readRecordRaw = (repo: string, id: string): string => storedRaw(repo, id) ?? JSON.stringify(loadRecord(repo, id), null, 2) + '\n';
export const readRecord = (repo: string, id: string): BountyRecord => JSON.parse(readRecordRaw(repo, id)) as BountyRecord;
export const writeRecord = (repo: string, record: BountyRecord): void => writeStored(repo, record);
export const writeRecordRaw = (repo: string, _id: string, text: string): void => writeStored(repo, JSON.parse(text) as BountyRecord);
export const recordIds = (repo: string): string[] => storeRecordIds(repo);
// `status` over records planted with writeRecordRaw. They are held in this process, and a command starts by forgetting what
// it holds, so this goes to the renderers past the index.
export function heldStatus(repo: string, args: readonly string[]): { status: number; stdout: string; stderr: string } {
  const id = args.find(arg => /^bt-/.test(arg));
  const options = id === undefined ? {} : { id };
  try {
    const stdout = args.includes('--json') ? JSON.stringify(heldDocument(repo, options, () => {})) : heldText(repo, { ...options, full: args.includes('--full') });
    return { status: 0, stdout: `${stdout}\n`, stderr: '' };
  } catch (error) { return { status: 3, stdout: '', stderr: String(error) }; }
}
export const recordExists = (repo: string, id: string): boolean => storeRecordExists(repo, id);
export const removeRecord = (repo: string, id: string): void => forgetRecord(repo, id);
export const openLine = (repo: string): string => readFileSync(boxFile(repo, 'OPEN'), 'utf8');
// Read → mutate → write back.
export const rewriteRecordRaw = (repo: string, id: string, change: (raw: Record<string, unknown>) => void): void => {
  const raw = JSON.parse(readRecordRaw(repo, id)) as Record<string, unknown>;
  change(raw);
  writeRecordRaw(repo, id, JSON.stringify(raw, null, 2) + '\n');
};

// Recreates the snapshot exactly as a later wave would, using only the repository
// and the recorded identifier: a temporary index (never the real one) + checkout-index.
export function recreateSnapshot(repo: string, commit: string): { dir: string; files: string[] } {
  const dir = join(runRoot('recreate'), 'snapshot');
  mkdirSync(dir, { recursive: true });
  const indexFile = join(runRoot('recreate-index'), 'index');
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_INDEX_FILE: indexFile };
  const run = (args: string[]) => {
    // Pin autocrlf off so recreation produces blob bytes, not this host's filter choice.
    const result = spawnSync('git', ['-c', 'core.autocrlf=false', '-C', repo, ...args], { encoding: 'utf8', env });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
    return result.stdout.trim();
  };
  run(['read-tree', commit]);
  run(['checkout-index', '-a', '--prefix=' + dir.split(BS).join('/') + '/']);
  return { dir, files: listTree(dir) };
}

