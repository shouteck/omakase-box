// reads: packages/box-bounty/attempt.ts, tests/box/bounty/github-fixture.ts, tests/box/bounty/bt57.test.ts
// BT108 (Part 1): `submit` decides from the branch as Git reads it on the target, not from GitHub's summary, which can lag a push.
// The stand-in GitHub lags by N reads (pr.lag, with pr.stale as the head and count before the push); the waits are replaced by a recorder.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { submitTaken, takeBounty } from '../../../packages/box-bounty/index.js';
import { setBoardAddress } from './owner-settings.js';
import { SUBMIT_WAITS, setSubmitPauseForTests } from '../../../packages/box-bounty/attempt.js';
import { loadTaken } from '../../../packages/box-bounty/take.js';
import { postedFixture, type GhState } from './github-fixture.js';
import { git, runRoot } from './support.js';

const STANDIN = fileURLToPath(new URL('./board-standin.cjs', import.meta.url));
let folder: string;
let board: string;
let server: ChildProcess;
let table: Record<string, { status: number; body: unknown }> = {};
const route = (path: string, body: unknown, status = 200) => { table = { ...table, [path]: { status, body } }; writeFileSync(join(folder, 'routes.json'), JSON.stringify(table)); };

beforeAll(async () => {
  folder = runRoot('bt108-lag-board');
  mkdirSync(folder, { recursive: true });
  server = spawn(process.execPath, [STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
});
afterAll(() => { server.kill(); });
afterEach(() => setSubmitPauseForTests(null));

const detail = (bare: string, id: string) => ({ bounty: {
  id, state: 'open', reward: { amount: 45 }, pays_on_merge: true, owner: { login: 'owner' }, repository: { name: 'owner/project' },
  answer: { branch: `box-bounty/${id}`, base_commit: git(bare, ['rev-parse', `refs/heads/box-bounty/${id}`]) }, solutions: { total: 1 }, payment: { state: 'nothing-owed' }, solution_list: []
} });
/** Takes the bounty through the tool; returns the pull request number and the solver's workspace. */
function taken(bare: string, id: string) {
  writeFileSync(join(folder, 'requests.jsonl'), '');
  table = {};
  route('/none', {});
  setBoardAddress(board); // BT110: config removed; the board address is set in owner-settings, the solving line needs no setting
  route(`/bounties/${id}.json`, detail(bare, id));
  route('/api/solver/solver', { login: 'solver', methods: [], methods_more: 0, ways_set_up: { one_click: ['Stripe', 'PayPal'], on_merge: true }, takes: { stripe: false, paypal: false } });
  const result = takeBounty(id);
  if (result.kind !== 'taken') throw new Error('not taken');
  return { number: result.taken.pullRequest!.number, workspace: result.taken.workspace! };
}
/** The solver's own push: one commit changing app.txt, pushed to the branch the take named. Returns the new tip. */
function push(workspace: string, id: string): string {
  writeFileSync(join(workspace, 'app.txt'), `fixed for ${id}\n`);
  git(workspace, ['add', 'app.txt']);
  git(workspace, ['commit', '-q', '-m', 'Fix the demo app']);
  git(workspace, ['push', '-q', 'origin', `HEAD:refs/heads/${loadTaken(id)!.branch!}`]);
  return git(workspace, ['rev-parse', 'HEAD']);
}
const tipOf = (bare: string, id: string) => git(bare, ['rev-parse', `refs/heads/${loadTaken(id)!.branch!}`]);
type Pr = GhState['prs'][number];
const change = (state: () => GhState, update: (change: Partial<GhState>) => void, number: number, edit: (pr: Pr) => Pr) =>
  update({ prs: state().prs.map(pr => pr.number === number ? edit(pr) : pr) });
/** graphql calls since `from`: each read of the pull request, plus the ready-for-review mutation when submit marks it ready. */
const graphqlCalls = (state: () => GhState, from: number) => state().calls.slice(from).filter(call => call.includes('graphql')).length;

describe('BT108: submit decides from the pushed branch, and waits for GitHub to show it', { timeout: 120000 }, () => {
  it('SUBMIT_WAITS are 1, 2, 3 and 4 seconds', () => expect(SUBMIT_WAITS).toEqual([1, 2, 3, 4]));

  it('no push: nothing-to-submit at once, with its words, one read, and no wait', () => postedFixture(({ bare, id, state }) => {
    const { number } = taken(bare, id);
    const pauses: number[] = [];
    setSubmitPauseForTests(seconds => pauses.push(seconds));
    const before = state().calls.length;
    expect(() => submitTaken(id)).toThrow(expect.objectContaining({ reason: 'nothing-to-submit', message: expect.stringContaining(`pull request #${number} changes no file on GitHub — only the empty start commit is there`) }));
    expect(graphqlCalls(state, before)).toBe(1);
    expect(pauses).toEqual([]);
    expect(state().prs.find(pr => pr.number === number)).toMatchObject({ draft: true });
  }));

  it('pushed, GitHub shows it at once: submitted with one read and no wait', () => postedFixture(({ bare, id, state, update }) => {
    const { number, workspace } = taken(bare, id);
    const pauses: number[] = [];
    setSubmitPauseForTests(seconds => pauses.push(seconds));
    change(state, update, number, pr => ({ ...pr, files: [{ filename: 'app.txt' }] }));
    push(workspace, id);
    const before = state().calls.length;
    expect(submitTaken(id)).toContain('1 file(s) changed');
    expect(graphqlCalls(state, before)).toBe(2); // one read, then the ready-for-review mutation
    expect(pauses).toEqual([]);
    expect(state().prs.find(pr => pr.number === number)).toMatchObject({ draft: false });
    expect(loadTaken(id)?.stage).toBe('submitted');
  }));

  it('lag of one read: GitHub shows the old head and count once, then the push; one wait, two reads, submitted with the count read last', () => postedFixture(({ bare, id, state, update }) => {
    const { number, workspace } = taken(bare, id);
    const start = tipOf(bare, id);
    const pauses: number[] = [];
    setSubmitPauseForTests(seconds => pauses.push(seconds));
    change(state, update, number, pr => ({ ...pr, files: [{ filename: 'app.txt' }], lag: 1, stale: { headRefOid: start, changedFiles: 0 } }));
    const tip = push(workspace, id);
    const before = state().calls.length;
    expect(submitTaken(id)).toContain('1 file(s) changed');
    expect(graphqlCalls(state, before)).toBe(3); // two reads, then the ready-for-review mutation
    expect(pauses).toEqual([1]);
    expect(tip).toBe(tipOf(bare, id));
    expect(state().prs.find(pr => pr.number === number)).toMatchObject({ draft: false, lag: 0 });
  }));

  it('the pushed commit shows as the head and still no file: nothing-to-submit with the push wording, not the start-commit one, after the four waits', () => postedFixture(({ bare, id, state, update }) => {
    const { number, workspace } = taken(bare, id);
    const pauses: number[] = [];
    setSubmitPauseForTests(seconds => pauses.push(seconds));
    change(state, update, number, pr => ({ ...pr, files: [] }));
    push(workspace, id);
    const before = state().calls.length;
    const refused = (() => { try { submitTaken(id); return null; } catch (error) { return error as { reason: string; message: string }; } })();
    expect(refused).toMatchObject({ reason: 'nothing-to-submit' });
    expect(refused!.message).toContain(`pull request #${number} changes no file on GitHub; nothing changed; next: commit in ${workspace} and push to`);
    expect(refused!.message).not.toContain('start commit');
    expect(graphqlCalls(state, before)).toBe(5);
    expect(pauses).toEqual([1, 2, 3, 4]);
    expect(state().prs.find(pr => pr.number === number)).toMatchObject({ draft: true });
  }));

  it('lag of all reads: github-behind after the four waits, nothing marked ready, and the wording says to submit again', () => postedFixture(({ bare, id, state, update }) => {
    const { number, workspace } = taken(bare, id);
    const start = tipOf(bare, id);
    const pauses: number[] = [];
    setSubmitPauseForTests(seconds => pauses.push(seconds));
    change(state, update, number, pr => ({ ...pr, files: [{ filename: 'app.txt' }], lag: 100, stale: { headRefOid: start, changedFiles: 0 } }));
    push(workspace, id);
    const before = state().calls.length;
    expect(() => submitTaken(id)).toThrow(expect.objectContaining({ reason: 'github-behind', message: expect.stringContaining(`GitHub does not show your push yet; nothing changed; next: omakase-box submit ${id} again`) }));
    expect(graphqlCalls(state, before)).toBe(5);
    expect(pauses).toEqual([1, 2, 3, 4]);
    expect(state().prs.find(pr => pr.number === number)).toMatchObject({ draft: true });
    expect(loadTaken(id)?.stage).toBe('taken');
  }));
});
