// Accepting (PF71), on the real routes, the real comment reader and the real settle, against the Stripe stand-in.
// The owner accepts one solution by comment; accepting starts the payment. Merging counts as accepting. One reward per bounty.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { settleCharges, recordRefund } from '../../packages/box-platform/src/charge.js';
import { refresh } from '../../packages/box-platform/src/refresh.js';
import { removeBounty } from '../../packages/box-platform/src/store.js';
import { type StandinIssue, type StandinPull } from '../../packages/box-platform/standin/standin.js';
import { MINUTE, NOW, recordByHand, rig, type Rig, refreshUntilDone } from './support.js';
import { PayPalStandin } from './paypal-standin.js';
import { StripeStandin } from './stripe-standin.js';

type Comment = NonNullable<StandinIssue['comments']>[number];
const ORIGIN = 'https://board.test';
const OWNER = 'example-mara';
const OWNER_ID = 8001;
const SOLVER = 'example-quill';
const SOLVER_ID = 7001;
const OTHER = 'example-rowan';
const REPOSITORY = 'example-org/ledger';
const WEBHOOK_SECRET = 'standin-webhook-word';
const ID = 'bt-00000000000a';
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const SHA_OTHER = 'c'.repeat(40);
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();

let r: Rig;
let s: StripeStandin;
let env: Rig['env'];

/** An open or merged pull request by the solver. `number` 7 has the commit SHA_A; 8 has SHA_B. */
const pull = (number: number, commit: string, over: Partial<StandinPull> = {}): StandinPull => ({ number, author: SOLVER, state: 'open', created_at: at(-5), commits: [commit], ...over });
const merge = (target: StandinPull, minute: number): Partial<StandinPull> => ({ state: 'closed', merged: true, merged_at: at(minute) });

async function signIn(github_id: number, login: string): Promise<string> {
  const token = `session-${github_id}`;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  await env.DB.prepare('INSERT OR REPLACE INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)').bind([...digest].map(byte => byte.toString(16).padStart(2, '0')).join(''), github_id, login, NOW + 86400000 * 10).run();
  return token;
}
const post = async (path: string, token: string, body: unknown = {}) => {
  const response = await handle(new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: `__Host-board_session=${token}` }, body: JSON.stringify(body) }), env);
  return { status: response.status, body: await response.json() as any };
};

/** The owner saves a card and allows automatic payment up to `maximum` (PF59). */
async function ownerOn(maximum = 45): Promise<void> {
  const token = await signIn(OWNER_ID, OWNER);
  expect((await post('/api/me/card', token)).status).toBe(200);
  s.sessionCustomer = (await env.DB.prepare('SELECT customer_id FROM pay_settings WHERE github_id = ?').bind(OWNER_ID).first<{ customer_id: string }>())!.customer_id;
  expect((await post('/api/me/card/saved', token, { session: 'cs_test_1', maximum })).status).toBe(200);
  expect((await post('/api/me/pay', token, { automatic: true, maximum })).status).toBe(200);
}
/** The solver connects through the route; Stripe then says they are ready. */
async function solverReady(): Promise<string> {
  const token = await signIn(SOLVER_ID, SOLVER);
  expect((await post('/api/me/stripe/connect', token, { country: 'US' })).status).toBe(200);
  const { account_id } = (await env.DB.prepare('SELECT account_id FROM stripe_accounts WHERE github_id = ?').bind(SOLVER_ID).first<{ account_id: string }>())!;
  s.accounts.get(account_id)!.charges_enabled = true;
  await post('/api/me/stripe/read', token);
  return account_id;
}

/** The issue as GitHub has it now, read by the board. Pull requests and comments are changed through `board`. */
const board = () => r.standin.issues[0]!;
async function look(): Promise<void> {
  r.clock.at += 16 * MINUTE; // A bounty's details, and with them its comments, are read again once they are stale (about every 15 minutes).
  await refreshUntilDone(r);
  await settleCharges(env);
}
const say = (body: string, minute: number, login = OWNER, edited = false): Comment => {
  const comment: Comment = { login, association: login === OWNER ? 'OWNER' : 'NONE', body, created_at: at(minute), updated_at: edited ? at(minute + 1) : at(minute) };
  board().comments!.push(comment);
  return comment;
};
const accept = (number: number, sha: string, minute: number, login = OWNER) => say(`omakase accept ${ID} #${number} ${sha}`, minute, login);
const remove = (comment: Comment) => { board().comments = board().comments!.filter(one => one !== comment); };
const charged = () => s.charged(accountId);
const acceptance = async () => await env.DB.prepare('SELECT pull_number FROM acceptances WHERE bounty_id = ?').bind(ID).first<{ pull_number: number }>() ?? null;
let accountId = '';

/** An open posted bounty with automatic payment on, the solver ready, and the given pull requests. */
async function open(pulls: StandinPull[], maximum = 45): Promise<void> {
  await ownerOn(maximum);
  accountId = await solverReady();
  r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
  r.standin.issues = [{ id: ID, repository: REPOSITORY, number: 1, title: 'Fix it', task: 'Fix it.', poster: OWNER, amount: 45, createdAt: at(-1), state: 'open', pulls, comments: [] }];
  r.clock.at = NOW + MINUTE;
  await refreshUntilDone(r);
}
/** A pull request merges on GitHub: it is read as merged, then the board looks at it. */
async function mergeOn(number: number, minute: number): Promise<void> {
  const target = board().pulls!.find(entry => entry.number === number)!;
  Object.assign(target, merge(target, minute));
  board().state = board().pulls!.every(entry => entry.state === 'closed') ? 'closed' : 'open';
  if (board().state === 'closed') board().closedAt = at(minute);
  r.clock.at += 16 * MINUTE;
  await refreshUntilDone(r);
}

beforeEach(async () => {
  r = await rig();
  s = new StripeStandin();
  r.standin.accountIds.set(OWNER, OWNER_ID);
  r.standin.accountIds.set(SOLVER, SOLVER_ID);
  env = { ...r.env, STRIPE_SECRET_KEY: 'standin-key', STRIPE_API: await s.start(), STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET };
});
afterEach(async () => { await s.stop(); await r.close(); });

describe('PF71: accepting starts a payment', () => {
  it('accept without a merge charges once', async () => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_A, 3);
    await look(); await look();
    expect(charged()).toMatchObject([{ amount: 4500, metadata: { bounty: ID } }]);
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });

  // A draft is not shown as a solution, but the owner's accept of one stands: it is charged and it is shown.
  it('accepting a draft pays it, and it is shown once accepted', async () => {
    await open([pull(7, SHA_A, { draft: true })]);
    const shown = async () => ((await (await handle(new Request(`${ORIGIN}/bounties/${ID}.json`), env)).json()) as any).bounty.solution_list.map((entry: any) => entry.number);
    expect(await shown()).toEqual([]);
    accept(7, SHA_A, 3);
    await look(); await look();
    expect(charged()).toMatchObject([{ amount: 4500 }]);
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect(await shown()).toEqual([7]);
  });

  it('accept on an issue already closed with nothing accepted is counted and charges once', async () => {
    await open([pull(7, SHA_A)]);
    board().state = 'closed'; board().closedAt = at(3);
    await look();
    expect(await acceptance()).toBeNull();
    accept(7, SHA_A, 5);
    r.clock.at += 24 * 60 * MINUTE; // A bounty closed with nothing accepted, not named by the search, is read again after a day.
    await look();
    await look();
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect(charged()).toHaveLength(1);
  });

  it('accept then merge of the same solution charges once', async () => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_A, 3);
    await look();
    await mergeOn(7, 6); await look();
    expect(charged()).toHaveLength(1);
  });

  it('accept A then merge B pays A only', async () => {
    await open([pull(7, SHA_A), pull(8, SHA_B)]);
    accept(7, SHA_A, 3);
    await look();
    await mergeOn(8, 6); await look();
    expect(charged()).toHaveLength(1);
    expect(await env.DB.prepare('SELECT pull_number FROM charges WHERE bounty_id = ?').bind(ID).first()).toEqual({ pull_number: 7 });
  });

  it('merge A then accept B pays B only', async () => {
    await open([pull(7, SHA_A), pull(8, SHA_B)]);
    await mergeOn(7, 4); await look();
    expect(charged()).toHaveLength(0);
    accept(8, SHA_B, 6); await look();
    expect(await acceptance()).toEqual({ pull_number: 8 });
    expect(charged()).toHaveLength(1);
    expect(await env.DB.prepare('SELECT pull_number FROM charges WHERE bounty_id = ?').bind(ID).first()).toEqual({ pull_number: 8 });
  });

  it('two merged, then accept one: pays that one', async () => {
    await open([pull(7, SHA_A, { state: 'closed', merged: true, merged_at: at(4) }), pull(8, SHA_B, { state: 'closed', merged: true, merged_at: at(5) })]);
    await look();
    expect(charged()).toHaveLength(0);
    accept(8, SHA_B, 6); await look();
    expect(charged()).toHaveLength(1);
    expect(await env.DB.prepare('SELECT pull_number FROM charges WHERE bounty_id = ?').bind(ID).first()).toEqual({ pull_number: 8 });
  });

  it.each([
    ['somebody else', (): void => { accept(7, SHA_A, 3, OTHER); }],
    ['an edited comment', (): void => { say(`omakase accept ${ID} #7 ${SHA_A}`, 3, OWNER, true); }],
    ['an unknown pull request', (): void => { accept(99, SHA_A, 3); }]
  ])('accept by %s: nothing is charged', async (_, act) => {
    await open([pull(7, SHA_A)]);
    act();
    await look(); await look();
    expect(charged()).toHaveLength(0);
    expect(await acceptance()).toBeNull();
  });

  it('an edited comment is said on the page\'s answer, and only then', async () => {
    const page = async () => (await (await handle(new Request(`${ORIGIN}/api/b/${ID}`), env)).json() as any).bounty;
    await open([pull(7, SHA_A)]);
    expect(await page()).not.toHaveProperty('accept_comment_edited');
    say(`omakase accept ${ID} #7 ${SHA_A}`, 3, OWNER, true);
    await look();
    expect((await page()).accept_comment_edited).toBe(true);
  });

  it('an accept dated before automatic payment was on: nobody is named, and nothing is charged', async () => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_A, 3);
    await env.DB.prepare('UPDATE automatic_payment SET on_at = ?').bind(at(10)).run();
    await look(); await look();
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect((await (await handle(new Request(`${ORIGIN}/bounties/${ID}.json`), env)).json() as any).bounty.automatic_payment_to).toEqual([]);
    expect(charged()).toHaveLength(0);
  });

  it('an accept deleted before a charge: nothing is charged, and accepting B then pays B', async () => {
    await open([pull(7, SHA_A), pull(8, SHA_B)]);
    remove(accept(7, SHA_A, 3));
    await look(); await look();
    expect(charged()).toHaveLength(0);
    accept(8, SHA_B, 6); await look(); await look();
    expect(charged()).toHaveLength(1);
    expect(await env.DB.prepare('SELECT pull_number FROM charges WHERE bounty_id = ?').bind(ID).first()).toEqual({ pull_number: 8 });
  });

  it('a payment made by hand after accepting: no charge', async () => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_A, 3); await recordByHand(env.DB, ID, SOLVER, new Date(NOW + 4 * MINUTE).toISOString());
    await look(); await look();
    expect(charged()).toHaveLength(0);
  });

  it('automatic payment off: owed, not charged', async () => {
    await open([pull(7, SHA_A)]);
    await env.DB.prepare('UPDATE automatic_payment SET on_at = NULL, maximum = NULL WHERE github_id = ?').bind(OWNER_ID).run();
    accept(7, SHA_A, 3); await look(); await look();
    expect(charged()).toHaveLength(0);
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });

  it('above the maximum: not charged', async () => {
    await open([pull(7, SHA_A)], 40);
    accept(7, SHA_A, 3); await look(); await look();
    expect(charged()).toHaveLength(0);
  });

  // What pays by itself is what was in place when the solution was accepted.
  it('accepted above the maximum, then the maximum raised: not charged by itself, and one click still pays', async () => {
    await open([pull(7, SHA_A)]);
    const token = await signIn(OWNER_ID, OWNER);
    expect((await post('/api/me/pay', token, { maximum: 40 })).status).toBe(200);
    accept(7, SHA_A, 3); await look(); await look();
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect((await post('/api/me/pay', token, { maximum: 100 })).status).toBe(200);
    await look(); await look();
    expect(charged()).toHaveLength(0);
    expect((await post(`/api/b/${ID}/pay-saved`, token, { amount: 45 })).body).toMatchObject({ state: 'paid' });
    expect(charged()).toMatchObject([{ amount: 4500 }]);
  });

  describe('an accept and a raise of the maximum', () => {
    const raise = async (token: string) => expect((await post('/api/me/pay', token, { maximum: 100 })).status).toBe(200);
    const paidByOneClick = async (token: string) => {
      expect((await post(`/api/b/${ID}/pay-saved`, token, { amount: 45 })).body).toMatchObject({ state: 'paid' });
      expect(charged()).toMatchObject([{ amount: 4500 }]);
    };
    const listed = async () => await env.DB.prepare('SELECT 1 AS yes FROM bounties WHERE id = ?').bind(ID).first() !== null;

    it('above the maximum and not listed, accepted, then raised: listed, accepted, owed, and one click pays', async () => {
      await ownerOn(40);
      accountId = await solverReady();
      r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
      r.standin.issues = [{ id: ID, repository: REPOSITORY, number: 1, title: 'Fix it', task: 'Fix it.', poster: OWNER, amount: 45, createdAt: at(-1), state: 'open', pulls: [pull(7, SHA_A)], comments: [] }];
      r.clock.at = NOW + MINUTE;
      await refreshUntilDone(r);
      expect(await listed()).toBe(false);
      accept(7, SHA_A, 2);
      r.clock.at = NOW + 5 * MINUTE;
      const token = await signIn(OWNER_ID, OWNER);
      await raise(token);
      await look(); await look();
      expect(await listed()).toBe(true);
      expect(await acceptance()).toEqual({ pull_number: 7 });
      expect(charged()).toHaveLength(0);
      await paidByOneClick(token);
    });

    it('listed, accepted, then raised before the website reads the accept: owed, and one click pays', async () => {
      await open([pull(7, SHA_A)]);
      accept(7, SHA_A, 3);
      r.clock.at = NOW + 5 * MINUTE;
      const token = await signIn(OWNER_ID, OWNER);
      await raise(token);
      expect(await acceptance()).toBeNull();
      await look(); await look();
      expect(await acceptance()).toEqual({ pull_number: 7 });
      expect(charged()).toHaveLength(0);
      await paidByOneClick(token);
    });

    it('raised first, accepted after: charged once', async () => {
      await open([pull(7, SHA_A)]);
      r.clock.at = NOW + 5 * MINUTE;
      await raise(await signIn(OWNER_ID, OWNER));
      accept(7, SHA_A, 6);
      await look(); await look();
      expect(charged()).toMatchObject([{ amount: 4500 }]);
    });

    it('recorded within the maximum, then raised before the payment ran: still charged once', async () => {
      await open([pull(7, SHA_A)]);
      accept(7, SHA_A, 3);
      r.clock.at += 16 * MINUTE;
      await refreshUntilDone(r);
      expect(await acceptance()).toEqual({ pull_number: 7 });
      expect(charged()).toHaveLength(0);
      await raise(await signIn(OWNER_ID, OWNER));
      await look(); await look(); // The accept is read again, and the payment runs.
      expect(charged()).toMatchObject([{ amount: 4500 }]);
    });
  });

  it('reward edited on the issue: the posted reward is charged, once', async () => {
    await open([pull(7, SHA_A)]);
    board().amount = 50;
    accept(7, SHA_A, 3); await look(); await look();
    expect(charged()).toMatchObject([{ amount: 4500 }]);
  });

  it('solver not connected: owed, not charged', async () => {
    await ownerOn();
    r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
    r.standin.issues = [{ id: ID, repository: REPOSITORY, number: 1, title: 'Fix it', task: 'Fix it.', poster: OWNER, amount: 45, createdAt: at(-1), state: 'open', pulls: [pull(7, SHA_A)], comments: [] }];
    r.clock.at = NOW + MINUTE;
    await refreshUntilDone(r);
    accept(7, SHA_A, 3); await look(); await look();
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect(s.accounts.size).toBe(0);
  });

  it('the commit an accept names is kept and decides nothing: the pull request\'s commits are not asked for', async () => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_OTHER, 3);
    await look(); await look();
    expect(await env.DB.prepare('SELECT pull_number, commit_sha FROM acceptances WHERE bounty_id = ?').bind(ID).first()).toEqual({ pull_number: 7, commit_sha: SHA_OTHER });
    expect(charged()).toHaveLength(1);
    expect(r.standin.requests.filter(path => path.endsWith('/commits'))).toEqual([]);
  });

  it('reading the same comments twice changes nothing', async () => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_A, 3);
    await look(); await look(); await look();
    expect(charged()).toHaveLength(1);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM acceptances').first()).toEqual({ n: 1 });
  });
});

/** The pull request is closed without merging on GitHub; the board reads it closed. */
const closeUnmerged = (number: number, issueToo: boolean): void => {
  Object.assign(board().pulls!.find(entry => entry.number === number)!, { state: 'closed', merged: false });
  if (issueToo) { board().state = 'closed'; board().closedAt = at(9); }
};
/** One turn of the board: the details, and with them the comments, are read again. */
const nextRun = async (): Promise<void> => { r.clock.at += MINUTE; await refresh(env); };
const refreshNow = async (): Promise<void> => { r.clock.at += 16 * MINUTE; await refreshUntilDone(r); };

describe('PF71: an accepted solution closed without merging stays owed', () => {
  it.each([false, true])('automatic payment charges it once (the issue closed too: %s)', async issueToo => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_A, 3);
    await refreshNow();
    closeUnmerged(7, issueToo);
    await refreshNow(); await settleCharges(env); await settleCharges(env);
    expect(charged()).toHaveLength(1);
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });

  it.each([false, true])('without automatic payment it is shown as owed to its author (the issue closed too: %s)', async issueToo => {
    await open([pull(7, SHA_A)]);
    await env.DB.prepare('UPDATE automatic_payment SET on_at = NULL, maximum = NULL WHERE github_id = ?').bind(OWNER_ID).run();
    accept(7, SHA_A, 3);
    await refreshNow();
    closeUnmerged(7, issueToo);
    await refreshNow(); await settleCharges(env);
    expect(charged()).toHaveLength(0);
    const view = await (await handle(new Request(`${ORIGIN}/api/b/${ID}/payment`), env)).json() as any;
    expect(view.payment).toMatchObject({ state: 'owed', owed: { to: SOLVER, amount: 45 } });
  });

  it.each([false, true])('the accept deleted after it closed: still recorded and charged once (the issue closed too: %s)', async issueToo => {
    await open([pull(7, SHA_A)]);
    const said = accept(7, SHA_A, 3);
    await refreshNow();
    closeUnmerged(7, issueToo);
    await refreshNow();
    remove(said);
    await refreshNow(); await settleCharges(env);
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect(charged()).toHaveLength(1);
  });

  // PC1: `close` removes the bounty branch, and GitHub then closes the pull requests into it.
  it('after the pull request and issue are closed, the pages still say accepted and the solver is due', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    accept(7, SHA_A, 3);
    await refreshNow();
    closeUnmerged(7, true);
    // A closed bounty the search does not name is read again after an hour.
    r.clock.at += 61 * MINUTE; await refreshUntilDone(r); await settleCharges(env);
    const get = async (path: string, token?: string) => (await (await handle(new Request(`${ORIGIN}${path}`, token === undefined ? {} : { headers: { cookie: `__Host-board_session=${token}` } }), env)).json() as any);
    expect((await get(`/bounties/${ID}.json`)).bounty).toMatchObject({ state: 'accepted', payment: { state: 'owed', owed: { to: SOLVER } }, solution_list: [{ number: 7, state: 'closed' }] });
    const solver = await get('/api/me', await signIn(SOLVER_ID, SOLVER));
    expect(solver.solutions.list).toMatchObject([{ id: ID, stage: 'due' }]);
    expect(solver.owed_to_you).toMatchObject([{ id: ID, to: SOLVER }]);
    const poster = await get('/api/me', await signIn(OWNER_ID, OWNER));
    expect(poster.bounties.list).toMatchObject([{ id: ID, stage: 'due', merged: SOLVER }]);
    expect(poster.you_owe).toMatchObject([{ id: ID, to: SOLVER }]);
  });

  it('an accept on a pull request already closed unmerged stands', async () => {
    await open([pull(7, SHA_A, { state: 'closed', merged: false })]);
    accept(7, SHA_A, 3);
    await refreshNow(); await settleCharges(env);
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect(charged()).toHaveLength(1);
  });
});

const autoOff = () => env.DB.prepare('UPDATE automatic_payment SET on_at = NULL, maximum = NULL WHERE github_id = ?').bind(OWNER_ID).run();
const pullOf = (number: number): StandinPull => board().pulls!.find(entry => entry.number === number)!;

describe('PF71: the choice is derived from all the comments at every turn', () => {
  it('accept A, delete it, accept B, B closed unmerged: scanned again, B is still owed', async () => {
    await open([pull(7, SHA_A), pull(8, SHA_B)]);
    await autoOff();
    remove(accept(7, SHA_A, 3)); accept(8, SHA_B, 5);
    await refreshNow();
    closeUnmerged(8, false);
    await refreshNow(); await refreshNow();
    expect(await acceptance()).toEqual({ pull_number: 8 });
  });

  it('the accepted commit is gone from its pull request: scanned again, it is still owed', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    accept(7, SHA_A, 3);
    await refreshNow();
    pullOf(7).commits = [SHA_OTHER];
    await refreshNow(); await refreshNow();
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });

  it('an accept read before its pull request was stands at a later turn', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    accept(8, SHA_B, 3);
    await refreshNow();
    expect(await acceptance()).toBeNull();
    board().pulls!.push(pull(8, SHA_B));
    await refreshNow();
    expect(await acceptance()).toEqual({ pull_number: 8 });
  });

  it('an accept deleted during a payment in flight that then fails: the record stands', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    const said = accept(7, SHA_A, 3);
    await refreshNow();
    await env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, at) VALUES (?, 'charging', 7, ?, ?, 45, ?)`)
      .bind(ID, SOLVER, accountId, r.clock.at).run();
    remove(said);
    await refreshNow();
    expect(await acceptance()).toEqual({ pull_number: 7 });
    await env.DB.prepare(`UPDATE charges SET state = 'declined' WHERE bounty_id = ?`).bind(ID).run();
    await refreshNow(); await refreshNow();
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });

  it('the bounty removed and listed again: the acceptance is still there', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    accept(7, SHA_A, 3);
    await refreshNow();
    await removeBounty(env.DB, ID);
    expect(await acceptance()).toEqual({ pull_number: 7 });
    await refreshNow(); await refreshNow();
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM bounties WHERE id = ?').bind(ID).first()).toEqual({ n: 1 });
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });

  it('the run a minute after an accept comment records it, and it is charged once', async () => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_A, 3);
    await nextRun();
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect(charged()).toHaveLength(0);
    await settleCharges(env);
    expect(charged()).toHaveLength(1);
  });

  it('a second run beside the charge: one charge', async () => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_A, 3);
    await nextRun();
    await Promise.all([nextRun(), settleCharges(env), settleCharges(env)]);
    await refreshNow(); await settleCharges(env); await nextRun(); await settleCharges(env);
    expect(charged()).toHaveLength(1);
  });

});

/** Comments by an account that is not the poster: never kept, however many. */
const chatter = (count: number) => { for (let n = 0; n < count; n++) say(`me too ${n}`, 2, OTHER); };
/** One turn of the board at the live Worker's cap of reads (worker.ts), as when the list is longer than a run. */
const shortRun = async (reads = 6): Promise<void> => { r.clock.at += 16 * MINUTE; await refresh({ ...env, GITHUB_TOKEN: 'standin-token', tickReads: reads }); };
const scan = async () => (await env.DB.prepare('SELECT value FROM meta WHERE key = ?').bind(`decision_scan/${ID}`).first<{ value: string }>())?.value;
/** GitHub answering `status` for the requests `matches` picks. */
function failing(matches: (url: URL) => boolean, status = 404): void {
  const nativeFetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    return url.origin === r.env.GITHUB_API && matches(url) ? Promise.resolve(new Response('{}', { status })) : nativeFetch(input, init);
  });
}

describe('FX3: the website\'s reading of a list, and its record', () => {
  afterEach(() => vi.restoreAllMocks());
  const shown = async () => (await (await handle(new Request(`${ORIGIN}/api/b/${ID}`), env)).json() as any).bounty;
  const owed = async () => (await (await handle(new Request(`${ORIGIN}/bounties/${ID}.json`), env)).json() as any).bounty.payment;
  const commentRequests = () => r.standin.requests.filter(path => path.includes('/comments')).length;
  const untilRead = async () => { for (let turn = 0; turn < 12; turn++) { await shortRun(); if (await scan() === undefined) return; } };

  it('more than 100 comments, over several runs: only the poster\'s accepts are held, and the record is written at the end', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    accept(7, SHA_A, 3);
    chatter(450);
    await shortRun();
    expect(JSON.parse((await scan())!).found).toMatchObject([{ number: 7 }]);
    expect(await acceptance()).toBeNull();
    await untilRead();
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });

  it('a stranger posting hundreds of comments never grows what is held', async () => {
    await open([pull(7, SHA_A)]);
    chatter(600);
    await shortRun();
    expect(JSON.parse((await scan())!).found).toEqual([]);
    expect((await scan())!.length).toBeLessThan(200);
  });

  it('a list that fails halfway records nothing until it is read to its end', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    accept(7, SHA_A, 3);
    chatter(150);
    failing(url => url.pathname.endsWith('/comments') && url.searchParams.get('page') === '2');
    await refreshNow();
    expect(await acceptance()).toBeNull();
    vi.restoreAllMocks();
    await refreshNow();
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });

  it.each(['edited', 'deleted', 'gone with every other comment'])('an accept recorded and then %s: still accepted and owed, and no comment is asked for again', async change => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    const said = accept(7, SHA_A, 3);
    chatter(3);
    await refreshNow();
    if (change === 'edited') said.updated_at = at(8);
    else if (change === 'deleted') remove(said);
    else board().comments = [];
    const before = commentRequests();
    await refreshNow(); await settleCharges(env); await refreshNow();
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect(await owed()).toMatchObject({ state: 'owed', owed: { to: SOLVER, amount: 45 } });
    expect(await shown()).not.toHaveProperty('accept_comment_edited');
    expect(commentRequests()).toBe(before);
  });

  it('an accept deleted before the first read: nothing is accepted', async () => {
    await open([pull(7, SHA_A)]);
    remove(accept(7, SHA_A, 3));
    await refreshNow(); await settleCharges(env);
    expect(await acceptance()).toBeNull();
    expect(charged()).toHaveLength(0);
  });

  it('accepted, then another merged before the website read anything: the accepted one is paid', async () => {
    await open([pull(7, SHA_A), pull(8, SHA_B)]);
    accept(7, SHA_A, 3);
    await mergeOn(8, 5);
    await settleCharges(env);
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect(await env.DB.prepare('SELECT pull_number FROM charges WHERE bounty_id = ?').bind(ID).first()).toEqual({ pull_number: 7 });
  });

  it('a merged solution with no accept is not charged', async () => {
    await open([pull(7, SHA_A)]);
    await mergeOn(7, 4);
    await settleCharges(env);
    expect(charged()).toHaveLength(0);
  });

  it('a list not read to its end before a charge for a merged solution: nothing is charged', async () => {
    await open([pull(7, SHA_A)]);
    await mergeOn(7, 4);
    failing(url => url.pathname.endsWith('/comments'));
    await settleCharges(env);
    expect(charged()).toHaveLength(0);
  });

  it.each(['charging', 'owner-paying', 'owner-must-authenticate', 'paid', 'disputed'])('an accept read while the charge is %s and nothing is recorded: nothing is written', async state => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    await env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, at) VALUES (?, ?, 7, ?, ?, 45, ?)`).bind(ID, state, SOLVER, accountId, r.clock.at).run();
    accept(7, SHA_A, 3);
    await refreshNow();
    expect(await acceptance()).toBeNull();
  });

  /** #7 accepted and paid, that payment returned in full at minute 10, then the charge as `state` (a later payment). */
  async function paid(state = 'refunded'): Promise<void> {
    await open([pull(7, SHA_A), pull(8, SHA_B)]);
    accept(7, SHA_A, 3);
    await refreshNow(); await settleCharges(env);
    expect(charged()).toHaveLength(1);
    const { payment_intent } = (await env.DB.prepare('SELECT payment_intent FROM charges WHERE bounty_id = ?').bind(ID).first<{ payment_intent: string }>())!;
    await recordRefund(env, payment_intent, null, Date.parse(at(10)));
    if (state !== 'refunded') await env.DB.prepare('UPDATE charges SET state = ? WHERE bounty_id = ?').bind(state, ID).run();
  }

  it('refunded: the record stays, and the same solver is owed, with every comment gone', async () => {
    await paid();
    board().comments = [];
    await refreshNow(); await settleCharges(env);
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect(charged()).toHaveLength(1);
  });

  it.each(['open', 'closed'] as const)('refunded: another accepted after the refund takes its place (issue %s)', async issueState => {
    await paid();
    board().state = issueState;
    r.clock.at += 61 * MINUTE; await refresh(env);
    expect(await acceptance()).toEqual({ pull_number: 7 });
    accept(8, SHA_B, 12);
    r.clock.at += 61 * MINUTE; await refreshUntilDone(r);
    expect(await acceptance()).toEqual({ pull_number: 8 });
    const before = commentRequests();
    accept(7, SHA_A, 14);
    r.clock.at += 61 * MINUTE; await refreshUntilDone(r);
    expect(await acceptance()).toEqual({ pull_number: 8 });
    expect(commentRequests()).toBe(before);
  });

  it('refunded: an accept of another written before the refund does not replace', async () => {
    await paid();
    accept(8, SHA_B, 8);
    await refreshNow();
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });

  it('refunded and the recorded solution merged: it stays', async () => {
    await paid();
    await mergeOn(7, 11);
    accept(8, SHA_B, 12);
    await refreshNow();
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });

  it.each(['charging', 'owner-paying', 'owner-must-authenticate', 'paid', 'disputed'])('the refund marker with the charge %s: nothing is replaced', async state => {
    await paid(state);
    accept(8, SHA_B, 12);
    await refreshNow();
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });

  it('refunded, and the solver says they were paid: nothing is replaced until that is withdrawn', async () => {
    await paid();
    await recordByHand(env.DB, ID, SOLVER, at(11));
    accept(8, SHA_B, 12);
    await refreshNow();
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect((await post(`/api/b/${ID}/receipt`, await signIn(SOLVER_ID, SOLVER), { says: null })).status).toBe(200);
    r.clock.at += 61 * MINUTE; await refreshUntilDone(r);
    expect(await acceptance()).toEqual({ pull_number: 8 });
  });

  /** The tool telling the website of an accept comment. */
  const tell = async (comment: unknown, id = ID) => {
    const response = await handle(new Request(`${ORIGIN}/api/bounties/${id}/accepted`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ comment }) }), { ...env, GITHUB_TOKEN: 'standin-token' });
    return { status: response.status, body: await response.json() as any };
  };
  const posted = (comment: Comment, id = 501): number => { comment.id = id; return id; };
  const reads = () => r.standin.requests.length;
  const charges = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM charges WHERE bounty_id = ?').bind(ID).first<{ n: number }>())!.n;

  it('told of an accept: recorded before the call ends, the payment started, and the comment deleted right after changes nothing', async () => {
    await open([pull(7, SHA_A)]);
    const comment = accept(7, SHA_A, 3);
    const answer = await tell(posted(comment));
    expect([answer.status, answer.body.bounty.accepted.pull_request]).toEqual([200, 7]);
    expect(await charges()).toBe(1); // With nothing to defer to, the call itself waits for the payment.
    remove(comment);
    await look();
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect(charged()).toHaveLength(1);
    const before = reads();
    expect((await tell(501)).status).toBe(200);
    expect(reads()).toBe(before);
  });

  it('GitHub not answering: 202, and the next run records it, the issue closed or not', async () => {
    await open([pull(7, SHA_A)]);
    const comment = posted(accept(7, SHA_A, 3));
    board().state = 'closed'; board().closedAt = at(3);
    failing(() => true, 500);
    const answer = await tell(comment);
    expect([answer.status, answer.body.bounty.accepted]).toEqual([202, null]);
    vi.restoreAllMocks();
    await nextRun();
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });

  it('a comment list longer than a page: 202, and the runs finish it', async () => {
    await open([pull(7, SHA_A)]);
    chatter(150);
    expect((await tell(posted(accept(7, SHA_A, 3)))).status).toBe(202);
    expect(await acceptance()).toBeNull();
    await untilRead();
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });

  it.each(['a stranger', 'edited', 'on another issue', 'of another bounty', 'not there'])('a comment that is %s: 409, nothing recorded, one GitHub request', async which => {
    await open([pull(7, SHA_A)]);
    const text = `omakase accept ${ID} #7 ${SHA_A}`;
    if (which === 'on another issue') r.standin.issues.push({ ...board(), id: 'bt-00000000000b', number: 2, pulls: [], comments: [{ id: 501, login: OWNER, association: 'OWNER', body: text, created_at: at(3) }] });
    else if (which !== 'not there') posted(say(which === 'of another bounty' ? text.replace(ID, 'bt-00000000000b') : text, 3, which === 'a stranger' ? OTHER : OWNER, which === 'edited'));
    const before = reads();
    expect((await tell(501)).status).toBe(409);
    expect(reads() - before).toBe(1);
    expect(await acceptance()).toBeNull();
  });

  it('an earlier accept of another solution, not read yet: the earlier one is recorded', async () => {
    await open([pull(7, SHA_A), pull(8, SHA_B)]);
    accept(7, SHA_A, 3);
    const answer = await tell(posted(accept(8, SHA_B, 4)));
    expect([answer.status, answer.body.bounty.accepted.pull_request]).toEqual([200, 7]);
  });

  it('another solution merged earlier, not read yet: the accept stands, as by the module', async () => {
    await open([pull(7, SHA_A), pull(8, SHA_B)]);
    Object.assign(pullOf(7), merge(pullOf(7), 3));
    const answer = await tell(posted(accept(8, SHA_B, 5)));
    expect([answer.status, answer.body.bounty.accepted.pull_request]).toEqual([200, 8]);
    expect(await acceptance()).toEqual({ pull_number: 8 });
  });

  it('a pull request the website had not seen is read by the call', async () => {
    await open([pull(7, SHA_A)]);
    board().pulls!.push(pull(8, SHA_B));
    const answer = await tell(posted(accept(8, SHA_B, 3)));
    expect([answer.status, answer.body.bounty.accepted.pull_request]).toEqual([200, 8]);
  });

  it('the call and the run at the same moment: one record', async () => {
    await open([pull(7, SHA_A)]);
    const comment = posted(accept(7, SHA_A, 3));
    r.clock.at += 16 * MINUTE;
    await Promise.all([tell(comment), refresh(env)]);
    expect((await env.DB.prepare('SELECT pull_number FROM acceptances').all()).results).toEqual([{ pull_number: 7 }]);
  });

  it('one reading of a bounty in 5 seconds, and 20 readings a minute for the whole site: over that 202 with no GitHub request', async () => {
    await open([pull(7, SHA_A)]);
    const comment = posted(accept(7, SHA_A, 3, OTHER));
    expect((await tell(comment)).status).toBe(409);
    let before = reads();
    expect((await tell(comment)).status).toBe(202);
    expect(reads()).toBe(before);
    r.clock.at += 5000;
    expect((await tell(comment)).status).toBe(409);
    await env.DB.prepare('UPDATE meta SET value = ? WHERE key = \'accept_calls\'').bind(JSON.stringify(Array.from({ length: 20 }, (_, n) => [`bt-other-${n}`, r.clock.at]))).run();
    r.clock.at += 6000;
    before = reads();
    expect((await tell(comment)).status).toBe(202);
    expect(reads()).toBe(before);
    r.clock.at += MINUTE;
    expect((await tell(comment)).status).toBe(409);
  });

  it('above the owner\'s maximum, and an unknown bounty: 404 as the read-one call says it, nothing read or stored', async () => {
    await open([pull(7, SHA_A)], 10);
    const comment = posted(accept(7, SHA_A, 3));
    const before = reads();
    for (const id of [ID, 'bt-0000000000ff']) {
      const answer = await tell(comment, id);
      const read = await handle(new Request(`${ORIGIN}/bounties/${id}.json`), env);
      expect([answer.status, answer.body]).toEqual([404, await read.json()]);
    }
    expect((await tell(comment)).body.not_listed).toMatchObject({ reason: 'above-maximum' });
    expect(reads()).toBe(before);
    expect(await acceptance()).toBeNull();
  });

  /** GitHub's comment list without this comment, which a read by its id already answers. */
  function notListedYet(id: number): void {
    const native = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const answer = await native(input, init);
      if (!String(input).includes('/comments?')) return answer;
      return new Response(JSON.stringify((await answer.json() as { id: number }[]).filter(one => one.id !== id)), { status: 200 });
    });
  }

  it('refunded, and the list does not show the new comment: the call records the new solution', async () => {
    await paid();
    const id = posted(accept(8, SHA_B, 12));
    notListedYet(id);
    const answer = await tell(id);
    expect([answer.status, answer.body.bounty.accepted.pull_request]).toEqual([200, 8]);
  });

  it('the list does not show a first accept: the call records it', async () => {
    await open([pull(7, SHA_A)]);
    const id = posted(accept(7, SHA_A, 3));
    notListedYet(id);
    const answer = await tell(id);
    expect([answer.status, answer.body.bounty.accepted.pull_request]).toEqual([200, 7]);
  });

  it('the list does not show the comment and an earlier accept stands in it: the earlier one is recorded', async () => {
    await open([pull(7, SHA_A), pull(8, SHA_B)]);
    accept(7, SHA_A, 3);
    const id = posted(accept(8, SHA_B, 4));
    notListedYet(id);
    await tell(id);
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });

  it('another solution already recorded and not refunded stays, whatever the list shows', async () => {
    await open([pull(7, SHA_A), pull(8, SHA_B)]);
    accept(7, SHA_A, 3);
    await refreshNow();
    const id = posted(accept(8, SHA_B, 4));
    notListedYet(id);
    const answer = await tell(id);
    expect([answer.status, answer.body.bounty.accepted.pull_request]).toEqual([200, 7]);
  });

  it('a list not read to its end: the comment read by its id records nothing', async () => {
    await open([pull(7, SHA_A)]);
    const id = posted(accept(7, SHA_A, 3));
    failing(url => url.pathname.endsWith('/comments'), 500);
    expect((await tell(id)).status).toBe(202);
    expect(await acceptance()).toBeNull();
  });

  it('the comment in the list too: one acceptance', async () => {
    await open([pull(7, SHA_A)]);
    const comment = accept(7, SHA_A, 3);
    expect((await tell(posted(comment))).status).toBe(200);
    expect((await env.DB.prepare('SELECT pull_number, comment_id FROM acceptances').all()).results).toEqual([{ pull_number: 7, comment_id: 501 }]);
  });

  it('refunded: another accepted after the refund takes its place through the call', async () => {
    await paid();
    const answer = await tell(posted(accept(8, SHA_B, 12)));
    expect([answer.status, answer.body.bounty.accepted.pull_request]).toEqual([200, 8]);
    expect(charged()).toHaveLength(1);
  });
});

describe('PF73: an accepted bounty reads as accepted everywhere', () => {
  const read = async (path: string, token: string | null = null) => {
    const response = await handle(new Request(`${ORIGIN}${path}`, { headers: token === null ? {} : { cookie: `__Host-board_session=${token}` } }), env);
    return { status: response.status, body: await response.json() as any };
  };
  const detail = async () => (await read(`/api/b/${ID}`)).body.bounty;

  it('the detail says accepted, names the solution, is not open, and the feed leaves it out, also with the comment deleted', async () => {
    await open([pull(7, SHA_A), pull(8, SHA_B)]);
    await autoOff();
    expect((await detail()).state).toBe('solutions-waiting');
    const said = accept(8, SHA_B, 3);
    await refreshNow();
    const bounty = await detail();
    expect(bounty.state).toBe('accepted');
    expect(bounty.accepted).toEqual({ pull_request: 8 });
    expect((await read(`/bounties/${ID}.json`)).body.bounty.accepted).toEqual({ pull_request: 8, commit: SHA_B, author: SOLVER, at: at(3) });
    const feedIds = (body: any) => body.bounties.map((entry: { id: string }) => entry.id);
    expect(feedIds((await read('/bounties.json')).body)).not.toContain(ID);
    remove(said);
    await refreshNow();
    expect((await detail()).state).toBe('accepted');
    expect(feedIds((await read('/bounties.json')).body)).not.toContain(ID);
  });

  it('one merge and no acceptance is not accepted', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    await mergeOn(7, 4);
    expect(await detail()).toMatchObject({ state: 'closed-none', accepted: null });
  });

  it('an accepted, unmerged solution is owed now, and the author is shown as able to take it', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    accept(7, SHA_A, 3);
    await refreshNow();
    const { bounty } = (await read(`/bounties/${ID}.json`)).body;
    expect(bounty.payment).toMatchObject({ state: 'owed', owed: { to: SOLVER, amount: 45 } });
    expect(bounty.solution_list).toMatchObject([{ number: 7, author: SOLVER }]);
  });

  it('the poster sees it as due and the solver as owed; after payment the poster sees paid', async () => {
    await open([pull(7, SHA_A)]);
    const posterToken = await signIn(OWNER_ID, OWNER);
    const solverToken = await signIn(SOLVER_ID, SOLVER);
    await autoOff();
    accept(7, SHA_A, 3);
    await refreshNow();
    const mine = (await read('/api/me', posterToken)).body.bounties.list;
    expect(mine.find((row: { id: string }) => row.id === ID)).toMatchObject({ stage: 'due', reward: 45 });
    const owed = (await read('/api/me', solverToken)).body.owed_to_you;
    expect(owed).toMatchObject([{ id: ID, amount: 45, to: SOLVER }]);
    await env.DB.prepare('UPDATE automatic_payment SET on_at = ?, maximum = 45 WHERE github_id = ?').bind(NOW, OWNER_ID).run();
    await refreshNow(); await settleCharges(env);
    expect(charged()).toHaveLength(1);
    const after = (await read('/api/me', posterToken)).body.bounties.list.find((row: { id: string }) => row.id === ID);
    expect(after.stage).toBe('paid');
  });
});

describe('LK1: once a solution is owed, only the owed ones are named as paid automatically', () => {
  const THIRD = 'example-sage';
  const named = async () => (await (await handle(new Request(`${ORIGIN}/bounties/${ID}.json`), env)).json() as any).bounty.automatic_payment_to as string[];
  /** A, B and C: each solver ready before anything here is merged or accepted. */
  async function three(numbers: number[]): Promise<void> {
    const all = [pull(7, SHA_A), pull(8, SHA_B, { author: OTHER }), pull(9, SHA_OTHER, { author: THIRD })];
    r.standin.accountIds.set(OTHER, 7002);
    r.standin.accountIds.set(THIRD, 7003);
    await open(all.filter(one => numbers.includes(one.number)));
    for (const id of [7002, 7003]) await env.DB.prepare('INSERT INTO stripe_accounts (github_id, account_id, ready, ready_at) VALUES (?, ?, 1, ?)').bind(id, `acct_${id}`, at(0)).run();
  }

  it('nothing owed yet: the authors of the open solutions', async () => {
    await three([7, 8]);
    expect(await named()).toEqual([SOLVER, OTHER]);
  });
  it('an accepted A with an open B: only A', async () => {
    await three([7, 8]);
    accept(7, SHA_A, 3);
    r.clock.at += 16 * MINUTE;
    await refreshUntilDone(r);
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect(await named()).toEqual([SOLVER]);
  });
  it('a merged, unaccepted A with an open B: both', async () => {
    await three([7, 8]);
    await mergeOn(7, 4);
    expect(await named()).toEqual([SOLVER, OTHER]);
  });
  it('two merged, none accepted, and an open C: all three', async () => {
    await three([7, 8, 9]);
    await mergeOn(7, 4);
    await mergeOn(8, 5);
    expect(await acceptance()).toBeNull();
    expect(await named()).toEqual([SOLVER, OTHER, THIRD]);
  });
});
