import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { refresh } from '../../packages/box-platform/src/refresh.js';
import worker from '../../packages/box-platform/src/worker.js';
import { applyEvent, automaticTo, decidePay, payeeFacts, settleCharges, setStripeReady } from '../../packages/box-platform/src/charge.js';
import { applyPayPalEvent, settlePayPal } from '../../packages/box-platform/src/paypal-pay.js';
import { payFromSavedCard } from '../../packages/box-platform/src/saved-card.js';
import { tellAccepts, accepting, refreshUntilDone, rig, MINUTE, NOW, type Rig, recordByHand, tellPosted } from './support.js';
import { StripeStandin } from './stripe-standin.js';
import { PayPalStandin } from './paypal-standin.js';
import type { StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { removeBounty } from '../../packages/box-platform/src/store.js';
import { CHARGE_WORDS, chargeWords } from '../../packages/box-platform/src/charge-words.js';
import { fillToDo } from '../../packages/box-platform/src/to-do.js';
import { checkedPaying } from '../../packages/box-bounty/pay.js';

const ORIGIN = 'https://board.test';
const REPO = 'owner/project';
const OWNER = { github_id: 8001, login: 'owner' };
const SOLVER = 'solver';
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();
let r: Rig;
let stripe: StripeStandin;
let paypal: PayPalStandin;
const id = 'bt-00000000000c';
let issue: StandinIssue;
const get = async (path: string, token?: string) => handle(new Request(`${ORIGIN}${path}`, { headers: token ? { cookie: `__Host-board_session=${token}` } : {} }), r.env);
const post = async (path: string, body: unknown, token?: string) => handle(new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', ...(token ? { cookie: `__Host-board_session=${token}` } : {}) }, body: JSON.stringify(body) }), r.env);
async function session(githubId = OWNER.github_id, login = OWNER.login) {
  const token = `session-${githubId}`;
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))].map(b => b.toString(16).padStart(2, '0')).join('');
  await r.env.DB.prepare('INSERT OR REPLACE INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)').bind(digest, githubId, login, NOW + 86400000).run();
  return token;
}
/** The owner's one maximum, set long before anything here is approved or merged. */
async function lower(limit: number) { await r.env.DB.prepare('UPDATE automatic_payment SET maximum = ?').bind(limit).run(); }
async function maximum(limit: number) {
  await r.env.DB.prepare('INSERT OR IGNORE INTO automatic_payment (github_id, maximum, on_at) VALUES (?, ?, ?)').bind(OWNER.github_id, limit, at(-1000)).run();
}
async function card(limit = 50) {
  await r.env.DB.prepare(`INSERT INTO pay_settings (github_id, customer_id, payment_method) VALUES (?, 'cus_owner', 'pm_owner')`).bind(OWNER.github_id).run();
  await maximum(limit);
}
async function connectedStripe(ready = true) {
  stripe.accounts.set('acct_solver', { charges_enabled: ready });
  await r.env.DB.prepare(`INSERT INTO stripe_accounts (github_id, account_id, ready, ready_at) VALUES (7001, 'acct_solver', ?, ?)`).bind(ready ? 1 : 0, ready ? at(0) : null).run();
}
async function vault(limit = 50) {
  await r.env.DB.prepare(`INSERT INTO paypal_accounts (github_id, payer_id, at) VALUES (7001, 'SOLVERPAYPAL1', ?)`).bind(NOW).run();
  await maximum(limit);
}
async function preference(rail: 'stripe' | 'paypal', fallback = false) {
  expect((await post('/api/me/payment-rail', { rail, fallback }, await session())).status).toBe(200);
}
/** A repository switch left from before PF59. Nothing reads it. */
/** The board reads the merged solution. */
async function seen() {
  r.clock.at = NOW + 20 * MINUTE;
  await refreshUntilDone(r);
}
async function state() { return (await r.env.DB.prepare('SELECT state, provider FROM charges WHERE bounty_id = ?').bind(id).first<{ state: string; provider: string | null }>()) ?? null; }
async function fact() { return (await (await get(`/bounties/${id}.json`)).json() as any).bounty; }
async function settleTwice() { await settleCharges(r.env); r.clock.at += 10 * MINUTE; await settleCharges(r.env); }

beforeEach(async () => {
  r = await rig('standin-read'); stripe = new StripeStandin(); paypal = new PayPalStandin();
  Object.assign(r.env, { STRIPE_SECRET_KEY: 'standin', STRIPE_API: await stripe.start(), PAYPAL_CLIENT_ID: 'standin', PAYPAL_SECRET: 'standin', PAYPAL_API: await paypal.start(), GITHUB_WEB: r.env.GITHUB_API, GITHUB_OAUTH_CLIENT_ID: r.standin.oauthClientId, GITHUB_OAUTH_CLIENT_SECRET: r.standin.oauthClientSecret });
  r.standin.repositories.set(REPO, { visibility: 'public', language: 'TypeScript' });
  r.standin.accountIds.set(OWNER.login, OWNER.github_id); r.standin.accountIds.set(SOLVER, 7001);
  issue = { id, repository: REPO, number: 12, title: 'Fix it', task: 'Fix it', poster: OWNER.login, amount: 45, createdAt: at(-10), state: 'open',
    pulls: [{ number: 41, author: SOLVER, state: 'closed', merged_at: at(5), created_at: at(2) }] };
  r.standin.issues.push(accepting(issue));
});
afterEach(async () => { vi.restoreAllMocks(); await stripe.stop(); await paypal.stop(); await r.close(); });

describe('PF52: deployment cutoff and literal merge-time readiness', () => {
  it('starts a new ready interval from Stripe transition evidence even when its disabled event arrives later', async () => {
    await card(); await connectedStripe(false); stripe.accounts.set('acct_solver', { charges_enabled: true });
    const event = (ready: boolean, minute: number) => ({ type: 'account.updated', account: 'acct_solver', created: (NOW + minute * MINUTE) / 1000, data: { object: { charges_enabled: ready }, previous_attributes: { charges_enabled: !ready } } });
    await applyEvent(r.env, event(true, 1), NOW + MINUTE);
    await applyEvent(r.env, event(true, 6), NOW + 6 * MINUTE);
    await applyEvent(r.env, event(false, 3), NOW + 7 * MINUTE);
    await applyEvent(r.env, event(true, 1), NOW + 8 * MINUTE);
    await seen(); await settleTwice(); expect(await state()).toMatchObject({ state: 'solver-not-ready' });
    expect(stripe.charged()).toHaveLength(0);
    expect(await r.env.DB.prepare('SELECT ready, ready_at FROM stripe_accounts').first()).toEqual({ ready: 1, ready_at: new Date(NOW + 6 * MINUTE + 1000).toISOString() });
  });
  it.each(['disabled', 'reenabled'] as const)('retains historical %s interval evidence even when a newer account read already says ready', async evidence => {
    await card(); await connectedStripe();
    await setStripeReady(r.env, 'acct_solver', true, NOW + 10 * MINUTE);
    const ready = evidence === 'reenabled'; const minute = ready ? 6 : 3;
    const event = { type: 'account.updated', account: 'acct_solver', created: (NOW + minute * MINUTE) / 1000,
      data: { object: { charges_enabled: ready }, previous_attributes: { charges_enabled: !ready } } };
    await applyEvent(r.env, event, NOW + 11 * MINUTE);
    await applyEvent(r.env, event, NOW + 12 * MINUTE);
    expect(await r.env.DB.prepare('SELECT ready, ready_at, ready_version FROM stripe_accounts').first()).toEqual({ ready: 1, ready_at: at(11), ready_version: (NOW + 10 * MINUTE) / 1000 * 2 });
    await seen(); await settleTwice(); expect(await state()).toMatchObject({ state: 'solver-not-ready' });
    expect(stripe.charged()).toHaveLength(0);
  });
  it.each(['webhook', 'read'] as const)('ignores a stale ready event after newer disabled evidence from %s', async source => {
    await card(); await connectedStripe(false);
    const event = (ready: boolean, minute: number) => ({ type: 'account.updated', account: 'acct_solver', created: (NOW + minute * MINUTE) / 1000, data: { object: { charges_enabled: ready } } });
    await applyEvent(r.env, event(true, 1), NOW + MINUTE);
    if (source === 'webhook') await applyEvent(r.env, event(false, 3), NOW + 3 * MINUTE);
    else {
      r.clock.at = NOW + 3 * MINUTE; stripe.accounts.set('acct_solver', { charges_enabled: false });
      expect((await post('/api/me/stripe/read', {}, await session(7001, SOLVER))).status).toBe(200);
    }
    await applyEvent(r.env, event(true, 2), NOW + 4 * MINUTE);
    expect(await r.env.DB.prepare('SELECT ready, ready_at FROM stripe_accounts').first()).toEqual({ ready: 0, ready_at: null });
    stripe.accounts.set('acct_solver', { charges_enabled: true });
    await applyEvent(r.env, event(true, 6), NOW + 6 * MINUTE);
    expect(await r.env.DB.prepare('SELECT ready, ready_at FROM stripe_accounts').first()).toEqual({ ready: 1, ready_at: at(6) });
    await seen(); await settleTwice(); expect(await state()).toMatchObject({ state: 'solver-not-ready' });
    expect(stripe.charged()).toHaveLength(0);
  });
  it.each([['stripe', 'late-ready']] as const)('only reads an unsafe %s automatic claim with %s evidence and does not starve new eligible merges', async (rail, reason) => {
    if (rail === 'stripe') { await card(); await connectedStripe(); } else await vault();
    await seen();
    if (rail === 'stripe') await r.env.DB.prepare('UPDATE stripe_accounts SET ready_at = ?').bind(at(6)).run();
    else await r.env.DB.prepare('UPDATE paypal_accounts SET at = ?').bind(NOW + 6 * MINUTE).run();
    await r.env.DB.prepare("INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, provider, origin, at) VALUES (?, 'charging', 41, 'solver', ?, 45, ?, ?, 'merge', ?)")
      .bind(id, rail === 'stripe' ? 'acct_solver' : 'SOLVERPAYPAL1', rail === 'stripe' ? 'pm_owner' : 'VAULT1', rail === 'stripe' ? null : 'paypal', NOW).run();
    await r.env.DB.prepare('UPDATE charges SET payment_intent = ? WHERE bounty_id = ?').bind('known-pending-payment', id).run();
    await settleTwice(); expect(await state()).toMatchObject({ state: 'charging' });
    expect(await r.env.DB.prepare('SELECT payment_intent FROM charges WHERE bounty_id = ?').bind(id).first()).toEqual({ payment_intent: 'known-pending-payment' });
    expect(stripe.charged()).toHaveLength(0); expect(paypal.orders).toHaveLength(0);
    const second = 'bt-00000000000b';
    r.standin.issues.push({ ...issue, id: second, number: 13, pulls: [] }); // Its comments are read before it is charged (PF66).
    await r.env.DB.prepare("INSERT INTO bounties (id, repository, issue_number, title, task, poster, poster_id, issue_state, amount, created_at, work_commit) VALUES (?, ?, 13, 'Next merge', 'Next task', 'owner', 8001, 'closed', 45, ?, ?)").bind(second, REPO, at(0), 'e'.repeat(40)).run();
    await r.env.DB.prepare("INSERT INTO pull_requests (bounty_id, number, author, author_id, state, opened_at, merged_at) VALUES (?, 42, 'solver', 7001, 'merged', ?, ?)").bind(second, at(0), at(15)).run();
    await r.env.DB.prepare('INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES (?, 42, ?, 1, ?)').bind(second, 'a'.repeat(40), at(15)).run();
    await fillToDo(r.env.DB, r.clock.at); // Rows written by hand have no line until the daily pass.
    r.clock.at += 3 * MINUTE; await settleCharges(r.env);
    expect(await state()).toMatchObject({ state: 'charging' });
    expect(await r.env.DB.prepare('SELECT state FROM charges WHERE bounty_id = ?').bind(second).first()).toEqual({ state: 'paid' });
  });
  it.each(['stripe'] as const)('records an existing completed %s payment without spending when automatic retry is unsafe', async rail => {
    if (rail === 'stripe') { await card(); await connectedStripe(); } else await vault();
    await seen(); await settleCharges(r.env); expect(await state()).toMatchObject({ state: 'paid' });
    if (rail === 'stripe') await r.env.DB.prepare('UPDATE stripe_accounts SET ready_at = ?').bind(at(6)).run();
    else {
      await r.env.DB.prepare('UPDATE paypal_accounts SET at = ?').bind(NOW + 6 * MINUTE).run();
      await r.env.DB.prepare('UPDATE charges SET payment_intent = ? WHERE bounty_id = ?').bind(paypal.orders[0]!.id, id).run();
    }
    await r.env.DB.prepare("UPDATE charges SET state = 'charging', at = ? WHERE bounty_id = ?").bind(NOW, id).run();
    const paymentPosts = () => rail === 'stripe' ? stripe.calls.filter(call => call.startsWith('POST')).length : paypal.calls.filter(call => call.startsWith('POST /v2/checkout/orders')).length;
    const calls = paymentPosts();
    await settleCharges(r.env); expect(await state()).toMatchObject({ state: 'paid' });
    expect(paymentPosts()).toBe(calls);
    expect(stripe.charged()).toHaveLength(1); });
  it.each(['stripe'] as const)('requires %s readiness no later than the actual merge', async rail => {
    if (rail === 'stripe') { await card(); await connectedStripe(false); stripe.accounts.set('acct_solver', { charges_enabled: true }); await setStripeReady(r.env, 'acct_solver', true, NOW + 6 * MINUTE); }
    else { await vault(); await r.env.DB.prepare('UPDATE paypal_accounts SET at = ?').bind(NOW + 6 * MINUTE).run(); }
    await seen(); await settleTwice();
    expect(await state()).toMatchObject({ state: 'solver-not-ready' });
    expect(stripe.charged()).toHaveLength(0); expect(paypal.orders).toHaveLength(0);
    r.clock.at += 60 * MINUTE; await settleTwice();
    expect(stripe.charged()).toHaveLength(0); expect(paypal.orders).toHaveLength(0);
    await payFromSavedCard(r.env, id, OWNER.github_id, 45, r.clock.at);
    expect(await state()).toMatchObject({ state: 'paid' });
    expect(stripe.charged()).toHaveLength(1); });
  it.each(['stripe'] as const)('accepts %s readiness exactly at merge time', async rail => {
    if (rail === 'stripe') { await card(); await connectedStripe(false); stripe.accounts.set('acct_solver', { charges_enabled: true }); await setStripeReady(r.env, 'acct_solver', true, NOW + 5 * MINUTE); }
    else { await vault(); await r.env.DB.prepare('UPDATE paypal_accounts SET at = ?').bind(NOW + 5 * MINUTE).run(); }
    await seen(); await settleTwice(); expect(await state()).toMatchObject({ state: 'paid' });
  });
  it('treats an unknown Stripe ready time as not ready at merge', async () => {
    await card(); await connectedStripe(); await r.env.DB.prepare('UPDATE stripe_accounts SET ready_at = NULL').run();
    await seen(); await settleTwice(); expect(await state()).toMatchObject({ state: 'solver-not-ready' });
    expect(stripe.charged()).toHaveLength(0);
  });
  it('fails closed for missing cutoff evidence without blocking explicit pay', async () => {
    await card(); await connectedStripe(); await seen();
    await r.env.DB.prepare("DELETE FROM meta WHERE key = 'pf52_deployed_at'").run();
    await settleTwice(); expect(stripe.charged()).toHaveLength(0);
    await payFromSavedCard(r.env, id, OWNER.github_id, 45, r.clock.at); expect(stripe.charged()).toHaveLength(1);
  });
  it.each(['webhook', 'read'] as const)('tracks Stripe ready transitions without advancing a continuing ready time: %s', async mode => {
    await connectedStripe(false);
    const token = await session(7001, SOLVER);
    const update = async (ready: boolean, minute: number) => {
      r.clock.at = NOW + minute * MINUTE;
      if (mode === 'webhook') await applyEvent(r.env, { type: 'account.updated', account: 'acct_solver', created: r.clock.at / 1000, data: { object: { charges_enabled: ready } } }, r.clock.at);
      else { stripe.accounts.set('acct_solver', { charges_enabled: ready }); expect((await post('/api/me/stripe/read', {}, token)).status).toBe(200); }
      return r.env.DB.prepare('SELECT ready, ready_at FROM stripe_accounts WHERE github_id = 7001').first();
    };
    expect(await update(true, 1)).toEqual({ ready: 1, ready_at: at(1) });
    expect(await update(true, 3)).toEqual({ ready: 1, ready_at: at(1) });
    expect(await update(false, 4)).toEqual({ ready: 0, ready_at: null });
    expect(await update(true, 6)).toEqual({ ready: 1, ready_at: at(6) });
  });
  it('fails closed for tied, duplicated and missing Stripe event ordering evidence', async () => {
    await connectedStripe(false);
    const event = (ready: boolean, minute: number) => ({ type: 'account.updated', account: 'acct_solver', created: (NOW + minute * MINUTE) / 1000, data: { object: { charges_enabled: ready } } });
    await setStripeReady(r.env, 'acct_solver', true, NOW + MINUTE + 500);
    await applyEvent(r.env, event(false, 1), NOW + 2 * MINUTE);
    await applyEvent(r.env, event(true, 1), NOW + 3 * MINUTE);
    await applyEvent(r.env, { type: 'account.updated', account: 'acct_solver', data: { object: { charges_enabled: true } } }, NOW + 4 * MINUTE);
    expect(await r.env.DB.prepare('SELECT ready, ready_at FROM stripe_accounts').first()).toEqual({ ready: 0, ready_at: null });
    await applyEvent(r.env, event(true, 6), NOW + 6 * MINUTE);
    await applyEvent(r.env, event(false, 4), NOW + 7 * MINUTE);
    await applyEvent(r.env, event(true, 6), NOW + 8 * MINUTE);
    expect(await r.env.DB.prepare('SELECT ready, ready_at FROM stripe_accounts').first()).toEqual({ ready: 1, ready_at: at(6) });
  });
  it('does not let an account snapshot started before a disabled event overwrite that event', async () => {
    await connectedStripe(); const token = await session(7001, SOLVER);
    r.clock.at = NOW + MINUTE;
    const nativeFetch = globalThis.fetch;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const answer = await nativeFetch(input, init);
      if (new URL(String(input)).pathname === '/v1/accounts/acct_solver') {
        r.clock.at = NOW + 3 * MINUTE;
        await applyEvent(r.env, { type: 'account.updated', account: 'acct_solver', created: (NOW + 2 * MINUTE) / 1000, data: { object: { charges_enabled: false } } }, r.clock.at);
      }
      return answer;
    });
    try { expect((await post('/api/me/stripe/read', {}, token)).status).toBe(200); } finally { fetch.mockRestore(); }
    expect(await r.env.DB.prepare('SELECT ready, ready_at FROM stripe_accounts').first()).toEqual({ ready: 0, ready_at: null });
  });
});

describe('PF52: renamed poster payment actions', () => {
  it.each(['pay', 'pay-paypal', 'authenticate'])('allows only the numeric poster to use %s after a rename', async action => {
    await card(); await connectedStripe(); await vault(); await seen();
    const renamed = await session(OWNER.github_id, 'owner-renamed');
    const successor = await session(8999, OWNER.login);
    if (action === 'authenticate') await r.env.DB.prepare(`INSERT INTO charges (bounty_id, state, account_id, amount, pull_number, solver, at) VALUES (?, 'owner-must-authenticate', 'acct_solver', 45, 41, 'solver', ?)`).bind(id, r.clock.at).run();
    const path = `/api/b/${id}/${action}`;
    const body = { to: SOLVER };
    const calls = stripe.calls.length + paypal.calls.length;
    expect((await post(path, body, successor)).status).toBe(403);
    expect(stripe.calls.length + paypal.calls.length).toBe(calls);
    const response = await post(path, body, renamed);
    expect(response.status, JSON.stringify(await response.clone().json())).toBe(200);
    expect(await response.json()).toHaveProperty('url');
  });
});

describe('PF52: payout connection after a refused payment', () => {
  async function unconnected(rail: 'stripe' | 'paypal') {
    if (rail === 'stripe') { await card(); await connectedStripe(false); }
    else { await vault(); await r.env.DB.prepare('DELETE FROM paypal_accounts').run(); }
    await seen();
    await settleCharges(r.env); expect(await state()).toMatchObject({ state: 'solver-not-ready' });
  }
  async function connect(rail: 'stripe' | 'paypal') {
    if (rail === 'stripe') { await r.env.DB.prepare('UPDATE stripe_accounts SET ready = 1').run(); stripe.accounts.set('acct_solver', { charges_enabled: true }); }
    else await r.env.DB.prepare(`INSERT INTO paypal_accounts (github_id, payer_id, at) VALUES (7001, 'SOLVERPAYPAL1', ?)`).bind(r.clock.at).run();
  }
  it.each(['stripe'] as const)('never auto-retries a %s-unready merge after connection, retains explicit fallback facts, and accepts an outside record', async rail => {
    await unconnected(rail);
    const before = await fact();
    expect(before).toMatchObject({ automatic_payment: false, automatic_payment_to: [], payment: { owed: { to: SOLVER, amount: 45 }, charge: { state: 'solver-not-ready' } } });
    expect(before.payment.charge.words).toContain('Automatic payment is off for this bounty');
    expect(before.payment.charge.words).toContain('pay with one click or by hand');
    await connect(rail); r.clock.at += 10 * MINUTE; await settleTwice();
    expect(stripe.charged()).toHaveLength(0); expect(paypal.captures).toHaveLength(0);
    const after = await fact();
    expect(after).toMatchObject({ automatic_payment: false, automatic_payment_to: [], payment: { state: 'owed', charge: null } });
    await recordByHand(r.env.DB, id, SOLVER, at(3));
    expect((await (await get(`/bounties/${id}.json`)).json() as any).bounty.payment.recorded_paid.source).toBe('board');
    await settleTwice(); expect(stripe.charged()).toHaveLength(0); expect(paypal.captures).toHaveLength(0);
  });
  it.each(['stripe'] as const)('lets an owner actually complete %s Checkout after a terminal solver-not-ready merge', async rail => {
    await unconnected(rail); await connect(rail); r.clock.at += 10 * MINUTE; await settleTwice();
    expect(stripe.charged()).toHaveLength(0); expect(paypal.captures).toHaveLength(0);
    const owner = await session();
    const clicked = await post(`/api/b/${id}/${rail === 'stripe' ? 'pay' : 'pay-paypal'}`, { to: SOLVER }, owner);
    expect(clicked.status).toBe(200); expect(await clicked.json()).toMatchObject({ url: expect.stringContaining(rail === 'stripe' ? 'checkout.stripe.test' : 'sandbox.paypal.test') });
    if (rail === 'stripe') stripe.payPage([...stripe.sessions.keys()][0]!); else paypal.approve(paypal.orders[0]!.id);
    const view = await (await get(`/api/b/${id}/payment`, owner)).json() as any;
    expect(view.payment).toMatchObject({ state: 'recorded', recorded_paid: { source: rail } });
    await settleTwice(); expect(await state()).toMatchObject({ state: 'paid' });
    expect(stripe.charged()).toHaveLength(1); });
});

describe('RF1: a solver who can be paid after the accept', () => {
  const NOT_READY = 'had no payout account connected and ready';
  const DISCONNECTED = 'had disconnected their Stripe account';
  const view = async (token: string) => await (await get(`/api/b/${id}/payment`, token)).json() as any;
  const mine = async (token: string) => (await (await get('/api/me', token)).json() as any).bounties.list.find((row: any) => row.id === id);
  const runs = async () => { for (let n = 0; n < 3; n += 1) { r.clock.at += 10 * MINUTE; await worker.scheduled(undefined, r.env); } };
  const account = async (ready: boolean) => {
    r.clock.at += MINUTE;
    stripe.accounts.set('acct_solver', { charges_enabled: ready });
    await applyEvent(r.env, { type: 'account.updated', account: 'acct_solver', created: Math.floor(r.clock.at / 1000), data: { object: { charges_enabled: ready }, previous_attributes: { charges_enabled: !ready } } }, r.clock.at);
  };
  /** Automatic payment on, the accept read while the solver cannot be paid. */
  async function ended(how: 'solver-not-ready' | 'solver-disconnected') {
    await card(); await connectedStripe(how === 'solver-disconnected');
    if (how === 'solver-disconnected') stripe.accounts.delete('acct_solver');
    await seen(); await settleCharges(r.env);
    expect(await state()).toMatchObject({ state: how });
    if (how === 'solver-disconnected') await r.env.DB.prepare('DELETE FROM stripe_accounts').run();
  }
  async function becomesPayable(how: 'solver-not-ready' | 'solver-disconnected') {
    if (how === 'solver-disconnected') await r.env.DB.prepare(`INSERT INTO stripe_accounts (github_id, account_id, ready, ready_at) VALUES (7001, 'acct_solver', 0, NULL)`).run();
    await account(true);
  }

  it.each([['solver-not-ready', NOT_READY], ['solver-disconnected', DISCONNECTED]] as const)('%s: the words stay while they cannot be paid; then the payment is the poster\'s to make, and one click pays it once', async (how, words) => {
    await ended(how);
    const owner = await session();
    await runs();
    expect((await fact()).payment.charge).toMatchObject({ state: how, words: expect.stringContaining(words) });
    expect((await mine(owner)).note).toContain(words);
    expect((await view(owner)).needs).toBe('pay');

    await becomesPayable(how);
    await runs();
    expect(stripe.charged()).toHaveLength(0);
    expect(await state()).toMatchObject({ state: how });
    expect(await fact()).toMatchObject({ automatic_payment: false, automatic_payment_to: [], payment: { state: 'owed', owed: { to: SOLVER, amount: 45 }, charge: null } });
    // The tool's payment line, from the same public answer: the poster's to pay, not automatic.
    expect(checkedPaying(await (await get(`/bounties/${id}.json`)).json(), id, SOLVER, ORIGIN).way).toBe('owner');
    expect(await mine(owner)).toMatchObject({ stage: 'due', note: null });
    expect(await view(owner)).toMatchObject({ needs: 'pay', can_pay: true, payment: { state: 'owed', charge: null } });
    expect(await view(await session(7001, SOLVER))).toMatchObject({ payment: { state: 'owed', charge: null } });

    expect((await post(`/api/b/${id}/pay-saved`, { amount: 45 }, owner)).status).toBe(200);
    await runs();
    expect(stripe.charged()).toHaveLength(1);
    expect((await fact()).payment).toMatchObject({ state: 'recorded' });
  });

  it('the words come back when the solver can no longer be paid', async () => {
    await ended('solver-not-ready');
    await account(true);
    expect((await fact()).payment.charge).toBeNull();
    await account(false);
    expect((await fact()).payment.charge).toMatchObject({ state: 'solver-not-ready' });
    expect((await mine(await session())).note).toContain(NOT_READY);
  });

  it('a connected PayPal account counts: the solver can be paid', async () => {
    await ended('solver-not-ready');
    await vault(); await runs();
    expect((await fact()).payment).toMatchObject({ state: 'owed', charge: null });
    expect(await mine(await session())).toMatchObject({ stage: 'due', note: null });
    expect(stripe.charged()).toHaveLength(0); expect(paypal.captures).toHaveLength(0);
  });

  it('Stripe says not ready when the payment is due while the website still holds them ready: the poster is asked to pay, nothing is shown as on its way', async () => {
    await card(); await connectedStripe();
    stripe.accounts.set('acct_solver', { charges_enabled: false });
    await seen(); await settleCharges(r.env);
    expect(await state()).toMatchObject({ state: 'solver-not-ready' });
    stripe.accounts.set('acct_solver', { charges_enabled: true });
    expect((await view(await session())).needs).toBe('pay');
    await runs();
    expect(stripe.charged()).toHaveLength(0);
  });
});

describe('PF52: approved listed pay on merge', () => {
  it.each(['head', 'squash'])('makes progress under the deployed worker’s cron budget: %s', async landing => {
    await card(); await connectedStripe();
    if (landing === 'squash') Object.assign(issue.pulls![0]!, { merge_commit_sha: 'b'.repeat(40) });
    await tellPosted(r.env, r.standin);
    for (let tick = 0; tick < 120 && stripe.charged().length === 0; tick += 1) {
      r.clock.at += MINUTE;
      await worker.scheduled(undefined, r.env);
      await tellAccepts(r.env, r.standin); // Told once the bounty is listed.
    }
    expect(stripe.charged()).toHaveLength(1); expect(await state()).toMatchObject({ state: 'paid' });
  });
  it('charges once without a switch or board session', async () => {
    await card(); await connectedStripe();
    await seen(); await settleTwice();
    expect(stripe.charged()).toHaveLength(1);
    expect(stripe.charged()[0]).toMatchObject({ account: 'acct_solver', amount: 4500 });
    expect(await state()).toMatchObject({ state: 'paid' });
    expect(await fact()).toMatchObject({ automatic_payment: true, automatic_payment_to: [] });
  });
  it.each(['two', 'self', 'not-ready', 'recorded', 'over-limit'])( 'does not charge: %s', async mode => {
    await card(); await connectedStripe(mode !== 'not-ready');
    if (mode === 'two') { r.standin.accountIds.set('second', 7002); issue.pulls!.push({ ...issue.pulls![0]!, number: 42, author: 'second' }); delete issue.comments; }
    if (mode === 'self') issue.pulls![0]!.author = OWNER.login;
    if (mode === 'recorded') await r.env.DB.prepare(`INSERT INTO paid_clicks (bounty_id, by_login, to_login, amount, withdrawn, at) VALUES (?, 'solver', 'solver', 45, 0, ?)`).bind(id, at(6)).run();
    await seen();
    // Lowered after the board listed it: a bounty above the maximum is never listed in the first place (PF68).
    if (mode === 'over-limit') await lower(40);
    await settleTwice(); expect(stripe.charged()).toHaveLength(0); expect(paypal.captures).toHaveLength(0);
    if (mode === 'not-ready') expect(await state()).toMatchObject({ state: 'solver-not-ready' });
    if (mode === 'two') expect(await state()).toBeNull();
    if (mode === 'over-limit') expect((await fact()).payment.charge.words).toContain('above the most the owner lets one bounty be paid automatically');
  });
  it('refuses the renamed poster by numeric id across payment paths', async () => {
    await card(45); await connectedStripe(); await seen();
    await r.env.DB.prepare('UPDATE pull_requests SET author_id = ? WHERE bounty_id = ?').bind(OWNER.github_id, id).run();
    await r.env.DB.prepare('UPDATE stripe_accounts SET github_id = ?').bind(OWNER.github_id).run();
    await settleTwice();
    expect(stripe.charged()).toHaveLength(0); expect(paypal.captures).toHaveLength(0);
    expect((await fact()).automatic_payment_to).toEqual([]);
    const chosen = await payeeFacts(r.env, id);
    expect(decidePay({ amount: 45, poster: OWNER.login, ...chosen, state: null })).toMatchObject({ act: 'refuse', words: expect.stringContaining('the solver is the poster') });
    await payFromSavedCard(r.env, id, OWNER.github_id, 45, r.clock.at);
    expect(await state()).toMatchObject({ state: 'not-counted' }); expect(stripe.charged()).toHaveLength(0);
  });
  it.each([
    ['stripe', 40, false], ['stripe', 45, true], ['stripe', 50, true]
  ] as const)('caps a posted %s bounty at the one maximum of %s', async (rail, limit, pays) => {
    await card(); await connectedStripe();
    await seen(); await lower(limit);
    expect((await fact()).automatic_payment).toBe(pays);
    await settleTwice();
    expect(stripe.charged()).toHaveLength(pays ? 1 : 0);
    expect(await state()).toMatchObject({ state: pays ? 'paid' : 'refused-over-limit' });
  });
  it('with no saved method nobody is listed to be paid automatically, for an open solution', async () => {
    issue.pulls![0]!.state = 'open'; delete issue.pulls![0]!.merged_at;
    await seen(); await settleTwice();
    expect(await fact()).toMatchObject({ automatic_payment: false, automatic_payment_to: [], solution_list: [{ author: SOLVER, state: 'open' }] });
    expect(stripe.charged()).toHaveLength(0);
  });
});

describe('PF52: a settled or claimed charge', () => {
  async function payment() { return (await (await get(`/bounties/${id}.json`)).json() as any).bounty.payment; }
  // The owner's rule (26 December 2026): only the poster is never paid. An old row settled as not counted under the former
  // association rule is never charged by itself: it is owed.
  it('an old not-counted row for a non-poster is never charged by itself, and it is owed', async () => {
    await card(); await connectedStripe(); await seen();
    await r.env.DB.prepare("INSERT INTO charges (bounty_id, state, pull_number, solver, amount, at) SELECT ?, 'not-counted', number, author, 45, ? FROM pull_requests WHERE bounty_id = ? LIMIT 1").bind(id, NOW, id).run();
    await settleTwice();
    expect(stripe.charged()).toHaveLength(0);
    expect(await state()).toMatchObject({ state: 'not-counted' });
    // Still the owner's to pay: no charge row, no automatic state.
    expect(await payment()).toMatchObject({ charge: null });
    expect((await payment()).state).toBe('owed');
  });
  it('does not let a manually recorded in-flight charge starve another authorized bounty', async () => {
    await seen(); await card(); await connectedStripe();
    await r.env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, at)
      VALUES (?, 'charging', 41, 'solver', 'acct_solver', 45, 'pm_owner', ?)`).bind(id, NOW).run();
    await r.env.DB.prepare(`INSERT INTO paid_clicks (bounty_id, by_login, to_login, amount, withdrawn, at) VALUES (?, 'solver', 'solver', 45, 0, ?)`).bind(id, at(21)).run();
    const next = 'bt-00000000a003';
    r.standin.issues.push({ ...issue, id: next, number: 13, pulls: [] }); // Its comments are read before it is charged (PF66).
    await r.env.DB.prepare(`INSERT INTO bounties (id, repository, issue_number, title, task, poster, poster_id, issue_state, amount, created_at, work_commit)
      SELECT ?, repository, 13, title, task, poster, poster_id, issue_state, amount, created_at, work_commit FROM bounties WHERE id = ?`).bind(next, id).run();
    await r.env.DB.prepare(`INSERT INTO pull_requests (bounty_id, number, author, author_id, state, opened_at, merged_at)
      VALUES (?, 42, 'solver', 7001, 'merged', ?, ?)`).bind(next, at(2), at(5)).run();
    await r.env.DB.prepare('INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES (?, 42, ?, 1, ?)').bind(next, 'a'.repeat(40), at(5)).run();
    await fillToDo(r.env.DB, r.clock.at); // Rows written by hand have no line until the daily pass.
    r.clock.at += 3 * MINUTE; await settleCharges(r.env);
    expect(stripe.charged()).toHaveLength(1); expect(stripe.charged()[0]!.metadata.bounty).toBe(next);
    expect(await state()).toMatchObject({ state: 'charging' });
  });
  it('does not let a stale cron refusal overwrite the owner\'s payment', async () => {
    await seen(); await card(); await connectedStripe();
    // The accepted solution turns out to be the poster's own account: the run settles it as not counted.
    await r.env.DB.prepare('UPDATE pull_requests SET author_id = ? WHERE bounty_id = ?').bind(OWNER.github_id, id).run();
    await r.env.DB.prepare('UPDATE stripe_accounts SET github_id = ?').bind(OWNER.github_id).run();
    await fillToDo(r.env.DB, r.clock.at); // Rows written by hand have no line until the daily pass.
    const prepare = r.env.DB.prepare;
    let intercepted = false;
    r.env.DB.prepare = sql => {
      const statement = prepare(sql);
      if (!sql.includes('payment_intent, at) VALUES')) return statement;
      return { ...statement, bind: (...values: (string | number | null)[]) => {
        const bound = statement.bind(...values);
        return { ...bound, run: async () => {
          if (!intercepted && values[1] === 'not-counted') { intercepted = true; await prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, amount, at) VALUES (?, 'paid', 41, 'solver', 45, ?)`).bind(id, r.clock.at).run(); }
          return bound.run();
        } };
      } };
    };
    try { await settleCharges(r.env); }
    finally { r.env.DB.prepare = prepare; }
    expect(intercepted).toBe(true); expect(await state()).toMatchObject({ state: 'paid' }); expect(stripe.charged()).toHaveLength(0);
  });
});

describe('PF52: credential-free agent facts', () => {
  it('deep links ask for GitHub sign-in when signed out and start setup only after sign-in', async () => {
    for (const kind of ['stripe-card', 'stripe-payouts', 'paypal-payouts']) {
      expect((await get(`/setup/${kind}/`)).headers.get('location')).toBe('/auth/github');
    }
    expect(stripe.calls).toEqual([]); expect(paypal.calls).toEqual([]);
    const token = await session();
    expect((await get('/setup/stripe-card/', token)).headers.get('location')).toContain('https://checkout.stripe.test/');
    expect((await get('/setup/stripe-payouts/', token)).status).toBe(200);
    const connected = await handle(new Request(`${ORIGIN}/setup/stripe-payouts/`, { method: 'POST', headers: { origin: ORIGIN, cookie: `__Host-board_session=${token}`, 'content-type': 'application/x-www-form-urlencoded' }, body: 'country=GB' }), r.env);
    expect(connected.status).toBe(302); expect(connected.headers.get('location')).toContain('https://connect.stripe.test/');
    expect(stripe.calls.some(call => call.includes('/v2/core/accounts'))).toBe(true);
    expect((await get('/setup/paypal-payouts/', token)).headers.get('location')).toContain('paypal.com');
  });
  it('keeps an optional bounty return path local and requires sign-in before finishing', async () => {
    const linked = await get(`/setup/stripe-card/?bounty=${id}`);
    expect(linked.headers.get('set-cookie')).toContain(`__Host-board_setup_return=/b/${id}/`);
    expect((await get('/setup/finish/')).headers.get('location')).toBe('/auth/github');
    const token = await session();
    const finished = await handle(new Request(`${ORIGIN}/setup/finish/`, { headers: { cookie: `__Host-board_session=${token}; __Host-board_setup_return=/b/${id}/` } }), r.env);
    expect(finished.headers.get('location')).toBe(`/b/${id}/`);
    const foreign = await handle(new Request(`${ORIGIN}/setup/finish/`, { headers: { cookie: `__Host-board_session=${token}; __Host-board_setup_return=https://evil.invalid/` } }), r.env);
    expect(foreign.headers.get('location')).toBe('/me/');
  });
  it('API and MCP expose owed amount and no payment address; a recorded payment closes the owed amount', async () => {
    await seen();
    await r.env.DB.prepare(`INSERT INTO methods (github_id, login, position, kind, value, chain, visibility) VALUES (7001, 'solver', 0, 'paypal', 'https://paypal.me/solver', NULL, 'everyone')`).run();
    await r.env.DB.prepare(`INSERT INTO methods (github_id, login, position, kind, value, chain, visibility) VALUES (7001, 'solver', 1, 'wise-email', 'private@example.com', NULL, 'owner-only')`).run();
    const view = await fact();
    expect(view.payment).toMatchObject({ state: 'owed', owed: { to: SOLVER, amount: 45 } });
    expect(JSON.stringify(view)).not.toContain('paypal.me/solver');
    expect(JSON.stringify(view)).not.toContain('private@example.com');
    const mcp = await post('/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_bounty', arguments: { id } } });
    expect(await mcp.json()).toMatchObject({ result: { structuredContent: { bounty: { payment: { owed: { amount: 45 } } } } } });
    await recordByHand(r.env.DB, id, SOLVER, at(25));
    r.clock.at += 20 * MINUTE; await refreshUntilDone(r);
    expect((await fact()).payment.state).toBe('recorded');
    expect(await r.env.DB.prepare('SELECT to_login, amount FROM paid_clicks WHERE bounty_id = ?').bind(id).first()).toEqual({ to_login: SOLVER, amount: 45 });
  });
});

describe('LK1: who the public answer says would be paid is who the settle run pays', () => {
  const named = () => automaticTo(r.env, id, r.clock.at);
  const merged = () => ({ pulls: [...issue.pulls!] });
  const nobody = async () => {
    expect(await named()).toEqual([]);
    await settleTwice();
    expect(stripe.charged()).toHaveLength(0);
  };

  it('names the merged solver it then pays, and nobody once paid', async () => {
    await card(); await connectedStripe(); await seen();
    expect((await fact()).automatic_payment_to).toEqual([SOLVER]);
    expect(await named()).toEqual([SOLVER]);
    await settleTwice();
    expect(stripe.charged()).toHaveLength(1);
    expect(await named()).toEqual([]);
  });
  it('names an open solver before the merge', async () => {
    await card(); await connectedStripe();
    const [pull] = merged().pulls;
    Object.assign(pull!, { state: 'open', merged_at: undefined });
    await seen();
    expect(await named()).toEqual([SOLVER]);
  });
  it.each([
    ['a solver whose Stripe account is not ready', async () => { await card(); await connectedStripe(false); }],
    ['a maximum under the reward', async () => { await card(44); await connectedStripe(); }],
    ['a merge dated before automatic payment was on', async () => { await card(); await connectedStripe(); await r.env.DB.prepare('UPDATE automatic_payment SET on_at = ?').bind(at(6)).run(); }],
    ['a merge dated before the PF52 date', async () => { await card(); await connectedStripe(); await r.env.DB.prepare("UPDATE meta SET value = ? WHERE key = 'pf52_deployed_at'").bind(at(6)).run(); }],
    ['an off marker', async () => { await card(); await connectedStripe(); await r.env.DB.prepare("INSERT INTO meta (key, value) VALUES (?, 'former-rule')").bind(`merge_payment_off/${id}`).run(); }],
    ['the poster as the author', async () => { await card(); await connectedStripe(); r.standin.accountIds.set(SOLVER, OWNER.github_id); issue.pulls![0]!.author = OWNER.login; r.standin.accountIds.set(OWNER.login, OWNER.github_id); }]
  ])('names nobody, and pays nobody: %s', async (_name, arrange) => {
    await arrange(); await seen();
    await nobody();
  });
  it('names nobody after a solver state that ends automatic payment, though the account is ready by then', async () => {
    await card(); await connectedStripe(false); await seen(); await settleTwice();
    expect(await state()).toMatchObject({ state: 'solver-not-ready' });
    stripe.accounts.set('acct_solver', { charges_enabled: true });
    await setStripeReady(r.env, 'acct_solver', true, NOW + MINUTE);
    await nobody();
  });
});
