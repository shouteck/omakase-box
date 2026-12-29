// BT51 — a chosen solution shows as merged on GitHub. The stand-in models
// GitHub's rule: a pull request is marked merged when its head reaches its
// base branch. What is asserted is the bare remote's refs and the pull
// request's mark, never the tool's word alone.
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { acceptBounty, closeBounty, loadRecord, postBounty, setMergeNoticeListener, lookBounty } from '../../../packages/box-bounty/index.js';
import { acceptOnly, mergeAndAccept } from './finish.js';
import { MARK_WAITS, setMarkPauseForTests } from '../../../packages/box-bounty/close.js';
import { fixture, type GithubFixture } from './github-fixture.js';
import { git, write } from './support.js';
import { headOfPull } from './github-fixture.js';

const tipOf = (bare: string, id: string): string | null => {
  const line = git(bare, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads']).split('\n').find(entry => entry.startsWith(`refs/heads/box-bounty/${id} `));
  return line === undefined ? null : line.split(' ')[1]!;
};
const mainOf = (bare: string) => git(bare, ['rev-parse', 'refs/heads/main']);
const merged = (world: GithubFixture, n: number) => world.state().prs.find(pr => pr.number === n)?.merged === true;
const unkept = (id: string) => `Branch kept: box-bounty/${id} has commits that are not in main`;
/** `accept` records the choice; `close` finishes the branch. */
const acceptAndClose = (world: GithubFixture, commit: string) => {
  mergeAndAccept(world.repo, world.id, 1, { commit });
  return closeBounty(world.repo, world.id);
};
const kept = (id: string, reason: string) => `Branch kept: box-bounty/${id} (${reason}); next: omakase-box close ${id}`;
// The remote refuses every new tip and still takes a deletion: a retry that
// completes under this hook proves it pushed nothing.
// Executable, or Git on Linux ignores the hook and the push lands (BT51-ci).
const updateHook = (bare: string, script: string) => {
  write(bare, 'hooks/update', script);
  chmodSync(join(bare, 'hooks', 'update'), 0o755);
};
const refuseUpdates = (bare: string) => updateHook(bare, '#!/bin/sh\ncase "$3" in 0000000000000000000000000000000000000000) exit 0;; esac\necho refused >&2\nexit 1\n');
const allowUpdates = (bare: string) => updateHook(bare, '#!/bin/sh\nexit 0\n');
const posted = (run: (world: GithubFixture) => void) => fixture(world => { run(world); });
const handMerge = (world: GithubFixture, head: string) => {
  git(world.repo, ['merge', '--no-ff', '-X', 'theirs', '-m', 'agent merged the solution', head]);
  acceptAndClose(world, head);
};

describe('a chosen solution shows as merged on GitHub', { timeout: 180000 }, () => {
  it('merged by hand, accept, close: GitHub marks the pull request merged, then the bounty branch goes; never the default branch', () => posted(world => {
    const { repo, bare, id, pr } = world;
    pr('solver1');
    const main = mainOf(bare);
    acceptAndClose(world, headOfPull(world, 1)!);
    expect(merged(world, 1)).toBe(true);
    expect(world.state().prs[0]!.merged_at).toBeTruthy();
    expect(tipOf(bare, id)).toBeNull();
    expect(mainOf(bare)).toBe(main);
  }));

  it('accept and close after a hand merge, the same', () => posted(world => {
    const head = world.pr('solver1');
    lookBounty(world.repo, world.id, 1);
    handMerge(world, head);
    expect(merged(world, 1)).toBe(true);
    expect(tipOf(world.bare, world.id)).toBeNull();
  }));

  it('a refused push keeps the branch and says so; the next close pushes and finishes', () => posted(world => {
    const { repo, bare, id, pr } = world;
    pr('solver1');
    const before = tipOf(bare, id);
    refuseUpdates(bare);
    expect(acceptAndClose(world, headOfPull(world, 1)!).branchKept).toBe(kept(id, 'the push was refused'));
    expect(tipOf(bare, id)).toBe(before);
    expect(merged(world, 1)).toBe(false);
    // The issue closes all the same: closing never waits.
    expect(world.state().issues[0]!.state).toBe('closed');
    allowUpdates(bare);
    expect(closeBounty(repo, id).branchKept).toBeNull();
    expect(merged(world, 1)).toBe(true);
    expect(tipOf(bare, id)).toBeNull();
  }));

  // The waits are read as values, not waited: the test pauses for nothing, and the shipped values are checked here.
  it('the shipped mark waits are 1, 2, 3 and 4 seconds', () => {
    expect(MARK_WAITS).toEqual([1, 2, 3, 4]);
  });

  it('a mark a moment after the push, as on real GitHub, finishes in the same command', () => posted(world => {
    const { repo, bare, id, pr } = world;
    pr('solver1');
    lookBounty(repo, id, 1);
    world.update({ markDelay: 1 });
    setMarkPauseForTests(() => {});
    try { expect(acceptAndClose(world, headOfPull(world, 1)!).branchKept).toBeNull(); } finally { setMarkPauseForTests(null); }
    expect(merged(world, 1)).toBe(true);
    expect(tipOf(bare, id)).toBeNull();
  }));

  it('a late mark keeps the branch at the head; the retry completes without a second push', () => posted(world => {
    const { repo, bare, id, pr } = world;
    const head = pr('solver1');
    lookBounty(repo, id, 1);
    world.update({ markDelay: 5 }); // past the run's own wait: the first read and four more
    setMarkPauseForTests(() => {});
    try { expect(acceptAndClose(world, headOfPull(world, 1)!).branchKept).toBe(kept(id, 'its pull request is not marked merged')); } finally { setMarkPauseForTests(null); }
    expect(tipOf(bare, id)).toBe(head);
    refuseUpdates(bare);
    closeBounty(repo, id);
    expect(merged(world, 1)).toBe(true);
    expect(tipOf(bare, id)).toBeNull();
  }));

  // A branch that is gone is left gone.
  it('a missing branch is never recreated: accept stands, close pushes nothing', () => posted(world => {
    const { repo, bare, id, pr } = world;
    const head = pr('solver1');
    lookBounty(repo, id, 1);
    git(bare, ['update-ref', '-d', `refs/heads/box-bounty/${id}`]);
    git(repo, ['merge', '--no-ff', '--no-edit', head]);
    acceptBounty(repo, id, 1, head);
    expect(closeBounty(repo, id).branchKept).toBeNull();
    expect(tipOf(bare, id)).toBeNull();
    expect(merged(world, 1)).toBe(false);
  }));

  // BT116: solution 2's head was pushed onto the branch by hand: nobody merged it, so 1 can still be accepted.
  it('solution 2 pushed onto the branch: accepting 1 merged here keeps 2 on the branch', () => posted(world => {
    const { repo, bare, id, pr } = world;
    pr('solver1');
    lookBounty(repo, id, 1);
    const other = pr('solver2');
    git(bare, ['update-ref', `refs/heads/box-bounty/${id}`, other]);
    expect(acceptAndClose(world, headOfPull(world, 1)!).branchKept).toBe(unkept(id));
    expect(merged(world, 2)).toBe(true);
    expect(tipOf(bare, id)).toBe(other);
    expect(merged(world, 1)).toBe(false);
  }));

  it('a tip that belongs to no pull request: accept stands, close keeps the branch and pushes nothing', () => posted(world => {
    const { repo, bare, id, pr, state } = world;
    pr('solver1');
    lookBounty(repo, id, 1);
    const stray = git(repo, ['commit-tree', '-m', 'stray', '-p', tipOf(bare, id)!, `${git(repo, ['rev-parse', 'HEAD'])}^{tree}`]);
    git(repo, ['push', bare, `${stray}:refs/heads/box-bounty/${id}`]);
    const commit = headOfPull(world, 1)!;
    // accept leaves the branch and the pull request alone.
    acceptBounty(repo, id, 1, commit);
    expect(state().comments).toHaveLength(1);
    expect(state().issues[0]!.state).toBe('open');
    expect(tipOf(bare, id)).toBe(stray);
    // Merged here, the branch cannot move to the accepted commit, so nothing is pushed: nothing on the branch is overwritten.
    git(repo, ['merge', '--no-ff', '--no-edit', commit]);
    expect(closeBounty(repo, id).branchKept).toBe(unkept(id));
    expect(state().issues[0]!.state).toBe('closed');
    expect(tipOf(bare, id)).toBe(stray);
    expect(merged(world, 1)).toBe(false);
  }));

  // PF27: the commit named is the one reviewed. A moved head is refused and names look, so nothing unreviewed reaches
  // the bounty branch.
  it('a pull request force-pushed after collection: accept refuses, and the branch stays where it was', () => posted(world => {
    const { repo, bare, id, pr } = world;
    const posted = tipOf(bare, id);
    pr('solver1');
    lookBounty(repo, id, 1);
    // The head apply was shown before the push: the commit the merge is asked to name.
    const seen = headOfPull(world, 1);
    const later = pr('solver1');
    // On GitHub a push moves the pull request's own ref.
    git(bare, ['update-ref', 'refs/pull/1/head', later]);
    world.update({ prs: world.state().prs.filter(entry => entry.number === 1).map(entry => ({ ...entry, head: { sha: later } })) });
    expect(() => acceptOnly(repo, id, 1, { commit: seen })).toThrow(expect.objectContaining({ reason: 'pull-request-moved' }));
    expect(tipOf(bare, id)).toBe(posted);
    expect(merged(world, 1)).toBe(false);
  }));

  it('a fast-forward hand merge not yet pushed still advances: nothing on the default branch predates the pull request', () => posted(world => {
    const { repo, bare, id, pr } = world;
    const head = pr('solver1');
    lookBounty(repo, id, 1);
    world.update({ prs: world.state().prs.map(entry => ({ ...entry, created_at: '2099-01-01T00:00:00Z' })) });
    git(repo, ['reset', '-q', '--hard', loadRecord(repo, id).github!.commit]);
    git(repo, ['merge', '--ff-only', head]);
    acceptAndClose(world, head);
    expect(merged(world, 1)).toBe(true);
    expect(tipOf(bare, id)).toBeNull();
  }));

  it('a record finished before this change is not reopened', () => posted(world => {
    const { repo, bare, id, pr } = world;
    pr('solver1');
    acceptAndClose(world, headOfPull(world, 1)!);
    // The old tool's ending: closed on GitHub, never marked, branch gone.
    world.update({ prs: world.state().prs.map(({ merged: _m, merged_at: _a, ...entry }) => entry) });
    closeBounty(repo, id);
    expect(tipOf(bare, id)).toBeNull();
  }));

  it('a close without a merge removes the branch and marks nothing', () => posted(world => {
    const { repo, bare, id, pr } = world;
    pr('solver1');
    closeBounty(repo, id);
    expect(tipOf(bare, id)).toBeNull();
    expect(merged(world, 1)).toBe(false);
  }));

  it('a rewarded bounty whose branch is kept still says who was accepted', () => fixture(world => {
    const { repo, bare, id, pr } = world;
    pr('solver1');
    refuseUpdates(bare);
    const result = mergeAndAccept(repo, id, 1, { commit: headOfPull(world, 1) });
    expect(closeBounty(repo, id).branchKept).toBe(kept(id, 'the push was refused'));
    expect(result.lines).toContain('Accepted: #1 by @solver1.');
  }, undefined, undefined, 5));
});
