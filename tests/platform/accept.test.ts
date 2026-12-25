// Accepting (PF71), on the real routes, the real comment reader and the real settle, against the Stripe stand-in.
// The owner accepts one solution by comment; accepting starts the payment. Merging counts as accepting. One reward per bounty.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { settleCharges } from '../../packages/box-platform/src/charge.js';
import { lookNow } from '../../packages/box-platform/src/refresh.js';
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
const unaccept = (minute: number) => say(`omakase unaccept ${ID}`, minute);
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

  it('merge A then accept B pays A only', async () => {
    await open([pull(7, SHA_A), pull(8, SHA_B)]);
    await mergeOn(7, 4); await look();
    accept(8, SHA_B, 6); await look();
    expect(await acceptance()).toBeNull();
    expect(charged()).toHaveLength(1);
    expect(await env.DB.prepare('SELECT pull_number FROM charges WHERE bounty_id = ?').bind(ID).first()).toEqual({ pull_number: 7 });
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
    ['a commit not on the pull request', (): void => { accept(7, SHA_OTHER, 3); }],
    ['an unknown pull request', (): void => { accept(99, SHA_A, 3); }]
  ])('accept by %s: nothing is charged', async (_, act) => {
    await open([pull(7, SHA_A)]);
    act();
    await look(); await look();
    expect(charged()).toHaveLength(0);
    expect(await acceptance()).toBeNull();
  });

  it('unaccept before a charge: nothing is charged, and accepting B then pays B', async () => {
    await open([pull(7, SHA_A), pull(8, SHA_B)]);
    accept(7, SHA_A, 3); unaccept(4);
    await look(); await look();
    expect(charged()).toHaveLength(0);
    accept(8, SHA_B, 6); await look(); await look();
    expect(charged()).toHaveLength(1);
    expect(await env.DB.prepare('SELECT pull_number FROM charges WHERE bounty_id = ?').bind(ID).first()).toEqual({ pull_number: 8 });
  });

  it('unaccept found by the re-read before the charge: nothing is charged', async () => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_A, 3);
    r.clock.at += 16 * MINUTE;
    await refreshUntilDone(r);
    // The unaccept is posted while the charge is being decided: the comments are read again just before the charge.
    const nativeFetch = globalThis.fetch;
    let posted = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
      if (!posted && url.origin === r.env.GITHUB_API && url.pathname.endsWith('/comments')) { posted = true; unaccept(4); }
      return nativeFetch(input, init);
    });
    await settleCharges(env);
    vi.restoreAllMocks();
    expect(posted).toBe(true);
    expect(charged()).toHaveLength(0);
    expect(await acceptance()).toBeNull();
  });

  it('unaccept after a payment: the payment stands and nobody else is paid', async () => {
    await open([pull(7, SHA_A), pull(8, SHA_B)]);
    accept(7, SHA_A, 3); await look();
    unaccept(6); accept(8, SHA_B, 7); await look(); await look();
    expect(charged()).toHaveLength(1);
    expect(await env.DB.prepare('SELECT pull_number FROM charges WHERE bounty_id = ?').bind(ID).first()).toEqual({ pull_number: 7 });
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

  it('reward edited on the issue: not charged', async () => {
    await open([pull(7, SHA_A)]);
    board().amount = 50;
    accept(7, SHA_A, 3); await look(); await look();
    expect(charged()).toHaveLength(0);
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

  it('GitHub not answering the commit question: tried again later', async () => {
    await open([pull(7, SHA_A, { commitsStatus: 503 })]);
    accept(7, SHA_A, 3); await look();
    expect(await acceptance()).toBeNull();
    delete board().pulls![0]!.commitsStatus;
    await look(); await look();
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect(charged()).toHaveLength(1);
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

  it.each([false, true])('unaccept after it closed clears it: nothing is charged (the issue closed too: %s)', async issueToo => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_A, 3);
    await refreshNow();
    closeUnmerged(7, issueToo);
    await refreshNow();
    unaccept(5);
    await refreshNow(); await settleCharges(env);
    expect(await acceptance()).toBeNull();
    expect(charged()).toHaveLength(0);
  });

  it('an accept on a pull request already closed unmerged is refused', async () => {
    await open([pull(7, SHA_A, { state: 'closed', merged: false })]);
    accept(7, SHA_A, 3);
    await refreshNow(); await settleCharges(env);
    expect(await acceptance()).toBeNull();
    expect(charged()).toHaveLength(0);
  });
});

describe('PF71: the accept path through PayPal', () => {
  it('accept without a merge: charged once through PayPal, to the solver\'s payer', async () => {
    const paypal = new PayPalStandin();
    try {
      env = { ...env, PAYPAL_CLIENT_ID: 'standin', PAYPAL_SECRET: 'standin', PAYPAL_API: await paypal.start() };
      await env.DB.prepare('INSERT INTO automatic_payment (github_id, maximum, on_at) VALUES (?, 45, ?)').bind(OWNER_ID, NOW).run();
      await env.DB.prepare(`INSERT INTO paypal_vault (github_id, payment_token, label, limit_per_bounty) VALUES (?, 'VAULT1', 'Saved PayPal', 45)`).bind(OWNER_ID).run();
      await env.DB.prepare('INSERT INTO paypal_accounts (github_id, payer_id, at) VALUES (?, ?, ?)').bind(SOLVER_ID, 'SOLVERPAYPAL1', NOW).run();
      r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
      r.standin.issues = [{ id: ID, repository: REPOSITORY, number: 1, title: 'Fix it', task: 'Fix it.', poster: OWNER, amount: 45, createdAt: at(-1), state: 'open', pulls: [pull(7, SHA_A)], comments: [] }];
      r.clock.at = NOW + MINUTE;
      await refreshUntilDone(r);
      accept(7, SHA_A, 3);
      await look(); await look();
      expect(paypal.captures).toHaveLength(1);
      expect(charged()).toHaveLength(0);
      expect(await env.DB.prepare('SELECT state, provider FROM charges WHERE bounty_id = ?').bind(ID).first()).toEqual({ state: 'paid', provider: 'paypal' });
    } finally { await paypal.stop(); }
  });
});

const autoOff = () => env.DB.prepare('UPDATE automatic_payment SET on_at = NULL, maximum = NULL WHERE github_id = ?').bind(OWNER_ID).run();
const pullOf = (number: number): StandinPull => board().pulls!.find(entry => entry.number === number)!;

describe('PF71: each accept and unaccept comment is handled once', () => {
  it('accept A, unaccept, accept B, B closed unmerged: scanned again, B is still owed', async () => {
    await open([pull(7, SHA_A), pull(8, SHA_B)]);
    await autoOff();
    accept(7, SHA_A, 3); unaccept(4); accept(8, SHA_B, 5);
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

  it('a refused accept, its pull request reopened, scanned again: nothing is accepted', async () => {
    await open([pull(7, SHA_A, { state: 'closed', merged: false })]);
    accept(7, SHA_A, 3);
    await refreshNow();
    pullOf(7).state = 'open';
    await refreshNow(); await refreshNow(); await settleCharges(env);
    expect(await acceptance()).toBeNull();
    expect(charged()).toHaveLength(0);
  });

  it('an unaccept during a payment in flight that then fails: the acceptance stands', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    accept(7, SHA_A, 3);
    await refreshNow();
    await env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, at) VALUES (?, 'charging', 7, ?, ?, 45, ?)`)
      .bind(ID, SOLVER, accountId, r.clock.at).run();
    unaccept(6);
    await refreshNow();
    expect(await acceptance()).toEqual({ pull_number: 7 });
    await env.DB.prepare(`UPDATE charges SET state = 'declined' WHERE bounty_id = ?`).bind(ID).run();
    await refreshNow(); await refreshNow(); await settleCharges(env);
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect(charged()).toHaveLength(0);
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

  it('a look after an accept comment records it at once; the next regular run charges once', async () => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_A, 3);
    await lookNow(env, REPOSITORY, 1, ID, r.clock.at);
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect(charged()).toHaveLength(0);
    await settleCharges(env);
    expect(charged()).toHaveLength(1);
  });

  it('a look and the regular run together: one charge', async () => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_A, 3);
    await lookNow(env, REPOSITORY, 1, ID, r.clock.at);
    await Promise.all([lookNow(env, REPOSITORY, 1, ID, r.clock.at), settleCharges(env), settleCharges(env)]);
    await refreshNow(); await settleCharges(env); await lookNow(env, REPOSITORY, 1, ID, r.clock.at); await settleCharges(env);
    expect(charged()).toHaveLength(1);
  });

  it('a look never pays a pay command; the regular run pays it once, and a later look does not pay again', async () => {
    await open([pull(7, SHA_A)]);
    // The regular run reads comments with the rig's own environment, which needs the Stripe stand-in to pay.
    Object.assign(r.env, { STRIPE_SECRET_KEY: env.STRIPE_SECRET_KEY, STRIPE_API: env.STRIPE_API, STRIPE_WEBHOOK_SECRET: env.STRIPE_WEBHOOK_SECRET });
    say(`omakase pay ${ID} $45 to @${SOLVER}`, 3);
    await lookNow(env, REPOSITORY, 1, ID, r.clock.at);
    expect(charged()).toHaveLength(0);
    await refreshNow();
    expect(charged()).toHaveLength(1);
    await lookNow(env, REPOSITORY, 1, ID, r.clock.at); await refreshNow(); await settleCharges(env);
    expect(charged()).toHaveLength(1);
  });
});

describe('PF71: a handled comment read again, racing a second read, writes nothing', () => {
  it('accept A, unaccept (handled), accept B, the same unaccept read again: B stays', async () => {
    await open([pull(7, SHA_A), pull(8, SHA_B)]);
    await autoOff();
    accept(7, SHA_A, 3); // comment 1 (the stand-in numbers comments by position)
    unaccept(4); // comment 2
    await refreshNow();
    expect(await acceptance()).toBeNull();
    accept(8, SHA_B, 5); // comment 3
    await refreshNow();
    expect(await acceptance()).toEqual({ pull_number: 8 });
    const { unacceptSaved } = await import('../../packages/box-platform/src/accept.js');
    await unacceptSaved(env, ID, { id: 2, created_at: at(4) });
    expect(await acceptance()).toEqual({ pull_number: 8 });
  });
});

describe('PF73: an accepted bounty reads as accepted everywhere', () => {
  const read = async (path: string, token: string | null = null) => {
    const response = await handle(new Request(`${ORIGIN}${path}`, { headers: token === null ? {} : { cookie: `__Host-board_session=${token}` } }), env);
    return { status: response.status, body: await response.json() as any };
  };
  const detail = async () => (await read(`/api/b/${ID}`)).body.bounty;

  it('the detail says accepted, names the solution, is not open, and the feed leaves it out until unaccepted', async () => {
    await open([pull(7, SHA_A), pull(8, SHA_B)]);
    await autoOff();
    expect((await detail()).state).toBe('solutions-waiting');
    accept(8, SHA_B, 3);
    await refreshNow();
    const bounty = await detail();
    expect(bounty.state).toBe('accepted');
    expect(bounty.accepted).toEqual({ pull_request: 8, commit: SHA_B, author: SOLVER, at: at(3) });
    expect(bounty.open_to_answers).toBe(false);
    expect(bounty.history).toContainEqual({ at: at(3), event: 'accepted: pull request #8', source: 'github' });
    const feedIds = (body: any) => body.bounties.map((entry: { id: string }) => entry.id);
    expect(feedIds((await read('/bounties.json')).body)).not.toContain(ID);
    unaccept(6);
    await refreshNow();
    const again = await detail();
    expect(again.state).toBe('solutions-waiting');
    expect(again.accepted).toBeNull();
    expect(again.open_to_answers).toBe(true);
    expect(again.history.some((line: { event: string }) => line.event.startsWith('accepted'))).toBe(false);
    expect(feedIds((await read('/bounties.json')).body)).toContain(ID);
  });

  it('one merge and no acceptance stays merged', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    await mergeOn(7, 4);
    expect((await detail()).state).toBe('merged');
  });

  it('an accepted, unmerged solution is owed now, and the author is shown as able to take it', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    accept(7, SHA_A, 3);
    await refreshNow();
    const bounty = await detail();
    expect(bounty.owed_now).toMatchObject({ state: 'owed', amount: 45, payees: [{ login: SOLVER }] });
    expect(bounty.author_takes_stripe).toBe(true);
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
