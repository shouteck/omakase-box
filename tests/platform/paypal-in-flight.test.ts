// PayPal payments that were started before automatic payment became Stripe-only. A PayPal order that is still open is
// followed to its end by the same code as a one-click order, and a PayPal charge with no order can never be retried.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { settleCharges } from '../../packages/box-platform/src/charge.js';
import { settlePayPal } from '../../packages/box-platform/src/paypal-pay.js';
import { type StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { PayPalStandin } from './paypal-standin.js';
import { StripeStandin } from './stripe-standin.js';
import { MINUTE, NOW, type Rig, refreshUntilDone, rig } from './support.js';

const OWNER = 'example-mara';
const OWNER_ID = 8001;
const SOLVER = 'example-quill';
const SOLVER_ID = 7001;
const REPOSITORY = 'example-org/ledger';
const ID = 'bt-00000000000b';
const PAYER = 'SOLVERPAYPAL1';
const after = new Date(NOW + 5 * MINUTE).toISOString();

let r: Rig;
let p: PayPalStandin;
let s: StripeStandin;
let env: Rig['env'];

const issue = (): StandinIssue => ({
  id: ID, repository: REPOSITORY, number: 1, title: 'Fix it', task: 'Fix it.', poster: OWNER, amount: 45, createdAt: new Date(NOW - MINUTE).toISOString(), state: 'closed', closedAt: after,
  pulls: [{ number: 7, author: SOLVER, state: 'closed', merged_at: after, created_at: new Date(NOW).toISOString() }]
});

async function merged(): Promise<void> {
  r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
  r.standin.accountIds.set(OWNER, OWNER_ID);
  r.standin.issues = [issue()];
  r.clock.at = NOW + 10 * MINUTE;
  await refreshUntilDone(r);
}
const stateOf = async () => (await env.DB.prepare('SELECT state FROM charges WHERE bounty_id = ?').bind(ID).first<{ state: string }>())?.state ?? null;

beforeEach(async () => {
  r = await rig();
  p = new PayPalStandin();
  s = new StripeStandin();
  env = { ...r.env, PAYPAL_CLIENT_ID: 'standin-id', PAYPAL_SECRET: 'standin-word', PAYPAL_WEBHOOK_ID: 'standin-hook', PAYPAL_API: await p.start(), PAYPAL_WEB: 'https://www.sandbox.paypal.test', STRIPE_SECRET_KEY: 'standin-key', STRIPE_API: await s.start() };
  await env.DB.prepare('INSERT INTO paypal_accounts (github_id, payer_id, at) VALUES (?, ?, ?)').bind(SOLVER_ID, PAYER, NOW).run();
});
afterEach(async () => { await p.stop(); await s.stop(); await r.close(); });

describe('PayPal payments started before the change', () => {
  it('an open order started from a saved PayPal is followed to paid once the owner approves it on PayPal, and is captured once', async () => {
    await merged();
    p.orders.push({ id: 'ORDERVAULT1', status: 'PAYER_ACTION_REQUIRED', request: null, payee: PAYER, amount: '45.00', custom_id: ID, capture: null });
    await env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, payment_intent, provider, at, origin) VALUES (?, 'owner-paying', 7, ?, ?, 45, 'VAULT1', 'ORDERVAULT1', 'paypal', ?, 'merge')`)
      .bind(ID, SOLVER, PAYER, NOW).run();
    r.clock.at = NOW + 2 * MINUTE;
    await settlePayPal(env);
    expect(await stateOf()).toBe('owner-paying');
    expect(p.captures).toEqual([]);
    p.approve('ORDERVAULT1');
    await settlePayPal(env);
    expect(await stateOf()).toBe('paid');
    expect(p.captures).toEqual(['ORDERVAULT1']);
    await settlePayPal(env);
    expect(p.captures).toEqual(['ORDERVAULT1']);
  });

  it('a PayPal charge started from a saved PayPal with no order is never retried, and creates no order', async () => {
    await merged();
    await env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, payment_intent, provider, at, origin) VALUES (?, 'charging', 7, ?, ?, 45, 'VAULT1', NULL, 'paypal', ?, 'merge')`)
      .bind(ID, SOLVER, PAYER, NOW).run();
    r.clock.at = NOW + 60 * MINUTE;
    await settleCharges(env);
    await settlePayPal(env);
    expect(p.orders).toEqual([]);
    expect(p.captures).toEqual([]);
    expect(s.calls).toEqual([]);
    expect(await stateOf()).toBe('charging');
  });
});
