// BT119: `apply` is an ordinary Git merge followed by `accept`, and how a bounty stands is read from GitHub alone.
// Against the GitHub stand-in and real Git repositories.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { acceptText, unacceptText } from '../../../packages/box-bounty/accept.js';
import { FORMAT_MARKER, readFormat } from '../../../packages/box-bounty/format.js';
import { acceptBounty, applyBounty, closeBounty, loadRecord, postBounty, renderStatus, statusDocument } from '../../../packages/box-bounty/index.js';
import { renderBountyIssue } from '../../../packages/box-bounty/issue.js';
import { setMarkPauseForTests } from '../../../packages/box-bounty/close.js';
import { forgetRecords } from '../../../packages/box-bounty/keep.js';
import { answerGhInProcess, fixture, refused, unpostedFixture, type GithubFixture } from './github-fixture.js';
import { git, recordFilePath, runRoot } from './support.js';

answerGhInProcess(true);
setMarkPauseForTests(() => {});

const bountyBranch = (g: GithubFixture) => `box-bounty/${g.id}`;
const hasBranch = (g: GithubFixture) => git(g.bare, ['for-each-ref', `refs/heads/${bountyBranch(g)}`]) !== '';
const tipOf = (g: GithubFixture) => git(g.bare, ['rev-parse', `refs/heads/${bountyBranch(g)}`]);
const comments = (g: GithubFixture) => g.state().comments.map(comment => comment.body);
const issue = (g: GithubFixture) => g.state().issues[0]!;
const head = (g: GithubFixture) => git(g.repo, ['rev-parse', 'HEAD']);
const onBare = (g: GithubFixture, args: readonly string[]) => git(g.bare, ['-c', 'user.name=maintainer', '-c', 'user.email=maintainer@test.invalid', ...args]);
const statusOf = (g: GithubFixture) => renderStatus(g.repo, { id: g.id });
const commit = (g: GithubFixture, path: string, content: string) => {
  writeFileSync(join(g.repo, path), content);
  git(g.repo, ['add', path]);
  git(g.repo, ['commit', '-qm', `owner: ${path}`]);
};

// The owner's own identity, which the merge is made with.
const asOwner = (g: GithubFixture) => { git(g.repo, ['config', 'user.name', 'Owner']); git(g.repo, ['config', 'user.email', 'owner@test.invalid']); };
// GitHub lands a pull request on the bounty branch as a merge commit, a squash, or a rebase, and marks it merged.
function mergeOnGitHub(g: GithubFixture, n: number, sha: string, how: 'merge' | 'squash' | 'rebase'): void {
  const base = tipOf(g);
  const merged = how === 'merge'
    ? onBare(g, ['commit-tree', `${sha}^{tree}`, '-p', base, '-p', sha, '-m', 'Merge pull request'])
    : onBare(g, ['commit-tree', `${sha}^{tree}`, '-p', base, '-m', how]);
  onBare(g, ['update-ref', `refs/heads/${bountyBranch(g)}`, merged]);
  g.update({ prs: g.state().prs.map(pr => pr.number === n ? { ...pr, merged: true, merged_at: '2026-12-25T10:00:00Z', state: 'closed', merge_commit_sha: merged } : pr) });
}
// Someone pushed the solver's commits to the bounty branch by hand: the stand-in marks the pull request merged with its head.
const pushByHand = (g: GithubFixture, sha: string) => onBare(g, ['update-ref', `refs/heads/${bountyBranch(g)}`, sha]);

describe('BT119 — apply merges, accepts and finishes the branch', { timeout: 120000 }, () => {
  it('a clean apply: one merge commit, the accept comment alone, the issue closed, the branch gone, the issue text untouched', () => fixture(g => {
    asOwner(g);
    const sha = g.pr('solver');
    const body = issue(g).body;
    const before = head(g);
    const result = applyBounty(g.repo, g.id, 1, { commit: sha });
    expect(git(g.repo, ['rev-list', '--parents', '-n', '1', 'HEAD']).split(' ').slice(1)).toEqual([before, sha]);
    expect(git(g.repo, ['log', '-1', '--format=%s'])).toBe(`Merge #1 for ${g.id}: Repair app`);
    expect(git(g.repo, ['log', '-1', '--format=%an <%ae>'])).toBe('Owner <owner@test.invalid>');
    expect(result.lines).toEqual([`Merged: #1 into main as ${head(g).slice(0, 12)}.`, 'Accepted: #1 by @solver.', 'next: git push -u origin main']);
    expect(result.branchKept).toBeNull();
    expect(comments(g)).toEqual([acceptText(g.id, 1, sha)]);
    expect(issue(g).state).toBe('closed');
    expect(issue(g).body).toBe(body);
    expect(g.state().prs[0]!.merged).toBe(true);
    expect(hasBranch(g)).toBe(false);
  }));

  it('running it again prints the merge as already there and posts nothing', () => fixture(g => {
    asOwner(g);
    const sha = g.pr('solver');
    applyBounty(g.repo, g.id, 1, { commit: sha });
    const merged = head(g);
    const again = applyBounty(g.repo, g.id, 1, { commit: sha });
    expect(again.lines).toEqual(['Merged already: #1 is in main.', 'Accepted: #1 by @solver.', 'next: git push -u origin main']);
    expect(again.merged).toEqual({ branch: 'main', commit: null, already: true });
    expect(again.accepted.posted).toBe(false);
    expect(head(g)).toBe(merged);
    expect(comments(g)).toHaveLength(1);
  }));

  it('applies a solution accepted earlier', () => fixture(g => {
    asOwner(g);
    const sha = g.pr('solver');
    acceptBounty(g.repo, g.id, 1, sha);
    const result = applyBounty(g.repo, g.id, 1, { commit: sha });
    expect(result.accepted.posted).toBe(false);
    expect(result.merged.already).toBe(false);
    expect(comments(g)).toHaveLength(1);
    expect(hasBranch(g)).toBe(false);
  }));

  it('a conflict is left as Git leaves it and nothing is accepted; after resolving, the same command accepts', () => fixture(g => {
    asOwner(g);
    const sha = g.pr('solver');
    commit(g, 'app.txt', 'changed by the owner\n');
    const before = head(g);
    let message = '';
    try { applyBounty(g.repo, g.id, 1, { commit: sha }); } catch (error) { message = (error as Error).message; }
    expect(message).toContain(`#1 conflicts in app.txt; it is not accepted; next: resolve and commit, then run omakase-box apply ${g.id} 1 ${sha.slice(0, 12)} again, or git merge --abort`);
    expect(git(g.repo, ['rev-parse', 'MERGE_HEAD'])).toBe(sha);
    expect(readFileSync(join(g.repo, 'app.txt'), 'utf8')).toContain('<<<<<<<');
    expect(head(g)).toBe(before);
    expect(comments(g)).toEqual([]);
    expect(issue(g).state).toBe('open');
    // Run again in the middle of the merge: Git's own refusal, still nothing accepted.
    refused(() => applyBounty(g.repo, g.id, 1, { commit: sha }), 'merge-failed');
    expect(comments(g)).toEqual([]);
    commit(g, 'app.txt', 'fixed\n');
    const result = applyBounty(g.repo, g.id, 1, { commit: sha });
    expect(result.lines[0]).toBe('Merged already: #1 is in main.');
    expect(comments(g)).toEqual([acceptText(g.id, 1, sha)]);
    expect(issue(g).state).toBe('closed');
  }));

  it('uncommitted changes the merge would overwrite: Git refuses, the file is kept, nothing is accepted', () => fixture(g => {
    asOwner(g);
    const sha = g.pr('solver');
    writeFileSync(join(g.repo, 'app.txt'), 'unsaved\n');
    const before = head(g);
    refused(() => applyBounty(g.repo, g.id, 1, { commit: sha }), 'merge-failed');
    expect(readFileSync(join(g.repo, 'app.txt'), 'utf8')).toBe('unsaved\n');
    expect(head(g)).toBe(before);
    expect(comments(g)).toEqual([]);
    expect(issue(g).state).toBe('open');
    expect(hasBranch(g)).toBe(true);
  }));

  it('GitHub cannot be written after the merge: the refusal says so, and the same command then accepts', () => fixture(g => {
    asOwner(g);
    const sha = g.pr('solver');
    g.update({ fail: '/comments', failWritesOnly: true });
    refused(() => applyBounty(g.repo, g.id, 1, { commit: sha }), 'accept-incomplete');
    const merged = head(g);
    expect(git(g.repo, ['rev-parse', 'HEAD^2'])).toBe(sha);
    expect(comments(g)).toEqual([]);
    expect(issue(g).state).toBe('open');
    expect(hasBranch(g)).toBe(true);
    g.update({ fail: undefined, failWritesOnly: undefined });
    const result = applyBounty(g.repo, g.id, 1, { commit: sha });
    expect(result.lines[0]).toBe('Merged already: #1 is in main.');
    expect(head(g)).toBe(merged);
    expect(comments(g)).toEqual([acceptText(g.id, 1, sha)]);
  }));

  it('no hook of the repository runs during the merge', () => fixture(g => {
    asOwner(g);
    const sha = g.pr('solver');
    const marker = join(g.scratch, 'hook-ran');
    for (const name of ['pre-merge-commit', 'prepare-commit-msg', 'commit-msg', 'post-merge', 'post-checkout', 'reference-transaction']) {
      const hook = join(g.repo, '.git', 'hooks', name);
      writeFileSync(hook, `#!/bin/sh\necho ${name} >> '${marker.replaceAll('\\', '/')}'\n`);
      chmodSync(hook, 0o755);
    }
    applyBounty(g.repo, g.id, 1, { commit: sha });
    expect(existsSync(marker)).toBe(false);
  }));

  it('every refusal of accept comes before the merge: another accepted, a moved head, another account', () => fixture(g => {
    asOwner(g);
    const first = g.pr('solver');
    const second = g.pr('other');
    const before = head(g);
    refused(() => applyBounty(g.repo, g.id, 1, { commit: '0'.repeat(40) }), 'pull-request-moved');
    g.update({ account: 'stranger' });
    // Another account reads none of this account's bounties.
    refused(() => applyBounty(g.repo, g.id, 1, { commit: first }), 'unknown-bounty');
    g.update({ account: 'owner' });
    acceptBounty(g.repo, g.id, 1, first);
    refused(() => applyBounty(g.repo, g.id, 2, { commit: second }), 'already-accepted');
    expect(head(g)).toBe(before);
    expect(comments(g)).toHaveLength(1);
  }));

  // The poster's own settings can keep `git merge` from making its commit. `--no-commit` exits 0; `--squash` Git itself
  // refuses beside `--no-ff`.
  it.each([['--no-commit', 'git merge made no merge commit; nothing was accepted; next: '], ['--squash', 'nothing was accepted; next: ']])('branch.main.mergeOptions=%s accepts nothing', (option, words) => fixture(g => {
    asOwner(g);
    git(g.repo, ['config', 'branch.main.mergeOptions', option]);
    const sha = g.pr('solver');
    const before = head(g);
    expect(() => applyBounty(g.repo, g.id, 1, { commit: sha })).toThrow(words);
    refused(() => applyBounty(g.repo, g.id, 1, { commit: sha }), 'merge-failed');
    expect(head(g)).toBe(before);
    expect(comments(g)).toEqual([]);
    expect(issue(g).state).toBe('open');
    expect(hasBranch(g)).toBe(true);
  }));

  it('a reward another account may have edited: nothing is merged until the amount is stated', () => fixture(g => {
    asOwner(g);
    const sha = g.pr('solver');
    g.update({ issues: g.state().issues.map(entry => ({ ...entry, editedBy: ['stranger'] })) });
    const before = head(g);
    expect(() => applyBounty(g.repo, g.id, 1, { commit: sha })).toThrow(/--reward/);
    expect(head(g)).toBe(before);
    expect(comments(g)).toEqual([]);
  }, 'Repair app', undefined, 5));

  it('the branch stays while the accepted pull request is not marked merged', () => fixture(g => {
    asOwner(g);
    const sha = g.pr('solver');
    g.update({ markDelay: 1000 });
    const result = applyBounty(g.repo, g.id, 1, { commit: sha });
    expect(result.branchKept).toBe(`Branch kept: ${bountyBranch(g)} (its pull request is not marked merged); next: omakase-box close ${g.id}`);
    expect(tipOf(g)).toBe(sha);
    g.update({ markDelay: 0 });
    const closed = closeBounty(g.repo, g.id);
    expect(closed.outcome).toBe('accepted');
    expect(closed.branchKept).toBeNull();
    expect(hasBranch(g)).toBe(false);
    expect(comments(g)).toHaveLength(1);
  }));
});

// What master 1d860cfb kept of a post that stopped: events, kind `history` and a version 2 block.
describe('BT119 — a post stopped by the earlier version still finishes', { timeout: 120000 }, () => {
  it.each([['before the branch push', 'preparing'], ['after the branch push', 'branch-pushed']] as const)('stopped %s', (_when, state) => unpostedFixture(g => {
    const id = 'bt-0123456789ab';
    const branch = `box-bounty/${id}`;
    const work = head(g);
    const createdAt = '2026-12-20T10:00:00.000Z';
    const text = readFileSync(join(g.repo, 'TASK.md'), 'utf8');
    const reward = { amount: 5, currency: 'USD' as const };
    const made = renderBountyIssue({ format: { schemaVersion: 4, kind: 'box-bounty', id, repository: 'owner/project', branch, workCommit: work, createdAt, reward }, title: 'Repair app', task: text, board: '', licence: { file: null, declared: null } });
    const old = { schemaVersion: 2, kind: 'box-bounty', id, repository: 'owner/project', workCommit: work, branch, withChanges: false, createdAt, state: { kind: 'open' }, reward, terms: 'merged-solution-earns-whole' };
    const body = `${made.body.slice(0, made.body.indexOf(FORMAT_MARKER))}${FORMAT_MARKER}\n${JSON.stringify(old)}\n-->\n`;
    const record = {
      schemaVersion: 1, kind: 'box-bounty-record', id, title: 'Repair app', createdAt, reward: { amount: 5 }, stage: 'posting',
      content: { task: { file: 'TASK.md', text }, tool: 'omakase-box@0.0.0' }, events: [{ stage: 'posting', at: createdAt }],
      github: { repository: 'owner/project', account: 'owner', kind: 'history', branch, title: made.title, body, commit: work, base: work, pushed: [], state, issue: null, pending: `post-incomplete: ${state}; issue not recorded; next: run the same omakase-box post again, or omakase-box close ${id}` }
    };
    git(g.repo, ['update-ref', `refs/box-bounty/${id}`, work]);
    if (state === 'branch-pushed') git(g.repo, ['push', '-q', g.bare, `${work}:refs/heads/${branch}`]);
    const file = recordFilePath(g.repo, id);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);

    expect(postBounty({ root: g.repo, taskPath: join(g.repo, 'TASK.md'), reward: '5' })).toMatchObject({ outcome: 'finished', record: { id } });
    expect(g.state().issues).toHaveLength(1);
    const read = readFormat(g.state().issues[0]!.body);
    expect(read.kind === 'present' && [read.value.schemaVersion, read.value.id, read.value.workCommit, read.value.reward.amount]).toEqual([4, id, work, 5]);
    expect(git(g.bare, ['rev-parse', `refs/heads/${branch}`])).toBe(work);
    expect(existsSync(file)).toBe(false);
  }));
});

describe('BT119 — an ignored file is never overwritten by the merge', { timeout: 120000 }, () => {
  // `local` is what the owner has on disk and Git ignores; `solved` is what the solution adds.
  const cases: readonly (readonly [string, string, string, string, string])[] = [
    ['a file at the same path', '.env.local', '.env.local', '.env.local', '.env.local'],
    ['a folder in the way of a file', 'cache/', 'cache/kept.txt', 'cache', 'cache/kept.txt'],
    ['a file in the way of a folder', '/cache', 'cache', 'cache/new.txt', 'cache']
  ];
  it.each(cases)('%s', (_title, ignore, local, solved, named) => fixture(g => {
    asOwner(g);
    const sha = g.pr('solver', { [solved]: 'from the solver\n' });
    refusedAndKept(g, sha, ignore, local, named);
  }));

  it('a name that differs only in case, on a disk that ignores case', context => {
    const probe = runRoot('case');
    writeFileSync(join(probe, 'a'), '');
    if (!existsSync(join(probe, 'A'))) context.skip();
    fixture(g => {
      asOwner(g);
      const sha = g.pr('solver', { 'Secret.cfg': 'from the solver\n' });
      refusedAndKept(g, sha, 'secret.cfg', 'secret.cfg', 'secret.cfg');
    });
  });

  function refusedAndKept(g: GithubFixture, sha: string, ignore: string, local: string, named: string): void {
    writeFileSync(join(g.repo, '.git', 'info', 'exclude'), `${ignore}\n`);
    mkdirSync(dirname(join(g.repo, local)), { recursive: true });
    writeFileSync(join(g.repo, local), 'PRECIOUS\n');
    const before = head(g);
    let message = '';
    try { applyBounty(g.repo, g.id, 1, { commit: sha }); } catch (error) { message = (error as Error).message; }
    expect(message).toBe(`#1 would overwrite ${named}, which Git ignores; nothing was merged or accepted; next: move it aside, then run the same command again`);
    expect(readFileSync(join(g.repo, local), 'utf8')).toBe('PRECIOUS\n');
    expect(head(g)).toBe(before);
    expect(comments(g)).toEqual([]);
    expect(issue(g).state).toBe('open');
  }
});

describe('BT119 — how a bounty stands is read from GitHub', { timeout: 120000 }, () => {
  it.each(['merge', 'squash', 'rebase'] as const)('merged on GitHub as a %s counts with no accept comment, and close settles it', how => fixture(g => {
    asOwner(g);
    const sha = g.pr('solver');
    mergeOnGitHub(g, 1, sha, how);
    expect(statusOf(g)).toContain('accepted: #1 by');
    expect(statusOf(g)).toContain(`next: omakase-box close ${g.id}`);
    const result = closeBounty(g.repo, g.id);
    expect(result.outcome).toBe('accepted');
    // main does not have the merge yet, so the branch is its only holder and stays.
    expect(result.lines).toEqual(['Accepted: #1 by @solver.', `Branch kept: ${bountyBranch(g)} (the default branch does not have its tip yet); next: omakase-box close ${g.id}`]);
    expect(comments(g)).toEqual([acceptText(g.id, 1, sha)]);
    expect(issue(g).state).toBe('closed');
    expect(statusOf(g)).not.toContain('next:');
    onBare(g, ['update-ref', 'refs/heads/main', tipOf(g)]);
    expect(closeBounty(g.repo, g.id).lines).toEqual(['Accepted: #1 by @solver.']);
    expect(hasBranch(g)).toBe(false);
    expect(comments(g)).toHaveLength(1);
  }));

  it('a hand push does not count and does not block close; it can be accepted after closing', () => fixture(g => {
    asOwner(g);
    const sha = g.pr('solver');
    pushByHand(g, sha);
    expect(statusOf(g)).toContain(`omakase-box accept ${g.id} 1`);
    expect(statusOf(g)).not.toContain('accepted: #1');
    const closed = closeBounty(g.repo, g.id);
    expect(closed.outcome).toBe('closed');
    expect(closed.lines[0]).toBe(`Closed: ${g.id}. Nothing was accepted.`);
    expect(comments(g)).toEqual([]);
    expect(issue(g).state).toBe('closed');
    expect(statusOf(g)).toContain('closed, nothing accepted');
    expect(acceptBounty(g.repo, g.id, 1, sha).posted).toBe(true);
    expect(comments(g)).toEqual([acceptText(g.id, 1, sha)]);
    expect(statusOf(g)).toContain('accepted: #1 by');
  }));

  it('one pushed by hand cannot be accepted over a real merge', () => fixture(g => {
    asOwner(g);
    const first = g.pr('solver');
    const second = g.pr('other');
    mergeOnGitHub(g, 1, first, 'squash');
    pushByHand(g, second);
    const before = head(g);
    for (const run of [() => acceptBounty(g.repo, g.id, 2, second), () => applyBounty(g.repo, g.id, 2, { commit: second })]) {
      expect(run).toThrow(`#1 is merged; its solver is owed; nothing was sent; next: omakase-box status ${g.id}`);
    }
    expect(head(g)).toBe(before);
    expect(comments(g)).toEqual([]);
    expect(acceptBounty(g.repo, g.id, 1, first).posted).toBe(true);
    expect(comments(g)).toEqual([acceptText(g.id, 1, first)]);
  }));

  it('an accept whose solver cannot be read is not closed over', () => fixture(g => {
    asOwner(g);
    const sha = g.pr('solver');
    g.update({ comments: [{ body: acceptText(g.id, 1, sha), user: { login: 'owner' } }], prs: g.state().prs.map(pr => ({ ...pr, user: null as never })) });
    refused(() => closeBounty(g.repo, g.id), 'github-response-invalid');
    expect(issue(g).state).toBe('open');
    expect(hasBranch(g)).toBe(true);
    expect(comments(g)).toHaveLength(1);
  }));

  it.each([['comments', '/comments'], ['pull request list', '/pulls?']])('status with the %s unreadable states nothing about what is accepted or waiting', (_what, fail) => fixture(g => {
    asOwner(g);
    const view = () => JSON.stringify(statusDocument(g.repo, { id: g.id }, () => {}));
    g.update({ fail });
    expect(statusOf(g)).toContain('; solutions not read');
    expect(statusOf(g)).not.toContain('no solution yet');
    expect(view()).toContain('"accepted":null');
    expect(view()).toMatch(/"unavailable":\{/);
    g.update({ fail: undefined });
    closeBounty(g.repo, g.id);
    forgetRecords();
    g.update({ fail });
    const closed = statusOf(g);
    expect(closed).toContain('the outside state could not be refreshed');
    expect(closed).not.toContain('nothing accepted');
    expect(closed).not.toContain('accepted:');
    expect(view()).toMatch(/"unavailable":\{/);
    expect(view()).toContain('"next":null');
  }));

  it('the poster\'s own merged pull request never counts', () => fixture(g => {
    asOwner(g);
    const sha = g.pr('owner');
    mergeOnGitHub(g, 1, sha, 'merge');
    expect(statusOf(g)).not.toContain('accepted: #1');
    expect(closeBounty(g.repo, g.id).outcome).toBe('closed');
    expect(comments(g)).toEqual([]);
  }));

  it('two merged solutions and none accepted: close refuses', () => fixture(g => {
    asOwner(g);
    const first = g.pr('solver');
    const second = g.pr('other');
    mergeOnGitHub(g, 1, first, 'squash');
    mergeOnGitHub(g, 2, second, 'squash');
    refused(() => closeBounty(g.repo, g.id), 'merged-unchosen');
    expect(issue(g).state).toBe('open');
  }));

  it('an accepted solution that is merged nowhere is not closed over', () => fixture(g => {
    asOwner(g);
    const sha = g.pr('solver');
    g.update({ comments: [{ body: acceptText(g.id, 1, sha), user: { login: 'owner' } }] });
    refused(() => closeBounty(g.repo, g.id), 'accepted');
    expect(issue(g).state).toBe('open');
    expect(hasBranch(g)).toBe(true);
  }));

  it('close removes the branch once; a second close says so; neither writes a comment', () => fixture(g => {
    asOwner(g);
    expect(closeBounty(g.repo, g.id).lines).toEqual([`Closed: ${g.id}. Nothing was accepted.`]);
    expect(hasBranch(g)).toBe(false);
    expect(closeBounty(g.repo, g.id).lines).toEqual([`Closed already: ${g.id}.`]);
    expect(comments(g)).toEqual([]);
    expect(loadRecord(g.repo, g.id).stage).toBe('closed');
    expect(comments(g)).not.toContain(unacceptText(g.id));
  }));

  it('close with an unreadable GitHub writes nothing', () => fixture(g => {
    asOwner(g);
    g.update({ fail: '/comments' });
    expect(() => closeBounty(g.repo, g.id)).toThrow();
    expect(issue(g).state).toBe('open');
    expect(hasBranch(g)).toBe(true);
  }));
});
