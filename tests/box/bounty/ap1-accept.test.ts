// AP1: `accept` records the choice and changes neither the poster's checkout nor a branch; `close` finishes the bounty
// branch. Against the GitHub stand-in and real Git.
import { spawnSync } from 'node:child_process';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { acceptText } from '../../../packages/box-bounty/accept.js';
import { setMarkPauseForTests } from '../../../packages/box-bounty/close.js';
import { acceptBounty, closeBounty, lookBounty, renderHelp, renderStatus, SKILL_TEXT, BOUNTY_COMMANDS } from '../../../packages/box-bounty/index.js';
import { answerGhInProcess, fixture, type GithubFixture } from './github-fixture.js';
import { CLI_DIST, git, ROOT, write } from './support.js';

answerGhInProcess(true);
setMarkPauseForTests(() => {});

const branchOf = (g: GithubFixture) => `box-bounty/${g.id}`;
const tipOf = (g: GithubFixture): string | null => git(g.bare, ['for-each-ref', '--format=%(objectname)', `refs/heads/${branchOf(g)}`]) || null;
const comments = (g: GithubFixture) => g.state().comments.map(comment => comment.body);
const issueState = (g: GithubFixture) => g.state().issues[0]!.state;
const marked = (g: GithubFixture) => g.state().prs[0]!.merged === true;
const head = (g: GithubFixture) => git(g.repo, ['rev-parse', 'HEAD']);
/** A solution the poster has read, so its commit is here to merge. */
const solved = (g: GithubFixture): string => { const sha = g.pr('solver'); lookBounty(g.repo, g.id, 1); return sha; };
const merge = (g: GithubFixture, sha: string) => { git(g.repo, ['merge', '-q', '--no-ff', '--no-edit', sha]); };
const checkout = (g: GithubFixture) => ({
  head: head(g), branch: git(g.repo, ['branch', '--show-current']), index: git(g.repo, ['ls-files', '--stage']),
  status: git(g.repo, ['status', '--porcelain']), app: readFileSync(join(g.repo, 'app.txt'), 'utf8')
});
/** The end every merged and accepted bounty reaches. */
function ended(g: GithubFixture, sha: string): void {
  expect(comments(g)).toEqual([acceptText(g.id, 1, sha)]);
  expect(issueState(g)).toBe('closed');
  expect(marked(g)).toBe(true);
  expect(tipOf(g)).toBeNull();
  expect(renderStatus(g.repo, { id: g.id })).toContain('accepted: #1 by @solver');
}

describe('AP1 — accept records the choice, close finishes', { timeout: 120000 }, () => {
  // @guards D7
  it('not merged: the working tree, HEAD, index and bounty branch are untouched', () => fixture(g => {
    const sha = solved(g);
    const before = checkout(g);
    const tip = tipOf(g);
    const result = acceptBounty(g.repo, g.id, 1, sha);
    expect(result.lines).toEqual(['Accepted: #1 by @solver.']);
    expect(checkout(g)).toEqual(before);
    expect(tipOf(g)).toBe(tip);
    expect(marked(g)).toBe(false);
    expect(comments(g)).toEqual([acceptText(g.id, 1, sha)]);
    expect(issueState(g)).toBe('open');
  }));

  it('merged by hand, then accept and close: owed, the pull request marked merged, the branch gone, one comment', () => fixture(g => {
    const sha = solved(g);
    merge(g, sha);
    const merged = head(g);
    const tip = tipOf(g);
    const result = acceptBounty(g.repo, g.id, 1, sha);
    expect(result).toMatchObject({ posted: true, amount: 5 });
    expect(result.lines.at(-1)).toContain('$5');
    expect(tipOf(g)).toBe(tip);
    expect(marked(g)).toBe(false);
    const closed = closeBounty(g.repo, g.id);
    expect(closed.branchKept).toBeNull();
    // Marked merged, so it is not one that the removal closed.
    expect(closed.lines.at(-1)).toBe(`Branch removed: ${branchOf(g)}`);
    expect(head(g)).toBe(merged);
    ended(g, sha);
  }, 'Repair app', undefined, 5));

  it('accept, then a merge by hand, then accept again: the same end state, still one comment', () => fixture(g => {
    const sha = solved(g);
    acceptBounty(g.repo, g.id, 1, sha);
    const tip = tipOf(g);
    merge(g, sha);
    const again = acceptBounty(g.repo, g.id, 1, sha);
    expect(again).toMatchObject({ posted: false });
    expect(tipOf(g)).toBe(tip);
    closeBounty(g.repo, g.id);
    ended(g, sha);
    // A third run finds nothing left to do.
    expect(acceptBounty(g.repo, g.id, 1, sha).lines).toEqual(again.lines);
    ended(g, sha);
  }));

  // GitHub's merge button: a merge commit on the bounty branch, and the pull request marked merged with it.
  const mergeOnGitHub = (g: GithubFixture, sha: string): string => {
    const onBare = (args: readonly string[]) => git(g.bare, ['-c', 'user.name=maintainer', '-c', 'user.email=maintainer@test.invalid', ...args]);
    const landed = onBare(['commit-tree', `${sha}^{tree}`, '-p', tipOf(g)!, '-p', sha, '-m', 'Merge pull request']);
    onBare(['update-ref', `refs/heads/${branchOf(g)}`, landed]);
    g.update({ prs: g.state().prs.map(pr => ({ ...pr, merged: true, merged_at: '2026-12-25T10:00:00Z', state: 'closed', merge_commit_sha: landed })) });
    return landed;
  };

  it('merged on GitHub and in the default branch, then accept and close: the branch is gone, one comment', () => fixture(g => {
    const sha = solved(g);
    git(g.bare, ['update-ref', 'refs/heads/main', mergeOnGitHub(g, sha)]);
    const before = head(g);
    acceptBounty(g.repo, g.id, 1, sha);
    expect(closeBounty(g.repo, g.id).branchKept).toBeNull();
    expect(head(g)).toBe(before);
    ended(g, sha);
  }));

  it('merged on GitHub into the bounty branch only, then accept and close: the branch is its one holder and stays', () => fixture(g => {
    const sha = solved(g);
    const landed = mergeOnGitHub(g, sha);
    acceptBounty(g.repo, g.id, 1, sha);
    const result = closeBounty(g.repo, g.id);
    expect(result.branchKept).toBe(`Branch kept: ${branchOf(g)} has commits that are not in main`);
    expect(result.lines.at(-1)).toBe(result.branchKept);
    expect(tipOf(g)).toBe(landed);
    expect(comments(g)).toEqual([acceptText(g.id, 1, sha)]);
  }));

  it('in the middle of an unfinished merge, with uncommitted changes: accepted, nothing lost', () => fixture(g => {
    const sha = solved(g);
    write(g.repo, 'app.txt', 'changed by the poster\n');
    git(g.repo, ['add', 'app.txt']);
    git(g.repo, ['commit', '-qm', 'poster work']);
    expect(spawnSync('git', ['-C', g.repo, 'merge', '--no-ff', '--no-edit', sha], { encoding: 'utf8' }).status).not.toBe(0);
    writeFileSync(join(g.repo, 'notes.txt'), 'unsaved\n');
    const mergeHead = git(g.repo, ['rev-parse', 'MERGE_HEAD']);
    const before = { head: head(g), index: git(g.repo, ['ls-files', '--stage']), app: readFileSync(join(g.repo, 'app.txt'), 'utf8') };
    expect(before.app).toContain('<<<<<<<');
    expect(acceptBounty(g.repo, g.id, 1, sha).posted).toBe(true);
    expect({ head: head(g), index: git(g.repo, ['ls-files', '--stage']), app: readFileSync(join(g.repo, 'app.txt'), 'utf8') }).toEqual(before);
    expect(git(g.repo, ['rev-parse', 'MERGE_HEAD'])).toBe(mergeHead);
    expect(readFileSync(join(g.repo, 'notes.txt'), 'utf8')).toBe('unsaved\n');
    expect(comments(g)).toEqual([acceptText(g.id, 1, sha)]);
  }));

  it('a clean-up GitHub refuses: accepted, exit code 0, the Branch kept line, and branchKept in JSON', () => fixture(g => {
    const sha = solved(g);
    merge(g, sha);
    write(g.bare, 'hooks/update', '#!/bin/sh\necho refused >&2\nexit 1\n');
    chmodSync(join(g.bare, 'hooks', 'update'), 0o755); // Git on Linux ignores a hook that is not executable
    const kept = `Branch kept: ${branchOf(g)} (the push was refused)`;
    acceptBounty(g.repo, g.id, 1, sha);
    const run = spawnSync(process.execPath, [CLI_DIST, 'bounty', 'close', g.id, '--json', '--repo', g.repo], { encoding: 'utf8', env: process.env });
    expect(run.status, run.stdout + run.stderr).toBe(0);
    const document = JSON.parse(run.stdout) as { branchKept: string; lines: string[] };
    expect(document.branchKept).toBe(kept);
    expect(document.lines).toContain(kept);
    expect(comments(g)).toEqual([acceptText(g.id, 1, sha)]);
    expect(issueState(g)).toBe('closed');
  }));

  it('apply is an unknown command, and no help, printed line, page or skill text names it', () => fixture(g => {
    const cli = (...args: string[]) => spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args], { cwd: g.repo, encoding: 'utf8', env: process.env });
    const unknown = cli('frobnicate');
    const apply = cli('apply', g.id, '1', 'a'.repeat(40));
    expect([apply.status, apply.stdout, apply.stderr]).toEqual([unknown.status, unknown.stdout, unknown.stderr]);
    expect(apply.status).toBe(2);
    expect(Object.keys(BOUNTY_COMMANDS)).not.toContain('apply');
    g.pr('solver');
    const printed = [renderHelp(), SKILL_TEXT, renderStatus(g.repo), renderStatus(g.repo, { id: g.id, full: true }), cli('look', g.id, '1').stdout,
      readFileSync(join(ROOT, 'packages', 'box-platform', 'components', 'StartGuide.jsx'), 'utf8')];
    for (const text of printed) expect(text).not.toMatch(/\bomakase-box apply\b|`apply`|\bapply <id>/);
    const tracked = git(ROOT, ['ls-files', 'packages/box-bounty', 'packages/box-cli/src', 'docs/box-v4/launch', '*README.md']).split('\n');
    const naming = tracked.filter(file => /omakase-box apply|bounty apply|`apply`/.test(readFileSync(join(ROOT, file), 'utf8')));
    expect(naming).toEqual([]);
  }, 'Repair app', undefined, 5));
});
