// A page a person opened at Stripe or PayPal holds its bounty only while it can still be paid; once it cannot, the
// bounty is an ordinary owed one again. Real routes, both stand-ins.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { settleCharges } from '../../packages/box-platform/src/charge.js';
import { freePage, freePages } from '../../packages/box-platform/src/free-page.js';
import worker from '../../packages/box-platform/src/worker.js';
import { finishOrder, settlePayPal } from '../../packages/box-platform/src/paypal-pay.js';
import { type StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { PayPalStandin } from './paypal-standin.js';
import { StripeStandin } from './stripe-standin.js';
import { accepting, MINUTE, NOW, type Rig, refreshUntilDone, rig, asSent } from './support.js';

const ORIGIN = 'https://board.test';
const OWNER = 'example-mara';
const OWNER_ID = 8001;
const SOLVER = 'example-quill';
const SOLVER_ID = 7001;
const REPOSITORY = 'example-org/ledger';
const PAYER = 'SOLVERPAYPAL1';
const ID = 'bt-00000000000a';
const SECOND = 'bt-00000000000b';
const HOUR = 60 * MINUTE;
const after = new Date(NOW + 5 * MINUTE).toISOString();
const CHECK_FAILED = 'Couldn\'t check the open payment. Nothing changed. Try again.';
const ON_ITS_WAY = 'A payment is on its way. Nothing changed.';

let r: Rig;
let s: StripeStandin;
let p: PayPalStandin;
let env: Rig['env'];
let account: string;
let poster: string;
let solver: string;

const issue = (id = ID, number = 1): StandinIssue => ({
  id, repository: REPOSITORY, number, title: `Fix ${number}`, task: 'Fix it.', poster: OWNER, amount: 45, createdAt: new Date(NOW - MINUTE).toISOString(), state: 'closed', closedAt: after,
  pulls: [{ number: number + 6, author: SOLVER, state: 'closed', merged_at: after, created_at: new Date(NOW).toISOString() }]
});

async function signIn(github_id: number, login: string): Promise<string> {
  const token = `session-${github_id}`;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  await env.DB.prepare('INSERT OR REPLACE INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)').bind([...digest].map(byte => byte.toString(16).padStart(2, '0')).join(''), github_id, login, NOW + 86400000 * 30).run();
  return token;
}
async function send(method: 'GET' | 'POST', path: string, token: string | null, body: unknown = {}, using: Rig['env'] = env) {
  const response = await handle(new Request(`${ORIGIN}${path}`, { ...(method === 'GET' ? {} : asSent(path, body)), headers: { origin: ORIGIN, 'content-type': 'application/json', ...(token === null ? {} : { cookie: `__Host-board_session=${token}` }) } }), using);
  return { status: response.status, body: await response.json() as any };
}
const view = async (token: string | null = null, id = ID) => (await send('GET', `/api/bounties/${id}/payment`, token)).body;
const received = (using: Rig['env'] = env, id = ID) => send('POST', `/api/bounties/${id}/receipt`, solver, { says: 'received' }, using);
const rowOf = (id = ID) => env.DB.prepare('SELECT state, provider, account_id, payment_intent, payment_method, at FROM charges WHERE bounty_id = ?').bind(id).first<{ state: string; provider: string | null; account_id: string | null; payment_intent: string | null; payment_method: string | null; at: number }>();
const recorded = async (id = ID) => await env.DB.prepare('SELECT 1 AS yes FROM paid_clicks WHERE bounty_id = ? AND withdrawn = 0').bind(id).first() !== null;
const openStripe = async (id = ID) => ((await send('POST', `/api/bounties/${id}/payment`, poster, { method: 'stripe' })).body.url as string).split('/').at(-1)!;
const openPayPal = async (id = ID) => ((await send('POST', `/api/bounties/${id}/payment`, poster, { method: 'paypal' })).body.url as string).split('token=').at(-1)!;
/** The order as a bank that asks the owner to confirm leaves it: automatic payment on, then the charge. */
async function automaticOn(): Promise<void> {
  await send('POST', '/api/me/card', poster);
  s.sessionCustomer = (await env.DB.prepare('SELECT customer_id FROM pay_settings WHERE github_id = ?').bind(OWNER_ID).first<{ customer_id: string }>())!.customer_id;
  expect((await send('POST', '/api/me/card', poster, { session: 'cs_test_1', maximum: 100 })).status).toBe(200);
  expect((await send('POST', '/api/me/payment-settings', poster, { automatic: true, maximum: 100 })).status).toBe(200);
}
/** Issues are read while open, then merged, so that a merge lands after whatever the owner switched on. */
async function merged(...issues: StandinIssue[]): Promise<void> {
  const closed = issues.length === 0 ? [issue()] : issues;
  r.standin.issues = closed.map(one => ({ ...one, state: 'open' as const, closedAt: undefined, pulls: one.pulls?.map(pull => ({ ...pull, state: 'open' as const, merged_at: undefined, merged: false })) }) as unknown as StandinIssue);
  r.clock.at = NOW - 20 * MINUTE;
  await refreshUntilDone(r);
  r.standin.issues = closed.map(accepting);
  r.clock.at = NOW + 10 * MINUTE;
  await refreshUntilDone(r);
}
/** The database as a request sees it, with something else happening just before the statement that starts so. */
const between = (start: string, happens: () => Promise<void>): Rig['env'] => ({ ...env, DB: { ...env.DB, batch: env.DB.batch.bind(env.DB), prepare: (sql: string) => {
  const statement = env.DB.prepare(sql);
  if (!sql.startsWith(start)) return statement;
  return { bind: (...values: (string | number | null)[]) => {
    const bound = statement.bind(...values);
    return { run: async () => { await happens(); return bound.run(); }, first: async () => { await happens(); return bound.first(); } };
  } };
} } }) as unknown as Rig['env'];
const FREEING = 'UPDATE charges SET state = CASE WHEN payment_method';

beforeEach(async () => {
  r = await rig();
  s = new StripeStandin();
  p = new PayPalStandin();
  r.standin.accountIds.set(OWNER, OWNER_ID);
  r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
  env = { ...r.env, STRIPE_SECRET_KEY: 'standin-key', STRIPE_API: await s.start(), PAYPAL_CLIENT_ID: 'standin-id', PAYPAL_SECRET: 'standin-word', PAYPAL_WEBHOOK_ID: 'standin-hook', PAYPAL_API: await p.start(), PAYPAL_WEB: 'https://www.sandbox.paypal.test' };
  poster = await signIn(OWNER_ID, OWNER);
  solver = await signIn(SOLVER_ID, SOLVER);
  expect((await send('POST', '/api/me/stripe', solver, { country: 'US' })).status).toBe(200);
  account = (await env.DB.prepare('SELECT account_id FROM stripe_accounts WHERE github_id = ?').bind(SOLVER_ID).first<{ account_id: string }>())!.account_id;
  s.accounts.get(account)!.charges_enabled = true;
  await send('POST', '/api/me/stripe/refresh', solver);
  await env.DB.prepare('INSERT INTO paypal_accounts (github_id, payer_id, at) VALUES (?, ?, ?)').bind(SOLVER_ID, PAYER, NOW).run();
});
afterEach(async () => { await p.stop(); await s.stop(); await r.close(); });

describe('the minute run frees a page a person left', () => {
  it('Stripe: a page past its life is expired and freed, the bounty is owed again, and a new page is a new one', async () => {
    await merged();
    const first = await openStripe();
    r.clock.at += 30 * MINUTE;
    await freePages(env);
    expect(await rowOf()).toMatchObject({ state: 'owner-paying', payment_intent: first });
    r.clock.at += 2 * MINUTE;
    await freePages(env);
    expect(s.sessions.get(first)!.status).toBe('expired');
    expect(await rowOf()).toMatchObject({ state: 'looked', provider: null, account_id: null, payment_intent: null });
    expect((await view(poster))).toMatchObject({ can_pay: true, payment: { state: 'owed', charge: null } });
    const second = await openStripe();
    expect(second).not.toBe(first);
    expect(s.sessions.get(second)!.status).toBe('open');
  });
  it('Stripe: a page paid with no event sent is recorded by one scheduled run after its 31 minutes, with one payment', async () => {
    await automaticOn();
    await merged();
    const session = await openStripe();
    const intent = s.payPage(session);
    r.clock.at += 32 * MINUTE;
    await worker.scheduled(undefined, env);
    expect(await rowOf()).toMatchObject({ state: 'paid', payment_intent: intent.id });
    expect(s.charged(account).map(one => one.id)).toEqual([intent.id]);
  });
  it('PayPal: an order past the sweep window is freed, and one approved after that is never captured', async () => {
    await merged();
    const first = await openPayPal();
    r.clock.at += 5 * HOUR;
    await freePages(env);
    expect(await rowOf()).toMatchObject({ state: 'owner-paying', payment_intent: first });
    r.clock.at += 2 * HOUR;
    await freePages(env);
    expect(await rowOf()).toMatchObject({ state: 'looked', provider: null, account_id: null, payment_intent: null });
    p.approve(first);
    await settlePayPal(env);
    await finishOrder(env, ID, r.clock.at);
    await freePages(env);
    await view(poster);
    expect(p.captures).toEqual([]);
    expect(await openPayPal()).not.toBe(first);
  });
  it('PayPal: an order approved but not yet captured when the window has passed is finished', async () => {
    await merged();
    const order = await openPayPal();
    p.approve(order);
    r.clock.at += 7 * HOUR;
    await freePages(env);
    expect(p.captures).toEqual([order]);
    expect(await rowOf()).toMatchObject({ state: 'paid' });
  });
  it('a row that cannot be freed yet, or a provider that does not answer, never keeps the others waiting', async () => {
    await merged(issue(), issue(SECOND, 2));
    await openStripe();
    r.clock.at += MINUTE;
    const second = await openStripe(SECOND);
    await env.DB.prepare('UPDATE charges SET payment_intent = ? WHERE bounty_id = ?').bind('cs_test_elsewhere', ID).run();
    r.clock.at += HOUR;
    s.keyRefused = true;
    await freePages(env);
    s.keyRefused = false;
    r.clock.at += 10 * MINUTE; // Both are due again: the one just looked at waits its turn.
    await freePages(env);
    expect(s.sessions.get(second)!.status).toBe('expired');
    expect(await rowOf(SECOND)).toMatchObject({ state: 'looked' });
    r.clock.at += 10 * MINUTE;
    await freePages(env);
    expect(await rowOf()).toMatchObject({ state: 'owner-paying' });
  });
  it('one Stripe page and one PayPal order a run, the one waiting longest', async () => {
    await merged(issue(), issue(SECOND, 2));
    await openStripe();
    r.clock.at += MINUTE;
    await openStripe(SECOND);
    r.clock.at += HOUR;
    await freePages(env);
    expect([(await rowOf())!.state, (await rowOf(SECOND))!.state]).toEqual(['looked', 'owner-paying']);
  });
  it('two runs at once free a page once, and capture an approved order once', async () => {
    await merged(issue(), issue(SECOND, 2));
    await openStripe();
    const order = await openPayPal(SECOND);
    p.approve(order);
    r.clock.at += 7 * HOUR;
    await Promise.all([freePages(env), freePages(env)]);
    expect(await rowOf()).toMatchObject({ state: 'looked' });
    expect(await rowOf(SECOND)).toMatchObject({ state: 'paid' });
    expect(p.captures).toEqual([order]);
    expect(s.charged()).toEqual([]);
  });
  it('a card waiting to authenticate is not freed by the run', async () => {
    await automaticOn();
    await merged();
    s.card = 'authenticate';
    await settleCharges(env);
    r.clock.at += 48 * HOUR;
    await freePages(env);
    expect(await rowOf()).toMatchObject({ state: 'owner-must-authenticate' });
  });
});

describe('a freed bounty is an ordinary owed one', () => {
  it('automatic payment may take it', async () => {
    await merged();
    await openStripe();
    await automaticOn();
    await env.DB.prepare('UPDATE automatic_payment SET on_at = ?').bind(new Date(NOW).toISOString()).run();
    r.clock.at += 40 * MINUTE;
    await freePages(env);
    r.clock.at += 10 * MINUTE;
    await settleCharges(env);
    expect(s.charged(account)).toHaveLength(1);
  });
  it('a card refused before is not charged again after a page was opened and left', async () => {
    await automaticOn();
    await merged();
    s.card = 'declined';
    await settleCharges(env);
    const card = (await rowOf())!.payment_method;
    expect(await rowOf()).toMatchObject({ state: 'declined' });
    s.card = 'ok';
    await openStripe();
    await openPayPal();
    expect(await rowOf()).toMatchObject({ state: 'owner-paying', payment_method: card });
    r.clock.at += 7 * HOUR;
    await freePages(env);
    expect(await rowOf()).toMatchObject({ state: 'declined', payment_method: card, payment_intent: null, provider: null });
    r.clock.at += 10 * MINUTE;
    await settleCharges(env);
    expect(s.charged()).toEqual([]);
  });
});

describe('the solver says they were paid: the open page is settled first', () => {
  it.each(['open', 'expired'] as const)('a Stripe page that is %s: closed, freed, and recorded', async state => {
    await merged();
    const page = await openStripe();
    s.sessions.get(page)!.status = state;
    expect((await received()).status).toBe(200);
    expect(s.sessions.get(page)!.status).toBe('expired');
    expect(await recorded()).toBe(true);
    expect(await rowOf()).toMatchObject({ state: 'looked', payment_intent: null });
    expect(s.charged()).toEqual([]);
  });
  it('a PayPal order nobody approved: freed and recorded, and approving it later captures nothing', async () => {
    await merged();
    const order = await openPayPal();
    expect((await received()).status).toBe(200);
    expect(await recorded()).toBe(true);
    p.approve(order);
    await settlePayPal(env);
    await view(poster);
    expect(p.captures).toEqual([]);
  });
  it('a PayPal order approved but not captured: captured, answered as paid, and nothing recorded', async () => {
    await merged();
    const order = await openPayPal();
    p.approve(order);
    const answer = await received();
    expect(answer).toMatchObject({ status: 200, body: { payment: { state: 'recorded', recorded_paid: { source: 'paypal' } } } });
    expect(p.captures).toEqual([order]);
    expect(await recorded()).toBe(false);
  });
  it('a Stripe page paid at the moment it is being closed: paid wins, nothing recorded', async () => {
    await merged();
    await openStripe();
    s.beforeExpire = id => { s.payPage(id); };
    expect(await received()).toMatchObject({ status: 200, body: { payment: { recorded_paid: { source: 'stripe' } } } });
    expect(await rowOf()).toMatchObject({ state: 'paid' });
    expect(await recorded()).toBe(false);
  });
  it('a PayPal order approved and captured at the moment it is being freed: the row is kept, nothing recorded', async () => {
    await merged();
    const order = await openPayPal();
    const answer = await received(between(FREEING, async () => { p.approve(order); await finishOrder(env, ID, r.clock.at); }));
    expect(answer).toMatchObject({ status: 200, body: { payment: { recorded_paid: { source: 'paypal' } } } });
    expect(await rowOf()).toMatchObject({ state: 'paid' });
    expect(p.captures).toEqual([order]);
    expect(await recorded()).toBe(false);
  });
  it('a capture that is started and refused while the order is being freed keeps the row', async () => {
    await merged();
    const order = await openPayPal();
    p.captureRefused = true;
    const answer = await received(between(FREEING, async () => { p.approve(order); await finishOrder(env, ID, r.clock.at); }));
    expect(answer).toMatchObject({ status: 409, body: { detail: ON_ITS_WAY } });
    expect(await rowOf()).toMatchObject({ state: 'owner-paying', payment_intent: order });
    expect(await recorded()).toBe(false);
  });
  it('an approved order PayPal will not capture holds the bounty', async () => {
    await merged();
    const order = await openPayPal();
    p.approve(order);
    p.captureRefused = true;
    expect(await received()).toMatchObject({ status: 409, body: { detail: ON_ITS_WAY } });
    expect(await recorded()).toBe(false);
  });
  it.each(['Stripe', 'PayPal'] as const)('%s does not answer: nothing changes', async provider => {
    await merged();
    if (provider === 'Stripe') await openStripe(); else await openPayPal();
    const before = await rowOf();
    if (provider === 'Stripe') s.keyRefused = true; else env = { ...env, PAYPAL_API: 'http://127.0.0.1:1' };
    expect(await received()).toMatchObject({ status: 409, body: { detail: CHECK_FAILED } });
    expect(await rowOf()).toEqual(before);
    expect(await recorded()).toBe(false);
  });
  it('a page that is still being made holds the bounty for as long as a claim does, then is free', async () => {
    await merged();
    await env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, at, origin) VALUES (?, 'owner-paying', 7, ?, 'owner')`).bind(ID, r.clock.at).run();
    r.clock.at += MINUTE;
    expect(await received()).toMatchObject({ status: 409, body: { detail: ON_ITS_WAY } });
    r.clock.at += 2 * MINUTE;
    expect((await received()).status).toBe(200);
    expect(await recorded()).toBe(true);
  });
});

describe('after the solver takes the answer back', () => {
  it.each(['Stripe', 'PayPal'] as const)('%s: the poster opens a new page, not the one that was closed', async provider => {
    await merged();
    const open = provider === 'Stripe' ? openStripe : openPayPal;
    const first = await open();
    expect((await received()).status).toBe(200);
    expect((await send('POST', `/api/bounties/${ID}/receipt`, solver, { says: null })).status).toBe(200);
    const second = await open();
    expect(second).not.toBe(first);
    expect(await rowOf()).toMatchObject({ state: 'owner-paying', payment_intent: second });
  });
});

describe('the solver says they were paid while a card waits to authenticate', () => {
  async function waiting(): Promise<string> {
    await automaticOn();
    await merged();
    s.card = 'authenticate';
    await settleCharges(env);
    s.card = 'ok';
    return (await rowOf())!.payment_intent!;
  }
  it('the stopped payment is cancelled and the record stands; the card is not charged again, also after the answer is taken back', async () => {
    const intent = await waiting();
    expect((await received()).status).toBe(200);
    expect(s.calls).toContain(`POST /v1/payment_intents/${intent}/cancel as ${account}`);
    expect(await recorded()).toBe(true);
    expect(await rowOf()).toMatchObject({ state: 'declined', payment_intent: null });
    expect((await send('POST', `/api/bounties/${ID}/receipt`, solver, { says: null })).status).toBe(200);
    r.clock.at += 10 * MINUTE;
    await settleCharges(env);
    expect(s.charged()).toEqual([]);
  });
  it('the authentication page that is open is closed first', async () => {
    await waiting();
    const page = ((await send('POST', `/api/bounties/${ID}/payment/authentication`, poster)).body.url as string).split('/').at(-1)!;
    expect((await received()).status).toBe(200);
    expect(s.sessions.get(page)!.status).toBe('expired');
    expect(await recorded()).toBe(true);
  });
  it('a stopped payment that had gone through is recorded as paid, with no record of the solver\'s', async () => {
    const intent = await waiting();
    s.intents.find(one => one.id === intent)!.status = 'succeeded';
    expect(await received()).toMatchObject({ status: 200, body: { payment: { recorded_paid: { source: 'stripe' } } } });
    expect(await rowOf()).toMatchObject({ state: 'paid', payment_intent: intent });
    expect(await recorded()).toBe(false);
  });
  it('a stopped payment that cannot be cancelled holds the bounty', async () => {
    await waiting();
    s.cancelRefused = true;
    expect(await received()).toMatchObject({ status: 409, body: { detail: ON_ITS_WAY } });
    expect(await rowOf()).toMatchObject({ state: 'owner-must-authenticate' });
    expect(await recorded()).toBe(false);
  });
});

describe('going to the other provider and back', () => {
  it('Stripe, PayPal, Stripe: a new open page, and one payment', async () => {
    await merged();
    const first = await openStripe();
    await openPayPal();
    const second = await openStripe();
    expect(second).not.toBe(first);
    expect(s.sessions.get(first)!.status).toBe('expired');
    expect(s.sessions.get(second)!.status).toBe('open');
    s.payPage(second);
    r.clock.at += MINUTE;
    await freePages(env);
    expect(s.charged()).toHaveLength(1);
    expect(p.captures).toEqual([]);
  });

  it('PayPal, Stripe, PayPal: an order the row holds, and one payment', async () => {
    await merged();
    await openPayPal();
    const page = await openStripe();
    const order = await openPayPal();
    expect(s.sessions.get(page)!.status).toBe('expired');
    expect(await rowOf()).toMatchObject({ state: 'owner-paying', provider: 'paypal', payment_intent: order });
    p.approve(order);
    await view(poster);
    expect(p.captures).toEqual([order]);
    expect(await rowOf()).toMatchObject({ state: 'paid' });
    expect(s.charged()).toEqual([]);
  });
});

describe('freePage answers for every row', () => {
  it('no row and no page: free; paid: paid; a charge under way, a dispute: held; a refund: free', async () => {
    await merged();
    expect(await freePage(env, ID, r.clock.at)).toBe('free');
    await env.DB.prepare(`INSERT INTO charges (bounty_id, state, at) VALUES (?, 'charging', ?)`).bind(ID, NOW).run();
    for (const [state, answer] of [['charging', 'held'], ['paid', 'paid'], ['refunded', 'free'], ['disputed', 'held'], ['declined', 'free']] as const) {
      await env.DB.prepare('UPDATE charges SET state = ?').bind(state).run();
      expect(await freePage(env, ID, r.clock.at)).toBe(answer);
      expect((await rowOf())!.state).toBe(state);
    }
  });
});
