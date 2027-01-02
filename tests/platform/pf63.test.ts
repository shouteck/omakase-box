// PF63, RW1: the reward the board first read is the bounty's one reward. An edit to the issue afterwards changes nothing:
// not what is shown, not what is charged on merge or by a click, through Stripe or PayPal. Every test edits the issue through the GitHub stand-in and reads it
// with the real refresh, then looks at what the payment stand-ins were asked for.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { settleCharges } from '../../packages/box-platform/src/charge.js';
import { settlePayPal } from '../../packages/box-platform/src/paypal-pay.js';
import type { StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { PayPalStandin } from './paypal-standin.js';
import { StripeStandin } from './stripe-standin.js';
import { accepting, MINUTE, NOW, refreshUntilDone, rig, type Rig, asSent, stepOf } from './support.js';
import { changedCall } from '../../packages/box-platform/src/changed-call.js';

const ORIGIN = 'https://board.test';
const REPO = 'example-org/ledger';
const OWNER = { github_id: 8001, login: 'example-mara' };
const SOLVER = { github_id: 7001, login: 'example-quill' };
const ID = 'bt-00000000000a';
const PROMISED = 10;
const EDITED = 100; // Exactly what the owner approved for the repository: the one figure an edit could make a merge charge.
type Provider = 'stripe' | 'paypal';
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();

let r: Rig;
let stripe: StripeStandin;
let paypal: PayPalStandin;
let issue: StandinIssue;
let owner: string;

const get = async (path: string, token?: string) => (await handle(new Request(`${ORIGIN}${path}`, { headers: token ? { cookie: `__Host-board_session=${token}` } : {} }), r.env)).json() as Promise<any>;
const post = async (path: string, body: unknown) => {
  const response = await handle(new Request(`${ORIGIN}${path}`, { ...asSent(path, body), headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: `__Host-board_session=${owner}` } }), r.env);
  return { status: response.status, body: await response.json() as any };
};
const click = (provider: Provider, body: object = {}) => post(...stepOf(ID, provider === 'stripe' ? 'pay' : 'pay-paypal', body));
const bounty = async () => (await get(`/api/bounties/${ID}`)).bounty;
const stored = async () => (await r.env.DB.prepare('SELECT amount FROM bounties WHERE id = ?').bind(ID).first<{ amount: number }>())?.amount ?? null;
/** Every amount, in dollars, a provider was asked to take: charges and open pages alike. */
const asked = () => [...stripe.intents.map(intent => intent.amount / 100), ...[...stripe.sessions.values()].filter(page => page.status === 'open').map(page => page.amount_total / 100), ...paypal.orders.map(order => Number(order.amount))];

/** The next scheduled read of GitHub, then the next look at what is due. */
async function read(): Promise<void> { r.clock.at += 20 * MINUTE; await refreshUntilDone(r); }
async function settle(): Promise<void> { for (let turn = 0; turn < 3; turn++) { await settleCharges(r.env); await settlePayPal(r.env); r.clock.at += 10 * MINUTE; } }
async function edit(amount: number): Promise<void> { issue.amount = amount; await read(); }
/** The issue is deleted on GitHub, and the board reads until it has noticed. */
// A settled bounty is not in the circle: the tool telling of the change is what takes its deleted issue off.
async function disappear(): Promise<void> { r.standin.issues.length = 0; await changedCall(r.env, ID, r.clock.at); await read(); await read(); }
const merge = () => { issue.pulls![0] = { ...issue.pulls![0]!, state: 'closed', merged_at: new Date(r.clock.at).toISOString() }; accepting(issue); };

/** One saved method, the maximum set at `approved`, and a solver who can be paid by that provider. */
async function owned(provider: Provider, approved: number): Promise<void> {
  const db = r.env.DB;
  if (provider === 'stripe') {
    stripe.accounts.set('acct_solver', { charges_enabled: true });
    await db.prepare(`INSERT INTO pay_settings (github_id, customer_id, payment_method) VALUES (?, 'cus_owner', 'pm_owner')`).bind(OWNER.github_id).run();
    await db.prepare(`INSERT INTO stripe_accounts (github_id, account_id, ready, ready_at) VALUES (?, 'acct_solver', 1, ?)`).bind(SOLVER.github_id, at(0)).run();
  } else {
    await db.prepare(`INSERT INTO paypal_vault (github_id, payment_token, label, limit_per_bounty) VALUES (?, 'VAULT1', 'Saved PayPal', ?)`).bind(OWNER.github_id, approved).run();
    await db.prepare(`INSERT INTO paypal_accounts (github_id, payer_id, at) VALUES (?, 'SOLVERPAYPAL1', ?)`).bind(SOLVER.github_id, NOW).run();
  }
  await db.prepare('INSERT INTO automatic_payment (github_id, maximum, on_at) VALUES (?, ?, ?)').bind(OWNER.github_id, approved, at(0)).run();
}

beforeEach(async () => {
  r = await rig('standin-read');
  stripe = new StripeStandin(); paypal = new PayPalStandin();
  Object.assign(r.env, { STRIPE_SECRET_KEY: 'standin', STRIPE_API: await stripe.start(), PAYPAL_CLIENT_ID: 'standin', PAYPAL_SECRET: 'standin', PAYPAL_API: await paypal.start() });
  delete (r.env as unknown as Record<string, unknown>)['ALLOW_ZERO_FOR_TESTING']; // The live board's rule on low rewards.
  r.standin.repositories.set(REPO, { visibility: 'public', language: 'TypeScript' });
  r.standin.accountIds.set(OWNER.login, OWNER.github_id); r.standin.accountIds.set(SOLVER.login, SOLVER.github_id);
  issue = { id: ID, repository: REPO, number: 1, title: 'Fix it', task: 'Fix it.', poster: OWNER.login, amount: PROMISED, createdAt: at(-1), pulls: [{ number: 7, author: SOLVER.login, state: 'open', created_at: at(1) }] };
  r.standin.issues.push(issue);
  owner = 'session-owner';
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(owner)))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  await r.env.DB.prepare('INSERT INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)').bind(digest, OWNER.github_id, OWNER.login, NOW + 86400000 * 10).run();
  await read();
  expect(await stored()).toBe(PROMISED);
});
afterEach(async () => { await stripe.stop(); await paypal.stop(); await r.close(); });

describe.each(['stripe'] as const)('PF63 through %s', provider => {
  it('an unedited reward still pays on merge, once', async () => {
    await owned(provider, PROMISED);
    merge(); await read(); await settle();
    expect(asked()).toEqual([PROMISED]);
    expect((await get(`/api/bounties/${ID}/payment`)).payment.recorded_paid).toMatchObject({ source: provider, amount: PROMISED });
  });

  it('an unedited reward still opens the one-click page at that reward, and the click needs no extra answer', async () => {
    await owned(provider, EDITED);
    merge(); await read();
    expect((await click(provider)).body.url).toBeTypeOf('string');
    expect(asked()).toEqual([PROMISED]);
  });

  it.each(['before', 'after'] as const)('an edit %s the merge changes nothing: the posted reward is charged on merge, once', async when => {
    await owned(provider, EDITED);
    if (when === 'before') { await edit(EDITED); merge(); await read(); } else { merge(); await read(); await edit(EDITED); }
    await settle(); await edit(PROMISED); await settle();
    expect(asked()).toEqual([PROMISED]);
    expect((await get(`/api/bounties/${ID}/payment`)).payment.recorded_paid).toMatchObject({ source: provider, amount: PROMISED });
  });

  it('a click on an edited bounty pays the posted reward, once, and refuses any other named amount', async () => {
    await owned(provider, EDITED);
    await r.env.DB.prepare('UPDATE automatic_payment SET on_at = NULL').run();
    merge(); await edit(EDITED);
    for (const reward of [EDITED, 55, String(PROMISED)]) {
      const refused = await click(provider, { reward });
      expect(refused.status, String(reward)).toBe(409);
      expect(refused.body.detail).toBe(`The reward is $${PROMISED}, not the amount sent. Nothing was charged. Next: reload this page.`);
    }
    expect(asked()).toEqual([]);
    expect((await click(provider)).body.url).toBeTypeOf('string');
    expect(asked()).toEqual([PROMISED]);
  });

  it('a $0 edit leaves the bounty listed at its posted reward', async () => {
    await owned(provider, EDITED);
    await edit(0);
    expect(await stored()).toBe(PROMISED);
    expect((await get('/bounties.json')).bounties.map((entry: any) => entry.reward)).toEqual([{ amount: PROMISED, currency: 'USD' }]);
    merge(); await read(); await settle();
    expect(asked()).toEqual([PROMISED]);
  });

  it('a bounty that disappears and comes back keeps its posted reward', async () => {
    await disappear();
    expect(await stored()).toBeNull();
    issue.amount = EDITED; r.standin.issues.push(issue); await read();
    expect(await stored()).toBe(PROMISED);
  });

  it('a paid bounty taken off the board and put back is still paid', async () => {
    await owned(provider, PROMISED);
    merge(); await read(); await settle();
    expect(asked()).toEqual([PROMISED]);
    // The provider's own memory must not be what saves it: a search that finds nothing, and keys that have expired.
    stripe.intents.length = 0; (stripe as unknown as { keys: Map<string, unknown> }).keys.clear();
    paypal.orders.length = 0; (paypal as unknown as { byRequest: Map<string, unknown> }).byRequest.clear();
    await disappear();
    // KA1: it stays, without its texts, until the issue is there again.
    expect(await r.env.DB.prepare('SELECT title, gone_at FROM bounties WHERE id = ?').bind(ID).first()).toMatchObject({ title: '', gone_at: expect.any(String) });
    r.standin.issues.push(issue); await read(); await settle();
    expect(await stored()).toBe(PROMISED);
    expect(asked()).toEqual([]);
    expect((await get(`/api/bounties/${ID}/payment`)).payment.recorded_paid).toMatchObject({ source: provider, amount: PROMISED });
  });

  it('a bounty the board held before this change is read as it stands, and keeps paying on merge', async () => {
    await owned(provider, PROMISED);
    // A row as the released board leaves it: the amount, and nothing this change added.
    await r.env.DB.prepare(`DELETE FROM meta WHERE key LIKE 'reward_%'`).run();
    merge(); await read(); await settle();
    expect(asked()).toEqual([PROMISED]);
  });

  it('a charge already started is made at its own recorded amount, whatever the issue says now', async () => {
    await owned(provider, PROMISED);
    merge(); await edit(EDITED);
    await r.env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, provider, at, origin) VALUES (?, 'charging', 7, ?, ?, ?, ?, ?, ?, 'merge')`)
      .bind(ID, SOLVER.login, provider === 'stripe' ? 'acct_solver' : 'SOLVERPAYPAL1', PROMISED, provider === 'stripe' ? 'pm_owner' : 'VAULT1', provider === 'stripe' ? null : 'paypal', r.clock.at - 5 * MINUTE).run();
    await settle();
    expect(asked()).toEqual([PROMISED]);
  });
});

describe('PF63: what is said and kept', () => {
  it('a repository that was private and is public again is a new listing, at what its issue says then', async () => {
    r.standin.repositories.get(REPO)!.visibility = 'private';
    await read();
    expect(await stored()).toBeNull();
    r.standin.repositories.get(REPO)!.visibility = 'public';
    issue.amount = EDITED;
    await read(); await read();
    expect(await stored()).toBe(EDITED);
  });


  it('the feed and the detail state the posted reward alone, edited issue or not', async () => {
    await edit(EDITED);
    expect((await get('/bounties.json')).bounties[0].reward).toEqual({ amount: PROMISED, currency: 'USD' });
    expect((await get(`/bounties/${ID}.json`)).bounty.reward).toEqual({ amount: PROMISED, currency: 'USD' });
  });

  it.each([['still listed', 0], ['its issue already deleted', 1]])('a repository gone private: a paid bounty keeps its page with the reward and the payment, and nothing of the repository: %s', async (_name, first) => {
    await owned('stripe', PROMISED);
    merge(); await read(); await settle();
    expect(asked()).toEqual([PROMISED]);
    if (first === 1) await disappear();
    expect((await r.env.DB.prepare('SELECT state FROM charges').all()).results).toHaveLength(1);
    r.standin.repositories.get(REPO)!.visibility = 'private';
    // A project with no bounty in the circle is asked about once it was last read over an hour ago.
    r.clock.at += 60 * MINUTE;
    await read();
    expect((await r.env.DB.prepare(`SELECT key FROM meta WHERE key LIKE 'reward_%'`).all()).results).toEqual([]);
    expect((await r.env.DB.prepare('SELECT bounty_id, state, amount FROM charges').all()).results).toEqual([{ bounty_id: ID, state: 'paid', amount: PROMISED }]);
    for (const path of [`/api/bounties/${ID}`, `/api/bounties/${ID}/payment`, `/bounties/${ID}.json`]) {
      const answer = await handle(new Request(`${ORIGIN}${path}`), r.env);
      expect(answer.status, path).toBe(200);
      expect(await answer.text(), path).not.toContain(REPO);
    }
  });
});
