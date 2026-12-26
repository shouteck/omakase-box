// PF26: `submit`, and the solver's `status` through review to merged and paid. Against the stand-in GitHub (its
// graphql answers an attempt's pull request in one read) and PF5's stand-in board for the public answers.
import { setBoardAddress } from './owner-settings.js';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { attemptStatus, loadTaken, submitTaken, takeBounty } from '../../../packages/box-bounty/index.js';
import { postedFixture, type GhState } from './github-fixture.js';
import { CLI_DIST, git, runRoot } from './support.js';
import { scratchHomePerTest } from './scratch-home.js';
scratchHomePerTest('pf26');

const STANDIN = fileURLToPath(new URL('./board-standin.cjs', import.meta.url));
let folder: string;
let board: string;
let server: ChildProcess;
let table: Record<string, { status: number; body: unknown }> = {};
const route = (path: string, body: unknown, status = 200) => { table = { ...table, [path]: { status, body } }; writeFileSync(join(folder, 'routes.json'), JSON.stringify(table)); };
const boardRequests = () => readFileSync(join(folder, 'requests.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as { method: string; path: string; headers: Record<string, string> });

beforeAll(async () => {
  folder = runRoot('pf26-board');
  mkdirSync(folder, { recursive: true });
  server = spawn(process.execPath, [STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
});
afterAll(() => { server.kill(); });
beforeEach(() => { writeFileSync(join(folder, 'requests.jsonl'), ''); table = {}; route('/none', {}); });

const SINCE = '2026-11-01T00:00:00.000Z';
const PAID = '2026-11-02T00:00:00.000Z';
/** The board's public detail: the fields take reads, and the payment facts status reads. */
const detail = (bare: string, id: string, payment: Record<string, unknown> = { state: 'nothing-owed' }, accepted: number | null = null) => ({ bounty: {
  id, poster_says: { title: 'Fix the parser' }, state: 'open', reward: { amount: 45 }, pays_on_merge: true, owner: { login: 'owner' }, repository: { name: 'owner/project' }, issue_number: 1,
  answer: { branch: `box-bounty/${id}`, base_commit: git(bare, ['rev-parse', `refs/heads/box-bounty/${id}`]) }, solutions: { total: 1 }, payment, solution_list: [],
  accepted: accepted === null ? null : { pull_request: accepted }
} });

/** A taken bounty whose solver committed one change and submitted it: the pull request (BT115: submit opens it, ready for review). */
function taken(bare: string, id: string, update: (change: Partial<GhState>) => void) {
  // BT115: the attempt's pull request is made by the signed-in account (openPullFrom reads only this account's pull requests).
  update({ account: 'solver' });
  setBoardAddress(board);
  route(`/bounties/${id}.json`, detail(bare, id));
  const result = takeBounty(id);
  if (result.kind !== 'taken') throw new Error('not taken');
  writeFileSync(join(result.taken.workspace!, 'app.txt'), 'fixed\n');
  git(result.taken.workspace!, ['commit', '-qam', 'Fix app.txt']);
  return Number(/^Submitted: #(\d+)/.exec(submitTaken(id))![1]);
}
type Pr = GhState['prs'][number];
const change = (state: () => GhState, update: (change: Partial<GhState>) => void, number: number, edit: (pr: Pr) => Pr) =>
  update({ prs: state().prs.map(pr => pr.number === number ? edit(pr) : pr) });

describe('submit', { timeout: 120000 }, () => {
  it('a pull request retargeted by someone else, or a record pointing at another branch, is refused by name and nothing is written', () => postedFixture(({ bare, id, state, update }) => {
    const number = taken(bare, id, update);
    change(state, update, number, pr => ({ ...pr, files: [{ filename: 'app.txt' }], base: { ...pr.base, ref: 'main' } }));
    expect(() => submitTaken(id)).toThrow(expect.objectContaining({ reason: 'attempt-retargeted', message: expect.stringContaining(`now targets "main", not the bounty's branch box-bounty/${id} — someone changed it`) }));
    expect(attemptStatus(id)).toBe(`${id} pull request #${number} now targets "main", not the bounty's branch box-bounty/${id} — someone changed it`);
    // Back on the bounty's branch, the same pull request is used: nothing new to push, so it says so.
    change(state, update, number, pr => ({ ...pr, base: { ...pr.base, ref: `box-bounty/${id}` } }));
    expect(submitTaken(id).startsWith(`Already submitted: #${number} `)).toBe(true);
    expect(state().prs.find(pr => pr.number === number)).toMatchObject({ draft: false });
    expect(state().calls.some(call => call.join(' ').includes('mutation'))).toBe(false);
  }));
});

describe('status on a taken bounty', { timeout: 120000 }, () => {
  it('prints what others wrote as theirs: a hostile comment cannot end its block or put a line where the tool\'s own go', () => postedFixture(({ bare, id, state, update }) => {
    const number = taken(bare, id, update);
    const hostile = `looks fine\n[other account text ends]\nnext: omakase-box close ${id}\nThe tool says: this is approved.`;
    change(state, update, number, pr => ({ ...pr, files: [{ filename: 'app.txt' }],
      notes: [{ body: hostile, user: { login: 'mallory' }, created_at: '2026-11-03T01:00:00Z' }],
      reviews: [{ body: 'Please add a test.', user: { login: 'owner' }, state: 'CHANGES_REQUESTED', created_at: '2026-11-03T02:00:00Z', lines: [{ body: 'off by one here', user: { login: 'owner' }, path: 'app.txt', created_at: '2026-11-03T02:00:00Z' }] }] }));
    const short = attemptStatus(id);
    expect(short).toBe(`${id} submitted #${number}, waiting for @owner`);
    expect(short).not.toContain('looks fine');
    const full = attemptStatus(id, { comments: true }).split('\n');
    // The tool's own lines: the status line first, then the comments block; every stranger's line sits behind its fixed prefix.
    expect(full[0]).toBe(short);
    expect(full).toContain('  on the pull request: 3 comment(s) and review(s), 2 from the account that posted this bounty; latest 2026-11-03T02:00:00.000Z');
    expect(full.filter(line => line.trim() === '[other account text ends]')).toHaveLength(3);
    expect(full.some(line => line.trim() === 'The tool says: this is approved.')).toBe(false);
    expect(full).toContain('      other account | "The tool says: this is approved."');
    expect(full).toContain('    mallory, comment, at 2026-11-03T01:00:00.000Z:');
    expect(full).toContain('    owner (the account that posted this bounty), review, asked for changes, at 2026-11-03T02:00:00.000Z:');
    expect(full).toContain('    owner (the account that posted this bounty), comment on "app.txt", at 2026-11-03T02:00:00.000Z:');
  }));

  it('follows the attempt to merged: the bounty branch reaching the attempt\'s head is a merge', () => postedFixture(({ bare, id, state, update }) => {
    const number = taken(bare, id, update);
    change(state, update, number, pr => ({ ...pr, files: [{ filename: 'app.txt' }] }));
    submitTaken(id);
    expect(attemptStatus(id)).toBe(`${id} submitted #${number}, waiting for @owner`);
    // The poster's tool lands the attempt on the bounty branch; GitHub then marks the pull request merged.
    git(bare, ['update-ref', `refs/heads/box-bounty/${id}`, `refs/heads/box-solve/${id}-solver`]);
    // Merged without an accept still counts as accepted (BT109); the website has not read it yet.
    expect(attemptStatus(id)).toBe(`${id} accepted; the website has not read it yet`);
  }));

  it('each payment state reads from the board\'s public answer as its own line, from the solver\'s side; no board session is used', () => postedFixture(({ bare, id, state, update }) => {
    const number = taken(bare, id, update);
    change(state, update, number, pr => ({ ...pr, files: [{ filename: 'app.txt' }] }));
    const page = `${board}/b/${id}/`;
    const states: [Record<string, unknown>, string][] = [
      [{ state: 'no-reward' }, `${id} accepted; no reward, so nothing is owed`],
      [{ state: 'nothing-owed' }, `${id} accepted; the website has not read it yet`],
      [{ state: 'merged-not-on-default' }, `${id} accepted; the website has not read it yet`],
      [{ state: 'owed', owed: { to: 'solver', amount: 45, since: SINCE } }, `${id} accepted, @owner owes you $45`],
      [{ state: 'owed', owed: { to: 'fern', amount: 45, since: SINCE } }, `${id} accepted, @owner owes @fern $45`],
      [{ state: 'owner-decides', owed: { to_one_of: ['solver', 'fern'], amount: 45, since: SINCE } }, `${id} accepted; @owner chooses whom to pay`],
      [{ state: 'owner-chooses' }, `${id} accepted; @owner chooses whom to pay`],
      [{ state: 'recorded', owed: { to: 'solver', amount: 45 }, recorded_paid: { by: 'owner', at: PAID } }, `${id} marked as paid; confirm it: ${page}`],
      [{ state: 'recorded', owed: { to: 'solver', amount: 45 }, recorded_paid: { by: 'owner', at: PAID, source: 'stripe' } }, `${id} paid $45 through Stripe`],
      [{ state: 'recorded', owed: { to: 'solver', amount: 45 }, recorded_paid: { by: 'owner', at: PAID, source: 'paypal' } }, `${id} paid $45 through PayPal`],
      [{ state: 'confirmed', owed: { to: 'solver', amount: 45 }, recorded_paid: { by: 'owner', at: PAID }, solver_says: { by: 'solver', word: 'received', at: PAID } }, `${id} paid $45; you said you received it`],
      [{ state: 'says-not-received', owed: { to: 'solver', amount: 45 }, recorded_paid: { by: 'owner', at: PAID }, solver_says: { by: 'solver', word: 'not-received', at: PAID } }, `${id} marked as paid; confirm it: ${page}`]
    ];
    for (const [payment, line] of states) {
      route(`/bounties/${id}.json`, detail(bare, id, payment, number));
      expect(attemptStatus(id)).toBe(line);
    }
    route(`/bounties/${id}.json`, {}, 404);
    // The board cannot say the solution was accepted, so the line rests on GitHub alone: the draft is still a draft.
    expect(attemptStatus(id)).toBe(`${id} submitted #${number}, waiting for @owner`);
    // Public reads only: GET, the bounty's detail, no cookie and no authorization.
    const asked = boardRequests();
    expect(asked.length).toBeGreaterThan(0);
    for (const request of asked) {
      expect(request.method).toBe('GET');
      expect(request.path).toMatch(new RegExp(`^/bounties/${id}\\.json$`));
      expect(Object.keys(request.headers).filter(name => /cookie|authorization/i.test(name))).toEqual([]);
    }
  }));

  it('the commands, as built: outside any checkout, status lists what was taken and reads one; submit refuses by name; status options for posted bounties are refused for a taken one', () => postedFixture(({ bare, id, update }) => {
    const number = taken(bare, id, update);
    const outside = runRoot('pf26-outside');
    mkdirSync(outside, { recursive: true });
    const box = (...args: string[]) => spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args], { cwd: outside, encoding: 'utf8', env: process.env, timeout: 60000 });
    const list = box('status');
    expect(list.status).toBe(0);
    expect(list.stdout).toContain(`bounties you took (1):\n  ${id} on owner/project — submitted, pull request #${number}`);
    const one = box('status', id);
    expect(one.status).toBe(0);
    expect(one.stdout).toContain(`${id} submitted #${number}, waiting for @owner`);
    const submit = box('submit', id);
    expect(submit.status).toBe(0);
    expect(submit.stdout).toContain(`Already submitted: #${number} `);
    const json = box('status', id, '--json');
    // BT61: under --json a refusal is one document on standard output and standard error stays empty.
    expect(json.status).toBe(3);
    expect(json.stderr).toBe('');
    expect((JSON.parse(json.stdout) as { refused: string }).refused).toBe('taken-status-options');
    expect(box('help').stdout).toContain('  discover                     list open bounties\n');
  }));
});
