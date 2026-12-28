import { closeGitHub, post, statusGitHub } from './github-solver.js';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadRecord, postBounty, renderStatus, repositoryIdentity } from '../../../packages/box-bounty/index.js';
import { CLI_DIST, git, makeRepo, readRecordRaw, runRoot, write, writeRecordRaw } from './support.js';
import { postedFixture, unpostedFixture, refused, withoutGh, prHead, commitFor } from './github-fixture.js';

function repo(address = 'owner/project'): string {
  const root = makeRepo({ 'app.txt': 'broken\n', 'TASK.md': 'repair it\n' });
  git(root, ['remote', 'add', 'origin', `https://github.com/${address}${address.toLowerCase().endsWith('.git') ? '' : '.git'}`]);
  return root;
}
const cli = (root: string, ...args: string[]) => spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args], { cwd: root, encoding: 'utf8', env: process.env, timeout: 30000 });

describe('old owner verbs through the built CLI', () => {
  it.each([['owner', 'setup'], ['owner', 'allow'], ['allow', 'owner/project', 'stray'], ['allow', '--yes'], ['deny', 'junk'], ['config', 'set', 'never-ship', 'false']])('%s %s is an unknown command: one usage line', (...args) => {
    const run = cli(repo(), ...args.filter(arg => arg !== undefined) as string[]);
    expect(run.status).toBe(2);
    expect(run.stderr).toBe('omakase-box help lists the commands\n');
  });
});

it('closing a bounty twice: nothing of it is kept, so a second close with GitHub out of reach refuses by name', () => {
  const root = repo(), { id } = post(root, { title: 'repair' });
  expect(closeGitHub(root, id).outcome).toBe('withdrawn');
  const again = cli(root, 'close', id);
  expect(again.status).toBe(3);
  // With no gh on this machine the refusal is the failed read's own reason.
  expect(again.stderr).toMatch(new RegExp(`close refused \\((unknown-bounty|github-[a-z-]+)\\): .*${id}`));
});

it('GitHub account and API calls pin github.com despite a different GH_HOST', () => unpostedFixture(({ repo: root, state }) => {
  const before = process.env.GH_HOST;
  process.env.GH_HOST = 'another.example';
  try { postBounty({ root, taskPath: join(root, 'TASK.md'), reward: '1' }); }
  finally { if (before === undefined) delete process.env.GH_HOST; else process.env.GH_HOST = before; }
  const calls = state().calls.filter(args => args[0] === 'api' || args[0] === 'auth');
  expect(calls.length).toBeGreaterThan(0);
  expect(calls.every(args => args[args.indexOf('--hostname') + 1] === 'github.com')).toBe(true);
}));
