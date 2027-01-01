// PC1: a bounty is its branch, whatever commit it is at. The poster may push to it; `take`, `submit` and `look` follow;
// `accept` leaves the branch alone and `close` removes it only when nothing on it would be lost. Real local Git, the
// stand-in GitHub and the stand-in board.
import { setBoardAddress } from './test-env.js';
import { acceptRoutes, websiteHolds } from './website-record.js';
import childProcess, { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { acceptBounty, closeBounty, lookBounty, renderStatus, submitTakenResult, takeBounty } from '../../../packages/box-bounty/index.js';
import { attemptStatus, submittedStatus } from '../../../packages/box-bounty/attempt.js';
import { mergeByHand } from './finish.js';
import { fixture, refused, type GithubFixture } from './github-fixture.js';
import { git, recordFilePath, runRoot } from './support.js';
import { scratchHomePerTest } from './scratch-home.js';
scratchHomePerTest('pc1');

const STANDIN = fileURLToPath(new URL('./board-standin.cjs', import.meta.url));
let folder: string;
let board: string;
let server: ChildProcess;

beforeAll(async () => {
  folder = runRoot('pc1-board');
  mkdirSync(folder, { recursive: true });
  server = spawn(process.execPath, [STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
});
afterAll(() => { server.kill(); });

/** The board lists the bounty, naming no commit. */
function listed(g: GithubFixture, record?: Record<string, unknown>): void {
  const bounty = { id: g.id, poster_says: { title: 'Fix the parser' }, state: 'open', reward: { amount: 45 }, automatic_payment: true, poster: 'owner', repository: { name: 'owner/project' },
    links: { issue: 'https://github.com/owner/project/issues/1' }, issue_number: 1, answer: { branch: `box-bounty/${g.id}` } };
  // With `record`, the website also records the accept it is told of.
  writeFileSync(join(folder, 'routes.json'), JSON.stringify(record === undefined ? { [`/bounties/${g.id}.json`]: { status: 200, body: { bounty } } } : acceptRoutes(g.id, bounty, record)));
  setBoardAddress(board);
}

const branchOf = (g: GithubFixture) => `box-bounty/${g.id}`;
const tipOf = (g: GithubFixture): string | null => git(g.bare, ['for-each-ref', '--format=%(objectname)', `refs/heads/${branchOf(g)}`]) || null;
const IDENTITY = ['-c', 'user.name=owner', '-c', 'user.email=owner@test.invalid'];
const onBare = (g: GithubFixture, args: readonly string[]) => git(g.bare, [...IDENTITY, ...args]);
const moveBranch = (g: GithubFixture, sha: string) => { onBare(g, ['update-ref', `refs/heads/${branchOf(g)}`, sha]); };

/** The poster commits one new file on top of the bounty branch, or on top of `parent` (a rewritten branch). */
function posterCommit(g: GithubFixture, file: string, parent?: string): string {
  const clone = join(g.scratch, `poster-${file}`);
  git(g.scratch, ['clone', '--quiet', '--branch', branchOf(g), g.bare, clone]);
  if (parent !== undefined) git(clone, ['reset', '--quiet', '--hard', parent]);
  writeFileSync(join(clone, file), `${file}\n`);
  git(clone, ['add', file]);
  git(clone, [...IDENTITY, 'commit', '-qm', `Add ${file}`]);
  git(clone, ['push', '--quiet', '--force', 'origin', `HEAD:refs/heads/${branchOf(g)}`]);
  return tipOf(g)!;
}

const setPull = (g: GithubFixture, n: number, change: Record<string, unknown>) =>
  g.update({ prs: g.state().prs.map(pr => pr.number === n ? { ...pr, ...change } : pr) });
/** The base commit GitHub gives with a pull request. */
const pullBase = (g: GithubFixture, n: number, sha: string) => setPull(g, n, { base: { ...g.state().prs.find(pr => pr.number === n)!.base, sha } });
/** What GitHub does with an open pull request when the branch it goes into is removed. */
const closePull = (g: GithubFixture, n: number) => setPull(g, n, { state: 'closed' });
const workIn = (workspace: string, text: string) => {
  writeFileSync(join(workspace, 'app.txt'), text);
  git(workspace, ['commit', '-qam', 'Fix app.txt']);
};
/** As GitHub does for every pull request. */
const pullRef = (g: GithubFixture, workspace: string, n: number) => git(workspace, ['push', '--quiet', '--force', g.bare, `HEAD:refs/pull/${n}/head`]);
/** A solution the poster has read, so its commit is here to merge. */
const solved = (g: GithubFixture): string => { const sha = g.pr('solver'); lookBounty(g.repo, g.id, 1); return sha; };

describe('the branch is the bounty', { timeout: 120000 }, () => {
  // @guards R6
  it('commits added before and after a take: take is at the tip, submit works after merging the update, look shows only the solver\'s files', () => fixture(g => {
    const before = posterCommit(g, 'before.txt');
    listed(g);
    g.update({ account: 'solver' });
    const taken = takeBounty(g.id);
    expect(taken.baseCommit).toBe(before);
    expect(git(taken.workspace, ['rev-parse', 'HEAD'])).toBe(before);
    expect(JSON.parse(readFileSync(join(taken.workspace, '.git', 'omakase-box', 'take.json'), 'utf8'))).toMatchObject({ baseCommit: before });

    posterCommit(g, 'after.txt');
    workIn(taken.workspace, 'solved\n');
    git(taken.workspace, ['fetch', '--quiet', 'origin']);
    git(taken.workspace, ['merge', '--quiet', '--no-edit', `origin/${branchOf(g)}`]);
    const result = submitTakenResult(g.id);
    expect(result).toMatchObject({ outcome: 'submitted', changedFiles: 1 });
    pullRef(g, taken.workspace, result.pullRequest);

    g.update({ account: 'owner' });
    const seen = lookBounty(g.repo, g.id, result.pullRequest);
    expect(seen.files).toEqual(['app.txt']);
    expect(seen.solution.added).toEqual([]);
  }));

  it('a merged update is not work of the solver\'s: with no commit of its own, submit refuses', () => fixture(g => {
    listed(g);
    g.update({ account: 'solver' });
    const taken = takeBounty(g.id);
    posterCommit(g, 'after.txt');
    git(taken.workspace, ['fetch', '--quiet', 'origin']);
    git(taken.workspace, ['merge', '--quiet', '--no-edit', `origin/${branchOf(g)}`]);
    refused(() => submitTakenResult(g.id), 'nothing-to-submit');
  }));

  it('a commit the solution was made on, then amended on the branch: the closest commit is compared from', () => fixture(g => {
    const posted = tipOf(g)!;
    const made = posterCommit(g, 'poster.txt');
    g.pr('solver');
    pullBase(g, 1, made);
    // posted - made becomes posted - amended: the tip shares only the posted commit with the solution.
    moveBranch(g, onBare(g, ['commit-tree', `${made}^{tree}`, '-p', posted, '-m', 'amended']));
    const seen = lookBounty(g.repo, g.id, 1);
    expect(seen.solution.from).toBe(made);
    expect(seen.files).toEqual(['app.txt']);
  }));

  it('the branch rewritten with no history in common: the solution is compared from the commit it was made on', () => fixture(g => {
    const posted = tipOf(g)!;
    g.pr('solver');
    moveBranch(g, onBare(g, ['commit-tree', `${posted}^{tree}`, '-m', 'rewritten']));
    expect(lookBounty(g.repo, g.id, 1).files).toEqual(['app.txt']);
    expect(lookBounty(g.repo, g.id, 1).solution.from).toBe(posted);
  }));

  it.each(['merge commit', 'squash'] as const)('a solution merged on GitHub as a %s still shows its own change', how => fixture(g => {
    const base = posterCommit(g, 'before.txt');
    const sha = g.pr('solver');
    pullBase(g, 1, base);
    const parents = how === 'merge commit' ? ['-p', base, '-p', sha] : ['-p', base];
    const landed = onBare(g, ['commit-tree', `${sha}^{tree}`, ...parents, '-m', how]);
    moveBranch(g, landed);
    setPull(g, 1, { merged: true, merged_at: '2026-12-25T10:00:00Z', state: 'closed', merge_commit_sha: landed });
    const seen = lookBounty(g.repo, g.id, 1);
    expect(seen.files).toEqual(['app.txt']);
    expect(seen.solution.from).toBe(base);
  }));
});

describe('accept leaves the branch alone, close finishes', { timeout: 120000 }, () => {
  it('accept with the solution in HEAD leaves the branch and pull request untouched', () => fixture(g => {
    const sha = solved(g);
    const tip = tipOf(g);
    mergeByHand(g.repo, g.id, 1, sha);
    const result = acceptBounty(g.repo, g.id, 1, sha);
    expect(result.lines.at(-1)).toBe('Accepted: #1 by @solver.');
    expect(tipOf(g)).toBe(tip);
    expect(g.state().prs[0]!.merged).not.toBe(true);
  }));

  it('close after a normal merge marks the pull request merged and removes the branch', () => fixture(g => {
    const sha = solved(g);
    mergeByHand(g.repo, g.id, 1, sha);
    acceptBounty(g.repo, g.id, 1, sha);
    expect(closeBounty(g.repo, g.id)).toMatchObject({ outcome: 'accepted', branchKept: null });
    expect(g.state().prs[0]!.merged).toBe(true);
    expect(tipOf(g)).toBeNull();
  }));

  it('close with the accepted pull request already closed pushes nothing and removes the branch whose tip is in main', () => fixture(g => {
    const sha = solved(g);
    mergeByHand(g.repo, g.id, 1, sha);
    acceptBounty(g.repo, g.id, 1, sha);
    closePull(g, 1);
    // Every push the bounty branch receives is logged, so a push of the accepted head would show.
    const pushed: string[] = [];
    const hook = join(g.bare, 'hooks', 'update');
    writeFileSync(hook, `#!/bin/sh\necho "$1 $3" >> "${join(g.scratch, 'pushes')}"\n`, { mode: 0o755 });
    expect(closeBounty(g.repo, g.id)).toMatchObject({ outcome: 'accepted', branchKept: null });
    expect(tipOf(g)).toBeNull();
    pushed.push(...readFileSync(join(g.scratch, 'pushes'), 'utf8').trim().split('\n'));
    expect(pushed).toEqual([`refs/heads/${branchOf(g)} ${'0'.repeat(40)}`]);
    expect(g.state().prs[0]!.merged).not.toBe(true);
  }));

  // @guards D7
  it('close after an accept that was never merged pushes nothing, removes the branch, and the solver stays accepted', () => fixture(g => {
    const sha = solved(g);
    const checkout = git(g.repo, ['rev-parse', 'HEAD']);
    acceptBounty(g.repo, g.id, 1, sha);
    expect(closeBounty(g.repo, g.id)).toMatchObject({ outcome: 'accepted', accepted: { n: 1, solver: 'solver' }, branchKept: null });
    expect(tipOf(g)).toBeNull();
    expect(g.state().prs[0]!.merged).not.toBe(true);
    expect(git(g.repo, ['rev-parse', 'HEAD'])).toBe(checkout);
    closePull(g, 1);
    const status = renderStatus(g.repo, { id: g.id });
    expect(status).toContain('accepted: #1 by @solver');
    expect(status).not.toContain('nothing accepted');
    expect(closeBounty(g.repo, g.id).accepted?.n).toBe(1);
    expect(g.state().comments).toHaveLength(1);
  }));

  // @guards D8
  it('after close, the accepted solver reads as accepted, with the work folder and without it', () => fixture(g => {
    listed(g);
    g.update({ account: 'solver' });
    const taken = takeBounty(g.id);
    workIn(taken.workspace, 'solved\n');
    const sent = submitTakenResult(g.id);
    pullRef(g, taken.workspace, sent.pullRequest);
    const head = git(taken.workspace, ['rev-parse', 'HEAD']);
    g.update({ account: 'owner' });
    const held = websiteHolds(sent.pullRequest, head, 'solver');
    listed(g, held);
    acceptBounty(g.repo, g.id, sent.pullRequest, head);
    // From here the website shows its record on the bounty.
    listed(g, held);
    writeFileSync(join(folder, 'routes.json'), JSON.stringify({ [`/bounties/${g.id}.json`]: JSON.parse(readFileSync(join(folder, 'routes.json'), 'utf8'))[`/api/bounties/${g.id}/acceptance`] }));
    closeBounty(g.repo, g.id);
    closePull(g, sent.pullRequest);
    g.update({ account: 'solver' });
    expect(attemptStatus(g.id)).toContain(`${g.id} accepted`);
    rmSync(taken.workspace, { recursive: true, force: true });
    expect(submittedStatus(g.id)).toContain(`${g.id} accepted`);
  }));

  it('close keeps a branch with the poster\'s own unmerged commit', () => fixture(g => {
    const added = posterCommit(g, 'later.txt');
    expect(closeBounty(g.repo, g.id).branchKept).toBe(`Branch kept: ${branchOf(g)} has commits that are not in main`);
    expect(tipOf(g)).toBe(added);
  }));

  it('close after an accept merged here keeps the branch with the poster\'s commit, pushing nothing', () => fixture(g => {
    const sha = solved(g);
    const added = posterCommit(g, 'later.txt');
    mergeByHand(g.repo, g.id, 1, sha);
    acceptBounty(g.repo, g.id, 1, sha);
    expect(closeBounty(g.repo, g.id).branchKept).toBe(`Branch kept: ${branchOf(g)} has commits that are not in main`);
    expect(tipOf(g)).toBe(added);
    expect(g.state().prs[0]!.merged).not.toBe(true);
  }));

  it('a commit pushed between the check and the removal stays: the removal holds only for the tip that was checked', () => fixture(g => {
    const posted = tipOf(g)!;
    const added = onBare(g, ['commit-tree', `${posted}^{tree}`, '-p', posted, '-m', 'pushed meanwhile']);
    const original = childProcess.spawnSync;
    childProcess.spawnSync = new Proxy(original, { apply(target, receiver, args) {
      if (Array.isArray(args[1]) && args[1].some(arg => String(arg).startsWith('--force-with-lease='))) moveBranch(g, added);
      return Reflect.apply(target, receiver, args);
    } });
    syncBuiltinESMExports();
    try { expect(closeBounty(g.repo, g.id).branchKept).toContain('Branch kept:'); }
    finally { childProcess.spawnSync = original; syncBuiltinESMExports(); }
    expect(tipOf(g)).toBe(added);
  }));

  it('an issue with no format block names no posted commit: close keeps a branch that moved on', () => fixture(g => {
    const added = posterCommit(g, 'later.txt');
    g.update({ issues: g.state().issues.map(issue => ({ ...issue, body: `<!-- box-bounty:${g.id} -->\n` })) });
    rmSync(recordFilePath(g.repo, g.id), { force: true });
    expect(existsSync(recordFilePath(g.repo, g.id))).toBe(false);
    expect(closeBounty(g.repo, g.id).branchKept).toContain('has commits that are not in main');
    expect(tipOf(g)).toBe(added);
  }));
});
