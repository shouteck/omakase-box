// BT116: "merged" is GitHub's answer for a pull request. A merged solution stands accepted with no accept comment; an accept
// comment decides over merges; a merged solution cannot be withdrawn; close ends a merged bounty as accepted, never Rejected;
// the branch's merged work keeps its owed solver after the default branch has it. Against the GitHub stand-in.
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { acceptText } from '../../../packages/box-bounty/accept.js';
import { acceptBounty, applyBounty, closeBounty, loadRecord, lookBounty, postBounty, setMergeNoticeListener, unacceptBounty } from '../../../packages/box-bounty/index.js';
import { fixture, refused, sharedFixture, type GithubFixture } from './github-fixture.js';
import { git } from './support.js';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const CLI_DIST = join(ROOT, 'packages', 'box-cli', 'dist', 'cli.js');
const status = (repo: string, id: string) => spawnSync(process.execPath, [CLI_DIST, 'bounty', 'status', id, '--repo', repo], { encoding: 'utf8', env: process.env, timeout: 60000 });

const bountyBranch = (g: GithubFixture) => `box-bounty/${g.id}`;
const tipOf = (g: GithubFixture) => git(g.bare, ['rev-parse', `refs/heads/${bountyBranch(g)}`]);
const onBare = (g: GithubFixture, args: readonly string[]) => git(g.bare, ['-c', 'user.name=maintainer', '-c', 'user.email=maintainer@test.invalid', ...args]);
const commentsOf = (g: GithubFixture) => g.state().comments.map(comment => comment.body);
const acceptCommentsOf = (g: GithubFixture) => commentsOf(g).filter(body => body.startsWith('omakase accept'));
const issueState = (g: GithubFixture) => g.state().issues[0]!.state;
const messageOf = (action: () => unknown): string => { try { action(); } catch (error) { return error instanceof Error ? error.message : String(error); } return 'no error'; };

// GitHub lands a pull request on the bounty branch as a merge commit, a squash, or a rebase (the head replayed as one commit).
// The stand-in cannot make these itself, so the test writes the commit and names it as GitHub's merge commit.
function landOn(g: GithubFixture, sha: string, how: 'merge' | 'squash' | 'rebase'): string {
  const base = tipOf(g);
  const merged = how === 'merge'
    ? onBare(g, ['commit-tree', `${sha}^{tree}`, '-p', base, '-p', sha, '-m', 'Merge pull request'])
    : onBare(g, ['commit-tree', `${sha}^{tree}`, '-p', base, '-m', how === 'squash' ? 'Squash' : 'Rebase']);
  onBare(g, ['update-ref', `refs/heads/${bountyBranch(g)}`, merged]);
  return merged;
}

// GitHub marks the pull request merged into its base, and names the commit the merge made.
function markMerged(g: GithubFixture, n: number, mergeCommit: string): void {
  g.update({ prs: g.state().prs.map(pr => pr.number === n ? { ...pr, merged: true, merged_at: '2026-12-25T10:00:00Z', state: 'closed', merge_commit_sha: mergeCommit } : pr) });
}

describe('BT116 — merged is GitHub\'s answer for a solution', { timeout: 60000 }, () => {
  it.each(['merge', 'squash', 'rebase'] as const)('one solution merged as a %s, nothing accepted: status says accepted, writes nothing, and look explains the branch tip', how => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const sha = g.pr('solver');
    markMerged(g, 1, landOn(g, sha, how));
    const before = commentsOf(g);
    const out = status(repo, id);
    expect(out.stdout).toContain('accepted: #1 by');
    expect(out.stdout).not.toContain('no solution yet');
    expect(out.stdout).not.toContain('wait for a submitted solution');
    expect(commentsOf(g)).toEqual(before);
    expect(issueState(g)).toBe('open');
    expect(loadRecord(repo, id).stage).toBe('posted');
    expect(() => lookBounty(repo, id, 1)).not.toThrow();
  }));

  it('accept of the merged pull request sends the accept comment and closes the issue once; accepting it again sends nothing', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const sha = g.pr('solver');
    markMerged(g, 1, landOn(g, sha, 'merge'));
    const first = acceptBounty(repo, id, 1, sha);
    expect(first.lines[0]).toBe('Accepted: #1 by @solver.');
    expect(first.posted).toBe(true);
    const second = acceptBounty(repo, id, 1, sha);
    expect(second.lines[0]).toBe('Accepted: #1 by @solver.');
    expect(second.posted).toBe(false);
    expect(acceptCommentsOf(g)).toEqual([acceptText(id, 1, sha)]);
    expect(issueState(g)).toBe('closed');
  }));

  it('accept of another pull request is refused already-accepted naming the merged one; unaccept is refused, the solver is owed', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const first = g.pr('solver');
    const second = g.pr('other');
    markMerged(g, 1, landOn(g, first, 'squash'));
    refused(() => acceptBounty(repo, id, 2, second), 'already-accepted');
    expect(messageOf(() => acceptBounty(repo, id, 2, second))).toContain('#1 is merged; its solver is owed');
    expect(messageOf(() => unacceptBounty(repo, id))).toContain('#1 is merged; its solver is owed');
    expect(commentsOf(g)).toEqual([]);
    expect(issueState(g)).toBe('open');
  }));

  it('two merged, none accepted: status names both with the accept command, close refuses, and accept of one settles it for that one only', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const first = g.pr('solver');
    const second = g.pr('other');
    markMerged(g, 1, landOn(g, first, 'merge'));
    markMerged(g, 2, landOn(g, second, 'merge'));
    expect(status(repo, id).stdout).toContain(`merged, not accepted: #1, #2; next: omakase-box accept ${id} <number> <commit>`);
    refused(() => closeBounty(repo, id), 'merged-unchosen');
    expect(messageOf(() => closeBounty(repo, id))).toContain('omakase-box accept');
    expect(commentsOf(g)).toEqual([]);
    acceptBounty(repo, id, 2, second);
    expect(acceptCommentsOf(g)).toEqual([acceptText(id, 2, second)]);
    refused(() => acceptBounty(repo, id, 1, first), 'already-accepted');
  }));

  it('an accept comment decides over a merge: the accept stands for its pull request even after another one is merged', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const first = g.pr('solver');
    const second = g.pr('other');
    acceptBounty(repo, id, 2, second);
    markMerged(g, 1, landOn(g, first, 'merge'));
    expect(status(repo, id).stdout).toContain('accepted: #2 by');
    refused(() => acceptBounty(repo, id, 1, first), 'already-accepted');
    expect(acceptCommentsOf(g)).toEqual([acceptText(id, 2, second)]);
  }));

  it('close after a merge on GitHub ends the bounty as accepted: one accept comment, the issue closed, never Rejected', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const sha = g.pr('solver');
    markMerged(g, 1, landOn(g, sha, 'rebase'));
    const outcome = closeBounty(repo, id);
    expect(outcome.outcome).toBe('already-ended');
    expect(outcome.accepted?.n).toBe(1);
    expect(loadRecord(repo, id).stage).toBe('applied');
    expect(acceptCommentsOf(g)).toEqual([acceptText(id, 1, sha)]);
    expect(commentsOf(g).some(body => /Rejected/.test(body))).toBe(false);
    expect(issueState(g)).toBe('closed');
  }));

  it('the bounty branch merged into main after the solution landed: the solution is still owed', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const sha = g.pr('solver');
    markMerged(g, 1, landOn(g, sha, 'merge'));
    onBare(g, ['update-ref', 'refs/heads/main', tipOf(g)]);
    const out = status(repo, id);
    expect(out.stdout).toContain('accepted: #1 by');
    expect(out.stdout).not.toContain('no payee');
  }));

  it('GitHub not answering: status shows no acceptance, accept refuses, and nothing is written', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const sha = g.pr('solver');
    markMerged(g, 1, landOn(g, sha, 'merge'));
    g.update({ ghFailure: { on: 'pulls', exit: 1, stderr: 'GitHub is not answering' } });
    try {
      expect(status(repo, id).stdout).not.toContain('accepted: #1');
      expect(messageOf(() => acceptBounty(repo, id, 1, sha))).not.toBe('no error');
      expect(commentsOf(g)).toEqual([]);
      expect(issueState(g)).toBe('open');
    } finally {
      g.update({ ghFailure: undefined });
    }
  }));

  it('GitHub fails at close and answers at the retry: the decision stays pending with nothing written, then a merged solution ends accepted with no Rejected comment', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const sha = g.pr('solver');
    markMerged(g, 1, landOn(g, sha, 'merge'));
    // Two failed reads: close's own read, then the decision step's read before it would write anything.
    g.update({ ghFailure: { on: 'pulls', exit: 1, stderr: 'GitHub is not answering', times: 2 } });
    closeBounty(repo, id);
    expect(commentsOf(g)).toEqual([]);
    expect(issueState(g)).toBe('open');
    expect(loadRecord(repo, id).github?.pending).toContain('github-decision-pending');
    expect(closeBounty(repo, id).outcome).toBe('already-ended');
    expect(loadRecord(repo, id).stage).toBe('applied');
    expect(acceptCommentsOf(g)).toEqual([acceptText(id, 1, sha)]);
    expect(commentsOf(g).some(body => body.includes('Rejected'))).toBe(false);
    expect(issueState(g)).toBe('closed');
  }));

  it('the poster own merge alone ends the bounty with nobody owed, and does not stop an accept of another solution', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const own = g.pr('owner');
    const other = g.pr('solver');
    markMerged(g, 1, landOn(g, own, 'merge'));
    expect(acceptBounty(repo, id, 2, other).lines[0]).toBe('Accepted: #2 by @solver.');
    expect(acceptCommentsOf(g)).toEqual([acceptText(id, 2, other)]);
  }));

  // BT116/C: a head the owner pushed by hand onto the bounty branch is new work: GitHub marks it merged (its merge commit is the head).
  it('a solution pushed by hand onto the bounty branch is merged work: status shows it accepted, and close ends it accepted with one accept comment, never Rejected', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const sha = g.pr('solver');
    onBare(g, ['update-ref', `refs/heads/${bountyBranch(g)}`, sha]);
    markMerged(g, 1, sha);
    const out = status(repo, id);
    expect(out.stdout + out.stderr).toContain('accepted');
    expect(closeBounty(repo, id).outcome).toBe('already-ended');
    expect(acceptCommentsOf(g)).toEqual([acceptText(id, 1, sha)]);
    expect(commentsOf(g).some(body => /Rejected/.test(body))).toBe(false);
  }));

  // BT116/C: the same push, when the head was already on GitHub's default branch at first sight: it is not new work, and nobody is named.
  it('a head pushed by hand that the default branch already had at first sight names nobody', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const sha = g.pr('solver');
    onBare(g, ['update-ref', 'refs/heads/main', sha]);
    onBare(g, ['update-ref', `refs/heads/${bountyBranch(g)}`, sha]);
    markMerged(g, 1, sha);
    const out = status(repo, id);
    expect(out.stdout + out.stderr).not.toContain('is merged');
    expect(acceptCommentsOf(g)).toEqual([]);
  }));

  it('apply without look, after the merge on GitHub: the only comments are the accept comment and Applied, and the branch is kept until the default branch has the merge', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const sha = g.pr('solver');
    const merge = landOn(g, sha, 'merge');
    markMerged(g, 1, merge);
    const notices: string[] = [];
    setMergeNoticeListener(line => notices.push(line));
    try { expect(applyBounty(repo, id, 1, { commit: sha }).outcome).toBe('applied'); }
    finally { setMergeNoticeListener(() => {}); }
    expect(commentsOf(g).map(body => body.split('\n')[0]!.replace(/[a-f\d]{40}/, '<sha>'))).toEqual([`omakase accept ${id} #1 <sha>`, 'Applied as commit <sha>.']);
    expect(loadRecord(repo, id).github?.pending).toBeNull();
    expect(issueState(g)).toBe('closed');
    expect(tipOf(g)).toBe(merge);
    expect(notices.join('\n')).toContain('was kept');
  }));

  it('a head pushed by hand stays a solution after the default branch has it, once status has seen it', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const sha = g.pr('solver');
    onBare(g, ['update-ref', `refs/heads/${bountyBranch(g)}`, sha]);
    markMerged(g, 1, sha);
    expect(status(repo, id).stdout).toContain('accepted: #1 by');
    onBare(g, ['update-ref', 'refs/heads/main', sha]);
    expect(status(repo, id).stdout).toContain('accepted: #1 by');
    expect(closeBounty(repo, id).outcome).toBe('already-ended');
    expect(commentsOf(g).some(body => /Withdrawn|Rejected/.test(body))).toBe(false);
  }));

  it('several merged and GitHub unreadable at close: nothing is written, accept still takes the choice, and close then ends it accepted', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const first = g.pr('solver');
    const second = g.pr('other');
    markMerged(g, 1, landOn(g, first, 'merge'));
    markMerged(g, 2, landOn(g, second, 'merge'));
    g.update({ ghFailure: { on: 'pulls', exit: 1, stderr: 'GitHub is not answering', times: 1 } });
    closeBounty(repo, id);
    expect(commentsOf(g)).toEqual([]);
    expect(loadRecord(repo, id).github?.pending).toContain('merged-unchosen');
    acceptBounty(repo, id, 2, second);
    closeBounty(repo, id);
    expect(loadRecord(repo, id).stage).toBe('applied');
    expect(commentsOf(g)).toEqual([acceptText(id, 2, second)]);
  }));

  it('only the poster own pull request merged: close ends it with nobody owed', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const own = g.pr('owner');
    markMerged(g, 1, landOn(g, own, 'merge'));
    expect(closeBounty(repo, id).outcome).toBe('withdrawn');
    expect(acceptCommentsOf(g)).toEqual([]);
    expect(loadRecord(repo, id).github?.pending).toBeNull();
    expect(issueState(g)).toBe('closed');
    expect(status(repo, id).stdout).not.toMatch(/owed|accepted:|Payment:/);
  }));

  it('status --wait reads GitHub again on every poll: a request that arrives during the wait ends it', async () => {
    const world = sharedFixture();
    world.run(() => postBounty(world.repo, world.id, 'github'));
    // The pull request is in the stand-in's file before the command starts, and answers only after
    // the stand-in has made FROM_CALLS more calls: the first polls find nothing, and only the command writes the file while it runs.
    world.run(() => world.pr('solver'));
    const FROM_CALLS = 40;
    const number = Math.max(...world.state().prs.map(pr => pr.number));
    world.update({ prs: world.state().prs.map(pr => pr.number === number ? { ...pr, fromCall: world.state().calls.length + FROM_CALLS } : pr) });
    const child = world.run(() => spawn(process.execPath, [CLI_DIST, 'bounty', 'status', world.id, '--wait', '--timeout', '40', '--json', '--repo', world.repo], { env: { ...process.env, BOX_BOUNTY_WAIT_POLL_MS_FOR_TESTS: '100' } }));
    let out = '';
    child.stdout.on('data', chunk => { out += String(chunk); });
    await new Promise<void>(resolve => child.on('close', () => resolve()));
    const answer = JSON.parse(out);
    expect(answer.polls).toBeGreaterThanOrEqual(3);
    expect(answer).toMatchObject({ outcome: 'solution' });
  });
});
