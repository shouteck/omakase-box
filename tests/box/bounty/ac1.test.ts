// AC1: `accept` records the choice, `close` ends the bounty. Against the GitHub stand-in and real Git.
import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { acceptText } from '../../../packages/box-bounty/accept.js';
import { setMarkPauseForTests } from '../../../packages/box-bounty/close.js';
import { acceptBounty, closeBounty, closeDocument, lookBounty, loadRecord, mergeMeaningLine, renderStatus, statusDocument } from '../../../packages/box-bounty/index.js';
import { answerGhInProcess, fixture, type GithubFixture } from './github-fixture.js';
import { git, write } from './support.js';

answerGhInProcess(true);
setMarkPauseForTests(() => {});

const branchOf = (g: GithubFixture) => `box-bounty/${g.id}`;
const tipOf = (g: GithubFixture): string => git(g.bare, ['for-each-ref', '--format=%(objectname)', `refs/heads/${branchOf(g)}`]);
const issueState = (g: GithubFixture) => g.state().issues[0]!.state;
const comments = (g: GithubFixture) => g.state().comments.map(comment => comment.body);
const lastLine = (text: string) => text.split('\n').at(-1);
type Listed = { accepted: { n: number } | null; owed_now: { amount: number } | null };
const listed = (g: GithubFixture) => (statusDocument(g.repo, {}, () => {}) as unknown as { bounties: Listed[] }).bounties;
/** GitHub's merge button: a merge commit on the bounty branch, and the pull request marked merged with it; main has it too. */
const mergeOnGitHub = (g: GithubFixture, sha: string): void => {
  const onBare = (args: readonly string[]) => git(g.bare, ['-c', 'user.name=maintainer', '-c', 'user.email=maintainer@test.invalid', ...args]);
  const landed = onBare(['commit-tree', `${sha}^{tree}`, '-p', tipOf(g), '-p', sha, '-m', 'Merge pull request']);
  onBare(['update-ref', `refs/heads/${branchOf(g)}`, landed]);
  onBare(['update-ref', 'refs/heads/main', landed]);
  g.update({ prs: g.state().prs.map(pr => ({ ...pr, merged: true, merged_at: '2026-12-25T10:00:00Z', state: 'closed', merge_commit_sha: landed })) });
};
const reward = (run: (g: GithubFixture) => void) => () => fixture(run, 'Repair app', undefined, 5);

describe('AC1 — accept records the choice, close ends the bounty', { timeout: 120000 }, () => {
  // @guards D5 D7
  it('accept leaves the issue open and touches no branch', reward(g => {
    const sha = g.pr('solver');
    const branches = git(g.bare, ['for-each-ref', 'refs/heads/']);
    const first = acceptBounty(g.repo, g.id, 1, sha);
    expect(issueState(g)).toBe('open');
    expect(git(g.bare, ['for-each-ref', 'refs/heads/'])).toBe(branches);
    expect(g.state().prs[0]).not.toMatchObject({ merged: true });
    const again = acceptBounty(g.repo, g.id, 1, sha);
    expect(again.lines).toEqual(first.lines);
    expect(comments(g)).toEqual([acceptText(g.id, 1, sha)]);
    expect(issueState(g)).toBe('open');
  }));

  // @guards D5
  it('close after an accept closes the issue and removes the branch, and says so first', reward(g => {
    const sha = g.pr('solver');
    const accepted = acceptBounty(g.repo, g.id, 1, sha);
    const result = closeBounty(g.repo, g.id);
    expect(result.lines).toEqual([`Closed: ${g.id}.`, ...accepted.lines, `Branch removed: ${branchOf(g)}`, '1 open pull request was closed with it.']);
    expect(result).toMatchObject({ outcome: 'accepted', accepted: { n: 1 }, branchKept: null });
    expect(Object.keys(closeDocument(result, result.lines, []))).toEqual(expect.arrayContaining(['outcome', 'accepted', 'recorded', 'branchKept']));
    expect(issueState(g)).toBe('closed');
    expect(tipOf(g)).toBe('');
    expect(comments(g)).toHaveLength(1);
  }));

  // @guards D5
  it('close after a merge on GitHub without an accept closes the issue and removes the branch', reward(g => {
    const sha = g.pr('solver');
    mergeOnGitHub(g, sha);
    const result = closeBounty(g.repo, g.id);
    expect(result.lines[0]).toBe(`Closed: ${g.id}. Nothing was accepted.`);
    expect(result).toMatchObject({ outcome: 'closed', accepted: null });
    expect(issueState(g)).toBe('closed');
    expect(tipOf(g)).toBe('');
    expect(comments(g)).toEqual([]);
  }));

  it('close names the removed branch, and how many open pull requests went with it', reward(g => {
    g.pr('solver');
    g.pr('other');
    const result = closeBounty(g.repo, g.id);
    expect(result.lines).toEqual([`Closed: ${g.id}. Nothing was accepted.`, `Branch removed: ${branchOf(g)}`, '2 open pull requests were closed with it.']);
    expect(result.branchKept).toBeNull();
    expect(tipOf(g)).toBe('');
    // The branch is gone already: nothing is said of it.
    expect(closeBounty(g.repo, g.id).lines).toEqual([`Closed already: ${g.id}.`]);
  }));

  it('close with no open pull request names the removed branch only', reward(g => {
    expect(closeBounty(g.repo, g.id).lines).toEqual([`Closed: ${g.id}. Nothing was accepted.`, `Branch removed: ${branchOf(g)}`]);
  }));

  // @guards D5
  it('close stopped after closing the issue is finished by running close again', reward(g => {
    const sha = g.pr('solver');
    acceptBounty(g.repo, g.id, 1, sha);
    write(g.bare, 'hooks/update', '#!/bin/sh\necho refused >&2\nexit 1\n');
    chmodSync(join(g.bare, 'hooks', 'update'), 0o755);
    const stopped = closeBounty(g.repo, g.id);
    expect(issueState(g)).toBe('closed');
    expect(stopped.branchKept).not.toBeNull();
    expect(stopped.lines.at(-1)).toBe(stopped.branchKept);
    expect(tipOf(g)).not.toBe('');
    write(g.bare, 'hooks/update', '#!/bin/sh\nexit 0\n');
    const again = closeBounty(g.repo, g.id);
    expect(again.lines[0]).toBe(`Closed already: ${g.id}.`);
    expect(again.lines[1]).toBe('Accepted: #1 by @solver.');
    expect(again.branchKept).toBeNull();
    expect(tipOf(g)).toBe('');
    expect(comments(g)).toHaveLength(1);
  }));

  it('an accepted bounty stays in status with its accepted and payment lines, and offers no wait and no other solution', reward(g => {
    const sha = g.pr('solver');
    g.pr('other');
    lookBounty(g.repo, g.id, 1);
    acceptBounty(g.repo, g.id, 1, sha);
    for (const full of [false, true]) {
      const text = renderStatus(g.repo, { full });
      expect(text).toContain('1 open bounty');
      expect(text).toContain('one solution accepted');
      expect(text).toContain('accepted: #1 by @solver');
      expect(text).toContain('Payment: $5 to @solver');
      expect(text).not.toContain('next:');
      expect(text).not.toMatch(/omakase-box (accept|close)|wait for|solution\(s\) waiting/);
    }
    expect(listed(g)).toMatchObject([{ accepted: { n: 1 }, owed_now: { amount: 5 } }]);
    expect(mergeMeaningLine(g.repo, loadRecord(g.repo, g.id), { n: 2, commit: sha }).split('\n')).toEqual(['#1 is accepted']);
    closeBounty(g.repo, g.id);
    expect(renderStatus(g.repo)).toContain('no open bounties');
    const byId = renderStatus(g.repo, { id: g.id });
    expect(byId).toContain('accepted: #1 by @solver');
    expect(lastLine(byId)).not.toContain('next:');
    expect(byId).not.toContain('next:');
    expect(listed(g)).toEqual([]);
    const [byIdDocument] = (statusDocument(g.repo, { id: g.id }, () => {}) as unknown as { bounties: object[] }).bounties;
    expect(byIdDocument).not.toHaveProperty('next');
  }));
});
