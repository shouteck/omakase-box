// BT112 (D): a solution merged on GitHub is the accepted one. Status says so and offers close, with no "wait for one" line;
// after close, status names the solver the owner owes, the same line accept prints. Against the GitHub stand-in, like BT116.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { closeBounty, postBounty } from '../../../packages/box-bounty/index.js';
import { fixture, type GithubFixture } from './github-fixture.js';
import { git } from './support.js';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const CLI_DIST = join(ROOT, 'packages', 'box-cli', 'dist', 'cli.js');
const status = (repo: string, id: string) => spawnSync(process.execPath, [CLI_DIST, 'bounty', 'status', id, '--repo', repo], { encoding: 'utf8', env: process.env, timeout: 60000 });
const bountyBranch = (g: GithubFixture) => `box-bounty/${g.id}`;
const tipOf = (g: GithubFixture) => git(g.bare, ['rev-parse', `refs/heads/${bountyBranch(g)}`]);
const onBare = (g: GithubFixture, args: readonly string[]) => git(g.bare, ['-c', 'user.name=maintainer', '-c', 'user.email=maintainer@test.invalid', ...args]);

// GitHub lands the pull request on the bounty branch as a rebase: the head replayed as one commit.
function landOn(g: GithubFixture, sha: string): string {
  const merged = onBare(g, ['commit-tree', `${sha}^{tree}`, '-p', tipOf(g), '-m', 'Rebase']);
  onBare(g, ['update-ref', `refs/heads/${bountyBranch(g)}`, merged]);
  return merged;
}

function markMerged(g: GithubFixture, n: number, mergeCommit: string): void {
  g.update({ prs: g.state().prs.map(pr => pr.number === n ? { ...pr, merged: true, merged_at: '2026-12-25T10:00:00Z', state: 'closed', merge_commit_sha: mergeCommit } : pr) });
}

describe('BT112: status of a merged solution', { timeout: 60000 }, () => {
  it('accepted and merged: status offers close and says no "wait for one"; after close it names the solver owed', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const sha = g.pr('solver');
    markMerged(g, 1, landOn(g, sha));
    const before = status(repo, id);
    expect(before.status).toBe(0);
    expect(before.stdout).toContain('accepted: #1 by @solver\n');
    expect(before.stdout).toContain(`next: omakase-box close ${id}\n`);
    expect(before.stdout).not.toContain('none open; wait for one or close the bounty');
    expect(before.stdout).not.toContain('once it is merged on GitHub');
    closeBounty(repo, id);
    const after = status(repo, id);
    expect(after.status).toBe(0);
    expect(after.stdout).toContain('  Payment: you owe @solver $25.\n');
  }, undefined, undefined, undefined, undefined, 25));
});
