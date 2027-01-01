// BT112 (D): an accepted solution merged on GitHub. Status says so and offers close, with no "wait for one" line;
// after close, status names the solver the owner owes, the same line accept prints. Against the GitHub stand-in, like BT116.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { acceptBounty, closeBounty, postBounty } from '../../../packages/box-bounty/index.js';
import { fixture, type GithubFixture } from './github-fixture.js';
import { git, runRoot } from './support.js';
import { setBoardAddress } from './test-env.js';
import { acceptRoutes, websiteHolds, websiteNames } from './website-record.js';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const BOARD_STANDIN = fileURLToPath(new URL('./board-standin.cjs', import.meta.url));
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
  // A board stand-in, as pf5 uses: its routes file says what the board answers; the settings name its address.
  let folder = '';
  let board = '';
  let server: ChildProcess;
  beforeAll(async () => {
    folder = runRoot('bt112-board');
    writeFileSync(join(folder, 'routes.json'), '{}');
    server = spawn(process.execPath, [BOARD_STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
    board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
  });
  afterAll(() => { server.kill(); });

  it('accepted and merged: status says accepted with no "wait for one"; after close it names the solver owed', () => fixture(g => {
    const { repo, id } = g;
    const sha = g.pr('solver');
    acceptBounty(repo, id, 1, sha);
    markMerged(g, 1, landOn(g, sha));
    const before = status(repo, id);
    expect(before.status).toBe(0);
    expect(before.stdout).toContain('accepted: #1 by @solver\n');
    expect(before.stdout).not.toMatch(/\bmerged\b/i);
    expect(before.stdout).not.toContain('next:');
    expect(before.stdout).not.toContain('none open; wait for one or close the bounty');
    expect(before.stdout).not.toContain('once it is merged on GitHub');
    closeBounty(repo, id);
    const after = status(repo, id);
    expect(after.status).toBe(0);
    // BT118: the ended bounty is read from GitHub, which does not say whether it was paid.
    expect(after.stdout).toContain('  Payment: $25 to @solver, not known whether paid.\n');
  }, undefined, undefined, 25));

  it('with the board on, after close the owed line names the page to pay, the same line accept prints', () => fixture(g => {
    const { repo, id } = g;
    setBoardAddress(board);
    const sha = g.pr('solver');
    const named = websiteNames(repo, id);
    const held = websiteHolds(1, sha, 'solver');
    const bounty = { ...named, automatic_payment: false, solutions: { open: 0, total: 2 }, payment: { state: 'owed', owed: { to: 'solver', amount: 25 } }, solution_list: [], links: { ...named.links, page: board + '/b/' + id + '/' }, poster_says: { title: 'x' } };
    writeFileSync(join(folder, 'routes.json'), JSON.stringify(acceptRoutes(id, bounty, held)));
    acceptBounty(repo, id, 1, sha);
    writeFileSync(join(folder, 'routes.json'), JSON.stringify({ [`/bounties/${id}.json`]: { status: 200, body: { bounty: { ...bounty, ...held } } } }));
    markMerged(g, 1, landOn(g, sha));
    closeBounty(repo, id);
    expect(status(repo, id).stdout).toContain(`  Payment: $25 to @solver. Pay: ${board}/b/${id}/\n`);
  }, undefined, undefined, 25));
});
