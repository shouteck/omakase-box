// S12: the pay window's server side, on the real routes against both stand-ins. What the poster's window is told about
// their own card, and where Stripe's page sends them back.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { settleCharges } from '../../packages/box-platform/src/charge.js';
import { type StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { accepting, MINUTE, NOW, recordByHand, rig, type Rig, refreshUntilDone, asSent } from './support.js';
import { StripeStandin } from './stripe-standin.js';

const ORIGIN = 'https://board.test';
const OWNER = 'example-mara';
const OWNER_ID = 8001;
const SOLVER = 'example-quill';
const SOLVER_ID = 7001;
const OTHER_ID = 7002;
const REPOSITORY = 'example-org/ledger';
const ID = 'bt-00000000000a';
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
const cookie = (token: string | null) => (token === null ? {} : { cookie: `__Host-board_session=${token}` });
const post = async (path: string, token: string | null, body?: unknown, raw?: string) => {
  const response = await handle(new Request(`${ORIGIN}${path}`, { ...asSent(path, body ?? {}), headers: { origin: ORIGIN, 'content-type': 'application/json', ...cookie(token) }, ...(raw === undefined ? {} : { body: raw }) }), env);
  return { status: response.status, body: await response.json() as any };
};
const view = async (token: string | null) => {
  const response = await handle(new Request(`${ORIGIN}/api/bounties/${ID}/payment`, { headers: cookie(token) }), env);
  const text = await response.text();
  // No Stripe id ever leaves the server.
  expect(text).not.toMatch(/cus_|pm_saved|pm_new|acct_/);
  return JSON.parse(text) as any;
};
async function ownerToken(): Promise<string> { return signIn(OWNER_ID, OWNER); }
async function saveCard(maximum?: number): Promise<string> {
  const token = await ownerToken();
  expect((await post('/api/me/card', token)).status).toBe(200);
  s.sessionCustomer = (await env.DB.prepare('SELECT customer_id FROM pay_settings WHERE github_id = ?').bind(OWNER_ID).first<{ customer_id: string }>())!.customer_id;
  expect((await post('/api/me/card', token, { session: 'cs_test_1', ...(maximum === undefined ? {} : { maximum }) })).status).toBe(200);
  // Saving never turns automatic payment on: a test that gives a maximum turns the switch on, as How you pay does.
  if (maximum !== undefined) expect((await post('/api/me/payment-settings', token, { automatic: true, maximum })).status).toBe(200);
  return token;
}
async function solverReady(): Promise<void> {
  const token = await signIn(SOLVER_ID, SOLVER);
  expect((await post('/api/me/stripe', token, { country: 'US' })).status).toBe(200);
  const { account_id } = (await env.DB.prepare('SELECT account_id FROM stripe_accounts WHERE github_id = ?').bind(SOLVER_ID).first<{ account_id: string }>())!;
  s.accounts.get(account_id)!.charges_enabled = true;
  await post('/api/me/stripe/refresh', token);
}
async function merged(one: StandinIssue = issue()): Promise<void> {
  r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
  const open = { ...one, state: 'open' as const, closedAt: undefined, pulls: one.pulls?.map(pull => ({ ...pull, state: 'open' as const, merged_at: undefined, merged: false })) } as unknown as StandinIssue;
  r.standin.issues = [open];
  r.clock.at = NOW - 20 * MINUTE;
  await refreshUntilDone(r);
  r.standin.issues = [accepting(one)];
  r.clock.at = NOW + 10 * MINUTE;
  await refreshUntilDone(r);
}

beforeEach(async () => {
  r = await rig();
  s = new StripeStandin();
  r.standin.accountIds.set(OWNER, OWNER_ID);
  env = { ...r.env, STRIPE_SECRET_KEY: 'standin-key', STRIPE_API: await s.start() };
});
afterEach(async () => { await s.stop(); await r.close(); });

describe('S12: card, on the poster\'s payment answer', () => {
  it('no card saved', async () => {
    await solverReady();
    await merged();
    expect(await view(await ownerToken())).toMatchObject({ can_pay: true, card: { label: null, saved: false, declined: false } });
  });
  it('a saved card, then a declined one, then a replaced one', async () => {
    const token = await saveCard(100);
    await solverReady();
    await merged();
    s.card = 'declined';
    await settleCharges(env);
    // Pinned: a declined saved card leaves the one-click page offered.
    expect(await view(token)).toMatchObject({ can_pay: true, declined_by: 'card', card: { label: 'visa ending 4242', saved: true, declined: true } });
    await env.DB.prepare('UPDATE automatic_payment SET on_at = NULL WHERE github_id = ?').bind(OWNER_ID).run();
    await env.DB.prepare(`UPDATE pay_settings SET payment_method = 'pm_new' WHERE github_id = ?`).bind(OWNER_ID).run();
    expect(await view(token)).toMatchObject({ can_pay: true, card: { saved: true, declined: false } });
  });
  it('a saved card is offered for the click', async () => {
    const token = await saveCard();
    await solverReady();
    await merged();
    expect(await view(token)).toMatchObject({ card: { label: 'visa ending 4242', saved: true, declined: false } });
  });
  it('a click that is declined reads declined', async () => {
    const token = await saveCard();
    await solverReady();
    await merged();
    s.card = 'declined';
    expect((await post(`/api/bounties/${ID}/payment`, token, { method: 'saved_card', reward: 45 })).body.state).toBe('declined');
    expect(await view(token)).toMatchObject({ can_pay: true, card: { declined: true } });
  });
  it('null for the solver, a stranger and a visitor who is not signed in', async () => {
    await saveCard();
    await solverReady();
    await merged();
    expect((await view(await signIn(SOLVER_ID, SOLVER))).card).toBeNull();
    expect((await view(await signIn(OTHER_ID, 'example-fern'))).card).toBeNull();
    expect((await view(null)).card).toBeNull();
  });
  it('null with two merged solutions', async () => {
    const token = await saveCard();
    await solverReady();
    await merged(issue({ pulls: [{ number: 7, author: SOLVER, state: 'closed', merged_at: after, created_at: new Date(NOW).toISOString() }, { number: 8, author: 'example-fern', state: 'closed', merged_at: after, created_at: new Date(NOW).toISOString() }] }));
    const answer = await view(token);
    expect(answer.payee).toBeNull();
    expect(answer.card).toBeNull();
  });
  it('null while nobody is accepted', async () => {
    const token = await saveCard();
    await solverReady();
    r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
    r.standin.issues = [{ ...issue({ pulls: [{ number: 7, author: SOLVER, state: 'open', created_at: new Date(NOW).toISOString() }] }), state: 'open', closedAt: undefined } as unknown as StandinIssue];
    r.clock.at = NOW + 10 * MINUTE;
    await refreshUntilDone(r);
    const answer = await view(token);
    expect(answer.payee).toBeNull();
    expect(answer.card).toBeNull();
  });
  it('null while the payment is on its way, and once it is paid', async () => {
    const token = await saveCard(100);
    await solverReady();
    await merged();
    expect(await view(token)).toMatchObject({ needs: 'coming', card: null });
    await settleCharges(env);
    const paid = await view(token);
    expect(paid.recorded).not.toBeNull();
    expect(paid.card).toBeNull();
  });
  it('null once the owner\'s record says paid by hand', async () => {
    const token = await saveCard();
    await solverReady();
    await merged();
    await recordByHand(env.DB, ID, SOLVER, new Date(NOW + 20 * MINUTE).toISOString());
    expect((await view(token)).card).toBeNull();
  });
});

describe('S12: where Stripe\'s card page sends the poster back', () => {
  const page = () => s.sent.filter(call => call.path === '/v1/checkout/sessions').at(-1)!.form;
  it('the bounty page for a good id, Your page without one', async () => {
    const token = await ownerToken();
    expect((await post('/api/me/card', token, { bounty: ID })).status).toBe(200);
    expect(page().get('success_url')).toBe(`${ORIGIN}/b/${ID}/?card={CHECKOUT_SESSION_ID}#pay`);
    expect(page().get('cancel_url')).toBe(`${ORIGIN}/b/${ID}/#pay`);
    for (const answer of [await post('/api/me/card', token), await post('/api/me/card', token, undefined, '')]) {
      expect(answer.status).toBe(200);
      expect(page().get('success_url')).toBe(`${ORIGIN}/me/?card={CHECKOUT_SESSION_ID}`);
      expect(page().get('cancel_url')).toBe(`${ORIGIN}/me/`);
    }
  });
  it.each([
    ['another path', { bounty: '/me/' }],
    ['a full address', { bounty: `https://evil.example/b/${ID}/` }],
    ['too short', { bounty: 'bt-00000000000' }],
    ['too long', { bounty: `${ID}a` }],
    ['extra characters', { bounty: `${ID}/../../x` }],
    ['a newline', { bounty: `${ID}\n` }],
    ['capitals', { bounty: 'bt-00000000000A' }],
    ['not a string', { bounty: [ID] }],
    ['null', { bounty: null }],
    ['an address of its own', { success_url: 'https://evil.example/' }],
    ['not an object', [ID]]
  ])('400 for %s, and nothing is made at Stripe', async (_name, body) => {
    const token = await ownerToken();
    const before = s.calls.length;
    const answer = await post('/api/me/card', token, body);
    expect(answer.status).toBe(400);
    expect(s.calls.length).toBe(before);
  });
  it('another person\'s session is refused, as on Your page', async () => {
    await saveCard();
    const stranger = await signIn(OTHER_ID, 'example-fern');
    expect((await post('/api/me/card', stranger, { bounty: ID })).status).toBe(200);
    const own = s.sessionCustomer;
    s.sessionCustomer = (await env.DB.prepare('SELECT customer_id FROM pay_settings WHERE github_id = ?').bind(OWNER_ID).first<{ customer_id: string }>())!.customer_id;
    expect(s.sessionCustomer).not.toBe(own);
    expect((await post('/api/me/card', stranger, { session: 'cs_test_1' })).status).toBe(409);
    expect(await env.DB.prepare('SELECT payment_method FROM pay_settings WHERE github_id = ?').bind(OTHER_ID).first<{ payment_method: string | null }>()).toEqual({ payment_method: null });
  });
});
