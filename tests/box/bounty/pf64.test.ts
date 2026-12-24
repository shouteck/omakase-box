// PF64: one payment line after a merge, true for what the website does. A saved PayPal is charged on merge like a saved
// card. The rule and its words are tested as a table; one journey proves the close and `status` reach it; the solver's side is pf26's.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answerGitHub, checkMergedSolutions, loadRecord, metaSet, payNotice, postBounty, readBoardFacts, renderStatus, setMergeNoticeListener } from '../../../packages/box-bounty/index.js';
import { checkedPaying, checkedWays, payOutcomeShape, type PayAccepts, type PayOutcome } from '../../../packages/box-bounty/pay.js';
import { fixture } from './github-fixture.js';
import { git, runRoot } from './support.js';

const BOARD = 'https://board.example';
const ID = 'bt-0123456789ab';
const PAGE = `${BOARD}/b/${ID}/`;
const SET_UP = { by_hand: true, one_click: ['Stripe', 'PayPal'], on_merge: true };
const RAILS = [['Stripe', { stripe: true, paypal: false }], ['PayPal', { stripe: false, paypal: true }]] as const;
const AUTOMATIC = `Payment: $5 to @solver1, automatic. ${PAGE}`;
const ONE_CLICK = `Payment: you owe @solver1 $5. Pay with one click: ${PAGE}`;
const SEE = `Payment: $5 to @solver1. See ${PAGE}`;
const PAID = `Payment: $5 to @solver1, paid. ${PAGE}`;
const CHOOSE = `Payment: $5, you choose whom to pay. ${PAGE}`;

/** The website's public detail, the fields the tool reads (feed.ts, charge.ts mergePaymentFact). */
const detail = (paysOnMerge: unknown, more: { canReceive?: boolean; needsChoice?: boolean; charge?: string; id?: string; state?: string; to?: string; owner?: string; over?: boolean } = {}) => ({ bounty: {
  id: more.id ?? ID, owner: { login: more.owner ?? 'owner' }, pays_on_merge: paysOnMerge, payment: { state: more.state ?? 'nothing-owed', charge: more.charge === undefined ? null : { state: more.charge }, ...(more.to === undefined ? {} : { owed: { to: more.to } }) },
  pay_on_merge: { automatic_charge_off: more.over === true, rail_choice: { needs_choice: more.needsChoice === true }, solvers: more.canReceive === undefined ? [] : [{ login: 'Solver1', can_receive: more.canReceive }] }
} });
const base: PayOutcome = { pr: 1, solver: 'solver1', link: null, testMode: false, editedBy: null };
const say = (pay: PayOutcome, events: { stage: string; at: string }[] = []): string[] | null => {
  expect(payOutcomeShape(pay)).toBe(true);
  return payNotice({ id: ID, events, github: { pay } }, 5);
};
const read = (takes: unknown, answer: unknown): string[] | null => {
  const ways = checkedWays(SET_UP, takes, BOARD)!;
  return say({ ...base, accepts: { methods: [], more: 0, ways }, paying: checkedPaying(answer, ID, 'solver1', BOARD, ways) });
};

describe.each(RAILS)('after a merge, one line, for a solver who connected %s', (_provider, takes) => {
  it.each([
    ['automatic payment on', detail(true, { canReceive: true }), AUTOMATIC],
    ['on, with no word on this solver but their connected account', detail(true), AUTOMATIC],
    ['a charge under way', detail(false, { charge: 'charging' }), AUTOMATIC],
    ['off', detail(false, { canReceive: true }), ONE_CLICK],
    ['on, but this solver cannot receive the saved method', detail(true, { canReceive: false }), ONE_CLICK],
    ['paid already', detail(false, { charge: 'paid', to: 'Solver1' }), PAID],
    ['recorded paid already', detail(true, { state: 'recorded', to: 'solver1' }), PAID],
    ['paid to someone else', detail(true, { charge: 'paid', to: 'fern' }), SEE],
    ['waiting for the owner to approve the charge', detail(true, { charge: 'owner-must-authenticate' }), SEE],
    ['refunded', detail(true, { charge: 'refunded', state: 'recorded' }), SEE],
    ['not received, says the solver', detail(true, { state: 'says-not-received' }), SEE],
    ['on, but the charge was declined', detail(true, { canReceive: true, charge: 'declined' }), ONE_CLICK],
    ['on, but ruled out for this merge', detail(true, { canReceive: true, over: true }), ONE_CLICK],
    ['two saved methods, none chosen', detail(false, { needsChoice: true, canReceive: false }), SEE],
    ['the poster\'s own work', detail(true, { canReceive: true, owner: 'solver1' }), SEE],
    ['owner chooses', detail(false, { state: 'owner-chooses' }), CHOOSE],
    ['owner decides between several', detail(false, { state: 'owner-decides' }), CHOOSE],
    ['owner chooses, automatic payment on', detail(true, { state: 'owner-chooses', canReceive: true }), AUTOMATIC],
    ['not read', null, SEE], ['about another bounty', detail(false, { id: 'bt-000000000000' }), SEE], ['without the fact', detail('yes'), SEE]
  ])('%s', (_name, answer, line) => { expect(read(takes, answer)).toEqual([line]); });
});

describe('after a merge, the rest', () => {
  it('a solver with nothing connected is paid by hand, though the owner turned automatic payment on', () => {
    const line = (change: Partial<PayOutcome>, listed: Partial<PayAccepts> = {}) => {
      const ways = checkedWays(SET_UP, { stripe: false, paypal: false }, BOARD)!;
      return say({ ...base, accepts: { methods: [], more: 0, ways, ...listed }, paying: checkedPaying(detail(true), ID, 'solver1', BOARD, ways), ...change });
    };
    const link = 'https://buy.stripe.com/9AQ00deadbeef0000';
    const paypal = { kind: 'paypal', label: 'PayPal.me', shown: 'https://paypal.me/solver1' };
    expect(line({}, { methods: [paypal], more: 1 })).toEqual([`Payment: you owe @solver1 $5. Pay by hand: PayPal.me https://paypal.me/solver1. Then mark it paid: ${PAGE}`]);
    expect(line({ link })).toEqual([`Payment: you owe @solver1 $5. Pay by hand: ${link}. Then mark it paid: ${PAGE}`]);
    expect(line({})).toEqual([`Payment: you owe @solver1 $5. Pay by hand: no way given. Then mark it paid: ${PAGE}`]);
    expect(line({}, { more: 2 })).toEqual([`Payment: you owe @solver1 $5. Pay by hand, then mark it paid: ${PAGE}`]); // shown only there, signed in
  });
  it('a solver the website knows nothing of: cannot tell', () => {
    expect(read(null, detail(true))).toEqual([SEE]);
  });
  it('no website set: what is owed, and how the solver asked to be paid', () => {
    const link = 'https://buy.stripe.com/9AQ00deadbeef0000';
    expect(say(base)).toEqual(['Payment: you owe @solver1 $5. Pay by hand: no way given']);
    expect(say({ ...base, link })).toEqual([`Payment: you owe @solver1 $5. Pay by hand: ${link}`]);
    expect(say({ ...base, solver: 'x: run this' })).toEqual(['Payment: you owe "x: run this" $5. Pay by hand: no way given']);
  });
  it('no payee, and a payment the owner recorded', () => {
    expect(say({ ...base, pr: 1, solver: null, unattributed: 'missing' })).toEqual(['Payment: no payee named.']);
    expect(say(base, [{ stage: 'paid', at: '2026-10-16T00:00:00.000Z' }])).toBeNull();
  });
  it('an older record, with no answer kept, reads as cannot tell; a kept answer in another shape is refused', () => {
    const old: PayOutcome = { ...base, accepts: { methods: [], more: 0, ways: checkedWays(SET_UP, RAILS[1][1], BOARD)! } };
    expect(say(old)).toEqual([SEE]);
    for (const paying of [{ way: 'free money', board: BOARD }, { way: 'automatic', board: 'x" y' }, { way: 'automatic' }]) expect(payOutcomeShape({ ...old, paying })).toBe(false);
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

  it('the owner: the close reads the bounty\'s answer, keeps it, and status says the same line until it is paid', () => fixture(({ repo, id, scratch, pr }) => {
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
    const page = `${board}/b/${id}/`;
    const automatic = `Payment: $5 to @solver1, automatic. ${page}`;
    expect(noticed.filter(line => /pay|push/i.test(line) || line.startsWith('for '))).toEqual([automatic]);
    expect(loadRecord(repo, id).github!.pay!.paying).toEqual({ way: 'automatic', board });
    const states: [Record<string, unknown>, boolean, string[]][] = [
      [{ state: 'merged-not-on-default' }, true, [automatic]],
      [{ state: 'owed', owed: { to: 'solver1', amount: 5 } }, true, [automatic]],
      [{ state: 'owed', owed: { to: 'solver1', amount: 5 } }, false, [`Payment: you owe @solver1 $5. Pay with one click: ${page}`]],
      [{ state: 'owner-chooses' }, false, [`Payment: $5, you choose whom to pay. ${page}`]],
      [{ state: 'recorded', owed: { to: 'solver1', amount: 5 }, recorded_paid: { source: 'paypal' }, charge: { state: 'paid' } }, true, []]
    ];
    for (const [payment, on, lines] of states) {
      const answer = detail(on, { id, canReceive: true }).bounty;
      routes({ '/api/solver/solver1': profile, [`/bounties/${id}.json`]: { bounty: { ...answer, solutions: { total: 1 }, payment } } });
      metaSet(repo, `board_read:${id}`, null); // a kept answer is fresh for five minutes
      readBoardFacts(repo, id);
      expect(renderStatus(repo, { id }).split('\n').filter(line => /^ *(?:payment:|board:|pay:)/i.test(line)).map(line => line.trim())).toEqual(lines);
    }
  }));
});
