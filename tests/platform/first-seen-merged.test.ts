// At the live Worker's 2 GitHub reads a run, a pull request list that took a run's last read was marked read, and the landing
// check and the payment comments after it never had a turn. Both stand-ins.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { settleCharges } from '../../packages/box-platform/src/charge.js';
import { settlePayPal } from '../../packages/box-platform/src/paypal-pay.js';
import { refresh } from '../../packages/box-platform/src/refresh.js';
import type { StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { PayPalStandin } from './paypal-standin.js';
import { StripeStandin } from './stripe-standin.js';
import { MINUTE, NOW, rig, type Rig } from './support.js';

const REPO = 'owner/project';
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();
const idOf = (n: number) => `bt-${String(n).repeat(12)}`;
let r: Rig;
let stripe: StripeStandin;
let paypal: PayPalStandin;

beforeEach(async () => {
  r = await rig('standin-read'); stripe = new StripeStandin(); paypal = new PayPalStandin();
  Object.assign(r.env, { STRIPE_SECRET_KEY: 'standin', STRIPE_API: await stripe.start(), PAYPAL_CLIENT_ID: 'standin', PAYPAL_SECRET: 'standin', PAYPAL_API: await paypal.start() });
  r.standin.repositories.set(REPO, { visibility: 'public', language: 'TypeScript' });
  r.standin.accountIds.set('owner', 8001); r.standin.accountIds.set('solver', 7001);
});
afterEach(async () => { await stripe.stop(); await paypal.stop(); await r.close(); });

/** The Worker's own run, once a minute. */
async function minutes(count: number, until: () => boolean = () => false): Promise<number> {
  for (let turn = 0; turn < count; turn += 1) {
    if (until()) return turn;
    r.clock.at += MINUTE;
    expect((await refresh({ ...r.env, tickReads: 2, closedStaleMs: 60 * MINUTE })).requests).toBeLessThanOrEqual(2);
    await settleCharges(r.env); await settlePayPal(r.env);
  }
  return count;
}
const merged = (n: number, closed: boolean): StandinIssue => ({ id: idOf(n), repository: REPO, number: 20 + n, title: `Posted ${n}`, task: 'Do it', poster: 'owner', amount: 45, createdAt: at(1), state: closed ? 'closed' : 'open', ...(closed ? { closed_at: at(5) } : {}), events: [],
  pulls: [{ number: 40 + n, author: 'solver', state: 'closed', merged_at: at(5), created_at: at(2), landed: true }] });

describe.each(['stripe', 'paypal'] as const)('a pull request first seen merged: %s', rail => {
  const count = () => (rail === 'stripe' ? stripe.charged() : paypal.captures).length;
  const save = async (on: boolean) => {
    const db = r.env.DB;
    if (rail === 'stripe') {
      stripe.accounts.set('acct_solver', { charges_enabled: true });
      await db.prepare(`INSERT INTO pay_settings (github_id, customer_id, payment_method, limit_per_bounty) VALUES (8001, 'cus_owner', 'pm_owner', 45)`).run();
      await db.prepare(`INSERT INTO stripe_accounts (github_id, account_id, ready, ready_at) VALUES (7001, 'acct_solver', 1, ?)`).bind(at(0)).run();
    } else {
      await db.prepare(`INSERT INTO paypal_vault (github_id, payment_token, label, limit_per_bounty) VALUES (8001, 'VAULT1', 'Saved PayPal', 45)`).run();
      await db.prepare(`INSERT INTO paypal_accounts (github_id, payer_id, at) VALUES (7001, 'SOLVERPAYPAL1', ?)`).bind(NOW).run();
    }
    await db.prepare('INSERT INTO automatic_payment (github_id, maximum, on_at) VALUES (8001, 45, ?)').bind(on ? at(0) : null).run();
  };

  it.each([['open', 1], ['closed', 1], ['open', 2], ['closed', 2], ['open', 3], ['closed', 3]] as const)('its landing is confirmed and it is paid once: issue %s, %i on the board', async (state, bounties) => {
    await save(true); r.clock.at += 20 * MINUTE;
    for (let n = 1; n <= bounties; n += 1) r.standin.issues.push(merged(n, state === 'closed'));
    await minutes(180, () => count() === bounties);
    expect(count()).toBe(bounties);
    await minutes(60); expect(count()).toBe(bounties);
  });

  it('a pay comment on it is read and pays once', async () => {
    await save(false); r.clock.at += 20 * MINUTE;
    const issue = merged(1, false); r.standin.issues.push(issue);
    await minutes(60);
    // The merge alone pays nothing: automatic payment is still off, and the comment is not there yet.
    expect(count()).toBe(0);
    // Automatic payment is turned on now, and the merge still pays nothing by itself.
    await r.env.DB.prepare('UPDATE automatic_payment SET on_at = ? WHERE github_id = 8001').bind(new Date(r.clock.at).toISOString()).run();
    await minutes(60);
    expect(count()).toBe(0);
    const said = new Date(r.clock.at).toISOString();
    issue.comments = [{ login: 'owner', association: 'OWNER', body: `omakase pay ${idOf(1)} $45 to @solver`, created_at: said, updated_at: said }];
    await minutes(120, () => count() > 0); await minutes(60);
    expect(count()).toBe(1);
  });

  it('a pay comment on it charges nothing while automatic payment is off', async () => {
    await save(false); r.clock.at += 20 * MINUTE;
    const issue = merged(1, false); r.standin.issues.push(issue);
    await minutes(60);
    const said = new Date(r.clock.at).toISOString();
    issue.comments = [{ login: 'owner', association: 'OWNER', body: `omakase pay ${idOf(1)} $45 to @solver`, created_at: said, updated_at: said }];
    await minutes(120, () => count() > 0); await minutes(60);
    expect(count()).toBe(0);
  });
});
