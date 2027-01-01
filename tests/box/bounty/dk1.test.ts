// DK1: `post` asks the website whether the task is open, then ends in one of two ways: posted and listed, or not posted,
// with what the run made taken away again. The stand-in website and the stand-in GitHub.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bountyFolder, closeStores, postBounty } from '../../../packages/box-bounty/index.js';
import { setPostPauseForTests } from '../../../packages/box-bounty/post.js';
import { unpostedFixture, type GithubFixture } from './github-fixture.js';
import { scratchHomePerTest } from './scratch-home.js';
import { CLI_DIST, git, runRoot } from './support.js';
import { setBoardAddress } from './test-env.js';
scratchHomePerTest('dk1');

type Route = { status?: number; body?: unknown };
const ASKING = '/api/posting-allowed';
const POSTED = '/api/bounties/*';
const LISTED: Route = { status: 200, body: { bounty: { id: '$ID', repository: { name: '$REPOSITORY' }, links: { issue: 'https://github.com/$REPOSITORY/issues/$ISSUE' } } } };
const ABOVE: Route = { status: 409, body: { type: 'https://omakasebox.dev/problems/above-maximum', title: 'Above the maximum', status: 409, detail: 'x', not_listed: { reason: 'above-maximum', issues: ['$REPOSITORY#$ISSUE'] } } };
const LOST_ANSWER = 'An issue may be open on GitHub; Omakase Box does not list it.';

let folder = '';
let address = '';
let server: ChildProcess;
const routes = (next: Record<string, Route>) => writeFileSync(join(folder, 'routes.json'), JSON.stringify(next));
const requests = (): { method: string; path: string; body: string }[] => {
  const file = join(folder, 'requests.jsonl');
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
};
const calls = (ending: string) => requests().filter(request => request.path.endsWith(ending));
beforeAll(async () => {
  folder = runRoot('dk1-board');
  mkdirSync(folder, { recursive: true });
  server = spawn(process.execPath, [fileURLToPath(new URL('./board-standin.cjs', import.meta.url)), folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  address = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
});
afterAll(() => { server.kill(); });
/** The waits between two tellings, and what a test does at one of them. */
let pauses: number[] = [];
let atPause: (n: number) => void = () => undefined;
beforeEach(() => {
  writeFileSync(join(folder, 'requests.jsonl'), '');
  routes({});
  pauses = [];
  atPause = () => undefined;
  setPostPauseForTests(ms => { pauses.push(ms); atPause(pauses.length); });
});
afterEach(() => { setPostPauseForTests(null); });

const post = (repo: string, reward = '45') => {
  closeStores(); // each post is its own command
  return postBounty({ root: repo, taskPath: join(repo, 'TASK.md'), reward });
};
const posted = (repo: string) => {
  const result = post(repo);
  if (result.outcome !== 'posted') throw new Error(result.outcome);
  return result.record;
};
const branches = (bare: string): string[] => git(bare, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/box-bounty']).split('\n').filter(line => line !== '');
const open = (context: GithubFixture) => context.state().issues.filter(issue => issue.state === 'open');
const nothingOpen = (context: GithubFixture): void => {
  expect(open(context)).toEqual([]);
  expect(branches(context.bare)).toEqual([]);
};
/** The run's words when it fails. */
const failure = (repo: string, reward?: string): { reason: string; message: string } => {
  try { post(repo, reward); } catch (error) { return error as { reason: string; message: string }; }
  throw new Error('posted');
};
/** What the website answers for a task it holds as the bounty of this issue. */
const held = (context: GithubFixture, id: string, number: number, over: Record<string, unknown> = {}) =>
  ({ id, issue: number, reward: 45, commit: git(context.repo, ['rev-parse', 'HEAD']), accepted: false, solutions: 0, ...over });
const refused = (bounty: unknown): Route => ({ status: 409, body: { type: 'https://omakasebox.dev/problems/already-open', title: 'Already open', status: 409, detail: 'x', bounty } });
/** The next post works at once. */
const worksAgain = (context: GithubFixture): void => {
  routes({});
  expect(posted(context.repo).id).toMatch(/^bt-/);
  expect(open(context)).toHaveLength(1);
  expect(branches(context.bare)).toHaveLength(1);
};

describe('posted and listed', { timeout: 120000 }, () => {
  // @guards P10
  it('asks once with the reward, project and fingerprint, tells once, lists no issues and writes nothing under .git', () => unpostedFixture(context => {
    const { repo, state } = context;
    setBoardAddress(address);
    const record = posted(repo);
    const [asked, told] = requests();
    expect([asked!.method, told!.path]).toEqual(['GET', `/api/bounties/${record.id}`]);
    const url = new URL(asked!.path, address);
    expect([url.pathname, Object.fromEntries(url.searchParams)]).toEqual([ASKING, { poster: '8001', reward: '45', repository: 'owner/project', task: expect.stringMatching(/^[a-f\d]{64}$/) }]);
    expect(requests()).toHaveLength(2);
    expect(state().calls.map(call => call.join(' ')).filter(call => /issues\?/.test(call))).toEqual([]);
    expect(existsSync(bountyFolder(repo))).toBe(false);
    expect(git(repo, ['for-each-ref', 'refs/box-bounty'])).toBe('');
    expect(pauses).toEqual([]);
  }));

  it('with no website set nothing is asked or told', () => unpostedFixture(({ repo }) => {
    expect(posted(repo).id).toMatch(/^bt-/);
    expect(requests()).toEqual([]);
  }));

  it('told to wait, it tells again every 5 seconds until listed', () => unpostedFixture(context => {
    setBoardAddress(address);
    routes({ [POSTED]: { status: 429, body: {} } });
    atPause = n => { if (n === 3) routes({}); };
    posted(context.repo);
    expect(pauses).toEqual([5000, 5000, 5000]);
    expect(requests().filter(request => request.method === 'PUT')).toHaveLength(4);
    expect(open(context)).toHaveLength(1);
  }));

  it('a listed bounty is not undone when the first answers were lost', () => unpostedFixture(context => {
    setBoardAddress(address);
    routes({ [POSTED]: { status: 500, body: {} } });
    atPause = () => routes({});
    posted(context.repo);
    expect(open(context)).toHaveLength(1);
    expect(branches(context.bare)).toHaveLength(1);
    expect(calls('/refresh')).toEqual([]);
  }));
});

describe('not posted: what the run made is taken away', { timeout: 180000 }, () => {
  it('not listed within a minute: the issue is closed, the website told, the branch removed', () => unpostedFixture(context => {
    setBoardAddress(address);
    routes({ [POSTED]: { status: 500, body: {} } });
    const said = failure(context.repo);
    expect(said).toMatchObject({ reason: 'board-unread', message: 'Not posted: Omakase Box did not list it within a minute; nothing is open' });
    expect(pauses.reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(60_000);
    expect(context.state().issues.map(issue => issue.state)).toEqual(['closed']);
    // After the close, so a bounty saved after all is closed there too.
    expect(requests().at(-1)!.path).toMatch(/\/refresh$/);
    nothingOpen(context);
    worksAgain(context);
  }));

  it('above the maximum: at once', () => unpostedFixture(context => {
    setBoardAddress(address);
    routes({ [POSTED]: ABOVE });
    expect(failure(context.repo)).toMatchObject({ reason: 'above-maximum', message: 'Not posted: above your maximum per bounty (omakasebox.dev/me); nothing is open' });
    expect(pauses).toEqual([]);
    nothingOpen(context);
    worksAgain(context);
  }));

  it('a refused push', () => unpostedFixture(context => {
    const hook = join(context.bare, 'hooks', 'pre-receive');
    writeFileSync(hook, '#!/bin/sh\necho refused >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    const said = failure(context.repo);
    expect(said.reason).toBe('github-push-refused');
    expect(said.message).toMatch(/; nothing is open$/);
    nothingOpen(context);
    writeFileSync(hook, '#!/bin/sh\n');
    worksAgain(context);
  }));

  it('an issue GitHub refuses to create', () => unpostedFixture(context => {
    context.update({ ghFailure: { on: '/issues', stderr: 'HTTP 403: Forbidden', exit: 1, times: 1 } });
    const said = failure(context.repo);
    expect(said.reason).toBe('github-permission-denied');
    expect(said.message).toMatch(/; nothing is open$/);
    nothingOpen(context);
    worksAgain(context);
  }));

  it('the answer to creating the issue lost: the branch goes, and the open issue is not denied', () => unpostedFixture(context => {
    context.update({ loseIssueResponse: true });
    const said = failure(context.repo);
    expect(said.message.split('\n').at(-1)).toBe(LOST_ANSWER);
    expect(said.message).not.toContain('nothing is open');
    expect(branches(context.bare)).toEqual([]);
    expect(posted(context.repo).id).toMatch(/^bt-/);
  }));

  it('an undo that fails names the issue and the branch that are left', () => unpostedFixture(context => {
    const { repo, bare, state, update } = context;
    setBoardAddress(address);
    const hook = join(bare, 'hooks', 'pre-receive');
    writeFileSync(hook, '#!/bin/sh\nwhile read old new ref; do case "$new" in 0000000000000000000000000000000000000000) exit 1;; esac; done\n');
    chmodSync(hook, 0o755);
    routes({ [POSTED]: ABOVE });
    // The close is the only write to the issue itself.
    update({ fail: '/issues/', failWritesOnly: true });
    const said = failure(repo);
    const [issue] = state().issues;
    const [branch] = branches(bare);
    expect(said.reason).toBe('above-maximum');
    expect(said.message).toBe(`Not posted: above your maximum per bounty (omakasebox.dev/me)\nThe issue is still open: ${issue!.html_url}\nThe branch ${branch} is left on owner/project`);
  }));
});

describe('another post of the task', { timeout: 180000 }, () => {
  // @guards P10
  it('found by the first question: shown for the same reward, refused for another', () => unpostedFixture(context => {
    const { repo, state } = context;
    setBoardAddress(address);
    const bounty = held(context, 'bt-00000000000a', 7, { solutions: 2 });
    routes({ [ASKING]: { status: 200, body: { allowed: false, reason: 'already-open', bounty } } });
    expect(post(repo)).toMatchObject({ outcome: 'already-open', found: { id: bounty.id, reward: 45 } });
    expect(() => post(repo, '9')).toThrow(`${bounty.id} is already open for $45 with 2 solutions waiting; nothing was posted; the reward of an open bounty cannot change`);
    routes({ [ASKING]: { status: 200, body: { allowed: false, reason: 'already-open', bounty: { ...bounty, accepted: true } } } });
    expect(() => post(repo)).toThrow(`${bounty.id} has an accepted solution and is not closed yet; nothing was posted`);
    expect(state().issues).toEqual([]);
    expect(branches(context.bare)).toEqual([]);
  }));

  // @guards P10
  it('two whole posts at once from two clones leave one open issue, and both name that bounty', () => unpostedFixture(context => {
    const { repo, state, bare } = context;
    const other = join(runRoot('dk1-clone'), 'clone');
    cpSync(repo, other, { recursive: true });
    setBoardAddress(address);
    routes({ [POSTED]: { status: 429, body: {} } });
    let second = '';
    atPause = n => {
      if (n !== 1) return;
      // The other clone posts the whole way while the first waits, and is saved first.
      routes({});
      second = posted(other).id;
      const number = state().issues.find(issue => issue.body.includes(second))!.number;
      routes({ [POSTED]: refused(held(context, second, number)) });
    };
    const first = post(repo);
    expect(first).toMatchObject({ outcome: 'already-open', found: { id: second }, left: [] });
    expect(open(context)).toHaveLength(1);
    expect(state().issues).toHaveLength(2);
    expect(branches(bare)).toEqual([`box-bounty/${second}`]);
  }));

  it('the website refusing the saving for one at another reward: taken away, and refused as the first question would', () => unpostedFixture(context => {
    setBoardAddress(address);
    routes({ [POSTED]: refused(held(context, 'bt-00000000000a', 7, { reward: 60 })) });
    expect(failure(context.repo)).toMatchObject({ reason: 'already-open', message: 'bt-00000000000a is already open for $60; nothing was posted; the reward of an open bounty cannot change' });
    nothingOpen(context);
  }));

  it('the command prints the bounty that was saved first', () => unpostedFixture(context => {
    const { repo } = context;
    setBoardAddress(address);
    routes({ [POSTED]: refused(held(context, 'bt-00000000000a', 7)) });
    const run = spawnSync(process.execPath, [CLI_DIST, 'bounty', 'post', '--task', 'TASK.md', '--reward', '45'], { cwd: repo, encoding: 'utf8', env: process.env });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toBe('bt-00000000000a — already open for $45 — https://github.com/owner/project/issues/7\n');
    nothingOpen(context);
  }));
});

describe('the command', { timeout: 120000 }, () => {
  // @guards P10
  it('takes a task from standard input; its title is the first line, and the tool that wrote it is recorded', () => unpostedFixture(({ repo, state }) => {
    const run = spawnSync(process.execPath, [CLI_DIST, 'bounty', 'post', '--task', '-', '--reward', '5'], { cwd: repo, input: '\n\n# Repair the greeting. Then more.\nbody\n', encoding: 'utf8', env: process.env });
    expect(run.status, run.stderr).toBe(0);
    const [issue] = state().issues;
    expect(issue!.title).toMatch(/^\[box bounty bt-[a-f\d]{12}\] Repair the greeting\.$/);
  }));

  // @guards P10
  it('a refused first push keeps nothing: after a new commit the same command posts the new HEAD', () => unpostedFixture(context => {
    const { repo, bare } = context;
    const hook = join(bare, 'hooks', 'pre-receive');
    writeFileSync(hook, '#!/bin/sh\nexit 1\n');
    chmodSync(hook, 0o755);
    expect(failure(repo).reason).toBe('github-push-refused');
    writeFileSync(hook, '#!/bin/sh\n');
    writeFileSync(join(repo, 'fix.txt'), 'fix\n');
    git(repo, ['add', 'fix.txt']);
    git(repo, ['commit', '-qm', 'fix']);
    expect(posted(repo).github.commit).toBe(git(repo, ['rev-parse', 'HEAD']));
  }));
});
