// PF64: one payment line after a merge, true for what the website does. A saved PayPal is charged on merge like a saved
// card. The rule and its words are tested as a table; one journey proves the close and `status` reach it; the solver's side is pf26's.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { acceptBounty, loadRecord, metaSet, postBounty, readBoardFacts, renderStatus, setMergeNoticeListener, lookBounty, statusDocument } from '../../../packages/box-bounty/index.js';
import { mergeAndAccept } from './finish.js';
import { acceptedLines } from '../../../packages/box-bounty/accept.js';
import { checkedPaying, paymentLine, type Paying } from '../../../packages/box-bounty/pay.js';
import { fixture } from './github-fixture.js';

// BT110: the bounty names its reward at create; this fixture's record carries $5.
const fixture5 = (run: Parameters<typeof fixture>[0]) => fixture(run, undefined, undefined, 5);
import { git, runRoot } from './support.js';
import { setBoardAddress } from './test-env.js';
import { acceptRoutes, websiteHolds, websiteNames } from './website-record.js';

const BOARD = 'https://board.example';
const ID = 'bt-0123456789ab';
const PAGE = `${BOARD}/b/${ID}/`;
const AUTOMATIC = 'Payment: $5 to @solver1, automatic.';
const OWNER = `Payment: $5 to @solver1. Pay: ${PAGE}`;
const SEE = `Payment: $5 to @solver1. See ${PAGE}`;
const PAID = 'Payment: $5 to @solver1, paid.';

/** The website's public detail, the fields the tool reads (feed.ts). `listed`: the solver is in automatic_payment_to; `read`: their pull request is in solution_list. */
const detail = (automatic: unknown, more: { listed?: boolean; read?: boolean; charge?: string; id?: string; state?: string; to?: string; poster?: string } = {}) => ({ bounty: {
  id: more.id ?? ID, poster: more.poster ?? 'owner', automatic_payment: automatic, payment: { state: more.state ?? 'nothing-owed', charge: more.charge === undefined ? null : { state: more.charge }, ...(more.to === undefined ? {} : { owed: { to: more.to } }) },
  automatic_payment_to: more.listed === true ? ['Solver1'] : [], solution_list: more.listed === true || more.read === true ? [{ author: 'Solver1' }] : []
} });
const say = (paying: Paying | undefined, solver = 'solver1'): string[] => [paymentLine(ID, 5, solver, paying)];

describe('after a merge, one line', () => {
  it.each([
    ['automatic payment on', detail(true, { listed: true }), AUTOMATIC],
    ['a charge under way', detail(false, { charge: 'charging' }), AUTOMATIC],
    ['on, with this solver\'s pull request not read yet', detail(true), SEE],
    ['off', detail(false, { read: true }), OWNER],
    ['off, with this solver\'s pull request not read yet', detail(false), OWNER],
    ['on, but this solver is not among those paid automatically', detail(true, { read: true }), OWNER],
    ['on, but the charge was declined', detail(true, { listed: true, charge: 'declined' }), OWNER],
    ['on, but refused for having no maximum', detail(true, { listed: true, charge: 'no-maximum' }), OWNER],
    ['paid already', detail(false, { charge: 'paid', to: 'Solver1' }), PAID],
    ['recorded paid already', detail(true, { state: 'recorded', to: 'solver1' }), PAID],
    ['paid to someone else', detail(true, { charge: 'paid', to: 'fern' }), SEE],
    ['the owner is paying', detail(true, { listed: true, charge: 'owner-paying' }), SEE],
    ['waiting for the owner to approve the charge', detail(true, { charge: 'owner-must-authenticate' }), SEE],
    ['refunded, so owed again', detail(false, { charge: 'refunded', state: 'owed', to: 'Solver1' }), OWNER],
    ['refunded, then recorded as paid by hand', detail(false, { charge: 'refunded', state: 'recorded', to: 'Solver1' }), PAID],
    ['disputed', detail(true, { charge: 'disputed', state: 'disputed', to: 'Solver1' }), 'Payment: $5 to @solver1, disputed.'],
    ['disputed, as the charge alone says it', detail(true, { charge: 'disputed' }), 'Payment: $5 to @solver1, disputed.'],
    ['a dispute on the payment to someone else', detail(true, { charge: 'disputed', state: 'disputed', to: 'fern' }), SEE],
    ['not counted', detail(true, { listed: true, charge: 'not-counted' }), SEE],
    ['the poster\'s own work', detail(true, { listed: true, poster: 'solver1' }), SEE],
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
    const held = websiteHolds(1, sha, 'solver1');
    const named = websiteNames(repo, id);
    routes(Object.fromEntries(Object.entries(acceptRoutes(id, { ...detail(true, { id, listed: true }).bounty, ...named }, held)).map(([path, route]) => [path, route.body])));
    git(repo, ['merge', '--no-ff', '-X', 'theirs', '-m', 'agent merged the solution', sha]);
    noticed.length = 0;
    const { lines: printed } = mergeAndAccept(repo, id, 1, { commit: sha });
    const page = `${board}/b/${id}/`;
    const automatic = 'Payment: $5 to @solver1, automatic.';
    // The website's record of the accept and the rest of its answer are one read.
    expect(printed.filter(line => line.startsWith('Payment:'))).toEqual([automatic]);
    const states: [Record<string, unknown>, boolean, string[]][] = [
      [{ state: 'nothing-owed' }, true, [automatic]],
      [{ state: 'owed', owed: { to: 'solver1', amount: 5 } }, true, [automatic]],
      [{ state: 'owed', owed: { to: 'solver1', amount: 5 } }, false, [`Payment: $5 to @solver1. Pay: ${page}`]],
      [{ state: 'recorded', owed: { to: 'solver1', amount: 5 }, recorded_paid: { source: 'paypal' }, charge: { state: 'paid' } }, true, ['Payment: $5 to @solver1, paid.']]
    ];
    for (const [payment, on, lines] of states) {
      const answer = detail(on, { id, listed: on, read: true }).bounty;
      routes({ [`/bounties/${id}.json`]: { bounty: { ...answer, ...named, ...held, solutions: { total: 1 }, payment } } });
      metaSet(repo, `board_read:${id}`, null); // a kept answer is fresh for five minutes
      expect(renderStatus(repo, { id }).split('\n').filter(line => /^ *(?:payment:|board:|pay:)/i.test(line)).map(line => line.trim())).toEqual(lines);
    }
  }));

  it('accept and its payment line: only what one read of the website supports', () => fixture5(({ repo, id, pr }) => {
    const sha = pr('solver1');
    const page = `${board}/b/${id}/`;
    const automatic = 'Payment: $5 to @solver1, automatic.';
    const see = `Payment: $5 to @solver1. See ${page}`;
    const answer = (accepted: unknown, on: boolean, more: { listed?: boolean; read?: boolean; state?: string; to?: string } = {}) =>
      ({ bounty: { ...detail(on, { ...more, id }).bounty, ...(accepted === undefined ? {} : { accepted }) } });
    const website = (body: unknown) => routes(body === null ? {} : { [`/bounties/${id}.json`]: body });
    setBoardAddress(board);

    // The real command once, then status: no `next:` to accept, in text or in --json; the payment line carries what is left.
    const named = websiteNames(repo, id);
    const held = websiteHolds(1, sha, 'solver1');
    routes(Object.fromEntries(Object.entries(acceptRoutes(id, { ...answer(undefined, true, { listed: true }).bounty, ...named }, held)).map(([path, route]) => [path, route.body])));
    expect(acceptBounty(repo, id, 1, sha).lines).toEqual(['Accepted: #1 by @solver1.', automatic]);
    website({ bounty: { ...answer(undefined, true, { listed: true }).bounty, ...named, ...held } });
    const status = renderStatus(repo, { id });
    expect(status).toContain('accepted: #1 by @solver1');
    expect(status).not.toContain('next: omakase-box accept');
    expect((statusDocument(repo, { id }, () => {})['bounties'] as Record<string, unknown>[])[0]).not.toHaveProperty('next');
    // Another commit than the present one: both are named.
    expect(() => acceptBounty(repo, id, 1, '0000000')).toThrow(`#1 is at ${sha.slice(0, 7)}, not 0000000; nothing was sent`);

    const record = loadRecord(repo, id);
    const cases: [string, unknown, string][] = [
      ['shows this acceptance', answer({ pull_request: 1 }, true, { listed: true }), automatic],
      ['shows this acceptance, automatic on, solver not read', answer({ pull_request: 1 }, true), see],
      ['not shown yet: automatic on, this solver among those paid', answer(null, true, { listed: true }), see],
      ['not shown yet: automatic on, this solver read and not among them', answer(null, true, { read: true }), see],
      ['not shown yet: automatic off', answer(null, false), see],
      ['not shown yet: the pull request not read', answer(null, true), see],
      ['not shown yet: reads as paid', answer(null, false, { state: 'recorded', to: 'solver1' }), see],
      ['an old acceptance of another solver', answer({ pull_request: 2 }, true, { listed: true }), see],
      ['no word on what is accepted', answer(undefined, false), see],
      ['cannot be read', null, see]
    ];
    for (const [name, body, line] of cases) {
      website(body);
      expect(acceptedLines(record, 1, 'solver1'), name).toEqual(['Accepted: #1 by @solver1.', line]);
    }
    setBoardAddress('');
    expect(acceptedLines(record, 1, 'solver1')).toEqual(['Accepted: #1 by @solver1.', 'Payment: $5 to @solver1, not known whether paid.']);
  }));
});
