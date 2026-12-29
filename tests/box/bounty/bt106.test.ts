import { rewardNext } from './test-env.js';
// BT106 — the permission commands are gone, and accept refuses a reward another account may have edited until the amount is stated again.
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BountyRefused, loadRecord, postBounty } from '../../../packages/box-bounty/index.js';
import { acceptOnly } from './finish.js';
import { readFormat, renderFormat, type BountyFormat } from '../../../packages/box-bounty/format.js';
import { postedFixture, unpostedFixture, type GhState, type GithubFixture, prHead, commitFor } from './github-fixture.js';
import { CLI_DIST, git, runRoot } from './support.js';

describe('a post asks nothing first', () => {
  // @guards P4
  // @guards O1
  it('with nothing set on this computer, post makes the bounty', () => unpostedFixture(({ repo }) => {
    expect(postBounty({ root: repo, taskPath: join(repo, 'TASK.md'), reward: '1' }).outcome).toBe('posted');
  }));
});

// accept: a reward another account edited is not the owner's promise until its amount is stated again.
type Issue = GhState['issues'][number];
const changeIssue = (world: GithubFixture, change: (issue: Issue) => Partial<Issue>) =>
  world.update({ issues: world.state().issues.map((issue, index) => index === 0 ? { ...issue, ...change(issue) } : issue) });
const withReward = (body: string, amount: number): string => {
  const read = readFormat(body);
  if (read.kind !== 'present') throw new Error('the fixture issue has no format block');
  const change: Partial<BountyFormat> = { reward: { amount, currency: 'USD' } };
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

describe('accept refuses a reward another account edited, before anything moves', () => {
  it('reward-edited names the present amount; a stated amount must equal it', () => postedFixture(world => {
    changeIssue(world, issue => ({ body: withReward(issue.body, 25), editedBy: ['owner', 'collaborator'] }));
    const copy = freshClone(world);
    changeIssue(world, issue => ({ body: withReward(issue.body, 900) }));
    const first = refusalOf(() => acceptOnly(copy.repo, world.id, 1, { commit: commitFor(copy.repo, world.id, Number(1)) ?? '' }));
    expect(first.reason).toBe('reward-edited');
    expect(first.message).toContain('another account edited this bounty; it now promises $900');
    expect(first.message).toContain(`next: omakase-box accept ${world.id} 1 ${commitFor(copy.repo, world.id, 1)} --reward 900`);
    const other = refusalOf(() => acceptOnly(copy.repo, world.id, 1, { reward: '25', commit: commitFor(copy.repo, world.id, 1) ?? '' }));
    expect(other.reason).toBe('reward-edited');
    expect(other.message).toContain('$900');
    expect(loadRecord(copy.repo, world.id).stage).not.toBe('accepted');
    expect(world.state().prs[0]!.merged).not.toBe(true);
  }, { prAuthor: 'solver1' }));
});
