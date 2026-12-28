import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyBounty, closeBounty, listGitHubAnswers, loadRecord, lookBounty, postBounty, previewPost, renderStatus } from '../../../packages/box-bounty/index.js';
import { CLI_DIST, fingerprint, git, readRecordRaw, recordFilePath, unfinishedId, runRoot, write } from './support.js';
import { resolveProgram } from '../../../packages/box-bounty/program.js';
import { git as objectGit, gitWriteBlob } from '../../../packages/box-bounty/git.js';
import { fixture, headOfPull, leakCanary, postedFixture, refused, unpostedFixture, withoutGh } from './github-fixture.js';
import type { GhState } from './github-fixture.js';

const asked = (repo: string) => ({ root: repo, taskPath: join(repo, 'TASK.md'), reward: '1' });
const post = (repo: string) => postBounty(asked(repo));

describe('GitHub bounty destination, entirely offline', () => {
  it('isolates co-located runnable gh, git and node and restores lookup after failure', () => fixture(({ repo, state }) => {
    const gh = resolveProgram('gh').path;
    withoutGh(() => {
      const poison = join(dirname(resolveProgram('git').path), process.platform === 'win32' ? 'gh.exe' : 'gh');
      copyFileSync(gh, poison);
      const previousGhProgram = process.env['BT15_GH_PROGRAM'];
      process.env['BT15_GH_PROGRAM'] = poison;
      try {
        expect(dirname(resolveProgram('gh').path)).toBe(dirname(resolveProgram('git').path));
        expect(dirname(resolveProgram('node').path)).toBe(dirname(resolveProgram('git').path));
        const probe = spawnSync(resolveProgram('gh').path, ['auth', 'status'], { cwd: repo, encoding: 'utf8', timeout: 5000, windowsHide: true });
        expect(probe.status, probe.stderr).toBe(0);
        expect(state().calls).toEqual([['auth', 'status']]);
        const parentPath = process.env.PATH;
        const parentExecPath = process.env.GIT_EXEC_PATH;
        const failure = new Error('BT6a-ci deliberate failure');
        expect(() => withoutGh(() => {
          expect(() => resolveProgram('gh')).toThrow();
          expect(git(repo, ['rev-parse', 'HEAD'])).toMatch(/^[a-f0-9]{40}$/);
          throw failure;
        })).toThrow(failure);
        expect(process.env.PATH).toBe(parentPath);
        expect(process.env.GIT_EXEC_PATH).toBe(parentExecPath);
        expect(resolveProgram('gh').path).toBe(poison);
        expect(state().calls).toEqual([['auth', 'status']]);
      } finally {
        if (previousGhProgram === undefined) delete process.env['BT15_GH_PROGRAM']; else process.env['BT15_GH_PROGRAM'] = previousGhProgram;
        rmSync(poison);
      }
    });
  }));
  it('points the branch at the newest commit the repository already has — no file content is uploaded', () => unpostedFixture(({ repo, bare, state }) => {
    const before = fingerprint(repo);
    const head = git(repo, ['rev-parse', 'HEAD']);
    const objects = git(bare, ['count-objects', '-v']);
    const preview = previewPost(asked(repo)).lines.join('\n');
    expect(preview).toContain('public. Anyone can read');
    expect(preview).toContain('nothing new is published');
    expect(preview).toContain(`Base: commit ${head}`);
    const result = post(repo);
    if (result.outcome !== 'posted') throw new Error(result.outcome);
    const { id } = result.record;
    const pub = result.record.github;
    expect(pub.kind).toBe('history');
    expect(pub.base).toBe(head);
    expect(pub.commit).toBe(head);
    expect(pub.pushed).toEqual([]);
    expect(git(bare, ['rev-parse', `refs/heads/${pub.branch}`])).toBe(head);
    // Zero file content was uploaded: the branch is a name, nothing more.
    const countOf = (text: string): number => Number(/count: (\d+)/.exec(text)![1]);
    expect(countOf(git(bare, ['count-objects', '-v']))).toBe(countOf(objects));
    expect(state().issues).toHaveLength(1);
    const issue = state().issues[0]!;
    expect(issue.body).toContain('Repair the app.');
    expect(issue.body).not.toContain('## What was already tried'); // no note was written
    expect(issue.body).toContain(`start from the branch \`${pub.branch}\`.`);
    expect(issue.body.split('<!-- box-bounty:')[0]).not.toContain(head.slice(0, 12));
    expect(issue.body).not.toContain('work in progress'); // nothing new was published
    expect(issue.body).toContain('Fork this repository');
    expect(issue.body).toContain('Open a pull request into that same branch');
    expect(issue.body.split('\n')[0]).toContain('$1');
    expect(issue.body).toContain('Licence: no licence file');
    expect(issue.body).not.toContain('snapshot');
    expect(issue.body).not.toContain('NEVER_PUBLIC_SECRET');
    expect(issue.body).toContain(`<!-- box-bounty:${id} -->`);
    // Every bounty issue carries the box-bounty label — created when missing.
    expect(issue.labels).toEqual([{ name: 'box-bounty' }]);
    expect(state().labels).toEqual([{ name: 'box-bounty' }]);
    // The same words, with `<id>` where no id existed yet; the two were rendered at different moments.
    const undated = (text: string): string => text.replace(/"createdAt":"[^"]*"/, '"createdAt":""');
    expect(undated(preview)).toContain(undated(issue.body.replaceAll(id, '<id>')));
    expect(state().issues).toHaveLength(1);
    expect(renderStatus(repo, { full: true })).toContain(pub.issue!.url);
    expect(renderStatus(repo, { full: true })).not.toContain('snapshot-posted');
    expect(fingerprint(repo)).toEqual(before);
  }));

  // @guards P1
  it.each([
    ['private repository', 'github-private-repository', { private: true, visibility: 'private' }],
    ['unreadable visibility', 'github-visibility-unreadable', { malformed: true }],
    ['visibility error', 'github-visibility-unreadable', { fail: 'repos/owner/project' }],
    ['not signed in', 'github-not-signed-in', { auth: false }]
  ])('refuses %s without changing anything', (_label, reason, mutation) => unpostedFixture(({ repo, bare, update, state }) => {
    update(mutation as Partial<GhState>);
    const before = fingerprint(repo);
    refused(() => post(repo), String(reason));
    expect(fingerprint(repo)).toEqual(before);
    expect(unfinishedId(repo)).toBeUndefined();
    expect(spawnSync('git', ['-C', bare, 'show-ref'], { encoding: 'utf8' }).stdout).not.toContain('box-bounty');
    expect(state().issues).toHaveLength(0);
  }));

  it('refuses missing gh, a non-GitHub remote and mismatched pushurl', () => unpostedFixture(({ repo, bare, state }) => {
    expect(resolveProgram('gh').path).toBeTruthy();
    withoutGh(() => refused(() => post(repo), 'github-cli-missing'));
    git(repo, ['remote', 'set-url', 'origin', bare]);
    refused(() => post(repo), 'github-remote-required');
    git(repo, ['remote', 'set-url', 'origin', 'git@github.com:owner/project.git']);
    git(repo, ['remote', 'set-url', '--push', 'origin', 'git@github.com:other/project.git']);
    refused(() => post(repo), 'github-remote-mismatch');
    expect(state().issues).toHaveLength(0);
  }));

  it('does not finish an unfinished post towards another repository when origin changes', () => unpostedFixture(({ repo, update }) => {
    // A post that got as far as the pushed branch belongs to its repository: after origin is retargeted the same task is
    // a new post there (which the stand-in cannot serve: it holds one repository), and the held one is left as it was.
    update({ fail: '/issues', failWritesOnly: true });
    refused(() => post(repo), 'github-post-incomplete');
    git(repo, ['remote', 'set-url', 'origin', 'git@github.com:other/public.git']);
    update({ repository: 'other/public', fail: undefined });
    const id = unfinishedId(repo)!;
    const before = readRecordRaw(repo, id);
    refused(() => post(repo), 'github-git-failed');
    expect(readRecordRaw(repo, id)).toEqual(before);
    expect(unfinishedId(repo)).toBe(id);
  }));

  it('recovers a branch-only post and an issue created with a lost response without duplicates', () => unpostedFixture(({ repo, bare, state, update }) => {
    update({ fail: '/issues', failWritesOnly: true });
    refused(() => post(repo), 'github-post-incomplete');
    const id = unfinishedId(repo)!;
    expect(loadRecord(repo, id).github!.state).toBe('branch-pushed');
    expect(git(bare, ['show-ref'])).toContain(`refs/heads/box-bounty/${id}`);
    const publication = loadRecord(repo, id).github!;
    expect(git(repo, ['rev-parse', `refs/box-bounty/${id}-github`])).toBe(publication.commit);
    git(repo, ['gc', '--prune=now', '-q']);
    expect(git(repo, ['cat-file', '-t', publication.commit])).toBe('commit');
    update({ fail: undefined, loseIssueResponse: true });
    refused(() => post(repo), 'github-post-incomplete');
    expect(state().issues).toHaveLength(1);
    expect(post(repo)).toMatchObject({ outcome: 'finished', record: { id } });
    expect(state().issues).toHaveLength(1);
  }));

  it('close removes a branch after a failed issue post', () => unpostedFixture(({ repo, bare, update }) => {
    update({ fail: '/issues', failWritesOnly: true });
    refused(() => post(repo), 'github-post-incomplete');
    update({ fail: undefined }); closeBounty(repo, unfinishedId(repo)!);
    expect(spawnSync('git', ['-C', bare, 'show-ref'], { encoding: 'utf8' }).stdout).not.toContain('box-bounty');
    expect(spawnSync('git', ['-C', bare, 'show-ref'], { encoding: 'utf8' }).stdout).toContain('refs/heads/main');
  }));

  it('close discovers and closes an issue after its successful creation response was lost', () => unpostedFixture(({ repo, bare, update, state }) => {
    update({ loseIssueResponse: true });
    refused(() => post(repo), 'github-post-incomplete');
    const id = unfinishedId(repo)!;
    expect(loadRecord(repo, id).github!.issue).toBeNull();
    expect(state().issues).toHaveLength(1);
    const actual = state().issues[0]!;
    update({ issues: [{ ...actual, number: 2, html_url: 'https://github.com/owner/project/issues/2', user: { login: 'stranger' } }, actual] });
    closeBounty(repo, id);
    expect(loadRecord(repo, id).github!.issue!.number).toBe(1);
    expect(state().issues.find(issue => issue.number === 1)!.state).toBe('closed');
    expect(state().issues.find(issue => issue.number === 2)!.state).toBe('open');
    expect(state().comments).toHaveLength(1);
    expect(state().comments[0]!.body).toContain('Withdrawn.');
    // BT32: the pushed chain ref `refs/box-bounty-records/<id>` stays by design —
    // what a close removes is the solver branch under refs/heads/.
    expect(spawnSync('git', ['-C', bare, 'show-ref'], { encoding: 'utf8' }).stdout).not.toMatch(/refs\/heads\/box-bounty/);
    expect(spawnSync('git', ['-C', repo, 'show-ref', '--verify', '--quiet', `refs/box-bounty/${id}-github`]).status).toBe(1);
  }));

  it('lists facts, collects the signed-in author, applies, closes, removes the branch and records undo', () => postedFixture(({ repo, bare, id, state }) => {
    expect(listGitHubAnswers(repo, id)).toContain('#1 by owner: "app.txt"');
    const before = fingerprint(repo);
    lookBounty(repo, id, 1);
    expect(fingerprint(repo)).toEqual(before);
    const applied = applyBounty(repo, id, 1, { commit: headOfPull({ state }, 1) });
    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('fixed\n');
    expect(state().issues[0]!.state).toBe('closed');
    // BT107: the acceptance is posted before the decision, so the decision is the last comment.
    expect(state().comments.at(-1)!.body).toContain(applied.mergeCommit);
    expect(git(bare, ['branch', '--list', 'box-bounty/*'])).toBe('');
    expect(git(bare, ['branch', '--list', 'main'])).toBe('main');
    applyBounty(repo, id, 1, { commit: headOfPull({ state }, 1) });
    // BT107: the acceptance and the decision are two comments; a second apply posts nothing more.
    expect(state().comments).toHaveLength(2);
    expect(git(repo, ['rev-parse', 'HEAD'])).toBe(applied.mergeCommit);
    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('fixed\n');
  }));

  it.each(['stranger', 'renovate[bot]'])('collects and applies an answer from outside author %s — nothing a solver wrote runs', author => fixture(({ repo, id, pr }) => {
    const sentinel = join(runRoot('bt6-sentinel'), 'ran');
    const solution = pr(author, { 'check.cjs': `require('fs').writeFileSync(${JSON.stringify(sentinel)}, 'ran'); process.exit(0);` });
    const before = fingerprint(repo);
    const result = lookBounty(repo, id, 1);
    expect(result.solution.report.join('\n')).toContain(`GitHub account ${author}`);
    expect(result.solution.report.join('\n')).toContain('nothing in the solution was run');
    expect(result.solution.report.join('\n')).toContain('current code:');
    expect(existsSync(sentinel)).toBe(false);
    expect(fingerprint(repo)).toEqual(before);
    // Any account's answer may be applied — the solver's script lands as bytes,
    // never as a process.
    expect(applyBounty(repo, id, 1, { commit: solution }).outcome).toBe('applied');
    expect(readFileSync(join(repo, 'check.cjs'), 'utf8')).toContain('process.exit(0)');
    expect(existsSync(sentinel)).toBe(false);
  }));

  it('refuses a pull request with a Git symlink without materializing it or changing local state', () => fixture(({ repo, bare, id, update }) => {
    const publication = loadRecord(repo, id).github!;
    const env = { GIT_INDEX_FILE: join(runRoot('bt6-link-index'), 'index') };
    objectGit(repo, ['read-tree', publication.commit], env);
    const oid = gitWriteBlob(repo, Buffer.from('../outside'));
    objectGit(repo, ['update-index', '--add', '--cacheinfo', `120000,${oid},evil-link`], env);
    const tree = objectGit(repo, ['write-tree'], env);
    const sha = objectGit(repo, ['-c', 'user.name=solver', '-c', 'user.email=solver@test.invalid', 'commit-tree', tree, '-p', publication.commit, '-m', 'link']);
    git(repo, ['push', bare, `${sha}:refs/pull/1/head`]);
    update({ prs: [{ number: 1, user: { login: 'owner' }, base: { ref: publication.branch, repo: { full_name: publication.repository } }, head: { sha }, files: [{ filename: 'evil-link' }] }] });
    const before = fingerprint(repo);
    refused(() => lookBounty(repo, id, 1), 'answer-unsafe-path');
    expect(fingerprint(repo)).toEqual(before);
    expect(existsSync(recordFilePath(repo, id))).toBe(false);
  }));

  it('keeps titles and hostile pull-request text out of shell command arguments', () => fixture(({ repo, id, state, update, pr }) => {
    expect(state().issues[0]!.title).toContain('$(echo title)&');
    expect(state().calls.every(args => !args.some(arg => arg.includes('$(echo title)')))).toBe(true);
    pr();
    update({ prs: state().prs.map(value => ({ ...value, head: { ...value.head, ref: '$(echo HEAD)&' }, title: leakCanary })) });
    lookBounty(repo, id, 1);
    expect(JSON.stringify(loadRecord(repo, id))).not.toContain('ghp_');
  }, 'Repair app $(echo title)&'));

  it('reads outside state each time, and says when GitHub was not read', () => fixture(({ repo, id, pr, update }) => {
    expect(renderStatus(repo)).toContain('none open');
    pr();
    const refreshed = renderStatus(repo);
    expect(refreshed).toContain('#1 by owner: "app.txt"');
    expect(renderStatus(repo, { full: true })).toContain('issue open');
    // BT17: the per-request collect commands are said once — the bounty's one
    // `next:` names the command shape and the listing names the request.
    expect(refreshed).toContain(`omakase-box look ${id} <number>`);
    update({ fail: '/issues' });
    const stale = renderStatus(repo);
    // A failed read names its reason (BT14); nothing read earlier is kept to show in its place.
    expect(stale).toContain('GitHub was not read (github-command-failed); next: omakase-box status asks again');
    expect(stale).not.toContain('#1 by owner');
  }));

  it.each([
    ['wrong base', 'github-pr-wrong-branch', {}, 'main'],
    ['hostile author', 'github-response-invalid', {}, undefined]
  ])('refuses %s without changing the record or worktree', (label, reason, extra, base) => postedFixture(({ repo, id, pr }) => {
    // A second pull request carries the shape under test; the master's own PR
    // waits beside it, uncollected.
    pr(label === 'hostile author' ? leakCanary : 'owner', extra, base);
    const before = fingerprint(repo);
    refused(() => lookBounty(repo, id, 2), reason);
    expect(fingerprint(repo)).toEqual(before);
    expect(existsSync(recordFilePath(repo, id))).toBe(false);
  }));

  it('refuses a missing PR and leaks no credential from gh errors or fields', () => postedFixture(({ repo, id, state, update, pr }) => {
    refused(() => lookBounty(repo, id, 999), 'github-pr-missing');
    pr('owner', { [leakCanary + '.txt']: 'data' });
    expect(listGitHubAnswers(repo, id)).not.toContain('ghp_');
    update({ fail: '/comments', failWritesOnly: true });
    closeBounty(repo, id, 'not wanted');
    expect(JSON.stringify(loadRecord(repo, id))).not.toContain('ghp_');
    expect(renderStatus(repo)).not.toContain('ghp_');
    expect(loadRecord(repo, id).github!.pending).toContain('local close stands');
    update({ fail: undefined }); closeBounty(repo, id, 'not wanted');
    expect(state().comments).toHaveLength(1);
    expect(state().comments[0]!.body).toContain('not wanted');
  }));

  it('keeps the local apply when the outside update fails, and resumes without another merge', () => postedFixture(({ repo, id, update, state }) => {
    update({ fail: '/comments', failWritesOnly: true });
    const applied = applyBounty(repo, id, 1, { commit: headOfPull({ state }, 1) });
    expect(loadRecord(repo, id).github!.pending).toContain('local apply stands');
    update({ fail: undefined }); applyBounty(repo, id, 1, { commit: headOfPull({ state }, 1) });
    expect(git(repo, ['rev-parse', 'HEAD'])).toBe(applied.mergeCommit);
    // BT107: the acceptance and the decision are both on the issue, each once.
    expect(state().comments.map(comment => comment.body.split('\n')[0])).toEqual([`omakase accept ${id} #1 ${headOfPull({ state }, 1)}`, `Applied as commit ${applied.mergeCommit}.`]);
    expect(loadRecord(repo, id).github!.pending).toBeNull();
  }, { collected: true }));

  it('a stranger comment carrying an exact decision marker cannot suppress the tool fact', () => postedFixture(({ repo, id, update, state }) => {
    update({ fail: '/comments', failWritesOnly: true });
    const applied = applyBounty(repo, id, 1, { commit: headOfPull({ state }, 1) });
    const body = `Applied as commit ${applied.mergeCommit}.\n\n<!-- box-bounty:${id}:apply -->`;
    update({ fail: undefined, comments: [{ body, user: { login: 'stranger' } }] });
    applyBounty(repo, id, 1, { commit: headOfPull({ state }, 1) });
    // BT107: the rerun also posts the acceptance (owner's, once); the decision is the one the stranger's text must not suppress.
    expect(state().comments.filter(comment => comment.user.login === 'owner' && comment.body.startsWith('Applied as commit'))).toEqual([{ body, user: { login: 'owner' } }]);
    expect(state().issues[0]!.state).toBe('closed');
  }, { collected: true }));

  
  it('routes the built CLI preview, post, status and PR commands through the adapter', () => unpostedFixture(({ repo, state, pr }) => {
    const cli = (...args: string[]) => spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args, '--repo', repo], { encoding: 'utf8' });
    const args = ['post', '--task', join(repo, 'TASK.md'), '--reward', '1'];
    const preview = cli(...args, '--preview');
    expect(preview.status, preview.stderr).toBe(0);
    expect(preview.stdout).toContain('Issue body:');
    expect(state().issues).toHaveLength(0);
    const posted = cli(...args);
    expect(posted.status, posted.stderr).toBe(0);
    const id = /^(bt-[a-f\d]{12}) — posted — /m.exec(posted.stdout)![1]!;
    pr('owner', {}, `box-bounty/${id}`, `box-bounty/${id}`);
    expect(cli('status').stdout).toContain('#1 by owner');
    // `answer` is gone: status carries the listing, and look reads the PR.
    expect(cli('answer', id).status).toBe(3);
    const collected = cli('look', id, '1');
    expect(collected.status).toBe(0); expect(collected.stdout).toContain('solution 1');
    expect(cli('apply', id, '1', headOfPull({ state }, 1) ?? '').status).toBe(0);
    expect(state().issues[0]!.state).toBe('closed');
    // `undo` is gone: the agent's own git revert reverses the merge it named.
    expect(cli('undo', id).status).toBe(3);
  }));
});
