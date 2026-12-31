// BT38 — direct tests for four CONTRACTS.md guarantees that were only ever
// proven as side effects: T1 (unasked text stays constant per state), T4
// (reads change nothing shared), and PL3
// (every outcome is a named state). Each of T1, T4 and PL3
// was broken once in a scratch build and the failure recorded in waves/BT38.md.
import { execFileSync, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sharedPostedFixture } from './github-fixture.js';
import { CLI_DIST, git, makeRepo, runRoot } from './support.js';

const cli = (cwd: string, args: readonly string[]) =>
  spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args], { cwd, encoding: 'utf8', env: process.env, timeout: 60000 });

// The reading commands: status in every listed form, help and `look` as a read.
const readCommands = (id: string): readonly string[][] => [
  ['status'],
  ['status', '--full'],
  ['status', '--json'],
  ['status', id],
  ['help'],
  ['look', id, '1'],
];

describe('BT38 contract guarantees proven directly', () => {
  // BT113: T1 (the instruction block) went with the block. T4 stays: the reads leave the local and remote refs alone.
  // @guards T4
  it('T4: every reading command leaves the local and remote refs exactly as they were', { timeout: 180000 }, () => {
    const world = sharedPostedFixture({ collected: true });
    world.run(() => {
      const remoteRefs = () => execFileSync('git', ['-c', `safe.directory=${world.bare}`, 'ls-remote', world.bare], { encoding: 'utf8' });
      const localRefs = () => git(world.repo, ['for-each-ref', 'refs/box-bounty', '--format=%(refname) %(objectname)']);
      const remoteBefore = remoteRefs();
      const localBefore = localRefs();
      for (const args of readCommands(world.id)) {
        const result = cli(world.repo, args);
        expect(result.status, `omakase-box ${args.join(' ')} exited ${result.status}: ${result.stderr}`).toBe(0);
        expect(localRefs(), `omakase-box ${args.join(' ')} appended a chain event or moved a chain tip`).toBe(localBefore);
        expect(remoteRefs(), `omakase-box ${args.join(' ')} pushed to the shared bounty memory`).toBe(remoteBefore);
      }
    });
  });

  it('PL3: a refusal from every CONTRACTS.md section names a state and no next step', { timeout: 120000 }, () => {
    const repo = makeRepo({ 'TASK.md': 'Fix the sum.\n' });
    const notARepo = runRoot('bt38-norepo');
    // One representative refusal per CONTRACTS.md section, driven through the
    // built CLI. Expected reason names are asserted in the output so a moved
    // refusal is caught, not silently re-aimed.
    // The post-section case: two GitHub remotes and none is origin — the repository cannot be
    // chosen and post refuses by name (BT104).
    const repoTwoRemotes = makeRepo({ 'TASK.md': 'Fix the sum.\n' });
    git(repoTwoRemotes, ['remote', 'add', 'fork', 'git@github.com:a/one.git']);
    git(repoTwoRemotes, ['remote', 'add', 'upstream', 'git@github.com:b/two.git']);
    const cases: readonly { section: string; cwd: string; args: readonly string[]; reason: string }[] = [
      { section: 'post outside a checkout', cwd: notARepo, args: ['post', '--reward', '1', '--task', join(repo, 'TASK.md')], reason: 'not-a-repository' },
      { section: 'post', cwd: repoTwoRemotes, args: ['post', '--reward', '1', '--task', 'TASK.md'], reason: 'repository-choice-needed' },
      { section: 'memory', cwd: repo, args: ['status', 'bt-000000000000'], reason: 'unknown-bounty' },
    ];
    for (const entry of cases) {
      const result = cli(entry.cwd, entry.args);
      const out = `${result.stdout}\n${result.stderr}`;
      expect(result.status, `${entry.section}: omakase-box ${entry.args.join(' ')} exited 0 —\n${out}`).not.toBe(0);
      expect(out, `${entry.section}: expected ${entry.reason} —\n${out}`).toContain(`(${entry.reason})`);
      expect(out, `${entry.section}: refusal names a next step —\n${out}`).not.toMatch(/next: /);
    }
  });

  it('PL3 (review and decide): their refusals name a state and no next step', { timeout: 120000 }, () => {
    const world = sharedPostedFixture();
    world.run(() => {
      const result = cli(world.repo, ['accept', world.id, '1', 'abc']);
      const out = `${result.stdout}\n${result.stderr}`;
      expect(result.status, `accept that names no commit exited 0 —\n${out}`).not.toBe(0);
      expect(out).toContain('(commit-missing)');
      expect(out).not.toMatch(/next: /);
      const review = cli(world.repo, ['look', world.id, '999']);
      expect(review.status).not.toBe(0);
      expect(review.stderr).toContain('(github-pr-missing)');
      expect(review.stderr).not.toMatch(/next: /);
    });
  });
});
