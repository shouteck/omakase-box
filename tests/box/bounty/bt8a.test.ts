import { postToGitHub, statusGitHub } from './github-solver.js';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { changeConfig, closeBounty, finalizeBounty, loadRecord, loadSettings, loadState, planBounty, postBounty, renderConfig, renderStatus, renderSummary, repositoryIdentity, settingsFile } from '../../../packages/box-bounty/index.js';
import { CLI_DIST, git, makeRepo, readRecordRaw, runRoot, write, writeRecordRaw } from './support.js';
import { fixture, postedFixture, refused, withoutGh, prHead, commitFor } from './github-fixture.js';

function repo(address = 'owner/project'): string {
  const root = makeRepo({ 'app.txt': 'broken\n', 'TASK.md': 'repair it\n' });
  git(root, ['remote', 'add', 'origin', `https://github.com/${address}${address.toLowerCase().endsWith('.git') ? '' : '.git'}`]);
  return root;
}
function draft(root: string) {
  return finalizeBounty(planBounty({ repoPath: root, taskPath: join(root, 'TASK.md'), why: 'another pair of eyes', title: 'repair', }));
}
const cli = (root: string, ...args: string[]) => spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args], { cwd: root, encoding: 'utf8', env: process.env, timeout: 30000 });
const saved = () => existsSync(settingsFile()) ? readFileSync(settingsFile(), 'utf8') : null;
const oldLevel = (bounty: string) => ({ bounty, at: '2026-10-13T00:00:00.000Z', changes: [] });

describe('a usual reward names its repository explicitly', () => {
  it('sets the usual reward of an address outside its checkout, and refuses bad addresses without writes', () => {
    const root = repo();
    changeConfig(root, 'set', 'reward', '10', undefined, 'owner/shop');
    expect(loadSettings().repositories['owner/shop']?.reward?.amount).toBe(10);
    const before = saved();
    for (const name of ['junk', 'github.example/owner/shop', 'https://github.com.example/owner/shop', 'owner/shop extra']) {
      refused(() => changeConfig(root, 'set', 'reward', '10', undefined, name), 'repository-address-invalid');
    }
    expect(saved()).toBe(before);
  });
});

describe('old owner verbs through the built CLI', () => {
  it.each(['setup', 'allow', 'ask', 'off', 'on', 'answer', 'summary'])('old owner %s is refused before settings or GitHub calls', verb => {
    const root = repo();
    const before = saved();
    const run = cli(root, 'owner', verb);
    expect(run.status).toBe(3);
    expect(run.stderr).toContain('command-removed');
    expect(run.stderr).toContain('next: omakase-box');
    expect(saved()).toBe(before);
  });
  // @guards O3
  it('stray arguments and unknown or hard-stop settings are named refusals with no write', () => {
    const root = repo();
    // BT18: unknown options and extra words are usage errors (exit 2) that
    // name what was wrong; bad addresses and unknown or hard-stop settings
    // stay named refusals (exit 3). Every case writes nothing.
    for (const [args, status, needle] of [
      [['allow', 'owner/project', 'stray'], 3, 'command-removed'],
      [['allow', '--yes'], 3, 'command-removed'],
      [['deny', 'junk'], 3, 'command-removed'],
      [['config', 'set', 'unknown', 'true'], 3, 'refused'],
      [['config', 'set', 'never-ship', 'false'], 3, 'refused']
    ] as const) {
      const run = cli(root, ...args);
      expect(run.status).toBe(status);
      expect(run.stderr).toContain(needle);
      expect(saved()).toBeNull();
    }
  });
});

it('closing a waiting bounty twice stays a named terminal outcome', () => {
  const root = repo(), { id } = draft(root);
  expect(closeBounty(root, id).outcome).toBe('withdrawn');
  const again = cli(root, 'close', id);
  expect(again.status).toBe(0);
  expect(again.stdout).toContain('already ended');
  expect(again.stdout).toContain('the job it came from: repair');
});

it('GitHub account and API calls pin github.com despite a different GH_HOST', () => fixture(({ repo: root, id, state }) => {
  const before = process.env.GH_HOST;
  process.env.GH_HOST = 'another.example';
  try { postBounty(root, id, 'github'); }
  finally { if (before === undefined) delete process.env.GH_HOST; else process.env.GH_HOST = before; }
  const calls = state().calls.filter(args => args[0] === 'api' || args[0] === 'auth');
  expect(calls.length).toBeGreaterThan(0);
  expect(calls.every(args => args[args.indexOf('--hostname') + 1] === 'github.com')).toBe(true);
}));


it('a stranger merge notice names the commit once per repository and status retains it', () => postedFixture(({ repo: root, id, waitingPr }) => {
  const first = cli(root, 'apply', id, '1', commitFor(root, id, Number(1)) ?? '');
  expect(first.status).toBe(0);
  expect(first.stdout).toContain('Tell the owner in your closing message');
  expect(first.stdout).toContain('a solution written by someone outside was merged');
  const merge = git(root, ['rev-parse', 'HEAD']);
  expect(first.stdout).toContain(merge);
  expect(git(root, ['merge-base', '--is-ancestor', waitingPr, 'HEAD'])).toBe('');
  expect(cli(root, 'apply', id, '1', commitFor(root, id, Number(1)) ?? '').stdout).not.toContain('Tell the owner');
  expect(statusGitHub(root)).toContain(`first outside solution merged in owner/project: commit ${merge}`);
  expect(loadState().firstMerges['owner/project']?.commit).toBe(merge);
}, { prAuthor: 'solver' }));
