// A full refund undoes a payment: the bounty is owed again, a person pays it, and the website never charges for it by
// itself again. A dispute holds it: nobody can pay until it closes. Real routes, signed events, both stand-ins.
import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sideState, chipFor } from '../../packages/box-platform/components/side-state.js';
import { handle } from '../../packages/box-platform/src/api.js';
import { isOwed } from '../../packages/box-platform/src/store.js';
import { claimCharge, settleCharges } from '../../packages/box-platform/src/charge.js';
import { freePages } from '../../packages/box-platform/src/free-page.js';
import { settlePayPal } from '../../packages/box-platform/src/paypal-pay.js';
import { type StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { PayPalStandin } from './paypal-standin.js';
import { StripeStandin } from './stripe-standin.js';
import { accepting, MINUTE, NOW, type Rig, refreshUntilDone, rig, asSent, stepOf } from './support.js';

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
const DAY_MONTH = (at: number) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const after = new Date(NOW + 5 * MINUTE).toISOString();
const WEBHOOK_SECRET = 'standin-webhook-word';
const IN_DISPUTE = 'This payment is in dispute.';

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

beforeEach(async () => {
  r = await rig();
  s = new StripeStandin();
  p = new PayPalStandin();
  r.standin.accountIds.set(OWNER, OWNER_ID);
  r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
  env = { ...r.env, STRIPE_SECRET_KEY: 'standin-key', STRIPE_API: await s.start(), STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, PAYPAL_CLIENT_ID: 'standin-id', PAYPAL_SECRET: 'standin-word', PAYPAL_WEBHOOK_ID: 'standin-hook', PAYPAL_API: await p.start(), PAYPAL_WEB: 'https://www.sandbox.paypal.test' };
  poster = await signIn(OWNER_ID, OWNER);
  solver = await signIn(SOLVER_ID, SOLVER);
  expect((await send('POST', '/api/me/stripe', solver, { country: 'US' })).status).toBe(200);
  account = (await env.DB.prepare('SELECT account_id FROM stripe_accounts WHERE github_id = ?').bind(SOLVER_ID).first<{ account_id: string }>())!.account_id;
  s.accounts.get(account)!.charges_enabled = true;
  await send('POST', '/api/me/stripe/refresh', solver);
  await env.DB.prepare('INSERT INTO paypal_accounts (github_id, payer_id, at) VALUES (?, ?, ?)').bind(SOLVER_ID, PAYER, NOW).run();
});
afterEach(async () => { await p.stop(); await s.stop(); await r.close(); });

// ---- what Stripe and PayPal say ----------------------------------------------

async function stripeSays(type: string, object: object): Promise<number> {
  const body = JSON.stringify({ type, account, data: { object } });
  const at = Math.floor(r.clock.at / 1000);
  const signature = `t=${at},v1=${createHmac('sha256', WEBHOOK_SECRET).update(`${at}.${body}`).digest('hex')}`;
  return (await handle(new Request(`${ORIGIN}/api/stripe/webhook`, { method: 'POST', headers: { 'stripe-signature': signature }, body }), env)).status;
}
const refundSays = (intent: string) => stripeSays('charge.refunded', { payment_intent: intent });
const disputeSays = (kind: 'created' | 'closed', intent: string) => stripeSays(`charge.dispute.${kind}`, { payment_intent: intent });
/** Refunded on the solver's account, and the board told. */
async function refund(intent: string): Promise<void> {
  r.clock.at += MINUTE;
  s.refund(intent);
  expect(await refundSays(intent)).toBe(200);
}
async function paypalSays(event: object): Promise<number> {
  return (await handle(new Request(`${ORIGIN}/api/paypal/webhook`, { method: 'POST', headers: {
    'paypal-transmission-id': 't1', 'paypal-transmission-time': new Date(r.clock.at).toISOString(), 'paypal-cert-url': 'https://api.paypal.test/cert', 'paypal-auth-algo': 'SHA256withRSA', 'paypal-transmission-sig': 'sig'
  }, body: JSON.stringify(event) }), env)).status;
}

// ---- the four ways to pay ----------------------------------------------------

const newest = (): string => s.charged(account).at(-1)!.id;
async function byStripePage(): Promise<string> {
  const session = await openStripe();
  const intent = s.payPage(session);
  expect(await stripeSays('checkout.session.completed', { id: session, payment_status: 'paid', payment_intent: intent.id })).toBe(200);
  return intent.id;
}
const bySavedCard = () => send('POST', `/api/bounties/${ID}/payment`, poster, { method: 'saved_card', reward: 45 });
async function byPayPalPage(): Promise<string> {
  p.approve(await openPayPal());
  await view(poster);
  return p.orders.at(-1)!.capture!.id;
}
const marker = async () => (await env.DB.prepare(`SELECT value FROM meta WHERE key = 'merge_payment_off/${ID}'`).first<{ value: string }>())?.value ?? null;
const stateNow = async () => (await rowOf())?.state ?? null;
const side = async (token: string | null) => sideState(await view(token), { poster: OWNER, accepted: { pull_request: 7 }, solutions: [{ number: 7, state: 'merged', author: SOLVER }] }, 45, 'merged');
const completedIds = async () => (await send('GET', '/api/bounties?show=completed', null)).body.bounties.map((row: any) => row.id);

describe('a refunded bounty is owed again', () => {
  it('reads as owed to poster, solver and visitor, and says the earlier payment was refunded', async () => {
    await merged();
    const first = await byStripePage();
    await refund(first);
    expect(await rowOf()).toMatchObject({ state: 'refunded', payment_intent: null, account_id: null, payment_method: null });
    expect(await marker()).toBe(`refunded/${first}/${new Date(r.clock.at).toISOString()}`);
    const sentence = 'Solution #7 was accepted. The earlier payment was refunded.';
    for (const [token, label] of [[poster, `You owe ${SOLVER}`], [solver, "You're owed"], [null, `Owed to ${SOLVER}`]] as const) {
      const answer = await view(token);
      expect(answer.payment).toMatchObject({ state: 'owed', refunded: true, owed: { to: SOLVER, amount: 45 }, recorded_paid: null, solver_says: null });
      expect(await side(token)).toMatchObject({ label, sub: sentence });
      expect(chipFor((await side(token)).kind)).toEqual({ text: 'Payment due', tone: 'blue' });
    }
    expect(await view(poster)).toMatchObject({ can_pay: true, can_pay_paypal: true, needs: 'pay' });
    expect(await view(solver)).toMatchObject({ can_answer: true });
  });

  it('is due on Your page like any other, is Payment due in Completed, and no automatic payment is promised', async () => {
    await automaticOn();
    await merged();
    await settleCharges(env);
    await refund(newest());
    expect((await send('GET', '/api/me/due', poster)).body).toEqual({ due: 1 });
    const mine = (await send('GET', '/api/me', poster)).body;
    expect(mine.you_owe.map((row: any) => row.id)).toEqual([ID]);
    const own = mine.bounties.list.find((row: any) => row.id === ID);
    expect(own).toMatchObject({ stage: 'due', solver: SOLVER, need: 'pay' });
    expect(own.note).toBeNull();
    const theirs = (await send('GET', '/api/me', solver)).body;
    expect(theirs.owed_to_you.map((row: any) => row.id)).toEqual([ID]);
    expect(theirs.solutions.list[0]).toMatchObject({ stage: 'due' });
    expect(await completedIds()).toContain(ID);
    const detail = (await send('GET', `/bounties/${ID}.json`, null)).body.bounty;
    expect(detail).toMatchObject({ automatic_payment: false, automatic_payment_to: [] });
  });

  it('another solution accepted after the refund replaces the row: its solver is owed and a person pays; the website does not', async () => {
    const OTHER = 'example-wren';
    r.standin.accountIds.set(OTHER, 7002);
    await automaticOn();
    await merged({ ...issue(), pulls: [...issue().pulls!, { number: 9, author: OTHER, state: 'closed', merged_at: after, created_at: new Date(NOW).toISOString() }] });
    const other = await signIn(7002, OTHER);
    expect((await send('POST', '/api/me/stripe', other, { country: 'US' })).status).toBe(200);
    const theirs = (await env.DB.prepare('SELECT account_id FROM stripe_accounts WHERE github_id = 7002').first<{ account_id: string }>())!.account_id;
    s.accounts.get(theirs)!.charges_enabled = true;
    await send('POST', '/api/me/stripe/refresh', other);
    await env.DB.prepare('INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES (?, 7, ?, 1, ?)').bind(ID, 'a'.repeat(40), after).run();
    await refund(await byStripePage());
    await env.DB.prepare('UPDATE acceptances SET pull_number = 9, comment_id = 2, accepted_at = ?').bind(new Date(r.clock.at).toISOString()).run();
    expect((await view(other)).payment).toMatchObject({ state: 'owed', refunded: true, owed: { to: OTHER, amount: 45 } });
    for (let n = 0; n < 3; n += 1) { r.clock.at += 10 * MINUTE; await settleCharges(env); }
    expect(s.charged()).toHaveLength(1);
    const clicked = (await bySavedCard()).body;
    expect(clicked).toMatchObject({ state: 'paid' });
    expect(s.charged(theirs)).toHaveLength(1);
    expect(await rowOf()).toMatchObject({ state: 'paid', account_id: theirs });
  });

  it('is kept when its issue can no longer be read, as any owed bounty is', async () => {
    await merged();
    await refund(await byStripePage());
    expect(await isOwed(env.DB, ID)).toBe(true);
    await env.DB.prepare(`UPDATE charges SET state = 'disputed'`).run();
    expect(await isOwed(env.DB, ID)).toBe(true);
    // A dispute is on its way to one end or the other: the bounty is kept on that alone.
    await env.DB.prepare('DELETE FROM pull_requests').run();
    expect(await isOwed(env.DB, ID)).toBe(true);
    await env.DB.prepare(`UPDATE charges SET state = 'paid'`).run();
    expect(await isOwed(env.DB, ID)).toBe(false);
  });
});

describe('paying again after a refund makes exactly one new payment', () => {
  /** Paid once by Stripe's page, refunded. Every provider key used so far would answer with that payment. */
  async function refundedOnce(): Promise<string> {
    await automaticOn();
    await env.DB.prepare('UPDATE automatic_payment SET on_at = NULL').run();
    await merged();
    const first = await byStripePage();
    await refund(first);
    return first;
  }

  it('by the saved card', async () => {
    const first = await refundedOnce();
    expect((await bySavedCard()).body).toMatchObject({ state: 'paid' });
    expect(s.charged(account).map(one => one.id)).toEqual([first, newest()]);
    expect(newest()).not.toBe(first);
    expect(await rowOf()).toMatchObject({ state: 'paid', payment_intent: newest() });
  });

  it('by the saved card, the same card and solver again within a day', async () => {
    await automaticOn();
    await merged();
    await env.DB.prepare('UPDATE automatic_payment SET on_at = NULL').run();
    expect((await bySavedCard()).body).toMatchObject({ state: 'paid' });
    const first = newest();
    await refund(first);
    expect((await bySavedCard()).body).toMatchObject({ state: 'paid' });
    expect(s.charged(account).map(one => one.id)).toEqual([first, newest()]);
    expect(newest()).not.toBe(first);
  });

  it('by Stripe\'s page', async () => {
    const first = await refundedOnce();
    const second = await byStripePage();
    expect(s.sessions.size).toBe(2); // A new page, not the one the first payment was made on.
    expect(s.charged(account).map(one => one.id)).toEqual([first, second]);
    expect(await rowOf()).toMatchObject({ state: 'paid', payment_intent: second });
  });

  it('by PayPal\'s page', async () => {
    await refundedOnce();
    const capture = await byPayPalPage();
    expect(p.captures).toHaveLength(1);
    expect(await rowOf()).toMatchObject({ state: 'paid', provider: 'paypal', payment_intent: capture });
  });

  it('by hand: the solver\'s old confirmation is gone and a new one records it, with no charge', async () => {
    await automaticOn();
    await env.DB.prepare('UPDATE automatic_payment SET on_at = NULL').run();
    await merged();
    const first = await byStripePage();
    await env.DB.prepare(`INSERT INTO receipts (bounty_id, payee, says, record_at, at) VALUES (?, ?, 'received', ?, ?)`).bind(ID, SOLVER, after, after).run();
    await refund(first);
    expect(await env.DB.prepare('SELECT 1 AS yes FROM receipts').first()).toBeNull();
    expect((await received()).status).toBe(200);
    expect(await recorded()).toBe(true);
    expect((await view()).payment).toMatchObject({ state: 'confirmed', recorded_paid: { source: 'board' } });
    expect(s.charged(account)).toHaveLength(1);
  });

  it('refunded twice, paid a third time, by card and by each page', async () => {
    const first = await refundedOnce();
    expect((await bySavedCard()).body).toMatchObject({ state: 'paid' });
    const second = newest();
    await refund(second);
    expect(await marker()).toBe(`refunded/${second}/${new Date(r.clock.at).toISOString()}`);
    const third = await byStripePage();
    expect(s.charged(account).map(one => one.id)).toEqual([first, second, third]);
    await refund(third);
    expect((await bySavedCard()).body).toMatchObject({ state: 'paid' });
    expect(new Set(s.charged(account).map(one => one.id)).size).toBe(4);
  });

  it('a PayPal payment refunded, then paid again through PayPal: a new order and a new capture', async () => {
    await merged();
    const first = await byPayPalPage();
    p.captureStatus.set(first, 'REFUNDED');
    expect(await paypalSays({ event_type: 'PAYMENT.CAPTURE.REFUNDED', resource: { links: [{ rel: 'up', href: `https://api.paypal.test/v2/payments/captures/${first}` }] } })).toBe(200);
    expect(await rowOf()).toMatchObject({ state: 'refunded', payment_intent: null });
    expect(await marker()).toBe(`refunded/${first}/${new Date(r.clock.at).toISOString()}`);
    const second = await byPayPalPage();
    expect(second).not.toBe(first);
    expect(p.captures).toHaveLength(2);
    expect(await rowOf()).toMatchObject({ state: 'paid', payment_intent: second });
  });

  it('a charge that stops halfway after a refund is reconciled to the new payment, never the old one', async () => {
    const first = await refundedOnce();
    const card = (await env.DB.prepare('SELECT customer_id, payment_method FROM pay_settings').first<{ customer_id: string; payment_method: string }>())!;
    // The claim is taken and the charge made, and the answer never arrives.
    expect(await claimCharge(env, ID, 45, { number: 7, author: SOLVER, author_id: SOLVER_ID, accepted_at: after }, account, card.payment_method, (await rowOf())!.at, r.clock.at, 'owner')).toBe(true);
    await env.DB.prepare('UPDATE charges SET unsent = NULL WHERE bounty_id = ?').bind(ID).run(); // As written right before the payment is asked for.
    s.intents.push({ id: 'pi_new', account, amount: 4500, status: 'succeeded', metadata: { bounty: ID }, application: 'ca_platform', created: Math.floor(Date.now() / 1000) });
    r.clock.at += 10 * MINUTE;
    await settleCharges(env);
    expect(await rowOf()).toMatchObject({ state: 'paid', payment_intent: 'pi_new' });
    expect(s.charged(account).map(one => one.id)).toEqual([first, 'pi_new']);
  });
});

describe('a payment whose answer was lost, and which was returned before anyone looked', () => {
  const JUST_CHANGED = 'This payment just changed. Nothing was charged. Next: reload the page.';
  /** Refunded once, then paid by the saved card with no answer, and that second payment returned in full too. */
  async function lost(): Promise<string[]> {
    await automaticOn();
    await env.DB.prepare('UPDATE automatic_payment SET on_at = NULL').run();
    await merged();
    const first = await byStripePage();
    await refund(first);
    s.loseAnswer = true;
    expect((await bySavedCard()).body).toMatchObject({ state: 'coming' });
    const second = newest();
    s.refund(second);
    r.clock.at += 20 * MINUTE;
    return [first, second];
  }
  const ids = () => s.charged(account).map(one => one.id);

  it('the next click never says paid; the one after it makes exactly one new payment', async () => {
    const [first, second] = await lost();
    expect(await bySavedCard()).toMatchObject({ status: 409, body: { state: 'refused', detail: JUST_CHANGED } });
    expect(await rowOf()).toMatchObject({ state: 'refunded', payment_intent: null });
    expect(await marker()).toBe(`refunded/${second}/${new Date(r.clock.at).toISOString()}`);
    expect(ids()).toEqual([first, second]);
    expect((await bySavedCard()).body).toMatchObject({ state: 'paid' });
    expect(ids()).toEqual([first, second, newest()]);
    expect(await rowOf()).toMatchObject({ state: 'paid', payment_intent: newest() });
  });

  it('after the minute run has given the claim back, the next click still never says paid', async () => {
    const [first, second] = await lost();
    await settleCharges(env);
    expect(await rowOf()).toMatchObject({ state: 'looked' });
    expect(ids()).toEqual([first, second]);
    r.clock.at += 10 * MINUTE;
    expect(await bySavedCard()).toMatchObject({ status: 409, body: { detail: JUST_CHANGED } });
    expect((await bySavedCard()).body).toMatchObject({ state: 'paid' });
    expect(ids()).toEqual([first, second, newest()]);
  });
});

describe('after a refund the website never charges by itself', () => {
  async function runs(): Promise<void> {
    for (let n = 0; n < 5; n += 1) { r.clock.at += 10 * MINUTE; await settleCharges(env); await freePages(env); }
  }

  it('with automatic payment on, over many runs', async () => {
    await automaticOn();
    await merged();
    await settleCharges(env);
    await refund(newest());
    await runs();
    expect(s.charged(account)).toHaveLength(1);
    // Saving the maximum and turning it on again leave the bounty as it is.
    await send('POST', '/api/me/payment-settings', poster, { automatic: false });
    await send('POST', '/api/me/payment-settings', poster, { automatic: true, maximum: 500 });
    await runs();
    expect(s.charged(account)).toHaveLength(1);
  });

  it('also after a page was opened, left and freed', async () => {
    await automaticOn();
    await merged();
    await settleCharges(env);
    await refund(newest());
    await openStripe();
    r.clock.at += HOUR;
    await runs();
    expect(await stateNow()).toBe('looked');
    expect((await view()).payment).toMatchObject({ state: 'owed', refunded: true });
    expect(s.charged(account)).toHaveLength(1);
  });

  it('also when the refund is first seen by the search, on a claim nobody finished', async () => {
    await automaticOn();
    await merged();
    s.card = 'busy';
    await settleCharges(env);
    expect(await stateNow()).toBe('charging');
    s.card = 'ok';
    s.intents.push({ id: 'pi_gone', account, amount: 4500, status: 'succeeded', metadata: { bounty: ID }, application: 'ca_platform', created: Math.floor(Date.now() / 1000), refunded: 4500 });
    for (let n = 0; n < 4; n += 1) { r.clock.at += 20 * MINUTE; await settleCharges(env); }
    expect(s.charged().map(one => one.id)).toEqual(['pi_gone']);
    expect(await marker()).toMatch(/^refunded\/pi_gone\/\d{4}-\d\d-\d\dT[\d:.]+Z$/);
  });
});

describe('what a payment is worth is read from Stripe', () => {
  async function paid(): Promise<string> {
    await merged();
    return byStripePage();
  }

  it('a refunded payment stays succeeded at Stripe, and the search passes it over', async () => {
    await merged();
    s.intents.push({ id: 'pi_gone', account, amount: 4500, status: 'succeeded', metadata: { bounty: ID }, application: 'ca_platform', refunded: 4500 });
    const second = await byStripePage();
    expect(await rowOf()).toMatchObject({ state: 'paid', payment_intent: second });
  });

  it('a disputed payment the search finds stops the attempt', async () => {
    await merged();
    s.intents.push({ id: 'pi_found', account, amount: 4500, status: 'succeeded', metadata: { bounty: ID }, application: 'ca_platform' });
    s.dispute('pi_found');
    expect(await send('POST', `/api/bounties/${ID}/payment`, poster, { method: 'stripe' })).toMatchObject({ status: 409, body: { detail: `${IN_DISPUTE} Nothing was charged.` } });
    expect(await rowOf()).toMatchObject({ state: 'disputed', payment_intent: 'pi_found' });
    expect(s.sessions.size).toBe(0);
  });

  it('a partial refund stays paid; two that make the whole amount do not', async () => {
    const intent = await paid();
    s.refund(intent, 2000);
    expect(await refundSays(intent)).toBe(200);
    expect(await stateNow()).toBe('paid');
    s.refund(intent, 2500);
    expect(await refundSays(intent)).toBe(200);
    expect(await stateNow()).toBe('refunded');
  });

  it.each([['won', 'paid'], ['warning_closed', 'paid'], ['lost', 'refunded']] as const)('a dispute opened, then closed as %s: %s', async (status, state) => {
    const intent = await paid();
    const dispute = s.dispute(intent);
    expect(await disputeSays('created', intent)).toBe(200);
    expect(await stateNow()).toBe('disputed');
    dispute.status = status;
    expect(await disputeSays('closed', intent)).toBe(200);
    expect(await stateNow()).toBe(state);
  });

  it('a dispute lost for part of the amount stays paid; with a refund of the rest it does not', async () => {
    const intent = await paid();
    s.dispute(intent, 1000).status = 'lost';
    expect(await disputeSays('closed', intent)).toBe(200);
    expect(await stateNow()).toBe('paid');
    s.refund(intent, 3500);
    expect(await refundSays(intent)).toBe(200);
    expect(await stateNow()).toBe('refunded');
  });

  it('the closed message before the created one: the state is what Stripe says now', async () => {
    const intent = await paid();
    s.dispute(intent).status = 'won';
    expect(await disputeSays('closed', intent)).toBe(200);
    expect(await disputeSays('created', intent)).toBe(200);
    expect(await stateNow()).toBe('paid');
  });

  it('a refund told before the page\'s own message: the row is refunded once it knows the payment', async () => {
    await merged();
    const session = await openStripe();
    const intent = s.payPage(session).id;
    s.refund(intent);
    expect(await refundSays(intent)).toBe(200);
    expect(await stripeSays('checkout.session.completed', { id: session, payment_status: 'paid', payment_intent: intent })).toBe(200);
    expect(await stateNow()).toBe('refunded');
  });

  it('old messages repeated after the new payment move nothing', async () => {
    const first = await paid();
    await refund(first);
    const refundedAt = new Date(r.clock.at).toISOString();
    const second = await byStripePage();
    const at = (await rowOf())!.at;
    r.clock.at += HOUR;
    await refundSays(first);
    await disputeSays('created', first);
    await disputeSays('closed', first);
    await stripeSays('payment_intent.succeeded', { id: first });
    expect(await rowOf()).toMatchObject({ state: 'paid', payment_intent: second, at });
    expect(await marker()).toBe(`refunded/${first}/${refundedAt}`);
  });

  it.each(['charge.refunded', 'checkout.session.completed'] as const)('Stripe not answering during %s: an error, and the message sent again settles it', async type => {
    await merged();
    const session = await openStripe();
    const intent = s.payPage(session).id;
    const completed = { id: session, payment_status: 'paid', payment_intent: intent };
    if (type === 'charge.refunded') await stripeSays('checkout.session.completed', completed);
    s.refund(intent);
    const object = type === 'charge.refunded' ? { payment_intent: intent } : completed;
    s.intentReadStatus = 500;
    expect(await stripeSays(type, object)).toBe(503);
    expect(await stateNow()).toBe('paid');
    s.intentReadStatus = null;
    expect(await stripeSays(type, object)).toBe(200);
    expect(await stateNow()).toBe('refunded');
  });
});

describe('a PayPal dispute', () => {
  async function disputed(): Promise<{ capture: string; resolved: (outcome: string) => Promise<number> }> {
    await merged();
    const capture = await byPayPalPage();
    const transactions = [{ seller_transaction_id: capture }];
    expect(await paypalSays({ event_type: 'CUSTOMER.DISPUTE.CREATED', resource: { disputed_transactions: transactions } })).toBe(200);
    expect(await stateNow()).toBe('disputed');
    return { capture, resolved: outcome => paypalSays({ event_type: 'CUSTOMER.DISPUTE.RESOLVED', resource: { disputed_transactions: transactions, dispute_outcome: { outcome_code: outcome } } }) };
  }

  it('resolved for the seller: paid', async () => {
    const { capture, resolved } = await disputed();
    expect(await resolved('RESOLVED_SELLER_FAVOUR')).toBe(200);
    expect(await rowOf()).toMatchObject({ state: 'paid', payment_intent: capture });
  });

  it('resolved for the buyer: the same as a refund', async () => {
    const { capture, resolved } = await disputed();
    expect(await resolved('RESOLVED_BUYER_FAVOUR')).toBe(200);
    expect(await rowOf()).toMatchObject({ state: 'refunded', payment_intent: null });
    expect(await marker()).toBe(`refunded/${capture}/${new Date(r.clock.at).toISOString()}`);
  });

  it('resolved as NONE, when PayPal has opened a newer dispute on the payment: it stays disputed', async () => {
    const { capture, resolved } = await disputed();
    expect(await resolved('NONE')).toBe(200);
    expect(await rowOf()).toMatchObject({ state: 'disputed', payment_intent: capture });
    p.captureStatus.set(capture, 'REVERSED');
    expect(await resolved('NONE')).toBe(200);
    expect(await stateNow()).toBe('refunded');
  });

  it('resolved for the buyer for part of the amount: paid', async () => {
    const { capture, resolved } = await disputed();
    p.captureStatus.set(capture, 'PARTIALLY_REFUNDED');
    expect(await resolved('RESOLVED_BUYER_FAVOUR')).toBe(200);
    expect(await rowOf()).toMatchObject({ state: 'paid', payment_intent: capture });
  });

  it('resolved while the capture reads refunded: a refund, whatever the outcome says', async () => {
    const { capture, resolved } = await disputed();
    p.captureStatus.set(capture, 'REFUNDED');
    expect(await resolved('RESOLVED_SELLER_FAVOUR')).toBe(200);
    expect(await stateNow()).toBe('refunded');
  });

  it('a resolved message about a payment that is not disputed moves nothing', async () => {
    await merged();
    const capture = await byPayPalPage();
    expect(await paypalSays({ event_type: 'CUSTOMER.DISPUTE.RESOLVED', resource: { disputed_transactions: [{ seller_transaction_id: capture }], dispute_outcome: { outcome_code: 'RESOLVED_BUYER_FAVOUR' } } })).toBe(200);
    expect(await stateNow()).toBe('paid');
  });

  it('a disputed capture that reads refunded on the day\'s look is a refund', async () => {
    const { capture } = await disputed();
    p.captureStatus.set(capture, 'REFUNDED');
    r.clock.at += 24 * 60 * MINUTE; // The day's look at a paid capture.
    await settlePayPal(env);
    expect(await stateNow()).toBe('refunded');
  });
});

describe('a disputed bounty', () => {
  async function inDispute(): Promise<number> {
    await merged();
    const intent = await byStripePage();
    r.clock.at += MINUTE;
    s.dispute(intent);
    await disputeSays('created', intent);
    return r.clock.at;
  }

  it('reads Disputed with the row\'s day and provider to poster, solver and visitor, with no way to act', async () => {
    const at = await inDispute();
    for (const token of [poster, solver, null]) {
      expect(await view(token)).toMatchObject({ can_pay: false, can_pay_paypal: false, needs: null, can_answer: false, can_authenticate: false,
        payment: { state: 'disputed', recorded_paid: null, solver_says: null } });
      const shown = await side(token);
      expect(shown).toEqual({ kind: 'disputed', label: 'Disputed', sub: `${DAY_MONTH(at)}, through Stripe.` });
      expect(chipFor(shown.kind)).toEqual({ text: 'Disputed', tone: '' });
    }
  });

  it('is owed nowhere, sits in the Paid group of both lists, and is in the Completed list and never open', async () => {
    await inDispute();
    expect((await send('GET', '/api/me/due', poster)).body).toEqual({ due: 0 });
    const mine = (await send('GET', '/api/me', poster)).body;
    expect(mine.you_owe).toEqual([]);
    expect(mine.bounties.list[0]).toMatchObject({ stage: 'paid', settled: 'disputed', solver: SOLVER });
    const theirs = (await send('GET', '/api/me', solver)).body;
    expect(theirs.owed_to_you).toEqual([]);
    expect(theirs.solutions.list[0]).toMatchObject({ stage: 'paid', settled: 'disputed' });
    expect(await completedIds()).toContain(ID);
    await env.DB.prepare(`UPDATE pull_requests SET state = 'open'`).run();
    await env.DB.prepare(`UPDATE bounties SET issue_state = 'open'`).run();
    expect(await completedIds()).toContain(ID);
    expect((await send('GET', '/bounties.json', null)).body.bounties.map((row: any) => row.id)).not.toContain(ID);
  });

  it('every way to pay says so and charges nothing, and "I got paid" changes nothing', async () => {
    await automaticOn();
    await env.DB.prepare('UPDATE automatic_payment SET on_at = NULL').run();
    await inDispute();
    const sessions = s.sessions.size;
    for (const path of ['pay', 'pay-paypal', 'authenticate']) {
      expect(await send('POST', stepOf(ID, path)[0], poster, stepOf(ID, path)[1])).toMatchObject({ status: 409, body: { detail: `${IN_DISPUTE} Nothing was charged.` } });
    }
    expect(await bySavedCard()).toMatchObject({ status: 409, body: { state: 'refused', detail: `${IN_DISPUTE} Nothing was charged.` } });
    expect(await received()).toMatchObject({ status: 409, body: { detail: `${IN_DISPUTE} Nothing changed.` } });
    await env.DB.prepare('UPDATE automatic_payment SET on_at = ?').bind(new Date(NOW).toISOString()).run();
    r.clock.at += 10 * MINUTE;
    await settleCharges(env);
    expect(s.charged()).toHaveLength(1);
    expect(s.sessions.size).toBe(sessions);
    expect(p.orders).toEqual([]);
  });
});
