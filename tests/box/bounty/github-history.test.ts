import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { acceptBounty, closeBounty, closeStores, loadRecord, lookBounty, postBounty, renderStatus } from '../../../packages/box-bounty/index.js';
import { mergeAndAccept } from './finish.js';
import { fingerprint, git, runRoot, write } from './support.js';
import { git as objectGit, gitWriteBlob } from '../../../packages/box-bounty/git.js';
import { fixture, postedFixture, refused, unpostedFixture } from './github-fixture.js';
import { headOfPull } from './github-fixture.js';

// BT6a: the bounty branch is real history — the newest commit GitHub already
// had and the poster's unpushed commits, so the branch points at HEAD itself. These tests stand on the shared offline fixture: the
// bare remote is github.com, the stand-in gh is the API.

const asked = (repo: string) => ({ root: repo, taskPath: join(repo, 'TASK.md'), reward: '1' });
const posted = (repo: string) => {
  const result = postBounty(asked(repo));
  if (result.outcome !== 'posted') throw new Error(result.outcome);
  return result;
};

describe('the GitHub bounty as an issue on the code that is already there', () => {
  it('publishes unpushed commits unchanged — count, identifiers and order preserved', () => unpostedFixture(({ repo, bare, state }) => {
    write(repo, 'one.txt', 'one\n'); git(repo, ['add', 'one.txt']);
    git(repo, ['-c', 'user.name=poster', '-c', 'user.email=poster@test.invalid', 'commit', '-qm', 'first local']);
    write(repo, 'two.txt', 'two\n'); git(repo, ['add', 'two.txt']);
    git(repo, ['-c', 'user.name=poster', '-c', 'user.email=poster@test.invalid', 'commit', '-qm', 'second local']);
    const [c1, c2] = git(repo, ['rev-list', '--topo-order', 'HEAD']).split('\n');
    const base = git(repo, ['rev-parse', 'HEAD~2']);
    const head = git(repo, ['rev-parse', 'HEAD']);
    const result = posted(repo);
    const pub = result.record.github!;
    expect(pub.base).toBe(base);
    expect(pub.commit).toBe(head);
    expect(pub.pushed!.map(commit => commit.sha)).toEqual([c2, c1]);
    // Identical history on the remote: same shas, same parents, same order.
    expect(git(bare, ['rev-list', '--topo-order', `refs/heads/${pub.branch}`])).toBe(git(repo, ['rev-list', '--topo-order', 'HEAD']));
    const issue = state().issues[0]!;
    expect(issue.body).not.toContain('work in progress');
  }));

  // @guards P3
  it('uncommitted changes and untracked files stay home, and post counts them', () => unpostedFixture(({ repo, bare }) => {
    write(repo, 'app.txt', 'uncommitted\n');
    write(repo, 'notes/untracked.txt', 'untracked\n');
    const head = git(repo, ['rev-parse', 'HEAD']);
    const result = posted(repo);
    expect(result.record.github!.commit).toBe(head);
    expect(result.notIncluded).toBe(2);
    // The branch is the public commit only; the worktree keeps its change.
    // refs/heads/ is spelled out: BT32's chain ref `refs/box-bounty-records/<id>` (BT58)
    // makes the bare `box-bounty/<id>` shorthand ambiguous to rev-parse.
    expect(git(bare, ['show', `refs/heads/${result.record.github!.branch}:app.txt`])).toBe('broken');
    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('uncommitted\n');
  }));

  // ST1: a staged change is uncommitted too; post publishes HEAD and counts the staged file as not included.
  it('staged changes stay home as well: the branch is HEAD, and post counts the staged file', () => unpostedFixture(({ repo, bare }) => {
    write(repo, 'app.txt', 'staged\n');
    git(repo, ['add', 'app.txt']);
    const head = git(repo, ['rev-parse', 'HEAD']);
    const result = posted(repo);
    expect(result.record.github!.commit).toBe(head);
    expect(result.notIncluded).toBe(1);
    expect(git(bare, ['show', `refs/heads/${result.record.github!.branch}:app.txt`])).toBe('broken');
    expect(git(repo, ['diff', '--cached', '--name-only'])).toBe('app.txt');
  }));

  // ST1: the commit that look shows is the one accept names, and its objects are in the poster's checkout after look, so
  // git checkout of that commit brings the solver's version of the file.
  it('after look and accept, git checkout of the commit look shows brings the solver\'s file into the poster\'s checkout', () => fixture(({ repo, id, pr }) => {
    const sha = pr('solver', { 'app.txt': 'solver version\n' });
    const looked = lookBounty(repo, id, 1);
    const shown = /omakase-box accept \S+ 1 ([a-f\d]{40})/.exec(looked.solution.report.join('\n'))?.[1];
    expect(shown).toBe(sha);
    acceptBounty(repo, id, 1, shown!);
    git(repo, ['checkout', shown!, '--', 'app.txt']);
    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('solver version\n');
  }));

  it('refuses a branch with no commit the remote has', () => unpostedFixture(({ repo }) => {
    git(repo, ['checkout', '--orphan', 'unrelated', '-q']);
    git(repo, ['rm', '-rf', '.', '-q']);
    write(repo, 'orphan.txt', 'unrelated\n'); git(repo, ['add', '-A']);
    git(repo, ['-c', 'user.name=poster', '-c', 'user.email=poster@test.invalid', 'commit', '-qm', 'unrelated history']);
    refused(() => posted(repo), 'github-no-public-base');
    git(repo, ['checkout', 'main', '-q']);
  }));

  it('refuses a pull request whose history does not descend from the bounty branch', () => postedFixture(({ repo, id, prCommit }) => {
    // A commit on unrelated history — a fork that never saw the repository.
    // The master's own pull request waits at #1; this one registers at #2.
    const env = { GIT_INDEX_FILE: join(runRoot('bt6a-orphan'), 'index') };
    objectGit(repo, ['read-tree', '--empty'], env);
    const blob = gitWriteBlob(repo, Buffer.from('unrelated\n'));
    objectGit(repo, ['update-index', '--add', '--cacheinfo', `100644,${blob},app.txt`], env);
    const tree = objectGit(repo, ['write-tree'], env);
    const sha = objectGit(repo, ['-c', 'user.name=solver', '-c', 'user.email=solver@test.invalid', 'commit-tree', tree, '-m', 'unrelated']);
    prCommit(sha);
    refused(() => lookBounty(repo, id, 2), 'github-pr-not-descended');
  }));

  it('refuses a pull request that changes nothing and one whose tree holds a submodule', () => postedFixture(({ repo, id, prCommit }) => {
    const pub = loadRecord(repo, id).github!;
    prCommit(pub.commit, 'solver', []);
    refused(() => lookBounty(repo, id, 2), 'answer-empty');
    // A gitlink entry (mode 160000) is a submodule — never materialized.
    const env = { GIT_INDEX_FILE: join(runRoot('bt6a-sub'), 'index') };
    objectGit(repo, ['read-tree', pub.commit], env);
    const fixed = gitWriteBlob(repo, Buffer.from('fixed\n'));
    objectGit(repo, ['update-index', '--add', '--cacheinfo', `100644,${fixed},app.txt`], env);
    objectGit(repo, ['update-index', '--add', '--cacheinfo', `160000,${pub.commit},vendor/sub`], env);
    const tree = objectGit(repo, ['write-tree'], env);
    const sha = objectGit(repo, ['-c', 'user.name=solver', '-c', 'user.email=solver@test.invalid', 'commit-tree', tree, '-p', pub.commit, '-m', 'sub']);
    prCommit(sha);
    refused(() => lookBounty(repo, id, 3), 'answer-unsafe-path');
  }));

  it('collects an answer on an enormous pull-request history without running any of it', () => postedFixture(({ repo, id, prCommit }) => {
    const pub = loadRecord(repo, id).github!;
    // 100 solver commits chained on the bounty branch — fetched, read and
    // merged as history, with nothing in them ever executed. K23: the chain
    // is one fast-import stream — the per-commit plumbing loop spent ~500
    // Git starts and was the suite's slowest test (~70s) on this host.
    let stream = '';
    let from = `from ${pub.commit}`;
    for (let n = 0; n < 100; n += 1) {
      const message = `solver ${n}`, content = `${n}\n`;
      stream += `commit refs/k23-huge/chain\nmark :${n + 1}\nauthor solver <solver@test.invalid> 1760000000 +0000\ncommitter solver <solver@test.invalid> 1760000000 +0000\ndata ${message.length}\n${message}\n${from}\nM 100644 inline counter.txt\ndata ${content.length}\n${content}\n`;
      from = `from :${n + 1}`;
    }
    const imported = spawnSync('git', ['-c', `safe.directory=${repo.replaceAll('\\', '/')}`, '-C', repo, 'fast-import', '--quiet'], { input: stream, encoding: 'utf8' });
    if (imported.status !== 0) throw new Error(`git fast-import failed: ${imported.stderr}`);
    const sentinel = join(runRoot('bt6a-huge-sentinel'), 'ran');
    prCommit(git(repo, ['rev-parse', 'refs/k23-huge/chain']), 'solver', ['counter.txt']);
    const result = lookBounty(repo, id, 2);
    expect(result.solution.report.join('\n')).toContain('100 commit(s)');
    expect(existsSync(sentinel)).toBe(false);
  }), 120000);

  it('a returned .gitattributes names no filter or hook — nothing solver-carried executes on fetch, report or merge', () => postedFixture(({ repo, id, scratch, pr, state }) => {
    // The owner checkout HAS a filter configured that writes a sentinel if it
    // ever runs: only a foreign .gitattributes could select it for the answer.
    const sentinel = join(scratch, 'filter-ran');
    const trigger = join(scratch, 'trigger.cjs');
    writeFileSync(trigger, `require('fs').writeFileSync(${JSON.stringify(sentinel.replaceAll('\\', '/'))}, 'ran'); process.stdin.pipe(process.stdout);`);
    git(repo, ['config', 'filter.hostile.clean', `node ${trigger.replaceAll('\\', '/')}`]);
    pr('solver', { '.gitattributes': '* filter=hostile\n', 'hostile-hook.sh': `#!/bin/sh\ntouch ${sentinel.replaceAll('\\', '/')}\n` });
    const before = fingerprint(repo);
    const result = lookBounty(repo, id, 2);
    expect(existsSync(sentinel)).toBe(false);
    mergeAndAccept(repo, id, 2, { commit: headOfPull({ state }, 2) });
    expect(existsSync(sentinel)).toBe(false);
    // It landed as ordinary bytes — it never ran anywhere in between.
    expect(readFileSync(join(repo, '.gitattributes'), 'utf8')).toBe('* filter=hostile\n');
  }));

  it('a commit added to the bounty branch does not stop look, and close keeps that branch', () => postedFixture(({ repo, bare, id, pr }) => {
    const prSha = pr();
    // Someone adds a commit to the remote branch — the solution is still compared with the posted commit.
    const pub = loadRecord(repo, id).github!;
    // BT116: a commit that is no pull request's head; a head pushed there would be a merged solution.
    const stray = git(bare, ['-c', 'user.name=other', '-c', 'user.email=other@test.invalid', 'commit-tree', '-m', 'stray', '-p', `refs/heads/${pub.branch}`, `${prSha}^{tree}`]);
    git(bare, ['update-ref', `refs/heads/${pub.branch}`, stray]);
    expect(lookBounty(repo, id, 2).files).toEqual(['app.txt']);
    // The branch is not this tool's to remove, so close keeps it and says so.
    expect(closeBounty(repo, id).branchKept).toContain('has commits that are not in main');
    expect(git(bare, ['rev-parse', `refs/heads/${pub.branch}`])).toBe(stray);
  }));


  // @guards R5
  it('refuses a pull request whose tree holds a .git path', () => postedFixture(({ repo, id, prCommit }) => {
    const pub = loadRecord(repo, id).github!;
    // Git's index refuses the name, so the tree is written entry by entry.
    const mktree = (input: string): string => spawnSync('git', ['-C', repo, 'mktree'], { input, encoding: 'utf8' }).stdout.trim();
    const blob = gitWriteBlob(repo, Buffer.from('planted\n'));
    const listing = spawnSync('git', ['-C', repo, 'ls-tree', pub.commit], { encoding: 'utf8' }).stdout;
    const tree = mktree(`${listing}040000 tree ${mktree(`100644 blob ${blob}\tconfig\n`)}\t.git\n`);
    prCommit(objectGit(repo, ['-c', 'user.name=solver', '-c', 'user.email=solver@test.invalid', 'commit-tree', tree, '-p', pub.commit, '-m', 'plant']), 'solver', ['app.txt']);
    refused(() => lookBounty(repo, id, 2), 'answer-unsafe-path');
  }));

  it('close names the branch it removes, and no commit of it', () => fixture(({ repo, bare, id, state }) => {
    write(repo, 'app.txt', 'committed work\n');
    git(repo, ['commit', '-qam', 'local work']);
    const pub = loadRecord(repo, id).github!;
    const closed = closeBounty(repo, id);
    expect(git(bare, ['branch', '--list', 'box-bounty/*'])).toBe('');
    expect(closed.branchKept).toBeNull();
    expect(state().comments.filter(comment => comment.body.includes('is removed'))).toEqual([]);
  }));
});
