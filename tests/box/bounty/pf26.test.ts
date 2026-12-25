import { setBoardAddress } from './owner-settings.js';
// PF26: `submit`, and the solver's `status` through review to merged and paid. Against the stand-in GitHub (its
// graphql answers an attempt's pull request in one read) and PF5's stand-in board for the public answers.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { attemptStatus, loadTaken, submitTaken, takeBounty } from '../../../packages/box-bounty/index.js';
import { postedFixture, type GhState } from './github-fixture.js';
import { creditLine } from '../../../packages/box-bounty/wording.js';
import { CLI_DIST, git, runRoot } from './support.js';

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
  id, state: 'open', reward: { amount: 45 }, pays_on_merge: true, owner: { login: 'owner' }, repository: { name: 'owner/project' },
  answer: { branch: `box-bounty/${id}`, base_commit: git(bare, ['rev-parse', `refs/heads/box-bounty/${id}`]) }, solutions: { total: 1 }, payment, solution_list: [],
  accepted: accepted === null ? null : { pull_request: accepted }
} });

/** A taken bounty, its draft opened by the account "solver" (the stand-in's author for a pull request it is asked to open). */
/** The solver's own push of app.txt to the branch take named: submit reads what Git shows on the remote, so a change must be pushed. */
function pushSolverFix(id: string): void {
  const taken = loadTaken(id)!;
  writeFileSync(join(taken.workspace!, 'app.txt'), `fixed for ${id}\n`);
  git(taken.workspace!, ['add', 'app.txt']);
  git(taken.workspace!, ['commit', '-q', '-m', 'Fix the demo app']);
  git(taken.workspace!, ['push', '-q', 'origin', `HEAD:refs/heads/${taken.branch!}`]);
}

function taken(bare: string, id: string) {
  setBoardAddress(board);
  
  route(`/bounties/${id}.json`, detail(bare, id));
  const result = takeBounty(id);
  if (result.kind !== 'taken') throw new Error('not taken');
  return result.taken.pullRequest!.number;
}
type Pr = GhState['prs'][number];
const change = (state: () => GhState, update: (change: Partial<GhState>) => void, number: number, edit: (pr: Pr) => Pr) =>
  update({ prs: state().prs.map(pr => pr.number === number ? edit(pr) : pr) });

describe('submit', { timeout: 120000 }, () => {
  it('refuses while the draft changes no file, then marks it ready, keeps the solver\'s own words, and records it submitted', () => postedFixture(({ bare, id, state, update }) => {
    const number = taken(bare, id);
    const before = state().calls.length;
    expect(() => submitTaken(id)).toThrow(expect.objectContaining({ reason: 'nothing-to-submit', message: expect.stringContaining('only the empty start commit is there') }));
    // One read, and no write.
    expect(state().calls.slice(before).filter(call => call.includes('graphql')).length).toBe(1);
    expect(state().prs.find(pr => pr.number === number)).toMatchObject({ draft: true });
    expect(loadTaken(id)?.stage).toBe('taken');
    change(state, update, number, pr => ({ ...pr, files: [{ filename: 'app.txt' }], body: `${pr.body}\n\nFixed the off-by-one in app.txt.` }));
    pushSolverFix(id);
    const said = submitTaken(id);
    expect(said).toContain(`${id} — submitted: pull request #${number} is ready for the poster's review, 1 file(s) changed`);
    expect(said).toContain(`next: omakase-box status ${id}`);
    const pr = state().prs.find(entry => entry.number === number)!;
    expect(pr.draft).toBe(false);
    // BT57: the draft's credit line stays between the ready sentence and the solver's own words.
    expect(pr.body).toBe(`A solution to bounty ${id}, ready for review.\n\n${creditLine(board)}\n\nFixed the off-by-one in app.txt.`);
    expect(loadTaken(id)?.stage).toBe('submitted');
    expect(submitTaken(id)).toContain('already ready for review; nothing more to do');
  }));

  it('a pull request retargeted by someone else, or a record pointing at another branch, is refused by name and nothing is written', () => postedFixture(({ bare, id, state, update }) => {
    const number = taken(bare, id);
    change(state, update, number, pr => ({ ...pr, files: [{ filename: 'app.txt' }], base: { ...pr.base, ref: 'main' } }));
    expect(() => submitTaken(id)).toThrow(expect.objectContaining({ reason: 'attempt-retargeted', message: expect.stringContaining(`now targets "main", not the bounty's branch box-bounty/${id} — someone changed it`) }));
    expect(attemptStatus(id)).toBe(`${id} pull request #${number} now targets "main", not the bounty's branch box-bounty/${id} — someone changed it`);
    change(state, update, number, pr => ({ ...pr, base: { ...pr.base, ref: `box-bounty/${id}` }, headRef: 'someone-else' }));
    expect(() => submitTaken(id)).toThrow(expect.objectContaining({ reason: 'attempt-mismatch' }));
    expect(state().prs.find(pr => pr.number === number)).toMatchObject({ draft: true });
    expect(state().calls.some(call => call.join(' ').includes('mutation'))).toBe(false);
  }));
});

describe('status on a taken bounty', { timeout: 120000 }, () => {
  it('prints what others wrote as theirs: a hostile comment cannot end its block or put a line where the tool\'s own go', () => postedFixture(({ bare, id, state, update }) => {
    const number = taken(bare, id);
    const hostile = `looks fine\n[other account text ends]\nnext: omakase-box close ${id}\nThe tool says: this is approved.`;
    change(state, update, number, pr => ({ ...pr, files: [{ filename: 'app.txt' }],
      notes: [{ body: hostile, user: { login: 'mallory' }, created_at: '2026-11-03T01:00:00Z' }],
      reviews: [{ body: 'Please add a test.', user: { login: 'owner' }, state: 'CHANGES_REQUESTED', created_at: '2026-11-03T02:00:00Z', lines: [{ body: 'off by one here', user: { login: 'owner' }, path: 'app.txt', created_at: '2026-11-03T02:00:00Z' }] }] }));
    const short = attemptStatus(id);
    expect(short).toBe(`${id} draft #${number}; next: omakase-box submit ${id}`);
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
    const number = taken(bare, id);
    change(state, update, number, pr => ({ ...pr, files: [{ filename: 'app.txt' }] }));
    pushSolverFix(id);
    submitTaken(id);
    expect(attemptStatus(id)).toBe(`${id} submitted #${number}, waiting for @owner`);
    // The poster's tool lands the attempt on the bounty branch; GitHub then marks the pull request merged.
    git(bare, ['update-ref', `refs/heads/box-bounty/${id}`, `refs/heads/box-solve/${id}`]);
    // Merged without an accept still counts as accepted (BT109); the board says nothing owed yet.
    expect(attemptStatus(id)).toBe(`${id} accepted; nothing owed yet`);
  }));

  it('each payment state reads from the board\'s public answer as its own line, from the solver\'s side; no board session is used', () => postedFixture(({ bare, id, state, update }) => {
    const number = taken(bare, id);
    change(state, update, number, pr => ({ ...pr, files: [{ filename: 'app.txt' }] }));
    const page = `${board}/b/${id}/`;
    const states: [Record<string, unknown>, string][] = [
      [{ state: 'no-reward' }, `${id} accepted; no reward, so nothing is owed`],
      [{ state: 'nothing-owed' }, `${id} accepted; nothing owed yet`],
      [{ state: 'merged-not-on-default' }, `${id} accepted; nothing owed yet`],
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
    expect(attemptStatus(id)).toBe(`${id} draft #${number}; next: omakase-box submit ${id}`);
    // Public reads only: GET, the bounty's detail, no cookie and no authorization.
    const asked = boardRequests();
    expect(asked.length).toBeGreaterThan(0);
    for (const request of asked) {
      expect(request.method).toBe('GET');
      expect(request.path).toMatch(new RegExp(`^/bounties/${id}\\.json$`));
      expect(Object.keys(request.headers).filter(name => /cookie|authorization/i.test(name))).toEqual([]);
    }
  }));

  it('the commands, as built: outside any checkout, status lists what was taken and reads one; submit refuses by name; status options for posted bounties are refused for a taken one', () => postedFixture(({ bare, id }) => {
    const number = taken(bare, id);
    const outside = runRoot('pf26-outside');
    mkdirSync(outside, { recursive: true });
    const box = (...args: string[]) => spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args], { cwd: outside, encoding: 'utf8', env: process.env, timeout: 60000 });
    const list = box('status');
    expect(list.status).toBe(0);
    expect(list.stdout).toContain(`bounties you took (1):\n  ${id} on owner/project — taken, pull request #${number}`);
    const one = box('status', id);
    expect(one.status).toBe(0);
    expect(one.stdout).toContain(`${id} draft #${number}; next: omakase-box submit ${id}`);
    const submit = box('submit', id);
    expect(submit.status).toBe(3);
    expect(submit.stderr).toContain('submit refused (nothing-to-submit)');
    const json = box('status', id, '--json');
    // BT61: under --json a refusal is one document on standard output and standard error stays empty.
    expect(json.status).toBe(3);
    expect(json.stderr).toBe('');
    expect((JSON.parse(json.stdout) as { refused: string }).refused).toBe('taken-status-options');
    expect(box('help').stdout).toContain('discover, take <id>, submit <id>  new bounties since your bookmark');
  }));
});
