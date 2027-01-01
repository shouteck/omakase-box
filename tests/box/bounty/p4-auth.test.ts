// P4: the GitHub CLI is the one way to sign in, and Git uses the same account. Without gh one refusal and nothing sent; a
// GH_TOKEN is gh's to read and lands in no argument, file or output; a Git call to github.com asks gh's credential helper
// and no other. MARK is a made-up token.
import childProcess, { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeStores, postBounty, submitTaken, takeBounty } from '../../../packages/box-bounty/index.js';
import { gitCredentialEnvironment } from '../../../packages/box-bounty/github-auth.js';
import { unpostedFixture, withoutGh } from './github-fixture.js';
import { git, makeRepo, runRoot, testHome, write } from './support.js';
import { bountyFolder } from '../../../packages/box-bounty/index.js';
import { scratchHomePerTest } from './scratch-home.js';
import { setBoardAddress } from './test-env.js';
scratchHomePerTest('p4-auth');

const MARK = ['ghp', 'p4marker0000000000000000000000000'].join('_');

// The website take reads, as a stand-in on this computer.
let folder: string;
let board: string;
let server: ChildProcess;
beforeAll(async () => {
  folder = runRoot('p4-board');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'routes.json'), '{}');
  server = spawn(process.execPath, [fileURLToPath(new URL('./board-standin.cjs', import.meta.url)), folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
});
afterAll(() => { server.kill(); });

function withEnv<T>(values: Record<string, string>, run: () => T): T {
  const before = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  Object.assign(process.env, values);
  try { return run(); }
  finally {
    for (const [key, value] of Object.entries(before)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
}

interface Child { readonly program: string; readonly args: readonly string[]; readonly env: NodeJS.ProcessEnv }
/** Every child the tool starts during `run`. */
function spawned(children: Child[], run: () => void): void {
  const inner = childProcess.spawnSync;
  childProcess.spawnSync = new Proxy(inner, {
    apply(target, receiver, args) {
      const options = (args[2] ?? {}) as { env?: NodeJS.ProcessEnv };
      children.push({ program: String(args[0]), args: Array.isArray(args[1]) ? args[1].map(String) : [], env: options.env ?? process.env });
      return Reflect.apply(target, receiver, args);
    }
  });
  syncBuiltinESMExports();
  try { run(); }
  finally { childProcess.spawnSync = inner; syncBuiltinESMExports(); }
}

/** The files under these folders that hold the text. */
function holding(text: string, ...roots: string[]): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (readFileSync(full).includes(text)) found.push(full);
    }
  };
  roots.forEach(walk);
  return found;
}

describe('P4: the GitHub CLI is required', { timeout: 120000 }, () => {
  // @guards PL1
  it('without gh, with or without a token: one refusal, nothing sent, nothing kept', () => unpostedFixture(({ repo, bare, state }) => {
    const calls = state().calls.length;
    const said: string[] = [];
    withoutGh(() => {
      for (const env of [{}, { GH_TOKEN: MARK }]) withEnv(env, () => {
        try { postBounty({ root: repo, taskPath: join(repo, 'TASK.md'), reward: '1' }); }
        catch (error) { said.push(`${(error as { reason?: string }).reason}: ${(error as Error).message}`); }
      });
    });
    expect(said).toHaveLength(2);
    expect(said[1]).toBe(said[0]);
    expect(said[0]).toMatch(/^github-cli-missing: GitHub CLI gh 2\.0 or later, signed in, is required/);
    expect(said[0]).not.toContain('GH_TOKEN');
    expect(state().calls.length).toBe(calls);
    expect(state().issues).toEqual([]);
    expect(git(bare, ['for-each-ref', 'refs/heads/box-bounty'])).toBe('');
    expect(existsSync(bountyFolder(repo))).toBe(false);
  }));

  // @guards PL7
  it('with gh and GH_TOKEN, posting and submitting work and the token is in no argument, file or output', () => unpostedFixture(({ repo, bare, scratch, update }) => {
    const children: Child[] = [];
    const printed: string[] = [];
    // Only the tool's own children are watched: the test's own Git calls run between.
    const tool = <T>(run: () => T): T => { let result: T | undefined; spawned(children, () => { result = run(); }); return result!; };
    withEnv({ GH_TOKEN: MARK }, () => {
      const posted = tool(() => postBounty({ root: repo, taskPath: join(repo, 'TASK.md'), reward: '1' }));
      if (posted.outcome !== 'posted') throw new Error(posted.outcome);
      const { id } = posted.record;
      update({ account: 'solver' });
      setBoardAddress(board);
      writeFileSync(join(folder, 'routes.json'), JSON.stringify({ [`/bounties/${id}.json`]: { status: 200, body: { bounty: { id, poster_says: { title: 'Repair app' }, state: 'open', reward: { amount: 1 }, automatic_payment: true, poster: 'owner', repository: { name: 'owner/project' }, issue_number: 1, answer: { branch: `box-bounty/${id}`, base_commit: git(bare, ['rev-parse', `refs/heads/box-bounty/${id}`]) }, solutions: { total: 0 }, payment: { state: 'nothing-owed' }, solution_list: [], accepted: null } } } }));
      const taken = tool(() => takeBounty(id));
      if (taken.kind !== 'taken') throw new Error(taken.kind);
      write(taken.workspace, 'app.txt', 'fixed\n');
      git(taken.workspace, ['commit', '-qam', 'Fix app.txt']);
      printed.push(JSON.stringify(posted), JSON.stringify(taken), tool(() => submitTaken(id)));
      closeStores();
      setBoardAddress('');
    });
    expect(printed.at(-1)).toMatch(/^Submitted: #\d+/);
    expect(printed.join('\n')).not.toContain(MARK);
    expect(holding(MARK, repo, bare, scratch, testHome, process.env['HOME']!)).toEqual([]);
    expect(children.filter(child => child.args.some(arg => arg.includes(MARK)))).toEqual([]);
    const gits = children.filter(child => /(^|[\\/])git(\.exe)?$/i.test(child.program));
    const remote = gits.filter(child => child.args.some(arg => arg.startsWith('https://github.com/')));
    expect(remote.length).toBeGreaterThan(0);
    // A Git call to github.com has gh's helper and the token gh reads; no other Git call has either.
    for (const child of remote) {
      expect(child.env['GH_TOKEN']).toBe(MARK);
      expect(Object.values(child.env).some(value => value?.endsWith(' auth git-credential'))).toBe(true);
    }
    for (const child of gits.filter(child => !remote.includes(child))) {
      expect(Object.values(child.env).some(value => value?.includes(MARK)), child.args.join(' ')).toBe(false);
    }
  }));
});

describe('P4: Git asks gh\'s credential helper for github.com, and no other', () => {
  // @guards PL7
  it('a helper configured anywhere else is never asked, and a path with spaces works', () => {
    const repo = makeRepo({ 'x.txt': 'x\n' });
    const scratch = runRoot('p4-helper');
    const bin = join(scratch, 'a folder with spaces');
    mkdirSync(bin, { recursive: true });
    // The stand-in gh answers `auth git-credential get`. On Windows it is node itself, which reads the script named `auth`
    // from the folder Git runs the helper in.
    if (process.platform === 'win32') {
      copyFileSync(process.execPath, join(bin, 'gh.exe'));
      write(repo, 'auth', "if (process.argv.includes('get')) process.stdout.write('username=gh\\npassword=from-gh\\n');\n");
    } else {
      writeFileSync(join(bin, 'gh'), '#!/bin/sh\n[ "$1 $2 $3" = "auth git-credential get" ] && printf \'username=gh\\npassword=from-gh\\n\'\nexit 0\n');
      chmodSync(join(bin, 'gh'), 0o755);
    }
    const trap = join(scratch, 'trap.txt').replaceAll('\\', '/');
    const other = `!f() { echo "$@" >> "${trap}"; echo username=other; echo password=WRONG; }; f`;
    git(repo, ['config', 'credential.helper', other]);
    git(repo, ['config', 'credential.https://github.com.helper', other]);
    const global = join(scratch, 'global.gitconfig');
    git(repo, ['config', '--file', global, 'credential.helper', other]);
    withEnv({ PATH: `${bin}${delimiter}${process.env['PATH'] ?? ''}`, GIT_CONFIG_GLOBAL: global, GIT_CONFIG_PARAMETERS: `'credential.helper'='${other.replaceAll("'", "'\\''")}'` }, () => {
      const env = { ...process.env, ...gitCredentialEnvironment(['push', 'https://github.com/o/r.git']) };
      const credential = (verb: string, input: string) => spawnSync('git', ['-C', repo, 'credential', verb], { input, encoding: 'utf8', env });
      const filled = credential('fill', 'protocol=https\nhost=github.com\n\n');
      expect(filled.status, filled.stderr).toBe(0);
      expect(filled.stdout).toContain('password=from-gh');
      for (const verb of ['approve', 'reject']) expect(credential(verb, filled.stdout).status).toBe(0);
      expect(gitCredentialEnvironment(['fetch', 'https://gitlab.com/o/r.git']), 'another host gets nothing').toEqual({});
      expect(gitCredentialEnvironment(['status']), 'a local call gets nothing').toEqual({});
    });
    expect(existsSync(trap), 'another helper was asked').toBe(false);
  });
});
