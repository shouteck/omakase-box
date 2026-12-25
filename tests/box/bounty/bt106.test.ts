// BT106 — the permission commands are gone. An old settings file is read and ignored, a usual reward is set on any
// repository, and apply refuses a reward another account may have edited until the amount is stated again.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyBounty, BountyRefused, changeConfig, finalizeBounty, loadRecord, loadSettings, planBounty, postBounty, repoReward, settingsFile } from '../../../packages/box-bounty/index.js';
import { readFormat, renderFormat, type BountyFormat } from '../../../packages/box-bounty/format.js';
import { fixture, postedFixture, type GhState, type GithubFixture, prHead, commitFor } from './github-fixture.js';
import { CLI_DIST, git, makeRepo, runRoot } from './support.js';

const OLD_SETTINGS = {
  kind: 'box-owner-settings',
  default: { bounty: 'off', at: '2026-10-01T00:00:00.000Z', changes: [] },
  repositories: {
    'owner/project': { bounty: 'allowed', at: '2026-10-02T00:00:00.000Z', changes: [{ bounty: 'allowed', at: '2026-10-02T00:00:00.000Z' }] },
    'owner/asked': { bounty: 'ask', at: '2026-10-03T00:00:00.000Z', changes: [] },
    'owner/off': { bounty: 'off', at: '2026-10-04T00:00:00.000Z', changes: [] },
    'owner/denied': { bounty: null, at: '2026-10-05T00:00:00.000Z', changes: [] }
  }
};

describe('an old settings file is read and blocks nothing', () => {
// @guards P4
  it('reads without error, is not rewritten by reading, and create, post and config set reward still work', () => fixture(({ repo, id }) => {
    writeFileSync(settingsFile(), JSON.stringify(OLD_SETTINGS));
    const before = readFileSync(settingsFile(), 'utf8');
    expect(() => loadSettings()).not.toThrow();
    expect(readFileSync(settingsFile(), 'utf8')).toBe(before);
    expect(postBounty(repo, id, 'github').record.stage).toBe('posted');
    changeConfig(repo, 'set', 'reward', '10');
    expect(repoReward(repo)).toEqual({ amount: 10 });
  }));

  it('a denied or off entry for another repository blocks nothing here', () => {
    const root = makeRepo({ 'app.txt': 'broken\n', 'TASK.md': 'repair it\n' });
    git(root, ['remote', 'add', 'origin', 'https://github.com/owner/denied.git']);
    writeFileSync(settingsFile(), JSON.stringify(OLD_SETTINGS));
    const draft = finalizeBounty(planBounty({ repoPath: root, taskPath: join(root, 'TASK.md'), why: 'another pair of eyes', title: 'repair' }));
    expect(draft.id).toMatch(/^bt-/);
    changeConfig(root, 'set', 'reward', '7');
    expect(repoReward(root)).toEqual({ amount: 7 });
  });
});

// apply: a reward another account edited is not the owner's promise until its amount is stated again.
type Issue = GhState['issues'][number];
const changeIssue = (world: GithubFixture, change: (issue: Issue) => Partial<Issue>) =>
  world.update({ issues: world.state().issues.map((issue, index) => index === 0 ? { ...issue, ...change(issue) } : issue) });
const withReward = (body: string, amount: number): string => {
  const read = readFormat(body);
  if (read.kind !== 'present') throw new Error('the fixture issue has no format block');
  const change: Partial<BountyFormat> = { schemaVersion: 2, reward: { amount, currency: 'USD' } };
  return body.slice(0, read.start) + renderFormat({ ...read.value, ...change });
};
const refusalOf = (action: () => unknown): BountyRefused => {
  try { action(); } catch (error) { if (error instanceof BountyRefused) return error; throw error; }
  throw new Error('expected a refusal');
};
const freshClone = (world: GithubFixture) => {
  for (const ref of git(world.bare, ['for-each-ref', '--format=%(refname)', 'refs/box-bounty-records/']).split('\n').filter(line => line !== '')) git(world.bare, ['update-ref', '-d', ref]);
  git(world.bare, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  const repo = join(runRoot('bt106-clone'), 'repo');
  execFileSync('git', ['-c', `safe.directory=${world.bare}`, 'clone', '-q', '--no-local', world.bare, repo], { encoding: 'utf8', stdio: 'pipe' });
  git(repo, ['remote', 'set-url', 'origin', 'git@github.com:owner/project.git']);
  const cli = (...args: string[]) => spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args], { cwd: repo, encoding: 'utf8', env: process.env, timeout: 60000 });
  return { repo, cli };
};

describe('apply refuses a reward another account edited, before anything moves', () => {
  it('reward-edited names the present amount; a stated amount must equal it', () => postedFixture(world => {
    changeIssue(world, issue => ({ body: withReward(issue.body, 25), editedBy: ['owner', 'collaborator'] }));
    const copy = freshClone(world);
    changeIssue(world, issue => ({ body: withReward(issue.body, 900) }));
    const first = refusalOf(() => applyBounty(copy.repo, world.id, 1, { commit: commitFor(copy.repo, world.id, Number(1)) ?? '' }));
    expect(first.reason).toBe('reward-edited');
    expect(first.message).toContain('another account edited this bounty; it now promises $900');
    expect(first.message).toContain(`next: omakase-box apply ${world.id} 1 ${commitFor(copy.repo, world.id, 1)} --reward 900`);
    const other = refusalOf(() => applyBounty(copy.repo, world.id, 1, { reward: '25', commit: commitFor(copy.repo, world.id, 1) ?? '' }));
    expect(other.reason).toBe('reward-edited');
    expect(other.message).toContain('$900');
    expect(loadRecord(copy.repo, world.id).stage).not.toBe('applied');
    expect(world.state().prs[0]!.merged).not.toBe(true);
  }, { prAuthor: 'solver1' }));
});
