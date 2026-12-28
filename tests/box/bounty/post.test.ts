// `post` is the one way a bounty is made, and running it twice never makes two. Everything here runs against the stand-in
// GitHub and a local bare remote.
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { closeStores, loadRecord, postBounty, previewPost } from '../../../packages/box-bounty/index.js';
import { fixture, refused, unpostedFixture, type GithubFixture } from './github-fixture.js';
import { CLI_DIST, git, recordFilePath, ROOT, runRoot, unfinishedId, write } from './support.js';

const taskFile = (text: string): string => {
  const path = join(runRoot('post-task'), 'TASK.md');
  write(join(path, '..'), 'TASK.md', text);
  return path;
};
const post = (repo: string, options: { readonly task?: string; readonly reward?: string } = {}) => {
  closeStores(); // each post is its own command
  return postBounty({ root: repo, taskPath: options.task ?? join(repo, 'TASK.md'), reward: options.reward ?? '5' });
};
const preview = (repo: string, options: { readonly task?: string; readonly reward?: string } = {}) => {
  closeStores();
  return previewPost({ root: repo, taskPath: options.task ?? join(repo, 'TASK.md'), reward: options.reward ?? '5' });
};
const posted = (repo: string, options: { readonly task?: string; readonly reward?: string } = {}) => {
  const result = post(repo, options);
  if (result.outcome !== 'posted') throw new Error(result.outcome);
  return result.record;
};
const branches = (bare: string): string[] => git(bare, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/box-bounty']).split('\n').filter(line => line !== '');
const held = (repo: string): string => git(repo, ['for-each-ref', '--format=%(refname)', 'refs/box-bounty']);
const commit = (repo: string, name: string): string => {
  write(repo, name, `${name}\n`);
  git(repo, ['add', name]);
  git(repo, ['-c', 'user.name=owner', '-c', 'user.email=owner@example.invalid', 'commit', '-qm', name]);
  return git(repo, ['rev-parse', 'HEAD']);
};
/** What a refusal or a preview must leave as it found it: GitHub, the remote's branches, this clone's refs and files. */
const world = ({ repo, bare, state }: GithubFixture): unknown => {
  const { issues, comments, labels } = state();
  closeStores(); // the files alone, not what this process remembers
  return { issues, comments, labels, remote: branches(bare), refs: git(repo, ['for-each-ref']), file: unfinishedId(repo) ?? null };
};
const stopped = (context: GithubFixture, fault: Parameters<GithubFixture['update']>[0]): string => {
  context.update(fault);
  refused(() => post(context.repo), 'github-post-incomplete');
  context.update({ fail: undefined, failWritesOnly: false });
  return unfinishedId(context.repo)!;
};

describe('posting the same task again', { timeout: 120000 }, () => {
  // @guards P10
  it('makes one issue and one branch: the second says already open, whatever the reward or the line endings', () => unpostedFixture(context => {
    const { repo, bare, state } = context;
    const record = posted(repo);
    const url = record.github.issue!.url;
    const crlf = taskFile(readFileSync(join(repo, 'TASK.md'), 'utf8').replace(/\n/g, '\r\n'));
    for (const again of [{}, { reward: '9' }, { task: crlf }]) {
      expect(post(repo, again)).toMatchObject({ outcome: 'already-open', found: { id: record.id, reward: 5, issue: { url } } });
    }
    expect(state().issues).toHaveLength(1);
    expect(branches(bare)).toEqual([`box-bounty/${record.id}`]);
    const said = spawnSync(process.execPath, [CLI_DIST, 'bounty', 'post', '--task', 'TASK.md', '--reward', '9'], { cwd: repo, encoding: 'utf8', env: process.env });
    expect(said.status, said.stderr).toBe(0);
    expect(said.stdout).toBe(`${record.id} — already open for $5 — ${url}\nnext: omakase-box status ${record.id}\n`);
  }));

  // @guards P10
  it('two posts at the same time make one bounty', async () => {
    let running: Promise<{ status: number | null; stdout: string; stderr: string }[]> | undefined;
    let context: GithubFixture | undefined;
    unpostedFixture(world => {
      context = world;
      // Both children start here, with the stand-in's environment.
      running = Promise.all([0, 1].map(() => new Promise<{ status: number | null; stdout: string; stderr: string }>(done => {
        const child = spawn(process.execPath, [CLI_DIST, 'bounty', 'post', '--task', 'TASK.md', '--reward', '5'], { cwd: world.repo, env: process.env });
        let stdout = ''; let stderr = '';
        child.stdout.on('data', chunk => { stdout += String(chunk); });
        child.stderr.on('data', chunk => { stderr += String(chunk); });
        child.on('close', status => done({ status, stdout, stderr }));
      })));
    });
    const runs = await running!;
    // The second waits its turn and finds the first one's bounty.
    expect(runs.map(run => run.status), JSON.stringify(runs)).toEqual([0, 0]);
    expect(runs.filter(run => run.stdout.includes('— posted —'))).toHaveLength(1);
    expect(runs.filter(run => run.stdout.includes('— already open for $5 —'))).toHaveLength(1);
    expect(context!.state().issues).toHaveLength(1);
    expect(branches(context!.bare)).toHaveLength(1);
  });

  // @guards P10
  it.each([
    ['after the push', { fail: '/issues', failWritesOnly: true }, 0],
    ['after the issue is created and its answer lost', { loseIssueResponse: true }, 1]
  ])('finishes a post stopped %s with the same id and commit, though HEAD moved', (_when, fault, issues) => unpostedFixture(context => {
    const { repo, bare, state } = context;
    const id = stopped(context, fault);
    expect(state().issues).toHaveLength(issues);
    const frozen = loadRecord(repo, id).github;
    commit(repo, 'later.txt');
    expect(post(repo)).toMatchObject({ outcome: 'finished', record: { id, github: { commit: frozen.commit, body: frozen.body } } });
    expect(state().issues).toHaveLength(1);
    expect(git(bare, ['rev-parse', `refs/heads/box-bounty/${id}`])).toBe(frozen.commit);
    expect(branches(bare)).toHaveLength(1);
  }));

  it('refuses another reward while the post is unfinished, changing nothing', () => unpostedFixture(context => {
    const { repo } = context;
    const id = stopped(context, { fail: '/issues', failWritesOnly: true });
    const before = [world(context), readFileSync(recordFilePath(repo, id), 'utf8')];
    expect(() => post(repo, { reward: '9' })).toThrow(`This task has an unfinished post for $5; nothing was posted; next: omakase-box post --task <file> --reward 5, or omakase-box close ${id}`);
    refused(() => preview(repo, { reward: '9' }), 'post-unfinished');
    expect([world(context), readFileSync(recordFilePath(repo, id), 'utf8')]).toEqual(before);
  }));

  it('keeps nothing of a refused first push: after a new commit the same command posts the new HEAD', () => unpostedFixture(context => {
    const { repo, bare } = context;
    const hook = join(bare, 'hooks', 'pre-receive');
    writeFileSync(hook, '#!/bin/sh\necho refused >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    refused(() => post(repo), 'github-push-refused');
    expect(unfinishedId(repo)).toBeUndefined();
    expect(held(repo)).toBe('');
    rmSync(hook);
    const head = commit(repo, 'fix.txt');
    expect(posted(repo).github.commit).toBe(head);
  }));
});

describe('what counts as already open', { timeout: 120000 }, () => {
  // @guards P10
  it.each([
    ['closed', (issue: Issue) => ({ ...issue, state: 'closed' })],
    ['opened by another account', (issue: Issue) => ({ ...issue, user: { login: 'stranger' } })],
    ['without the bounty marker', (issue: Issue) => ({ ...issue, body: issue.body.replace(/<!-- box-bounty:bt-[a-f\d]{12} -->/g, '') })]
  ])('not an issue holding the same text that is %s: a new bounty is posted', (_what, change) => fixture(context => {
    const { repo, id, state, update } = context;
    update({ issues: state().issues.map(change) });
    expect(posted(repo).id).not.toBe(id);
    expect(state().issues).toHaveLength(2);
  }));

  // @guards P10
  it('finds the match on the second page of the list, and refuses when the list cannot be read', () => fixture(context => {
    const { repo, id, state, update } = context;
    const filler = Array.from({ length: 100 }, (_, at) => ({ ...state().issues[0]!, number: 1000 + at, body: 'something else' }));
    update({ issues: [...filler, ...state().issues] });
    expect(post(repo)).toMatchObject({ outcome: 'already-open', found: { id } });

    update({ fail: '/issues' });
    const before = world(context);
    expect(() => post(repo, { task: taskFile('Another task\n') })).toThrow(/GitHub/);
    expect(world(context)).toEqual(before);
  }));

  // @guards P10
  it('matches only its own text: a task holding the answer heading, and one that begins another', () => unpostedFixture(({ repo, state }) => {
    const heading = taskFile('Tidy the guide.\n\n## How to answer\n\nKeep that heading.\n');
    const first = posted(repo, { task: heading }).id;
    const beginning = taskFile('Tidy the guide.\n');
    const second = posted(repo, { task: beginning }).id;
    const longer = posted(repo, { task: taskFile('Tidy the guide.\n\n## How to answer\n') }).id;
    expect(new Set([first, second, longer]).size).toBe(3);
    expect(post(repo, { task: heading })).toMatchObject({ outcome: 'already-open', found: { id: first } });
    expect(post(repo, { task: beginning })).toMatchObject({ outcome: 'already-open', found: { id: second } });
    expect(state().issues).toHaveLength(3);
  }));
});

type Issue = ReturnType<GithubFixture['state']>['issues'][number];

describe('post --preview', { timeout: 120000 }, () => {
  it('writes nothing and prints <id> where the id would stand', () => unpostedFixture(context => {
    const { repo } = context;
    const before = world(context);
    const shown = preview(repo);
    expect(shown).toMatchObject({ outcome: 'new', id: null, publication: { branch: 'box-bounty/<id>' } });
    const text = shown.lines.join('\n');
    expect(text).toContain('<!-- box-bounty:<id> -->');
    expect(text).not.toMatch(/bt-[a-f\d]{12}/);
    expect(shown.lines.at(-1)).toBe('preview only — nothing was posted. Run again without --preview to publish it.');
    expect(world(context)).toEqual(before);
  }));

  it('says an unfinished post and an open bounty as post would, and does nothing', () => unpostedFixture(context => {
    const { repo } = context;
    const id = stopped(context, { fail: '/issues', failWritesOnly: true });
    let before = world(context);
    expect(preview(repo)).toMatchObject({ outcome: 'unfinished', id });
    expect(world(context)).toEqual(before);
    post(repo);
    before = world(context);
    const shown = preview(repo, { reward: '9' });
    expect(shown).toMatchObject({ outcome: 'already-open', id, reward: 5 });
    expect(shown.lines).toEqual([`${id} — already open for $5 — ${context.state().issues[0]!.html_url}`, `next: omakase-box status ${id}`]);
    expect(world(context)).toEqual(before);
  }));
});

describe('the record of a post', { timeout: 120000 }, () => {
  it('leaves no file and no ref once posted', () => unpostedFixture(({ repo }) => {
    const { id } = posted(repo);
    expect(existsSync(recordFilePath(repo, id))).toBe(false);
    expect(held(repo)).toBe('');
  }));

  it('is listed by status while unfinished, with the command that finishes it, and standard input finishes it', () => unpostedFixture(context => {
    const { repo, state } = context;
    const cli = (args: readonly string[], input = '') => spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args], { cwd: repo, input, encoding: 'utf8', env: process.env });
    const args = ['post', '--task', '-', '--reward', '5'];
    context.update({ fail: '/issues', failWritesOnly: true });
    const failed = cli(args, 'Repair the greeting.\n');
    expect(failed.status, failed.stdout).toBe(3);
    context.update({ fail: undefined, failWritesOnly: false });
    const id = unfinishedId(repo)!;
    const status = cli(['status']).stdout;
    expect(status).toContain(`${id} — not finished posting — "Repair the greeting."`);
    expect(status).toContain(`next: omakase-box post --task - --reward 5, or omakase-box close ${id}`);
    const finished = cli(args, 'Repair the greeting.\n');
    expect(finished.stdout, finished.stderr).toContain(`${id} — posted — `);
    expect(state().issues).toHaveLength(1);
  }));

  it('takes its title from the first non-empty line and stores the tool that wrote it', () => unpostedFixture(context => {
    const { repo, state } = context;
    const task = taskFile('\n\n# Repair the greeting. Then more.\nbody\n');
    context.update({ fail: '/issues', failWritesOnly: true });
    refused(() => post(repo, { task }), 'github-post-incomplete');
    const record = loadRecord(repo, unfinishedId(repo)!);
    const { version } = JSON.parse(readFileSync(join(ROOT, 'packages/box-cli/package.json'), 'utf8')) as { version: string };
    expect(record.content!.tool).toBe(`omakase-box@${version}`);
    expect(record.title).toBe('Repair the greeting.');
    context.update({ fail: undefined, failWritesOnly: false });
    post(repo, { task });
    expect(state().issues[0]!.title).toBe(`[box bounty ${record.id}] Repair the greeting.`);
  }));
});
