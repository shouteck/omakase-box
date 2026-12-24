// PF68, off means off: with automatic payment off, nothing charges a saved method, not even an `omakase pay` comment from the
// owner. A maximum set while off only decides listing. Both providers, through each provider's own test standin.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkedPaying } from '../../packages/box-bounty/pay.js';
import { handle } from '../../packages/box-platform/src/api.js';
import { settleCharges } from '../../packages/box-platform/src/charge.js';
import { settlePayPal } from '../../packages/box-platform/src/paypal-pay.js';
import type { StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { PayPalStandin } from './paypal-standin.js';
import { StripeStandin } from './stripe-standin.js';
import { MINUTE, NOW, refreshUntilDone, rig, type Rig } from './support.js';

const ORIGIN = 'https://board.test';
const LEDGER = 'example-org/ledger';
const OWNER = { github_id: 8001, login: 'example-mara' };
const SOLVER = { github_id: 7001, login: 'example-quill' };
type Provider = 'stripe' | 'paypal';
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();

let r: Rig;
let stripe: StripeStandin;
let paypal: PayPalStandin;
let owner: string;
let next: number;

async function signIn(who: { github_id: number; login: string }): Promise<string> {
  const token = `session-${who.github_id}`;
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  await r.env.DB.prepare('INSERT OR REPLACE INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)').bind(digest, who.github_id, who.login, NOW + 86400000 * 10).run();
  return token;
}
const get = async (path: string, token?: string) => (await handle(new Request(`${ORIGIN}${path}`, { headers: token ? { cookie: `__Host-board_session=${token}` } : {} }), r.env)).json() as Promise<any>;
const post = async (path: string, body: unknown, token: string | null = owner) => {
  const response = await handle(new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', ...(token === null ? {} : { cookie: `__Host-board_session=${token}` }) }, body: JSON.stringify(body) }), r.env);
  return { status: response.status, body: await response.json() as any };
};
const setup = async () => (await get('/api/me', owner)).pay;
const bounty = async (id: string) => (await get(`/api/b/${id}`)).bounty;

/** A method saved before automatic payment was on, with no maximum chosen. */
async function leftover(provider: Provider): Promise<void> {
  const db = r.env.DB;
  if (provider === 'stripe') await db.prepare(`INSERT INTO pay_settings (github_id, customer_id, payment_method, card_label) VALUES (?, 'cus_old', 'pm_old', 'visa ending 1111')`).bind(OWNER.github_id).run();
  else await db.prepare(`INSERT INTO paypal_vault (github_id, payment_token, label, limit_per_bounty) VALUES (?, 'VAULTOLD', 'Saved PayPal', 50)`).bind(OWNER.github_id).run();
}
async function solver(provider: Provider): Promise<void> {
  if (provider === 'stripe') {
    stripe.accounts.set('acct_solver', { charges_enabled: true });
    await r.env.DB.prepare(`INSERT INTO stripe_accounts (github_id, account_id, ready, ready_at) VALUES (?, 'acct_solver', 1, ?)`).bind(SOLVER.github_id, at(-60)).run();
  } else await r.env.DB.prepare(`INSERT INTO paypal_accounts (github_id, payer_id, at) VALUES (?, 'SOLVERPAYPAL1', ?)`).bind(SOLVER.github_id, NOW - 60 * MINUTE).run();
}
async function read(): Promise<void> { r.clock.at += 20 * MINUTE; await refreshUntilDone(r); }
async function settle(): Promise<void> { for (let turn = 0; turn < 5; turn++) { await settleCharges(r.env); await settlePayPal(r.env); r.clock.at += 6 * MINUTE; } }
/** Every amount, in dollars, a provider moved. */
const taken = () => [...stripe.charged().map(intent => intent.amount / 100), ...paypal.orders.filter(order => order.capture !== null).map(order => Number(order.amount))].sort((a, b) => a - b);
const stateOf = async (id: string) => (await r.env.DB.prepare('SELECT state FROM charges WHERE bounty_id = ?').bind(id).first<{ state: string }>())?.state ?? null;
const toolSays = async (id: string) => checkedPaying(await get(`/bounties/${id}.json`), id, SOLVER.login, ORIGIN).way;

/** A tool-posted bounty still open, with its pull request open, as the owner's comment will find it. */
async function posted(amount: number): Promise<string> {
  const number = next; next += 1;
  const id = `bt-${String(number).padStart(12, '0')}`;
  r.standin.issues.push({ id, repository: LEDGER, number, title: 'Fix it', task: 'Fix it.', poster: OWNER.login, amount, createdAt: at(-30), state: 'open',
    pulls: [{ number: 100 + number, author: SOLVER.login, state: 'open', created_at: at(-20) }] } as unknown as StandinIssue);
  await read();
  return id;
}
/** The pull request lands on the default branch, as the board reads it. */
async function landed(id: string): Promise<void> {
  const issue = r.standin.issues.find(item => item.id === id)!;
  const now = new Date(r.clock.at).toISOString();
  Object.assign(issue, { state: 'closed', closedAt: now });
  Object.assign(issue.pulls![0]!, { state: 'closed', merged_at: now });
  await read(); await settle();
}
/** The owner comments on the issue, as a new comment: earlier comments keep their ids. */
async function comment(id: string, body: string): Promise<void> {
  const issue = r.standin.issues.find(item => item.id === id)!;
  issue.comments = [...(issue.comments ?? []), { login: OWNER.login, body, association: 'OWNER', created_at: new Date(r.clock.at + MINUTE).toISOString() }];
  await read(); await settle();
}
const payComment = (id: string, amount: number) => `omakase pay ${id} $${amount} to @${SOLVER.login}`;

beforeEach(async () => {
  r = await rig('standin-read');
  stripe = new StripeStandin(); paypal = new PayPalStandin(); next = 1;
  Object.assign(r.env, { STRIPE_SECRET_KEY: 'standin', STRIPE_API: await stripe.start(), PAYPAL_CLIENT_ID: 'standin', PAYPAL_SECRET: 'standin', PAYPAL_API: await paypal.start() });
  await r.env.DB.prepare(`UPDATE meta SET value = ? WHERE key = 'pf52_deployed_at'`).bind(at(-1000)).run();
  r.standin.repositories.set(LEDGER, { visibility: 'public', language: 'TypeScript' });
  r.standin.accountIds.set(OWNER.login, OWNER.github_id); r.standin.accountIds.set(SOLVER.login, SOLVER.github_id);
  owner = await signIn(OWNER);
});
afterEach(async () => { await stripe.stop(); await paypal.stop(); await r.close(); });

describe.each(['stripe', 'paypal'] as const)('PF68 off means off, through %s', provider => {
  // Must fail on c1b87c99: the comment is charged up to the maximum while automatic payment is off.
  it('a: a saved method and a maximum saved without turning on; a pay comment charges nothing, and the reason says automatic payment is off', async () => {
    await solver(provider); await leftover(provider);
    expect((await post('/api/me/pay', { maximum: 200 })).status).toBe(200);
    expect((await setup()).automatic).toMatchObject({ state: 'off', maximum: 200 });
    const id = await posted(50);
    await comment(id, payComment(id, 50));
    expect(taken(), 'no request charges the saved method').toEqual([]);
    expect(await stateOf(id)).toBe('no-maximum');
    expect(await toolSays(id)).toBe('owner');
    expect((await bounty(id)).pay_on_merge.reasons.join(' ')).toContain('Automatic payment is off. Nothing was charged.');
  });

  // Must fail on c1b87c99: the same after automatic payment was on and turned off with the maximum of 200.
  it('b: after being on and turned off with a maximum of 200, a pay comment charges nothing', async () => {
    await solver(provider); await leftover(provider);
    expect((await post('/api/me/pay', { automatic: true, maximum: 200 })).status).toBe(200);
    expect((await post('/api/me/pay', { automatic: false })).status).toBe(200);
    expect((await setup()).automatic).toMatchObject({ state: 'off', maximum: 200 });
    const id = await posted(50);
    await comment(id, payComment(id, 50));
    expect(taken()).toEqual([]);
    expect(await stateOf(id)).toBe('no-maximum');
    expect(await toolSays(id)).toBe('owner');
  });

  // Must fail on c1b87c99: the refused comment is charged on the next read, or the new one is charged twice.
  it('c: turning automatic payment on, a NEW pay comment charges once; the refused one is never charged later', async () => {
    await solver(provider); await leftover(provider);
    expect((await post('/api/me/pay', { automatic: true, maximum: 200 })).status).toBe(200);
    expect((await post('/api/me/pay', { automatic: false })).status).toBe(200);
    const id = await posted(50);
    await comment(id, payComment(id, 50));
    expect(taken()).toEqual([]);
    expect((await post('/api/me/pay', { automatic: true })).status).toBe(200);
    await read(); await settle();
    expect(taken(), 'the refused comment is not charged now').toEqual([]);
    await comment(id, payComment(id, 50));
    expect(taken(), 'the new comment charges once').toEqual([50]);
    expect(await stateOf(id)).toBe('paid');
  });

  // Passes on c1b87c99 already: one click never depended on automatic payment. Kept so it stays true.
  it('d: with automatic payment off, one click still opens the provider\'s page for the bounty', async () => {
    await solver(provider); await leftover(provider);
    expect((await post('/api/me/pay', { maximum: 200 })).status).toBe(200);
    const id = await posted(50);
    await landed(id);
    const view = await get(`/api/b/${id}/payment`, owner);
    expect(view[provider === 'stripe' ? 'can_pay' : 'can_pay_paypal']).toBe(true);
    const click = await post(`/api/b/${id}/${provider === 'stripe' ? 'pay' : 'pay-paypal'}`, {});
    expect(click.status).toBe(200);
    expect(provider === 'stripe' ? [...stripe.sessions.values()].at(-1)!.amount_total / 100 : Number(paypal.orders.at(-1)!.amount)).toBe(50);
  });

  // Must fail on c1b87c99: the tool answers 'automatic' or charges while off; it must say the owner pays.
  it('e: checkedPaying answers owner for a pay comment refused while automatic payment is off, with a maximum or without one', async () => {
    await solver(provider); await leftover(provider);
    const without = await posted(50);
    await comment(without, payComment(without, 50));
    expect(await toolSays(without)).toBe('owner');
    expect((await post('/api/me/pay', { maximum: 200 })).status).toBe(200);
    const withMaximum = await posted(60);
    await comment(withMaximum, payComment(withMaximum, 60));
    expect(await toolSays(withMaximum)).toBe('owner');
    expect(taken()).toEqual([]);
  });
});
