// BT117, OA1 — merges are read from GitHub and say nothing about the deal: a merged solution, however it was merged, waits
// for the poster's accept; the poster's own pull request is never a solution. Against the GitHub stand-in.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { acceptBounty, closeBounty, loadRecord, renderStatus, statusDocument } from '../../../packages/box-bounty/index.js';
import { mergeByHand } from './finish.js';
import { fixture, headOfPull, refused, type GithubFixture } from './github-fixture.js';
import { git, runRoot } from './support.js';

const tipOf = (g: GithubFixture) => git(g.bare, ['rev-parse', `refs/heads/box-bounty/${g.id}`]);
const onBare = (g: GithubFixture, args: readonly string[]) => git(g.bare, ['-c', 'user.name=maintainer', '-c', 'user.email=maintainer@test.invalid', ...args]);

function markMerged(g: GithubFixture, n: number, mergeCommit: string): void {
  g.update({ prs: g.state().prs.map(pr => pr.number === n ? { ...pr, merged: true, merged_at: '2026-12-25T10:00:00Z', state: 'closed', merge_commit_sha: mergeCommit } : pr) });
}

// (a) GitHub's merge commit on the bounty branch is not the head; (b) it is the head.
function mergeA(g: GithubFixture, n: number): void {
  const sha = headOfPull(g, n)!;
  const merged = onBare(g, ['commit-tree', `${sha}^{tree}`, '-p', tipOf(g), '-p', sha, '-m', 'Merge pull request']);
  onBare(g, ['update-ref', `refs/heads/box-bounty/${g.id}`, merged]);
  markMerged(g, n, merged);
}
function mergeB(g: GithubFixture, n: number): void {
  onBare(g, ['update-ref', `refs/heads/box-bounty/${g.id}`, headOfPull(g, n)!]);
  markMerged(g, n, headOfPull(g, n)!);
}

// A squash and a rebase leave one new commit on the branch: the head's files, the tip as its only parent.
function mergeOnto(g: GithubFixture, n: number, message: string): void {
  const merged = onBare(g, ['commit-tree', `${headOfPull(g, n)!}^{tree}`, '-p', tipOf(g), '-m', message]);
  onBare(g, ['update-ref', `refs/heads/box-bounty/${g.id}`, merged]);
  markMerged(g, n, merged);
}
const WAYS: [string, (g: GithubFixture, n: number) => void][] = [
  ['a merge commit', mergeA],
  ['a squash', (g, n) => mergeOnto(g, n, 'Solution (#1)')],
  ['a rebase', (g, n) => mergeOnto(g, n, 'Solution')],
  ['a push by hand', mergeB]
];

const solve = (g: GithubFixture, author: string, file = `${author}.txt`) => g.pr(author, { [file]: `${author}\n` });
const posted = (run: (g: GithubFixture) => void, reward = 0) => () => fixture(g => { run(g); }, undefined, undefined, reward);
const entry = (g: GithubFixture) => (statusDocument(g.repo, { id: g.id }, () => {})['bounties'] as { github: { pullRequests: { n: number }[] } }[])[0]!;
const texts = (g: GithubFixture) => [renderStatus(g.repo), renderStatus(g.repo, { id: g.id })];
const writes = (g: GithubFixture) => ({ comments: g.state().comments.length, body: g.state().issues[0]!.body, state: g.state().issues[0]!.state, tip: tipOf(g) });
const short = (g: GithubFixture, n: number) => headOfPull(g, n)!.slice(0, 12);

describe('BT117: the rule table', { timeout: 180000 }, () => {
  it.each(WAYS)('merged by %s and not accepted: status names it with its commit, and accept takes it', (_way, merge) => posted(g => {
    solve(g, 'solver1'); merge(g, 1);
    for (const text of texts(g)) {
      expect(text).toContain('#1 by solver1: "app.txt", "solver1.txt"');
      expect(text).not.toMatch(/\bmerged\b/i);
      expect(text).toContain(`; commit ${String(headOfPull(g, 1)).slice(0, 7)}`);
      expect(text).not.toContain('accepted: #1');
    }
    expect(entry(g)).toMatchObject({ github: { pullRequests: [{ n: 1 }] } });
    expect(entry(g)).not.toHaveProperty('notAccepted');
    expect(g.state().comments).toEqual([]);
    expect(acceptBounty(g.repo, g.id, 1, headOfPull(g, 1)!).posted).toBe(true);
    expect(renderStatus(g.repo, { id: g.id })).toContain('accepted: #1 by');
    expect(renderStatus(g.repo, { id: g.id })).not.toMatch(/\bmerged\b/i);
    expect(closeBounty(g.repo, g.id).outcome).toBe('accepted');
  })());

  it.each(WAYS)('merged by %s and not accepted: close ends the bounty with nobody accepted', (_way, merge) => posted(g => {
    solve(g, 'solver1'); merge(g, 1);
    const tip = tipOf(g);
    expect(closeBounty(g.repo, g.id).outcome).toBe('closed');
    expect(g.state().comments).toEqual([]);
    expect(g.state().issues[0]!.state).toBe('closed');
    expect(tipOf(g)).toBe(tip);
    expect(renderStatus(g.repo, { id: g.id })).toContain('closed, nothing accepted');
    expect(renderStatus(g.repo, { id: g.id })).not.toMatch(/\bmerged\b|#1 by/i);
  })());

  it('with one merged, another solution can be accepted', posted(g => {
    solve(g, 'solver1'); solve(g, 'solver2'); mergeA(g, 1);
    expect(acceptBounty(g.repo, g.id, 2, headOfPull(g, 2)!).posted).toBe(true);
    expect(renderStatus(g.repo, { id: g.id })).toContain('accepted: #2 by');
  }));

  it('two merged: both are listed and either can be accepted; once one is, no other', posted(g => {
    solve(g, 'solver1'); solve(g, 'solver2'); mergeA(g, 1); mergeA(g, 2);
    for (const text of texts(g)) {
      expect(text).toContain('#1 by solver1: ');
      expect(text).toContain('#2 by solver2: ');
      expect(text).not.toMatch(/\bmerged\b/i);
    }
    expect(entry(g).github.pullRequests).toEqual([expect.objectContaining({ n: 1 }), expect.objectContaining({ n: 2 })]);
    expect(acceptBounty(g.repo, g.id, 2, headOfPull(g, 2)!).posted).toBe(true);
    const before = writes(g);
    refused(() => acceptBounty(g.repo, g.id, 1, headOfPull(g, 1)!), 'already-accepted');
    expect(writes(g)).toEqual(before);
  }));

  it('the poster\'s own merged pull request is no solution', posted(g => {
    solve(g, 'owner'); mergeA(g, 1);
    for (const text of texts(g)) expect(text).not.toMatch(/accepted: #|#1 by|\bmerged\b/i);
    expect(entry(g).github.pullRequests).toEqual([]);
    expect(closeBounty(g.repo, g.id).outcome).toBe('closed');
  }));

  it('an open solution merged by hand into this copy\'s branch is not named, and nothing changes by itself', posted(g => {
    const sha = solve(g, 'solver1');
    git(g.repo, ['fetch', '-q', g.bare, sha]);
    git(g.repo, ['-c', 'user.name=poster', '-c', 'user.email=poster@test.invalid', 'merge', '-q', '--no-ff', '-m', 'by hand', sha]);
    const before = writes(g);
    for (const text of texts(g)) expect(text).not.toContain('not accepted');
    expect(entry(g).github.pullRequests).toEqual([expect.objectContaining({ n: 1 })]);
    expect(writes(g)).toEqual(before);
    expect(loadRecord(g.repo, g.id).stage).toBe('posted');
  }));
});

describe('BT117: accepted on the posting copy, merged on GitHub, closed on another', { timeout: 180000 }, () => {
  it('B shows it accepted, and its close settles it; A then finds it closed and sends nothing', posted(g => {
    solve(g, 'solver1'); acceptBounty(g.repo, g.id, 1, headOfPull(g, 1)!); mergeA(g, 1);
    git(g.bare, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
    const repo = join(runRoot('bt117-other'), 'repo');
    execFileSync('git', ['-c', `safe.directory=${g.bare}`, 'clone', '-q', '--no-local', g.bare, repo], { stdio: 'pipe' });
    git(repo, ['remote', 'set-url', 'origin', 'git@github.com:owner/project.git']);
    const seen = renderStatus(repo, { id: g.id });
    expect(seen).toContain('accepted: #1 by');
    const body = g.state().issues[0]!.body;
    expect(closeBounty(repo, g.id).outcome).toBe('accepted');
    expect(g.state().issues[0]!.body).toBe(body);
    const comments = g.state().comments.length;
    expect(renderStatus(g.repo)).toContain('no open bounties');
    closeBounty(g.repo, g.id);
    expect(g.state().comments).toHaveLength(comments);
  }, 25));
});

describe('BT117: a read GitHub does not answer inside a command', { timeout: 600000 }, () => {
  // The reads a command makes before its first write.
  const reads = (g: GithubFixture) => {
    const calls = g.state().calls.filter(args => args[0] === 'api');
    const first = calls.findIndex(args => !args.includes('graphql') && args.some(arg => ['POST', 'PATCH', 'DELETE'].includes(arg)));
    return [...new Set(calls.slice(0, first).map(args => args.find(arg => arg === 'user' || arg === 'graphql' || arg.startsWith('repos/'))!.split('?')[0]!))];
  };
  const commands: [string, (g: GithubFixture) => void, (g: GithubFixture) => void][] = [
    ['accept', g => { solve(g, 'solver1'); }, g => { acceptBounty(g.repo, g.id, 1, headOfPull(g, 1)!); }],
    ['accept, the solution already merged', g => { solve(g, 'solver1'); mergeByHand(g.repo, g.id, 1, headOfPull(g, 1)!); }, g => { acceptBounty(g.repo, g.id, 1, headOfPull(g, 1)!); }],
    ['close', g => { solve(g, 'solver1'); mergeA(g, 1); }, g => { closeBounty(g.repo, g.id); }]
  ];

  it.each(commands)('%s: each read in turn writes nothing and names why', (_name, prepare, command) => {
    let asked: string[] = [];
    posted(g => { prepare(g); g.update({ calls: [] }); command(g); asked = reads(g); })();
    expect(asked.length).toBeGreaterThan(0);
    const went: string[] = [];
    for (const read of asked) posted(g => {
      prepare(g);
      const before = [writes(g), git(g.repo, ['rev-parse', 'HEAD'])];
      g.update({ fail: read, calls: [] });
      try { command(g); went.push(read); }
      catch (error) { expect((error as { reason?: string }).reason, read).toMatch(/^[a-z]+(-[a-z]+)+$/); }
      g.update({ fail: undefined });
      if (!went.includes(read)) expect([writes(g), git(g.repo, ['rev-parse', 'HEAD'])], read).toEqual(before);
    })();
    expect(went).toEqual([]);
  });
});
