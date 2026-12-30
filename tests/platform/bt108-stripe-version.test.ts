// BT108: every Stripe call names STRIPE_VERSION, and the two Checkout Sessions ask for allowed_payment_method_types, never the removed
// payment_method_types. Read from what the stand-in received (its sent list), on the real routes and the real settle.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { settleCharges } from '../../packages/box-platform/src/charge.js';
import { STRIPE_VERSION } from '../../packages/box-platform/src/stripe.js';
import { type StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { accepting, MINUTE, NOW, rig, type Rig, refreshUntilDone } from './support.js';
import { StripeStandin } from './stripe-standin.js';

const ORIGIN = 'https://board.test';
const OWNER = 'example-mara';
const OWNER_ID = 8001;
const SOLVER = 'example-quill';
const SOLVER_ID = 7001;
const REPOSITORY = 'example-org/ledger';
const WEBHOOK_SECRET = 'standin-webhook-word';
const ID = 'bt-00000000000c';
const after = new Date(NOW + 5 * MINUTE).toISOString();

let r: Rig;
let s: StripeStandin;
let env: Rig['env'];

const issue = (over: Partial<StandinIssue> = {}): StandinIssue => ({
  id: ID, repository: REPOSITORY, number: 1, title: 'Fix it', task: 'Fix it.', poster: OWNER, amount: 45, createdAt: new Date(NOW - MINUTE).toISOString(), state: 'closed', closedAt: after,
  pulls: [{ number: 7, author: SOLVER, state: 'closed', merged_at: after, created_at: new Date(NOW).toISOString() }], ...over
});

async function signIn(github_id: number, login: string): Promise<string> {
  const token = `session-${github_id}`;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  await env.DB.prepare('INSERT OR REPLACE INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)').bind([...digest].map(byte => byte.toString(16).padStart(2, '0')).join(''), github_id, login, NOW + 86400000 * 10).run();
  return token;
}
const post = async (path: string, token: string | null, body: unknown = {}) => {
  const response = await handle(new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', ...(token === null ? {} : { cookie: `__Host-board_session=${token}` }) }, body: JSON.stringify(body) }), env);
  return { status: response.status, body: await response.json() as any };
};

/** The owner saves a card through the routes: the setup page is the first call that names the session. */
async function ownerOn(maximum = 45): Promise<string> {
  const token = await signIn(OWNER_ID, OWNER);
  expect((await post('/api/me/card', token)).status).toBe(200);
  s.sessionCustomer = (await env.DB.prepare('SELECT customer_id FROM pay_settings WHERE github_id = ?').bind(OWNER_ID).first<{ customer_id: string }>())!.customer_id;
  expect((await post('/api/me/card/saved', token, { session: 'cs_test_1', maximum })).status).toBe(200);
  expect((await post('/api/me/pay', token, { automatic: true, maximum })).status).toBe(200);
  return token;
}
async function solverReady(): Promise<string> {
  const token = await signIn(SOLVER_ID, SOLVER);
  expect((await post('/api/me/stripe/connect', token, { country: 'US' })).status).toBe(200);
  const { account_id } = (await env.DB.prepare('SELECT account_id FROM stripe_accounts WHERE github_id = ?').bind(SOLVER_ID).first<{ account_id: string }>())!;
  s.accounts.get(account_id)!.charges_enabled = true;
  await post('/api/me/stripe/read', token);
  return account_id;
}
async function merged(): Promise<void> {
  r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
  const closed = [issue()];
  const open = closed.map(one => ({ ...one, state: 'open' as const, closedAt: undefined, pulls: one.pulls?.map(pull => ({ ...pull, state: 'open' as const, merged_at: undefined, merged: false })) }) as unknown as StandinIssue);
  r.standin.issues = open;
  r.clock.at = NOW - 20 * MINUTE;
  await refreshUntilDone(r);
  r.standin.issues = closed.map(accepting);
  r.clock.at = NOW + 10 * MINUTE;
  await refreshUntilDone(r);
}

/** The requests the stand-in received for one path, with the form as Stripe reads it. */
const sentTo = (path: string) => s.sent.filter(request => request.path === path);

beforeEach(async () => {
  r = await rig();
  s = new StripeStandin();
  r.standin.accountIds.set(OWNER, OWNER_ID);
  env = { ...r.env, STRIPE_SECRET_KEY: 'standin-key', STRIPE_API: await s.start(), STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET };
});
afterEach(async () => { await s.stop(); await r.close(); });

describe('BT108: the Stripe version is named on every call, and the sessions ask for allowed_payment_method_types', () => {
  it('the setup page asks for card as allowed_payment_method_types, never payment_method_types, and names the version', async () => {
    await ownerOn();
    const setup = sentTo('/v1/checkout/sessions').filter(request => request.form.get('mode') === 'setup');
    expect(setup).toHaveLength(1);
    expect(setup[0]!.form.get('allowed_payment_method_types[0]')).toBe('card');
    expect([...setup[0]!.form.keys()].some(name => name.startsWith('payment_method_types'))).toBe(false);
    expect(setup[0]!.version).toBe('2026-10-28.endive');
    expect(STRIPE_VERSION).toBe('2026-10-28.endive');
  });

  it('the pay page the owner opens asks the same way and names the version', async () => {
    const token = await ownerOn();
    await solverReady();
    await merged();
    s.card = 'authenticate';
    await settleCharges(env);
    expect((await post(`/api/b/${ID}/authenticate`, token)).body.url).toContain('checkout.stripe.test');
    const pages = sentTo('/v1/checkout/sessions').filter(request => request.form.get('mode') === 'payment');
    expect(pages).toHaveLength(1);
    expect(pages[0]!.form.get('allowed_payment_method_types[0]')).toBe('card');
    expect([...pages[0]!.form.keys()].some(name => name.startsWith('payment_method_types'))).toBe(false);
    expect(pages[0]!.version).toBe('2026-10-28.endive');
  });

  it('an automatic payment: every call the board makes names the version, and the charge is made', async () => {
    await ownerOn();
    const account = await solverReady();
    await merged();
    await settleCharges(env);
    expect(s.charged(account)).toHaveLength(1);
    expect(s.sent.length).toBeGreaterThan(0);
    expect(sentTo('/v1/payment_intents')).toHaveLength(1);
    for (const request of s.sent) expect(request.version, `${request.method} ${request.path}`).toBe('2026-10-28.endive');
  });

  it('the stand-in refuses a call without the version, and the removed parameter, as Stripe does', async () => {
    const without = await fetch(`${s.url}/v1/account`, { headers: { authorization: 'Bearer standin-key' } });
    expect(without.status).toBe(400);
    const removed = await fetch(`${s.url}/v1/checkout/sessions`, { method: 'POST', headers: { authorization: 'Bearer standin-key', 'stripe-version': '2026-10-28.endive', 'content-type': 'application/x-www-form-urlencoded' }, body: 'mode=setup&payment_method_types[0]=card' });
    expect(removed.status).toBe(400);
    expect(await removed.json()).toMatchObject({ error: { message: 'The `payment_method_types` parameter is no longer supported when creating a Checkout Session.' } });
  });
});

describe('BT108: connecting Stripe answers the sign-up questions the solver would be asked', () => {
  it('the new account is created with the card merchant category 7372, the solver\'s GitHub page and the description; no name or email is sent', async () => {
    const token = await signIn(SOLVER_ID, SOLVER);
    expect((await post('/api/me/stripe/connect', token, { country: 'US' })).status).toBe(200);
    expect(s.accountBodies).toHaveLength(1);
    const body = s.accountBodies[0]!;
    expect(body).toMatchObject({
      identity: { country: 'us' },
      configuration: { merchant: { mcc: '7372', capabilities: { card_payments: { requested: true } } } },
      defaults: { responsibilities: { fees_collector: 'stripe', losses_collector: 'stripe' }, profile: { business_url: `https://github.com/${SOLVER}`, product_description: 'Solves software tasks posted on Omakase Box' } }
    });
    expect(JSON.stringify(body)).not.toContain('@');
  });

  it('the stand-in refuses a create that leaves out any of the three answers', async () => {
    const complete = { dashboard: 'full', identity: { country: 'us' }, metadata: { github_id: '7001' }, configuration: { merchant: { capabilities: { card_payments: { requested: true } }, mcc: '7372' } }, defaults: { responsibilities: { fees_collector: 'stripe', losses_collector: 'stripe' }, profile: { business_url: `https://github.com/${SOLVER}`, product_description: 'Solves software tasks posted on Omakase Box' } } };
    const create = (json: unknown) => fetch(`${env.STRIPE_API}/v2/core/accounts`, { method: 'POST', headers: { authorization: 'Bearer standin-key', 'stripe-version': STRIPE_VERSION, 'content-type': 'application/json' }, body: JSON.stringify(json) });
    expect((await create(complete)).status).toBe(200);
    const without = (edit: (value: any) => void) => { const copy = structuredClone(complete); edit(copy); return copy; };
    expect((await create(without(value => { delete value.configuration.merchant.mcc; }))).status).toBe(400);
    expect((await create(without(value => { value.defaults.profile.business_url = 'https://github.com/a/b'; }))).status).toBe(400);
    expect((await create(without(value => { delete value.defaults.profile.product_description; }))).status).toBe(400);
  });
});
