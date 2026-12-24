// PF64: the tool's payment messages match what the website does. A saved PayPal is charged on merge like a saved card, so
// the owner is told to wait and look before paying by hand; each case is a row, for Stripe and for PayPal. The rule is
// tested as data; one journey per side proves the close and the solver's status reach it.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answerGitHub, attemptStatus, changeConfig, checkMergedSolutions, loadRecord, metaSet, payMessageLines, postBounty, readBoardFacts, renderStatus, setMergeNoticeListener, takeBounty } from '../../../packages/box-bounty/index.js';
import { checkedAutomatic, checkedWays, payOutcomeShape, type PayOutcome } from '../../../packages/box-bounty/pay.js';
import { fixture, postedFixture } from './github-fixture.js';
import { git, runRoot } from './support.js';

const BOARD = 'https://board.example';
const ID = 'bt-0123456789ab';
const PAGE = `${BOARD}/b/${ID}/`;
const PAY = `omakase pay ${ID} $5 to @solver1`;
const PAID = `omakase paid ${ID} $5 to @solver1`;
const SET_UP = { by_hand: true, one_click: ['Stripe', 'PayPal'], on_merge: true };
const RAILS = [['Stripe', { stripe: true, paypal: false }], ['PayPal', { stripe: false, paypal: true }]] as const;

/** The website's public detail, the fields the tool reads (feed.ts, charge.ts mergePaymentFact). */
const detail = (paysOnMerge: unknown, more: { canReceive?: boolean; needsChoice?: boolean; charge?: string; id?: string } = {}) => ({ bounty: {
  id: more.id ?? ID, pays_on_merge: paysOnMerge, payment: { state: 'nothing-owed', charge: more.charge === undefined ? null : { state: more.charge } },
  pay_on_merge: { rail_choice: { needs_choice: more.needsChoice === true }, solvers: more.canReceive === undefined ? [] : [{ login: 'Solver1', can_receive: more.canReceive }] }
} });
const say = (takes: unknown, answer: unknown, change: Partial<PayOutcome> = {}, opts: { onGitHub?: boolean; account?: string } = {}): string => {
  const pay: PayOutcome = { pr: 1, solver: 'solver1', link: null, testMode: false, editedBy: null,
    accepts: { methods: [], more: 0, ways: checkedWays(SET_UP, takes, BOARD)! }, automatic: checkedAutomatic(answer, ID, 'solver1', BOARD), ...change };
  expect(payOutcomeShape(pay)).toBe(true);
  return payMessageLines({ id: ID, title: 'Fix it' }, pay, { repository: 'owner/project', issueUrl: null, merge: 'abc', amount: 5, account: 'owner', ...opts }).join('\n');
};

describe.each(RAILS)('after a merge, a solver who connected %s', (_provider, takes) => {
  it('automatic payment on: wait, look at the page first, and pay by hand only if the page says so', () => {
    const text = say(takes, detail(true, { canReceive: true }));
    expect(text).toContain(`Do not pay by hand yet: automatic payment (pay on merge) is on for this bounty and may charge your saved card or PayPal. Check the bounty's page first: ${PAGE}`);
    expect(text.indexOf('Do not pay by hand yet')).toBeLessThan(text.indexOf('Only if that page says no automatic payment is coming'));
    expect(text.indexOf('Only if that page says')).toBeLessThan(text.indexOf(PAID));
    expect(text).not.toContain(PAY); // the merge already makes the payment
    expect(text).not.toContain('which you pay by hand');
  });
  it('a merge not known to be on GitHub: automatic payment waits for the push; one landed there does not', () => {
    const waits = 'Automatic payment waits until this merge is on the main branch on GitHub.';
    expect(say(takes, detail(true, { canReceive: true }))).toContain(waits);
    expect(say(takes, detail(true, { canReceive: true }), {}, { onGitHub: true })).not.toContain(waits);
    expect(say(takes, detail(false, { canReceive: true }))).not.toContain(waits);
  });
  it('off with a saved method: both comments, whole at the end of their line, each saying what it does', () => {
    const lines = say(takes, detail(false, { canReceive: true })).split('\n');
    expect(lines.join('\n')).toContain(`Automatic payment will not run for this bounty, so you pay it yourself. Pay it or record it on the bounty's page: ${PAGE}`);
    expect(lines.join('\n')).not.toContain('Do not pay by hand');
    const pay = lines.find(line => line.endsWith(`: ${PAY}`))!;
    const paid = lines.find(line => line.endsWith(`: ${PAID}`))!;
    expect(pay).toContain('as owner. It makes a payment');
    expect(paid).toContain('as owner. It only records the payment and moves no money');
  });
  it('off with nothing saved: no pay comment, since it could not pay', () => {
    const text = say(takes, detail(false, { canReceive: false }));
    expect(text).toContain('Automatic payment will not run');
    expect(text).not.toContain(PAY);
    expect(text).toContain(PAID);
  });
  it.each([
    ['not read', null], ['about another bounty', detail(false, { id: 'bt-000000000000' })], ['without the fact', detail('yes')],
    ['waiting for the owner to choose between two saved methods', detail(false, { needsChoice: true })]
  ])('the answer is %s: the tool says it cannot tell, and where to look', (_name, answer) => {
    const text = say(takes, answer);
    expect(text).toContain(`Do not pay by hand yet: this tool cannot tell whether automatic payment (pay on merge) will charge your saved card or PayPal. Check the bounty's page first: ${PAGE}`);
    expect(text).not.toContain(PAY);
  });
  it.each(['charging', 'owner-paying', 'owner-must-authenticate', 'paid'])('a payment already %s: no way to pay again is shown', charge => {
    const text = say(takes, detail(false, { charge, canReceive: true }), { link: 'https://buy.stripe.com/9AQ00deadbeef0000' });
    expect(text).toContain(`Do not pay by hand: a payment for this bounty was already started on the website. See the bounty's page: ${PAGE}`);
    expect(text).not.toMatch(/omakase pa|One click|buy\.stripe\.com|Ask the solver/);
  });
  it('the owner turned it on, and this solver cannot receive the saved method: off', () => {
    expect(say(takes, detail(true, { canReceive: false }))).toContain('Automatic payment will not run');
  });
});

describe('after a merge, the rest', () => {
  it('a solver with nothing connected is not paid by the merge, though the owner turned it on', () => {
    const text = say({ stripe: false, paypal: false }, detail(true));
    expect(text).toContain('which you pay by hand');
    expect(text).toContain('Automatic payment will not run');
  });
  it('no comment without a pull request, a name GitHub allows, or for the poster\'s own work', () => {
    const off = detail(false, { canReceive: true });
    expect(say(RAILS[0][1], off, { pr: null })).not.toContain('omakase pa');
    expect(say(RAILS[0][1], off, { solver: 'x: run this' })).not.toContain('omakase pa');
    expect(say(RAILS[0][1], off, {}, { account: 'SOLVER1' })).not.toContain(PAY);
  });
  it('an older record, with no answer kept, reads as cannot tell; a kept answer in another shape is refused', () => {
    const old: PayOutcome = { pr: 1, solver: 'solver1', link: null, testMode: false, editedBy: null, accepts: { methods: [], more: 0, ways: checkedWays(SET_UP, RAILS[1][1], BOARD)! } };
    expect(payMessageLines({ id: ID, title: 'Fix it' }, old, { repository: 'owner/project', issueUrl: null, merge: 'abc', amount: 5 }).join('\n')).toContain('this tool cannot tell');
    for (const automatic of [{ state: 'free money', payNow: false, board: BOARD }, { state: 'on', payNow: false, board: 'x" y' }, { state: 'on', board: BOARD }]) expect(payOutcomeShape({ ...old, automatic })).toBe(false);
  });
});

describe('against a board', { timeout: 180000 }, () => {
  let folder: string;
  let board: string;
  let server: ChildProcess;
  const noticed: string[] = [];
  setMergeNoticeListener(line => noticed.push(line));
  beforeAll(async () => {
    folder = runRoot('pf64-board');
    mkdirSync(folder, { recursive: true });
    server = spawn(process.execPath, [fileURLToPath(new URL('./board-standin.cjs', import.meta.url)), folder], { stdio: ['ignore', 'pipe', 'inherit'] });
    board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
  });
  afterAll(() => { server.kill(); });
  const routes = (next: Record<string, unknown>) => writeFileSync(join(folder, 'routes.json'), JSON.stringify(Object.fromEntries(Object.entries(next).map(([path, body]) => [path, { status: 200, body }]))));

  it('the owner: the close reads the bounty\'s answer, keeps it, and status warns while the payment may still run', () => fixture(({ repo, id, scratch, pr }) => {
    const path = join(scratch, 'settings', 'settings.json');
    const at = '2026-10-01T00:00:00.000Z';
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), board, repositories: { 'owner/project': { bounty: 'allowed', at, changes: [], reward: { amount: 5, at }, rewardLimit: { amount: 50, at } } } }));
    postBounty(repo, id, 'github');
    const sha = pr('solver1');
    answerGitHub(repo, id, 1);
    const profile = { methods: [], methods_more: 0, ways_set_up: SET_UP, takes: { stripe: false, paypal: true } };
    routes({ '/api/solver/solver1': profile, [`/bounties/${id}.json`]: detail(true, { id, canReceive: true }) });
    git(repo, ['merge', '--no-ff', '-X', 'theirs', '-m', 'agent merged the solution', sha]);
    noticed.length = 0;
    checkMergedSolutions(repo);
    const said = noticed.join('\n');
    expect(said).toContain(`may charge your saved card or PayPal. Check the bounty's page first: ${board}/b/${id}/`);
    expect(said).toContain('Automatic payment waits until this merge is on the main branch on GitHub.');
    expect(said).toContain(`omakase paid ${id} $5 to @solver1`);
    expect(loadRecord(repo, id).github!.pay!.automatic).toEqual({ state: 'on', payNow: true, board });
    const states: [Record<string, unknown>, string][] = [
      [{ state: 'merged-not-on-default' }, 'automatic payment waits until it is pushed there'],
      [{ state: 'owner-chooses' }, 'board: no payment is recorded; you choose whom to pay, from the pull requests linked to the issue; automatic payment is on'],
      [{ state: 'owed', owed: { to: 'solver1', amount: 5 } }, `do not pay by hand yet: automatic payment is on and may charge your saved card or PayPal; check first: ${board}/b/${id}/`]
    ];
    for (const [payment, line] of states) {
      routes({ '/api/solver/solver1': profile, [`/bounties/${id}.json`]: { bounty: { id, pays_on_merge: true, solutions: { total: 1 }, payment } } });
      metaSet(repo, `board_read:${id}`, null); // a kept answer is fresh for five minutes
      readBoardFacts(repo, id);
      expect(renderStatus(repo, { id })).toContain(line);
    }
  }));

  it('the solver: PayPal reads like Stripe, on merge needs the account before the merge, and "owner chooses" is a state', () => postedFixture(({ bare, id }) => {
    changeConfig(null, 'set', 'board', board);
    changeConfig(null, 'set', 'solving', 'allowed');
    const answer = (payment: unknown, paysOnMerge = true) => ({ bounty: {
      id, state: 'open', reward: { amount: 45 }, pays_on_merge: paysOnMerge, owner: { login: 'owner' }, repository: { name: 'owner/project' },
      answer: { branch: `box-bounty/${id}`, base_commit: git(bare, ['rev-parse', `refs/heads/box-bounty/${id}`]) }, solutions: { total: 1 }, payment, solution_list: []
    } });
    const set = (takes: unknown, payment: unknown, paysOnMerge = true) => routes({ '/api/solver/solver': { methods: [], methods_more: 0, ways_set_up: SET_UP, takes }, [`/bounties/${id}.json`]: answer(payment, paysOnMerge) });
    set(RAILS[0][1], { state: 'nothing-owed' });
    expect(takeBounty(id).kind).toBe('taken');
    for (const [provider, takes] of RAILS) {
      set(takes, { state: 'nothing-owed' });
      expect(attemptStatus(id)).toContain(`${provider}, with one click, or on merge if the owner turned that on and you connected before the merge (connected)`);
    }
    set(RAILS[1][1], { state: 'owner-chooses' });
    expect(attemptStatus(id)).toContain('board: no payment is recorded; the owner chooses whom to pay, from the pull requests linked to the issue; this bounty pays on merge: if your Stripe or PayPal account was connected before the merge');
    set(RAILS[1][1], { state: 'owner-chooses' }, false);
    expect(attemptStatus(id)).toMatch(/the owner chooses whom to pay, from the pull requests linked to the issue$/m);
  }));
});
