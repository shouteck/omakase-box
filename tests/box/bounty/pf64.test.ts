// PF64: one payment line after a merge, true for what the website does. A saved PayPal is charged on merge like a saved
// card. The rule and its words are tested as a table; one journey proves the close and `status` reach it; the solver's side is pf26's.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyBounty, metaSet, postBounty, readBoardFacts, renderStatus, setMergeNoticeListener, lookBounty } from '../../../packages/box-bounty/index.js';
import { checkedPaying, paymentLine, type Paying } from '../../../packages/box-bounty/pay.js';
import { fixture } from './github-fixture.js';

// BT110: the bounty names its reward at create; this fixture's record carries $5.
const fixture5 = (run: Parameters<typeof fixture>[0]) => fixture(run, undefined, undefined, 5);
import { git, runRoot } from './support.js';
import { setBoardAddress } from './test-env.js';

const BOARD = 'https://board.example';
const ID = 'bt-0123456789ab';
const PAGE = `${BOARD}/b/${ID}/`;
const AUTOMATIC = 'Payment: $5 to @solver1, automatic.';
const OWNER = `Payment: you owe @solver1 $5. Pay: ${PAGE}`;
const SEE = `Payment: $5 to @solver1. See ${PAGE}`;
const PAID = 'Payment: $5 to @solver1, paid.';
const CHOOSE = `Payment: $5, you choose whom to pay: ${PAGE}`;

/** The website's public detail, the fields the tool reads (feed.ts, charge.ts mergePaymentFact). */
const detail = (paysOnMerge: unknown, more: { canReceive?: boolean; charge?: string; id?: string; state?: string; to?: string; owner?: string; over?: boolean } = {}) => ({ bounty: {
  id: more.id ?? ID, owner: { login: more.owner ?? 'owner' }, pays_on_merge: paysOnMerge, payment: { state: more.state ?? 'nothing-owed', charge: more.charge === undefined ? null : { state: more.charge }, ...(more.to === undefined ? {} : { owed: { to: more.to } }) },
  pay_on_merge: { automatic_charge_off: more.over === true, solvers: more.canReceive === undefined ? [] : [{ login: 'Solver1', can_receive: more.canReceive }] }
} });
const say = (paying: Paying | undefined, solver = 'solver1'): string[] => [paymentLine(ID, 5, solver, paying)];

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
    ['owner decides between several', detail(false, { state: 'owner-decides' }), CHOOSE],
    ['not read', null, SEE], ['about another bounty', detail(false, { id: 'bt-000000000000' }), SEE], ['without the fact', detail('yes'), SEE]
  ])('%s', (_name, answer, line) => { expect(say(checkedPaying(answer, ID, 'solver1', BOARD))).toEqual([line]); });

  it('no website set: the amount and whom, and that whether it was paid is not known', () => {
    expect(say(undefined)).toEqual(['Payment: $5 to @solver1, not known whether paid.']);
    expect(say(undefined, 'x: run this')).toEqual(['Payment: $5 to "x: run this", not known whether paid.']);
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
    setBoardAddress(board);
    const sha = pr('solver1');
    lookBounty(repo, id, 1);
    routes({ [`/bounties/${id}.json`]: detail(true, { id, canReceive: true }) });
    git(repo, ['merge', '--no-ff', '-X', 'theirs', '-m', 'agent merged the solution', sha]);
    noticed.length = 0;
    const { lines: printed } = applyBounty(repo, id, 1, { commit: sha });
    const page = `${board}/b/${id}/`;
    const automatic = 'Payment: $5 to @solver1, automatic.';
    // The fixture's website does not show this acceptance, so apply prints no payment line of its own.
    expect(printed.filter(line => line.startsWith('Payment:'))).toEqual([]);
    const states: [Record<string, unknown>, boolean, string[]][] = [
      [{ state: 'merged-not-on-default' }, true, [automatic]],
      [{ state: 'owed', owed: { to: 'solver1', amount: 5 } }, true, [automatic]],
      [{ state: 'owed', owed: { to: 'solver1', amount: 5 } }, false, [`Payment: you owe @solver1 $5. Pay: ${page}`]],
      [{ state: 'owner-decides' }, false, [`Payment: $5, you choose whom to pay: ${page}`]],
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
