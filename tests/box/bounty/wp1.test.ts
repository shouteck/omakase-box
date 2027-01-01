// WP1: the website holds the deal. `post` tells it of the bounty; with no usable answer from it, no command works the
// reward, the accepted solution or payment out from GitHub. PF5's stand-in website, the stand-in GitHub.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { acceptBounty, attemptStatus, listRecords, loadRecord, postBounty, renderStatus, submitTaken, takeBounty } from '../../../packages/box-bounty/index.js';
import { submittedStatus } from '../../../packages/box-bounty/attempt.js';
import { scratchHomePerTest } from './scratch-home.js';
import { fixture, postedFixture, unpostedFixture, type GhState } from './github-fixture.js';
import { CLI_DIST, git, runRoot } from './support.js';
import { setBoardAddress } from './test-env.js';
scratchHomePerTest('wp1');

const STANDIN = fileURLToPath(new URL('./board-standin.cjs', import.meta.url));
const CLOSED_PORT = 'http://127.0.0.1:9';
const UNREACHABLE = 'Omakase Box could not be reached.';
let folder: string;
let board: string;
let server: ChildProcess;
type Route = { status?: number; body?: unknown; silent?: true };
const routes = (next: Record<string, Route>) => writeFileSync(join(folder, 'routes.json'), JSON.stringify(next));
const requests = (): { method: string; path: string; body: string }[] => {
  const file = join(folder, 'requests.jsonl');
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
};

beforeAll(async () => {
  folder = runRoot('wp1-board');
  mkdirSync(folder, { recursive: true });
  server = spawn(process.execPath, [STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
});
afterAll(() => { server.kill(); });
beforeEach(() => { writeFileSync(join(folder, 'requests.jsonl'), ''); routes({}); });

/** The command as it is run: its lines, one process. */
const cli = (repo: string, ...args: string[]): string => {
  const run = spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args], { cwd: repo, encoding: 'utf8', env: process.env, timeout: 60000 });
  expect(run.status, run.stderr + run.stdout).toBe(0);
  return run.stdout;
};
const postLines = (repo: string): string[] => cli(repo, 'post', '--task', 'TASK.md', '--reward', '45').trimEnd().split('\n');
const idIn = (lines: readonly string[]): string => /^(bt-[a-f\d]{12}) — posted — /.exec(lines[0]!)![1]!;
const tellings = () => requests().filter(request => request.method === 'POST' && request.path !== '/api/posting-allowed');
const ASKING = '/api/posting-allowed';

describe('post tells the website', { timeout: 180000 }, () => {
  const POSTED = '/api/bounties/*/posted';
  const listedAnswer = { status: 200, body: { bounty: { id: '$ID', repository: { name: '$REPOSITORY' }, links: { issue: 'https://github.com/$REPOSITORY/issues/$ISSUE' } } } };

  it('once, with the repository and the issue and nothing else; listed, it prints what it printed', () => unpostedFixture(({ repo }) => {
    setBoardAddress(board);
    routes({ [POSTED]: listedAnswer });
    const lines = postLines(repo);
    const id = idIn(lines);
    expect(lines.join('\n')).not.toContain('next:');
    expect(lines.join('\n')).not.toMatch(/listed/i);
    expect(tellings().map(request => [request.path, JSON.parse(request.body)])).toEqual([[`/api/bounties/${id}/posted`, { repository: 'owner/project', issue: loadRecord(repo, id).github.issue!.number }]]);
  }));

});

// ---- before anything is created ----------------------------------------------

/** Everything a post could leave behind, on GitHub and here. */
const left = (context: { repo: string; bare: string; state(): GhState }) => {
  const { issues, comments, labels } = context.state();
  return { issues, comments, labels, remote: git(context.bare, ['for-each-ref']), refs: git(context.repo, ['for-each-ref']), records: listRecords(context.repo).map(entry => entry.record.id) };
};
const ABOVE_REFUSAL = 'Not posted: above your maximum per bounty (omakasebox.dev/me)';
const UNREAD_REFUSAL = 'Not posted: Omakase Box could not be reached';

describe('post asks before it creates anything', { timeout: 180000 }, () => {
  const post = (repo: string) => postBounty({ root: repo, taskPath: join(repo, 'TASK.md'), reward: '45' });

  it.each([
    ['no', () => routes({ [ASKING]: { status: 200, body: { allowed: false, reason: 'above-maximum' } } }), 'above-maximum', ABOVE_REFUSAL],
    ['a server error', () => routes({ [ASKING]: { status: 500, body: {} } }), 'board-unread', UNREAD_REFUSAL],
    ['a 404', () => routes({ [ASKING]: { status: 404, body: { allowed: true } } }), 'board-unread', UNREAD_REFUSAL],
    ['an answer that does not read', () => routes({ [ASKING]: { status: 200, body: '<html>' } }), 'board-unread', UNREAD_REFUSAL],
    ['an answer that says more', () => routes({ [ASKING]: { status: 200, body: { allowed: true, more: 1 } } }), 'board-unread', UNREAD_REFUSAL],
    ['no answer', () => routes({ [ASKING]: { silent: true } }), 'board-unread', UNREAD_REFUSAL],
    ['no connection', () => setBoardAddress(CLOSED_PORT), 'board-unread', UNREAD_REFUSAL]
  ] as [string, () => void, string, string][])('%s: refused, and nothing is left behind', (_name, answer, reason, words) => unpostedFixture(context => {
    setBoardAddress(board);
    answer();
    const before = left(context);
    expect(() => post(context.repo)).toThrow(expect.objectContaining({ reason, message: expect.stringContaining(words) }));
    expect(left(context)).toEqual(before);
    expect(tellings()).toEqual([]);
  }));

});

// ---- part 2 -----------------------------------------------------------------

/** A bounty with a reward, one solution by another account, accepted by the poster's comment on GitHub. */
function accepted(run: (context: { repo: string; id: string; commit: string; state(): GhState }) => void): void {
  postedFixture(({ repo, id, state }) => {
    const commit = state().prs[0]!.head.sha;
    acceptBounty(repo, id, state().prs[0]!.number, commit);
    run({ repo, id, commit, state });
  }, { prAuthor: 'solver1', reward: 45 });
}

const DOWN: [string, () => void][] = [
  ['no connection', () => setBoardAddress(CLOSED_PORT)],
  ['a server error', () => { setBoardAddress(board); routes({ '/bounties/*.json': { status: 500, body: {} } }); }],
  ['an answer that does not read', () => { setBoardAddress(board); routes({ '/bounties/*.json': { status: 200, body: '<html>' } }); }]
];
/** No reward, nobody accepted or owed, no payment word. A solution's own line may name its author. */
const DEAL = /\$\d|@solver1|accept|owe|payment:|paid/i;

describe('g. the website gives no usable answer', { timeout: 180000 }, () => {
  it.each(DOWN)('%s: the poster\'s status shows what GitHub holds and nothing of the deal', (_name, down) => accepted(({ repo, id }) => {
    down();
    for (const args of [['status'], ['status', id], ['status', '--full']]) {
      const said = cli(repo, ...args);
      expect(said).toContain('Repair app');
      expect(said).toContain(`box-bounty/${id}`);
      expect(said).toContain('/issues/');
      expect(said).toContain('by solver1');
      expect(said).not.toContain('next:');
      expect(said.split(UNREACHABLE)).toHaveLength(2);
      expect(said).not.toMatch(DEAL);
      expect(said).not.toContain('omakase-box close');
    }
  }));

  it.each(DOWN)('%s: status --json holds null for the deal and says the website did not answer', (_name, down) => accepted(({ repo, id }) => {
    down();
    const document = JSON.parse(cli(repo, 'status', '--json'));
    expect(document.schema).toBe('box-bounty/status@13');
    expect(document.board).toMatchObject({ answered: false });
    expect(document.bounties[0]).toMatchObject({ id, stage: 'posted', reward: null, accepted: null, payment: null, owed_now: null });
    expect(document.bounties[0]).not.toHaveProperty('notAccepted');
  }));

  it.each(DOWN)('%s: look states the solution with no amount and no accepted line', (_name, down) => accepted(({ repo, id, commit, state }) => {
    down();
    const lines = cli(repo, 'look', id, String(state().prs[0]!.number)).trimEnd().split('\n');
    expect(lines.slice(-2)).toEqual([UNREACHABLE, `#${state().prs[0]!.number} is at ${commit.slice(0, 7)}.`]);
    expect(lines.join('\n')).not.toMatch(/\$45|is accepted|you then owe/);
  }));

  it('404 is an answer: status --json holds the issue\'s amount, and an accept comment alone is not an acceptance', () => accepted(({ repo, id }) => {
    setBoardAddress(board);
    const said = cli(repo, 'status', id);
    expect(said).not.toContain('accepted: #');
    expect(said).toContain('not listed yet');
    expect(said).not.toContain(UNREACHABLE);
    const document = JSON.parse(cli(repo, 'status', '--json'));
    expect(document.board).toMatchObject({ answered: true });
    expect(document.bounties[0]).toMatchObject({ stage: 'posted', reward: 45, accepted: null });
  }));

  it('a solver reads one line of how the pull request stands, naming nobody', () => postedFixture(({ bare, id, state, update }) => {
    update({ account: 'solver' });
    setBoardAddress(board);
    const detail = { bounty: { id, poster_says: { title: 'Fix the parser' }, state: 'open', reward: { amount: 45 }, automatic_payment: true, poster: 'owner', repository: { name: 'owner/project' }, issue_number: 1,
      answer: { branch: `box-bounty/${id}`, base_commit: git(bare, ['rev-parse', `refs/heads/box-bounty/${id}`]) }, solutions: { total: 0 }, payment: { state: 'nothing-owed' }, solution_list: [], accepted: null } };
    routes({ [`/bounties/${id}.json`]: { status: 200, body: detail } });
    const taken = takeBounty(id);
    if (taken.kind !== 'taken') throw new Error('not taken');
    setBoardAddress(CLOSED_PORT);
    expect(attemptStatus(id)).toBe(`${id} no pull request, issue open. ${UNREACHABLE}`);
    setBoardAddress(board);
    writeFileSync(join(taken.workspace, 'app.txt'), 'fixed\n');
    git(taken.workspace, ['commit', '-qam', 'Fix app.txt']);
    const number = Number(/^Submitted: #(\d+)/.exec(submitTaken(id))![1]);
    const edit = (change: Partial<GhState['prs'][number]>) => update({ prs: state().prs.map(pr => pr.number === number ? { ...pr, files: [{ filename: 'app.txt' }], ...change } : pr) });
    edit({});
    setBoardAddress(CLOSED_PORT);
    expect(attemptStatus(id)).toBe(`${id} pull request #${number} is open on GitHub. ${UNREACHABLE}`);
    edit({ state: 'closed' });
    expect(attemptStatus(id)).toBe(`${id} pull request #${number} is closed on GitHub. ${UNREACHABLE}`);
    edit({ state: 'closed', merged_at: '2026-11-02T00:00:00.000Z' });
    expect(attemptStatus(id)).toBe(`${id} pull request #${number} is submitted. ${UNREACHABLE}`);
    // Without the work folder only the website names the repository.
    expect(() => submittedStatus(id)).toThrow('Omakase Box could not be reached');
  }));
});

describe('every bounty of a status is asked, and reads from the one answer', { timeout: 180000 }, () => {
  it('six bounties, the sixth accepted on the website with no comment on GitHub', () => fixture(({ repo, id, state, update }) => {
    const [first] = state().issues;
    update({ issues: [first!, ...Array.from({ length: 5 }, (_one, n) => {
      const other = `bt-${String(n + 1).padStart(12, '0')}`;
      return { ...JSON.parse(JSON.stringify(first).replaceAll(id, other)), number: n + 2, html_url: first!.html_url.replace(/\d+$/, String(n + 2)) };
    })] });
    renderStatus(repo);
    const all = listRecords(repo).flatMap(entry => entry.record ?? []);
    expect(all).toHaveLength(6);
    const sixth = all[5]!;
    setBoardAddress(board);
    routes(Object.fromEntries(all.map(record => [`/bounties/${record.id}.json`, { status: 200, body: { bounty: {
      id: record.id, repository: { name: record.github.repository }, links: { issue: `https://github.com/${record.github.repository}/issues/${record.github.issue!.number}` },
      solutions: { total: 0 }, payment: { state: 'nothing-owed' },
      accepted: record.id === sixth.id ? { pull_request: 3, commit: 'a'.repeat(40), author: 'fern', at: '2026-11-02T00:00:00.000Z' } : null
    } } }])));
    const said = renderStatus(repo);
    expect(said).toContain('accepted: #3 by @fern');
    expect(said).not.toContain('not read yet');
    expect(said.split('Omakase Box: listed (')).toHaveLength(7);
  }, undefined, undefined, 45));
});
