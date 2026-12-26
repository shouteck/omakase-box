// PF64: one payment line after a merge, true for what the website does. A saved PayPal is charged on merge like a saved
// card. The rule and its words are tested as a table; one journey proves the close and `status` reach it; the solver's side is pf26's.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answerGitHub, checkMergedSolutions, loadRecord, metaSet, payNotice, postBounty, readBoardFacts, renderStatus, setMergeNoticeListener } from '../../../packages/box-bounty/index.js';
import { checkedPaying, payOutcomeShape, type PayOutcome } from '../../../packages/box-bounty/pay.js';
import { fixture } from './github-fixture.js';

// BT110: the bounty names its reward at create; this fixture's record carries $5.
const fixture5 = (run: Parameters<typeof fixture>[0]) => fixture(run, undefined, undefined, undefined, undefined, 5);
import { git, runRoot } from './support.js';

const BOARD = 'https://board.example';
const ID = 'bt-0123456789ab';
const PAGE = `${BOARD}/b/${ID}/`;
const AUTOMATIC = 'Payment: $5 to @solver1, automatic.';
const OWNER = `Payment: you owe @solver1 $5. Pay: ${PAGE}`;
const SEE = `Payment: $5 to @solver1. See ${PAGE}`;
const PAID = 'Payment: $5 to @solver1, paid.';
const CHOOSE = `Payment: $5, you choose whom to pay: ${PAGE}`;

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

describe('after a merge, one line', () => {
  it.each([
    ['automatic payment on', detail(true, { canReceive: true }), AUTOMATIC],
    ['a charge under way', detail(false, { charge: 'charging' }), AUTOMATIC],
    ['on, with no word on whether this solver can receive', detail(true), SEE],
    ['off', detail(false, { canReceive: true }), OWNER],
    ['off, with no word on this solver', detail(false), OWNER],
    ['on, but this solver cannot receive', detail(true, { canReceive: false }), OWNER],
    ['on, but the charge was declined', detail(true, { canReceive: true, charge: 'declined' }), OWNER],
    ['on, but refused for having no maximum', detail(true, { canReceive: true, charge: 'no-maximum' }), OWNER],
    ['on, but ruled out for this merge', detail(true, { canReceive: true, over: true }), OWNER],
    ['two saved methods, none chosen', detail(false, { needsChoice: true, canReceive: false }), SEE],
    ['two saved methods, none chosen, but ruled out for this merge', detail(false, { needsChoice: true, over: true }), OWNER],
    ['paid already', detail(false, { charge: 'paid', to: 'Solver1' }), PAID],
    ['recorded paid already', detail(true, { state: 'recorded', to: 'solver1' }), PAID],
    ['paid to someone else', detail(true, { charge: 'paid', to: 'fern' }), SEE],
    ['the owner is paying', detail(true, { canReceive: true, charge: 'owner-paying' }), SEE],
    ['waiting for the owner to approve the charge', detail(true, { charge: 'owner-must-authenticate' }), SEE],
    ['refunded', detail(true, { charge: 'refunded', state: 'recorded' }), SEE],
    ['disputed', detail(true, { charge: 'disputed', state: 'recorded' }), SEE],
    ['not received, says the solver', detail(true, { state: 'says-not-received' }), SEE],
    ['not counted', detail(true, { canReceive: true, charge: 'not-counted' }), SEE],
    ['the poster\'s own work', detail(true, { canReceive: true, owner: 'solver1' }), SEE],
    ['owner chooses', detail(false, { state: 'owner-chooses' }), CHOOSE],
    ['owner decides between several', detail(false, { state: 'owner-decides' }), CHOOSE],
    ['owner chooses, automatic payment on', detail(true, { state: 'owner-chooses', canReceive: true }), AUTOMATIC],
    ['not read', null, SEE], ['about another bounty', detail(false, { id: 'bt-000000000000' }), SEE], ['without the fact', detail('yes'), SEE]
  ])('%s', (_name, answer, line) => { expect(say({ ...base, paying: checkedPaying(answer, ID, 'solver1', BOARD) })).toEqual([line]); });

  it('no website set: what is owed, and nothing of a pay-to link', () => {
    expect(say(base)).toEqual(['Payment: you owe @solver1 $5.']);
    expect(say({ ...base, link: 'https://buy.stripe.com/9AQ00deadbeef0000' })).toEqual(['Payment: you owe @solver1 $5.']);
    expect(say({ ...base, solver: 'x: run this' })).toEqual(['Payment: you owe "x: run this" $5.']);
  });
  it('no payee, and a payment the owner recorded', () => {
    expect(say({ ...base, pr: 1, solver: null, unattributed: 'missing' })).toEqual(['Payment: no payee named.']);
    expect(say(base, [{ stage: 'paid', at: '2026-10-16T00:00:00.000Z' }])).toBeNull();
  });
  it('an older record, with the solver\'s list kept, still loads; a kept answer in another shape is refused', () => {
    const old = { ...base, accepts: { methods: [{ kind: 'paypal', label: 'PayPal.me', shown: 'https://paypal.me/solver1' }], more: 1, unreadAt: `${BOARD}/solver/solver1/`, ways: { oneClick: ['PayPal'], onMerge: false, unknown: false, board: BOARD } } };
    expect(say(old)).toEqual(['Payment: you owe @solver1 $5.']);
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

  it('the owner: the close reads the bounty\'s answer, keeps it, and status says the same line until it is paid', () => fixture5(({ repo, id, scratch, pr }) => {
    const path = join(scratch, 'settings', 'settings.json');
    const at = '2026-10-01T00:00:00.000Z';
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), board, repositories: { 'owner/project': { bounty: 'allowed', at, changes: [], reward: { amount: 5, at } } } }));
    postBounty(repo, id, 'github');
    const sha = pr('solver1');
    answerGitHub(repo, id, 1);
    routes({ [`/bounties/${id}.json`]: detail(true, { id, canReceive: true }) });
    git(repo, ['merge', '--no-ff', '-X', 'theirs', '-m', 'agent merged the solution', sha]);
    noticed.length = 0;
    checkMergedSolutions(repo);
    const page = `${board}/b/${id}/`;
    const automatic = 'Payment: $5 to @solver1, automatic.';
    expect(noticed.filter(line => /pay|push/i.test(line) || line.startsWith('for '))).toEqual([automatic]);
    expect(loadRecord(repo, id).github!.pay!.paying).toEqual({ way: 'automatic', board });
    const states: [Record<string, unknown>, boolean, string[]][] = [
      [{ state: 'merged-not-on-default' }, true, [automatic]],
      [{ state: 'owed', owed: { to: 'solver1', amount: 5 } }, true, [automatic]],
      [{ state: 'owed', owed: { to: 'solver1', amount: 5 } }, false, [`Payment: you owe @solver1 $5. Pay: ${page}`]],
      [{ state: 'owner-chooses' }, false, [`Payment: $5, you choose whom to pay: ${page}`]],
      [{ state: 'recorded', owed: { to: 'solver1', amount: 5 }, recorded_paid: { source: 'paypal' }, charge: { state: 'paid' } }, true, []]
    ];
    for (const [payment, on, lines] of states) {
      const answer = detail(on, { id, canReceive: true }).bounty;
      routes({ [`/bounties/${id}.json`]: { bounty: { ...answer, solutions: { total: 1 }, payment } } });
      metaSet(repo, `board_read:${id}`, null); // a kept answer is fresh for five minutes
      readBoardFacts(repo, id);
      expect(renderStatus(repo, { id }).split('\n').filter(line => /^ *(?:payment:|board:|pay:)/i.test(line)).map(line => line.trim())).toEqual(lines);
    }
  }));
});
