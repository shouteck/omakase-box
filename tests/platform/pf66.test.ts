// PF66: a bounty is paid once. The owner's word that they paid by hand is read just before an automatic charge, and a bounty
// has at most one page at Stripe that can still take money.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { settleCharges } from '../../packages/box-platform/src/charge.js';
import { settlePayPal } from '../../packages/box-platform/src/paypal-pay.js';
import type { StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { PayPalStandin } from './paypal-standin.js';
import { StripeStandin } from './stripe-standin.js';
import { MINUTE, NOW, refreshUntilDone, rig, type Rig } from './support.js';

const ORIGIN = 'https://board.test';
const [REPO, ID, HOUR] = ['example-org/ledger', 'bt-00000000000a', 60];
const OWNER = { id: 8001, login: 'example-mara' };
const [SOLVER, SECOND] = [{ id: 7001, login: 'example-quill' }, { id: 7002, login: 'example-rook' }];
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();

let r: Rig;
let stripe: StripeStandin;
let paypal: PayPalStandin;
let issue: StandinIssue;

const run = (sql: string, ...values: (string | number | null)[]) => r.env.DB.prepare(sql).bind(...values).run();
const row = async () => await r.env.DB.prepare('SELECT state, payment_intent FROM charges WHERE bounty_id = ?').bind(ID).first<{ state: string; payment_intent: string | null }>();
const ask = async (path: string, body?: unknown) => {
  const response = await handle(new Request(`${ORIGIN}${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: '__Host-board_session=owner' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), r.env);
  return { status: response.status, body: await response.json() as any };
};
const click = (what: 'pay' | 'pay-paypal' | 'authenticate' | 'paid', body: object = {}) => ask(`/api/b/${ID}/${what}`, body);
const comment = (body: string) => { (issue.comments ??= []).push({ login: OWNER.login, body, association: 'OWNER', created_at: new Date(r.clock.at).toISOString() }); };
const paidByHand = () => comment(`omakase paid ${ID} $45 to @${SOLVER.login}`);
/** The board's minute: what the Worker's schedule does once GitHub has been read. */
const minute = async () => { r.clock.at += MINUTE; await settleCharges(r.env); await settlePayPal(r.env); };
const later = async (minutes: number) => { r.clock.at += minutes * MINUTE; };
const pageOf = (url: string) => url.split('/').at(-1)!;
const openPages = () => [...stripe.sessions.values()].filter(session => session.status === 'open').map(session => session.id);
const taken = () => stripe.charged().length + paypal.captures.length;

async function saved(rail: 'stripe' | 'paypal'): Promise<void> {
  if (rail === 'stripe') await run(`INSERT INTO pay_settings (github_id, customer_id, payment_method, card_label) VALUES (?, 'cus_1', 'pm_1', 'visa ending 4242')`, OWNER.id);
  else await run(`INSERT INTO paypal_vault (github_id, payment_token, label, limit_per_bounty) VALUES (?, 'VAULT1', 'Saved PayPal', 100)`, OWNER.id);
  await run('INSERT INTO automatic_payment (github_id, maximum, on_at) VALUES (?, 100, ?)', OWNER.id, at(-HOUR));
}
/** The bounty merged, everything about it read from GitHub, and nothing recorded as paid. */
async function merged(...pulls: { id: number; login: string }[]): Promise<void> {
  issue = { id: ID, repository: REPO, number: 1, title: 'Fix it', task: 'Fix it.', poster: OWNER.login, amount: 45, createdAt: at(-30), state: 'closed', closedAt: at(0),
    pulls: (pulls.length === 0 ? [SOLVER] : pulls).map((who, index) => ({ number: 7 + index, author: who.login, state: 'closed' as const, merged_at: at(0), created_at: at(-20) })) };
  r.standin.issues = [issue];
  r.clock.at += 20 * MINUTE;
  await refreshUntilDone(r);
}
/** The saved card asked its owner to authenticate, and the owner opened Stripe's page for it. */
async function authenticating(): Promise<string> {
  await saved('stripe'); await merged();
  stripe.card = 'authenticate'; await minute(); stripe.card = 'ok';
  expect(await row()).toMatchObject({ state: 'owner-must-authenticate' });
  return pageOf((await click('authenticate')).body.url);
}

beforeEach(async () => {
  r = await rig('standin-read');
  stripe = new StripeStandin(); paypal = new PayPalStandin();
  Object.assign(r.env, { STRIPE_SECRET_KEY: 'standin', STRIPE_API: await stripe.start(), PAYPAL_CLIENT_ID: 'standin', PAYPAL_SECRET: 'standin', PAYPAL_API: await paypal.start() });
  await run(`UPDATE meta SET value = ? WHERE key = 'pf52_deployed_at'`, at(-1000));
  r.standin.repositories.set(REPO, { visibility: 'public', language: 'TypeScript' });
  for (const who of [OWNER, SOLVER, SECOND]) r.standin.accountIds.set(who.login, who.id);
  for (const [index, who] of [SOLVER, SECOND].entries()) {
    stripe.accounts.set(`acct_${index + 1}`, { charges_enabled: true });
    await run('INSERT INTO stripe_accounts (github_id, account_id, ready, ready_at) VALUES (?, ?, 1, ?)', who.id, `acct_${index + 1}`, at(-HOUR));
    await run('INSERT INTO paypal_accounts (github_id, payer_id, at) VALUES (?, ?, ?)', who.id, ['SOLVERPAYPAL1', 'OTHERPAYPAL22'][index]!, NOW - HOUR * MINUTE);
  }
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('owner')))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  await run('INSERT INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)', digest, OWNER.id, OWNER.login, NOW + 86400000 * 10);
});
afterEach(async () => { await stripe.stop(); await paypal.stop(); await r.close(); });

describe.each(['stripe', 'paypal'] as const)('PF66 through %s: an automatic charge reads the owner\'s word first', rail => {
  it('a payment recorded in a comment after the board last read the issue stops the charge', async () => {
    await saved(rail); await merged(); paidByHand();
    await minute();
    expect(taken()).toBe(0);
    expect((await ask(`/api/b/${ID}/payment`)).body.recorded).toMatchObject({ amount: 45 });
  });
  it('with no such comment the reward is charged once', async () => {
    await saved(rail); await merged();
    await minute(); await later(6); await minute();
    expect(taken()).toBe(1);
    expect((await row())!.state).toBe('paid');
  });
  it('GitHub not answering is not a yes: the charge waits, and goes once GitHub answers', async () => {
    await saved(rail); await merged();
    const api = r.env.GITHUB_API;
    Object.assign(r.env, { GITHUB_API: 'http://127.0.0.1:9' });
    await minute();
    expect(taken()).toBe(0);
    Object.assign(r.env, { GITHUB_API: api });
    await later(6); await minute();
    expect(taken()).toBe(1);
  });
  it('a retry after a decline reads them too', async () => {
    await saved(rail); await merged();
    stripe.card = 'declined'; paypal.vaultDeclined = true; await minute();
    expect((await row())!.state).toBe('declined');
    stripe.card = 'ok'; paypal.vaultDeclined = false; paidByHand();
    await run(rail === 'stripe' ? `UPDATE pay_settings SET payment_method = 'pm_2'` : `UPDATE paypal_vault SET payment_token = 'VAULT2'`);
    await later(6); await minute();
    expect(taken()).toBe(0);
  });
  it('a charge whose first try got no answer reads them before trying again', async () => {
    await saved(rail); await merged();
    const key = rail === 'stripe' ? 'STRIPE_API' : 'PAYPAL_API';
    const api = r.env[key];
    Object.assign(r.env, { [key]: 'http://127.0.0.1:9' }); await minute();
    expect((await row())!.state).toBe('charging');
    Object.assign(r.env, { [key]: api }); paidByHand();
    await later(3); await minute();
    expect(taken()).toBe(0);
  });
});

describe('PF66: recording a hand payment closes Stripe\'s open page', () => {
  it.each(['the page', 'a comment', 'the tool'])('recorded on %s', async where => {
    await merged();
    const page = pageOf((await click('pay')).body.url);
    if (where === 'the page') expect((await click('paid', { to: SOLVER.login })).status).toBe(200);
    if (where === 'a comment') { paidByHand(); await later(20); await refreshUntilDone(r); await minute(); }
    if (where === 'the tool') {
      await run(`INSERT INTO events (bounty_id, sha, at, type, amount, withdrawn) VALUES (?, ?, ?, 'paid', 45, 0)`, ID, 'a'.repeat(40), at(21));
      await minute();
    }
    expect(stripe.sessions.get(page)!.status).toBe('expired');
    expect((await ask(`/api/b/${ID}/payment`)).body.recorded).toMatchObject({ amount: 45 });
  });
  it('Stripe not answering at the click leaves the record, and the next minute closes the page; then nothing more is asked', async () => {
    await merged(); await click('pay');
    const api = r.env.STRIPE_API;
    Object.assign(r.env, { STRIPE_API: 'http://127.0.0.1:9' });
    expect((await click('paid', { to: SOLVER.login })).status).toBe(200);
    expect(openPages()).toHaveLength(1);
    Object.assign(r.env, { STRIPE_API: api });
    await minute();
    expect(openPages()).toEqual([]);
    const calls = stripe.calls.length;
    await minute();
    expect(stripe.calls).toHaveLength(calls);
  });
  it('a page already paid stays Stripe\'s payment', async () => {
    await merged();
    stripe.payPage(pageOf((await click('pay')).body.url));
    await click('paid', { to: SOLVER.login });
    expect(await row()).toMatchObject({ state: 'paid', payment_intent: stripe.charged()[0]!.id });
  });
  it('a page that was opening while the payment was recorded is closed, and nobody is sent to it', async () => {
    await merged();
    const real = stripe.sessions.set.bind(stripe.sessions);
    let recorded: Promise<unknown> = Promise.resolve();
    stripe.sessions.set = (key, value) => { recorded = click('paid', { to: SOLVER.login }); return real(key, value); };
    // Stripe answers the page only after the record is written.
    const prepare = r.env.DB.prepare.bind(r.env.DB);
    r.env.DB.prepare = ((sql: string) => {
      const statement = prepare(sql);
      if (!sql.startsWith('UPDATE charges SET payment_intent = ?, at = CASE')) return statement;
      return { bind: (...values: unknown[]) => { const bound = statement.bind(...values as string[]); return { ...bound, first: async () => { await recorded; return bound.first(); } }; } };
    }) as typeof r.env.DB.prepare;
    const opened = await click('pay');
    expect(opened.status).toBe(409);
    expect(opened.body.error).toContain('already recorded');
    expect(openPages()).toEqual([]);
  });
  it('withdrawing the record lets the owner open a new page', async () => {
    await merged(); await click('pay'); await click('paid', { to: SOLVER.login });
    await click('paid', { withdraw: true });
    expect((await click('pay')).status).toBe(200);
    expect(openPages()).toHaveLength(1);
  });
  it('an “omakase pay” comment written while a page is open waits; it is not used up', async () => {
    await saved('stripe'); await run('UPDATE automatic_payment SET on_at = NULL'); await merged();
    await click('pay');
    comment(`omakase pay ${ID} $45 to @${SOLVER.login}`);
    await later(20); await refreshUntilDone(r);
    expect(taken()).toBe(0);
    expect(await r.env.DB.prepare(`SELECT 1 FROM meta WHERE key LIKE 'payment_command/%'`).first()).toBeNull();
  });
  it('an order approved at PayPal after the payment was recorded is never captured', async () => {
    await merged(); await click('pay-paypal');
    await click('paid', { to: SOLVER.login });
    paypal.approve(paypal.orders[0]!.id);
    await later(2); await minute();
    expect(taken()).toBe(0);
  });
});

describe('PF66: one page at Stripe at a time', () => {
  it.each([1, 61, 5 * HOUR])('the page to authenticate a card, asked for again %s minutes later, is the same page', async minutes => {
    const page = await authenticating();
    await later(minutes);
    expect(pageOf((await click('authenticate')).body.url)).toBe(page);
    expect(openPages()).toEqual([page]);
  });
  it('once that page is paid, asking again more than an hour later records the payment and opens nothing', async () => {
    const page = await authenticating();
    stripe.payPage(page);
    await later(61);
    expect(await click('authenticate')).toMatchObject({ status: 200, body: { paid: true } });
    expect(await row()).toMatchObject({ state: 'paid', payment_intent: stripe.charged()[0]!.id });
    expect(openPages()).toEqual([]);
    expect(stripe.charged()).toHaveLength(1);
  });
  it('the owner back from that page sees it paid, ahead of Stripe\'s own message', async () => {
    stripe.payPage(await authenticating());
    await ask(`/api/b/${ID}/payment`);
    expect((await row())!.state).toBe('paid');
  });
  it('a payment already at Stripe that the board has no page for is found before another opens', async () => {
    const page = await authenticating();
    stripe.payPage(page);
    await run(`UPDATE charges SET payment_intent = 'pi_lost' WHERE bounty_id = ?`, ID);
    expect(await click('authenticate')).toMatchObject({ status: 200, body: { paid: true } });
    expect(openPages()).toEqual([]);
  });
  it('an expired page is replaced by one new page', async () => {
    const page = await authenticating();
    stripe.sessions.get(page)!.status = 'expired';
    await later(25 * HOUR);
    const next = pageOf((await click('authenticate')).body.url);
    expect(next).not.toBe(page);
    expect(openPages()).toEqual([next]);
  });
  it('a hand payment recorded meanwhile closes it, and it is not offered again', async () => {
    const page = await authenticating();
    await click('paid', { to: SOLVER.login });
    expect(stripe.sessions.get(page)!.status).toBe('expired');
    expect((await ask(`/api/b/${ID}/payment`)).body.can_authenticate).toBe(false);
    expect((await click('authenticate')).status).toBe(409);
    expect(openPages()).toEqual([]);
  });
  it('choosing another merged author closes the first one\'s page', async () => {
    await merged(SOLVER, SECOND);
    const first = pageOf((await click('pay', { to: SOLVER.login })).body.url);
    const second = pageOf((await click('pay', { to: SECOND.login })).body.url);
    expect(openPages()).toEqual([second]);
    expect(stripe.sessions.get(first)!.account).not.toBe(stripe.sessions.get(second)!.account);
  });
  it('an old page that cannot be closed stops the new one', async () => {
    await merged(SOLVER, SECOND);
    await click('pay', { to: SOLVER.login });
    stripe.expireRefused = true;
    const refused = await click('pay', { to: SECOND.login });
    expect(refused).toMatchObject({ status: 409, body: { error: expect.stringContaining('could not be closed') } });
    expect(openPages()).toHaveLength(1);
  });
});

describe.each(['stripe', 'paypal'] as const)('PF66 through %s: automatic payment off, a maximum saved, the one-click page open', rail => {
  it('an “omakase pay” comment charges nothing to the saved method, and the open page still takes the payment once', async () => {
    await saved(rail); await run('UPDATE automatic_payment SET on_at = NULL'); await merged();
    expect((await click(rail === 'stripe' ? 'pay' : 'pay-paypal')).status).toBe(200);
    const page = (await row())!.payment_intent!;
    comment(`omakase pay ${ID} $45 to @${SOLVER.login}`);
    await later(20); await refreshUntilDone(r); await minute(); await later(6); await minute();
    expect(taken()).toBe(0);
    expect(await row()).toEqual({ state: 'owner-paying', payment_intent: page });

    if (rail === 'stripe') { expect(openPages()).toEqual([page]); stripe.payPage(page); await ask(`/api/b/${ID}/payment`); }
    else { expect(paypal.orders.map(order => order.id)).toEqual([page]); paypal.approve(page); await minute(); }
    expect((await row())!.state).toBe('paid');
    await later(20); await refreshUntilDone(r); await minute(); await later(6); await minute();
    expect(taken()).toBe(1);
    expect((await row())!.state).toBe('paid');
    expect(rail === 'stripe' ? stripe.sessions.size : paypal.orders.length).toBe(1);
  });
});
