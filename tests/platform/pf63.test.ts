// PF63: the reward the board first read is the one promised. An edit to the issue afterwards never changes what is charged:
// not on merge, not by a click, through Stripe or PayPal. Every test edits the issue through the GitHub stand-in and reads it
// with the real refresh, then looks at what the payment stand-ins were asked for.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { settleCharges } from '../../packages/box-platform/src/charge.js';
import { listIssue } from '../../packages/box-platform/src/listing.js';
import { settlePayPal } from '../../packages/box-platform/src/paypal-pay.js';
import type { StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { PayPalStandin } from './paypal-standin.js';
import { StripeStandin } from './stripe-standin.js';
import { MINUTE, NOW, refreshUntilDone, rig, type Rig } from './support.js';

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
  const response = await handle(new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: `__Host-board_session=${owner}` }, body: JSON.stringify(body) }), r.env);
  return { status: response.status, body: await response.json() as any };
};
const click = (provider: Provider, body: object = {}) => post(`/api/b/${ID}/${provider === 'stripe' ? 'pay' : 'pay-paypal'}`, body);
const bounty = async () => (await get(`/api/b/${ID}`)).bounty;
const stored = async () => (await r.env.DB.prepare('SELECT amount FROM bounties WHERE id = ?').bind(ID).first<{ amount: number }>())?.amount ?? null;
/** Every amount, in dollars, a provider was asked to take: charges and open pages alike. */
const asked = () => [...stripe.intents.map(intent => intent.amount / 100), ...[...stripe.sessions.values()].filter(page => page.status === 'open').map(page => page.amount_total / 100), ...paypal.orders.map(order => Number(order.amount))];

/** The next scheduled read of GitHub, then the next look at what is due. */
async function read(): Promise<void> { r.clock.at += 20 * MINUTE; await refreshUntilDone(r); }
async function settle(): Promise<void> { for (let turn = 0; turn < 3; turn++) { await settleCharges(r.env); await settlePayPal(r.env); r.clock.at += 10 * MINUTE; } }
async function edit(amount: number): Promise<void> { issue.amount = amount; await read(); }
const merge = () => { issue.pulls![0] = { ...issue.pulls![0]!, state: 'closed', merged_at: new Date(r.clock.at).toISOString() }; };

/** One saved method, the maximum set at `approved`, and a solver who can be paid by that provider. */
async function owned(provider: Provider, approved: number): Promise<void> {
  const db = r.env.DB;
  if (provider === 'stripe') {
    stripe.accounts.set('acct_solver', { charges_enabled: true });
    await db.prepare(`INSERT INTO pay_settings (github_id, customer_id, payment_method, limit_per_bounty) VALUES (?, 'cus_owner', 'pm_owner', ?)`).bind(OWNER.github_id, approved).run();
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
  issue = { id: ID, repository: REPO, number: 1, title: 'Fix it', task: 'Fix it.', poster: OWNER.login, amount: PROMISED, createdAt: at(-1), pulls: [{ number: 7, author: SOLVER.login, state: 'open', created_at: at(1), landed: false }] };
  r.standin.issues.push(issue);
  owner = 'session-owner';
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(owner)))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  await r.env.DB.prepare('INSERT INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)').bind(digest, OWNER.github_id, OWNER.login, NOW + 86400000 * 10).run();
  await read();
  expect(await stored()).toBe(PROMISED);
  issue.pulls![0]!.landed = true;
});
afterEach(async () => { await stripe.stop(); await paypal.stop(); await r.close(); });

describe.each(['stripe', 'paypal'] as const)('PF63 through %s', provider => {
  it('an unedited reward still pays on merge, once', async () => {
    await owned(provider, PROMISED);
    merge(); await read(); await settle();
    expect(asked()).toEqual([PROMISED]);
    expect((await get(`/api/b/${ID}/payment`)).payment.recorded_paid).toMatchObject({ source: provider, amount: PROMISED });
  });

  it('an unedited reward still opens the one-click page at that reward, and the click needs no extra answer', async () => {
    await owned(provider, EDITED);
    merge(); await read();
    expect((await click(provider)).body.url).toBeTypeOf('string');
    expect(asked()).toEqual([PROMISED]);
    expect((await bounty()).reward_changed).toBeNull();
  });

  it.each(['before', 'after'] as const)('an edit %s the merge to exactly the approved amount charges nothing on merge', async when => {
    await owned(provider, EDITED);
    if (when === 'before') { await edit(EDITED); merge(); await read(); } else { merge(); await read(); await edit(EDITED); }
    await settle();
    expect(asked()).toEqual([]);
    expect(await stored()).toBe(PROMISED);
  });

  it('an edit away from the approved amount stops the automatic charge, says so, and an edit back lets it run, once', async () => {
    await owned(provider, PROMISED);
    await edit(EDITED); merge(); await read(); await settle();
    expect(asked()).toEqual([]);
    const seen = await bounty();
    expect(seen).toMatchObject({ amount: PROMISED, reward_changed: { promised: PROMISED, issue: EDITED }, pays_on_merge: false });
    expect(seen.pay_on_merge.will_pay).toBe(false);
    expect(seen.pay_on_merge.reasons.join(' ')).toContain(`$${EDITED}`);
    await edit(PROMISED);
    expect((await bounty()).reward_changed).toBeNull();
    await settle();
    expect(asked()).toEqual([PROMISED]);
  });

  it('a click on an edited bounty charges nothing until the owner names one of the two amounts', async () => {
    await owned(provider, EDITED);
    merge(); await edit(EDITED);
    for (const body of [{}, { reward: 55 }, { reward: String(EDITED) }]) {
      const refused = await click(provider, body);
      expect(refused.status, JSON.stringify(body)).toBe(409);
      expect(refused.body.error).toMatch(new RegExp(`\\$${PROMISED}\\b.*\\$${EDITED}\\b.*Nothing was charged`));
    }
    expect(asked()).toEqual([]);
  });

  it.each([PROMISED, EDITED])('the owner\'s explicit choice of $%i is what is paid and recorded, once', async chosen => {
    await owned(provider, EDITED);
    merge(); await edit(EDITED);
    const view = await get(`/api/b/${ID}/payment`, owner);
    expect(view.reward_changed).toEqual({ promised: PROMISED, issue: EDITED });
    expect(view[provider === 'stripe' ? 'can_pay' : 'can_pay_paypal']).toBe(true);
    expect((await click(provider, { reward: chosen })).body.url).toBeTypeOf('string');
    expect(asked()).toEqual([chosen]);
    if (provider === 'stripe') stripe.payPage([...stripe.sessions.keys()].at(-1)!); else paypal.approve(paypal.orders.at(-1)!.id);
    expect((await get(`/api/b/${ID}/payment`, owner)).payment.recorded_paid).toMatchObject({ source: provider, amount: chosen });
    await settle(); await edit(PROMISED); await settle();
    expect((await click(provider, { reward: PROMISED })).status).toBe(409);
    expect(provider === 'stripe' ? stripe.charged().map(intent => intent.amount / 100) : paypal.captures.length).toEqual(provider === 'stripe' ? [chosen] : 1);
  });

  it('changing the choice leaves only the last page payable', async () => {
    await owned(provider, EDITED);
    merge(); await edit(EDITED);
    await click(provider, { reward: EDITED });
    await click(provider, { reward: PROMISED });
    if (provider === 'stripe') expect(asked()).toEqual([PROMISED]);
    else {
      paypal.approve(paypal.orders[0]!.id); await settle();
      expect(paypal.captures).toEqual([]);
      paypal.approve(paypal.orders[1]!.id); await settle();
      expect(paypal.captures).toEqual([paypal.orders[1]!.id]);
    }
  });

  it('the board does not take an amount the issue no longer says: a stale choice is refused', async () => {
    await owned(provider, EDITED);
    merge(); await edit(EDITED); await edit(PROMISED);
    expect((await click(provider, { reward: EDITED })).status).toBe(409);
    expect(asked()).toEqual([]);
  });

  it('the pay comment pays the promised amount and never the edited one', async () => {
    await owned(provider, EDITED);
    merge(); await edit(EDITED);
    issue.comments = [{ login: OWNER.login, association: 'OWNER', created_at: new Date(r.clock.at).toISOString(), body: `omakase pay ${ID} $${EDITED} to @${SOLVER.login}` }];
    await read(); await settle();
    expect(asked()).toEqual([]);
    issue.comments.push({ login: OWNER.login, association: 'OWNER', created_at: new Date(r.clock.at).toISOString(), body: `omakase pay ${ID} $${PROMISED} to @${SOLVER.login}` });
    await read(); await settle();
    expect(asked()).toEqual([PROMISED]);
  });

  it('taking the bounty off the board with a $0 edit does not reset the promise', async () => {
    await owned(provider, EDITED);
    merge(); await edit(0);
    expect(await stored()).toBeNull();
    await edit(EDITED); await settle();
    expect(await stored()).toBe(PROMISED);
    expect(asked()).toEqual([]);
    expect((await bounty()).reward_changed).toEqual({ promised: PROMISED, issue: EDITED });
  });

  it('a paid bounty taken off the board and put back is still paid', async () => {
    await owned(provider, PROMISED);
    merge(); await read(); await settle();
    expect(asked()).toEqual([PROMISED]);
    // The provider's own memory must not be what saves it: a search that finds nothing, and keys that have expired.
    stripe.intents.length = 0; (stripe as unknown as { keys: Map<string, unknown> }).keys.clear();
    paypal.orders.length = 0; (paypal as unknown as { byRequest: Map<string, unknown> }).byRequest.clear();
    await edit(0); await edit(PROMISED); await settle();
    expect(asked()).toEqual([]);
    expect((await get(`/api/b/${ID}/payment`)).payment.recorded_paid).toMatchObject({ source: provider, amount: PROMISED });
  });

  it('a bounty the board held before this change is read as it stands, and keeps paying on merge', async () => {
    await owned(provider, PROMISED);
    // A row as the released board leaves it: the amount, and nothing this change added.
    await r.env.DB.prepare(`DELETE FROM meta WHERE key LIKE 'reward_%'`).run();
    merge(); await read(); await settle();
    expect(asked()).toEqual([PROMISED]);
  });

  it('a charge already started is only looked up, never made, while the amounts disagree', async () => {
    await owned(provider, PROMISED);
    merge(); await edit(EDITED);
    await r.env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, provider, at, origin) VALUES (?, 'charging', 7, ?, ?, ?, ?, ?, ?, 'merge')`)
      .bind(ID, SOLVER.login, provider === 'stripe' ? 'acct_solver' : 'SOLVERPAYPAL1', PROMISED, provider === 'stripe' ? 'pm_owner' : 'VAULT1', provider === 'stripe' ? null : 'paypal', r.clock.at - 5 * MINUTE).run();
    await settle();
    expect(asked()).toEqual([]);
  });
});

describe('PF63: what is said and kept', () => {
  it('the feed and the detail state both amounts while they differ, and only then', async () => {
    expect((await get('/bounties.json')).bounties[0].reward).toEqual({ amount: PROMISED, currency: 'USD', paid: expect.any(String) });
    await edit(EDITED);
    expect((await get('/bounties.json')).bounties[0].reward).toMatchObject({ amount: PROMISED, issue_amount: EDITED });
    expect((await get(`/bounties/${ID}.json`)).bounty.reward).toMatchObject({ amount: PROMISED, issue_amount: EDITED });
  });

  it('an approved prepared bounty whose issue is edited is stopped too, though the board takes nothing else from that issue', async () => {
    await r.env.DB.prepare(`UPDATE bounties SET approval = 'comment', approval_at = ?, approved_amount = amount, merge_consent = 1 WHERE id = ?`).bind(at(1), ID).run();
    await edit(EDITED);
    expect(await bounty()).toMatchObject({ amount: PROMISED, reward_changed: { promised: PROMISED, issue: EDITED }, pays_on_merge: false });
  });

  it('a listed bounty whose issue gains another figure keeps its own amount and says so', async () => {
    // A listed bounty's id is public, so anyone who can edit its issue could write a block that names it.
    const plain: StandinIssue = { id: 'plain-2', repository: REPO, number: 2, plain: true, title: 'Plain', task: 'Plain.', poster: OWNER.login, amount: 0, createdAt: at(0) };
    r.standin.issues.push(plain);
    const listed = await listIssue(r.env, OWNER, `https://github.com/${REPO}/issues/2`, PROMISED, r.clock.at) as { id: string };
    Object.assign(plain, { id: listed.id, plain: false, amount: EDITED });
    await read();
    const row = await r.env.DB.prepare('SELECT amount FROM bounties WHERE id = ?').bind(listed.id).first<{ amount: number }>();
    expect(row?.amount).toBe(PROMISED);
    expect((await get(`/api/b/${listed.id}`)).bounty.reward_changed).toEqual({ promised: PROMISED, issue: EDITED });
  });

  it.each([['still listed', EDITED], ['already off the board', 0]])('a repository gone private leaves nothing of its rewards, keeps its payment record and shows neither: %s', async (_name, amount) => {
    await owned('stripe', PROMISED);
    merge(); await read(); await settle();
    expect(asked()).toEqual([PROMISED]);
    await edit(amount);
    expect((await r.env.DB.prepare(`SELECT key FROM meta WHERE key LIKE 'reward_%'`).all()).results).toHaveLength(1);
    expect((await r.env.DB.prepare('SELECT state FROM charges').all()).results).toHaveLength(1);
    r.standin.repositories.get(REPO)!.visibility = 'private';
    await read();
    expect((await r.env.DB.prepare(`SELECT key FROM meta WHERE key LIKE 'reward_%'`).all()).results).toEqual([]);
    expect((await r.env.DB.prepare('SELECT bounty_id, state, amount FROM charges').all()).results).toEqual([{ bounty_id: ID, state: 'paid', amount: PROMISED }]);
    for (const path of [`/api/b/${ID}`, `/api/b/${ID}/payment`, `/bounties/${ID}.json`]) expect((await handle(new Request(`${ORIGIN}${path}`), r.env)).status, path).toBe(404);
  });
});

// 4b: a hand record names the reward the owner chose, the posted or the present one, and nothing else.
describe('PF63: a hand record keeps the reward the owner chose', () => {
  const recorded = async () => (await r.env.DB.prepare('SELECT amount, withdrawn FROM paid_clicks WHERE bounty_id = ?').bind(ID).all()).results;
  it('records the present reward the owner chose as that amount', async () => {
    merge(); await edit(EDITED);
    const answer = await post(`/api/b/${ID}/paid`, { to: SOLVER.login, reward: EDITED });
    expect(answer.status).toBe(200);
    expect(await recorded()).toEqual([{ amount: EDITED, withdrawn: 0 }]);
  });
  it('refuses any other amount, and saves nothing', async () => {
    merge(); await edit(EDITED);
    for (const reward of [55, String(EDITED), 0]) {
      const refused = await post(`/api/b/${ID}/paid`, { to: SOLVER.login, reward });
      expect(refused.status, JSON.stringify(reward)).toBe(400);
      expect(refused.body.error).toContain(`$${PROMISED} or $${EDITED}`);
    }
    expect(await recorded()).toEqual([]);
  });
});

// 4b: an issue with no reward, or a fraction of a dollar, is no amount the owner can record.
describe('PF63: a changed reward of no dollars is no payable amount', () => {
  it('an issue that says $0 is never recorded: only the posted amount is named', async () => {
    merge(); await edit(EDITED);
    await r.env.DB.prepare(`UPDATE meta SET value = ? WHERE key = ?`).bind('0', `reward_changed/${ID}`).run();
    for (const reward of [0, EDITED]) {
      const refused = await post(`/api/b/${ID}/paid`, { to: SOLVER.login, reward });
      expect(refused.status, String(reward)).toBe(400);
      expect(refused.body.error).toBe(`The amount must be $${PROMISED}. Nothing changed.`);
    }
    expect((await r.env.DB.prepare('SELECT amount FROM paid_clicks WHERE bounty_id = ?').bind(ID).all()).results).toEqual([]);
  });
});
