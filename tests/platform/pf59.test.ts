// PF59: one saved method and one maximum are the whole setup for automatic payment, on every bounty an owner posts with the
// tool. The maximum never lowers a reward: above it nothing is charged and the bounty stays owed. With no maximum set
// nothing is paid automatically. Every setup here goes through the owner's own routes, for both providers.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkedPaying } from '../../packages/box-bounty/pay.js';
import { handle } from '../../packages/box-platform/src/api.js';
import { settleCharges } from '../../packages/box-platform/src/charge.js';
import { paymentSetup } from '../../packages/box-platform/src/payment-setup.js';
import { settlePayPal } from '../../packages/box-platform/src/paypal-pay.js';
import type { StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { PayPalStandin } from './paypal-standin.js';
import { StripeStandin } from './stripe-standin.js';
import { MINUTE, NOW, refreshUntilDone, rig, type Rig, listDirect } from './support.js';

const ORIGIN = 'https://board.test';
const [LEDGER, LITE] = ['example-org/ledger', 'example-org/lite'];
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

/** Each provider's own page, then back to the board, as an owner does it. */
async function save(provider: Provider, maximum?: number): Promise<{ status: number; body: any }> {
  const sent = maximum === undefined ? {} : { maximum };
  if (provider === 'stripe') {
    expect((await post('/api/me/card', {})).status).toBe(200);
    stripe.sessionCustomer = (await r.env.DB.prepare('SELECT customer_id FROM pay_settings WHERE github_id = ?').bind(OWNER.github_id).first<{ customer_id: string }>())!.customer_id;
    return post('/api/me/card/saved', { session: 'cs_test_1', ...sent });
  }
  expect((await post('/api/me/paypal/vault', {})).status).toBe(200);
  return post('/api/me/paypal/vault/saved', { setup_token: 'SETUP1', ...sent });
}
/** The owner turns the switch on, as How you pay does. */
async function switchOn(maximum: number): Promise<void> {
  expect((await post('/api/me/pay', { automatic: true, maximum })).status).toBe(200);
}
/** A card saved, then the switch turned on: what an owner who wants automatic payment does. */
async function saveOn(provider: Provider, maximum: number): Promise<{ status: number; body: any }> {
  const answer = await save(provider, maximum);
  expect(answer.status).toBe(200);
  await switchOn(maximum);
  return answer;
}
/** A method saved before PF59 and no maximum set, with what was left in the old columns and the old table of repository switches. */
async function leftover(provider: Provider, limit: number | null, switches: Record<string, number> = {}): Promise<void> {
  const db = r.env.DB;
  if (provider === 'stripe') await db.prepare(`INSERT INTO pay_settings (github_id, customer_id, payment_method, card_label, limit_per_bounty) VALUES (?, 'cus_old', 'pm_old', 'visa ending 1111', ?)`).bind(OWNER.github_id, limit).run();
  else await db.prepare(`INSERT INTO paypal_vault (github_id, payment_token, label, limit_per_bounty) VALUES (?, 'VAULTOLD', 'Saved PayPal', ?)`).bind(OWNER.github_id, limit).run();
  for (const [repository, reward] of Object.entries(switches)) await db.prepare('INSERT INTO pay_repositories (github_id, repository, on_at, limit_per_bounty) VALUES (?, ?, ?, ?)').bind(OWNER.github_id, repository, at(0), reward).run();
}
async function solver(provider: Provider): Promise<void> {
  if (provider === 'stripe') {
    stripe.accounts.set('acct_solver', { charges_enabled: true });
    await r.env.DB.prepare(`INSERT INTO stripe_accounts (github_id, account_id, ready, ready_at) VALUES (?, 'acct_solver', 1, ?)`).bind(SOLVER.github_id, at(-60)).run();
  } else await r.env.DB.prepare(`INSERT INTO paypal_accounts (github_id, payer_id, at) VALUES (?, 'SOLVERPAYPAL1', ?)`).bind(SOLVER.github_id, NOW - 60 * MINUTE).run();
}

/** The owner's maximum as it stands, or null when none is set or automatic payment is off. */
async function maximumNow(): Promise<number | null> {
  return (await r.env.DB.prepare('SELECT maximum FROM automatic_payment WHERE github_id = ? AND on_at IS NOT NULL').bind(OWNER.github_id).first<{ maximum: number }>())?.maximum ?? null;
}
/** The owner's maximum is written as the save route stores it, with nothing else run (PF68). */
async function setMaximumRow(value: number): Promise<void> {
  await r.env.DB.prepare('UPDATE automatic_payment SET maximum = ? WHERE github_id = ?').bind(value, OWNER.github_id).run();
}
const HIGHEST = 100000;
/**
 * A tool-posted bounty merged now, read from GitHub on the board's next look. PF68: a bounty above the owner's maximum is not
 * listed, so it is listed while still open, with the maximum raised out of its way; the maximum is then set back as the owner
 * had it, and only then is the merge read. The expectations are the same as before.
 */
async function merged(amount: number, over: Partial<StandinIssue> & { mergedAt?: number } = {}): Promise<string> {
  const { mergedAt = r.clock.at, ...rest } = over;
  const id = `bt-${String(next).padStart(12, '0')}`;
  const closed = { id, repository: LEDGER, number: next, title: 'Fix it', task: 'Fix it.', poster: OWNER.login, amount, createdAt: at(-30), state: 'closed', closedAt: new Date(mergedAt).toISOString(),
    pulls: [{ number: 100 + next, author: SOLVER.login, state: 'closed', merged_at: new Date(mergedAt).toISOString(), created_at: at(-20) }], ...rest } as StandinIssue;
  next += 1;
  const listedOpen: StandinIssue = closed.state === 'closed' ? { ...closed, state: 'open', closedAt: undefined, pulls: closed.pulls?.map(pull => ({ ...pull, state: 'open', merged_at: undefined })) } as unknown as StandinIssue : closed;
  const maximum = await maximumNow();
  if (maximum !== null) await setMaximumRow(HIGHEST);
  r.standin.issues.push(listedOpen);
  await read();
  if (maximum !== null) await setMaximumRow(maximum);
  if (closed.state !== 'closed') return id;
  Object.assign(r.standin.issues.at(-1)!, closed);
  await read();
  return id;
}
/** An imported issue with the owner's comment on it, open until `land`. */
const imported = async (number: number, comment: (id: string) => string) => {
  r.standin.issues.push({ id: `plain-${number}`, plain: true, repository: LEDGER, number, title: 'Fix it', task: 'Fix it', poster: OWNER.login, amount: 0, createdAt: at(-10), state: 'open',
    pulls: [{ number: number + 100, author: SOLVER.login, state: 'open', created_at: at(-5), landed: false }] });
  const issue = r.standin.issues.at(-1)!;
  const { id } = await listDirect(r.env, OWNER, `https://github.com/${LEDGER}/issues/${number}`, 20, r.clock.at) as { id: string };
  issue.comments = [{ login: OWNER.login, body: comment(id), association: 'OWNER', created_at: new Date(r.clock.at + MINUTE).toISOString() }];
  await read();
  const land = async () => { Object.assign(issue.pulls![0]!, { state: 'closed', merged_at: new Date(r.clock.at).toISOString(), landed: true }); await read(); await settle(); };
  return { id, land };
};
async function read(): Promise<void> { r.clock.at += 20 * MINUTE; await refreshUntilDone(r); }
async function settle(): Promise<void> { for (let turn = 0; turn < 5; turn++) { await settleCharges(r.env); await settlePayPal(r.env); r.clock.at += 6 * MINUTE; } }
/** Every amount, in dollars, a provider moved. */
const taken = () => [...stripe.charged().map(intent => intent.amount / 100), ...paypal.orders.filter(order => order.capture !== null).map(order => Number(order.amount))].sort((a, b) => a - b);
const stateOf = async (id: string) => (await r.env.DB.prepare('SELECT state FROM charges WHERE bounty_id = ?').bind(id).first<{ state: string }>())?.state ?? null;
/** Who pays, as the owner's tool reads this website's public answer. */
const toolSays = async (id: string) => checkedPaying(await get(`/bounties/${id}.json`), id, SOLVER.login, ORIGIN).way;
/** A tool-posted bounty with an open answer, and the owner's pay comment on it. */
const commented = async (amount: number) => {
  const id = await merged(amount, { state: 'open', closedAt: undefined, pulls: [{ number: 100 + next, author: SOLVER.login, state: 'open', created_at: at(-20) }] } as unknown as Partial<StandinIssue>);
  const issue = r.standin.issues.at(-1)!;
  issue.comments = [{ login: OWNER.login, body: `omakase pay ${id} $${amount} to @${SOLVER.login}`, association: 'OWNER', created_at: new Date(r.clock.at + MINUTE).toISOString() }];
  await read(); await settle();
  const land = async () => { const now = new Date(r.clock.at).toISOString(); Object.assign(issue, { state: 'closed', closedAt: now }); Object.assign(issue.pulls![0]!, { state: 'closed', merged_at: now }); await read(); };
  return { id, land };
};
const bounty = async (id: string) => (await get(`/api/b/${id}`)).bounty;

beforeEach(async () => {
  r = await rig('standin-read');
  stripe = new StripeStandin(); paypal = new PayPalStandin(); next = 1;
  Object.assign(r.env, { STRIPE_SECRET_KEY: 'standin', STRIPE_API: await stripe.start(), PAYPAL_CLIENT_ID: 'standin', PAYPAL_SECRET: 'standin', PAYPAL_API: await paypal.start() });
  await r.env.DB.prepare(`UPDATE meta SET value = ? WHERE key = 'pf52_deployed_at'`).bind(at(-1000)).run();
  for (const name of [LEDGER, LITE]) r.standin.repositories.set(name, { visibility: 'public', language: 'TypeScript' });
  r.standin.accountIds.set(OWNER.login, OWNER.github_id); r.standin.accountIds.set(SOLVER.login, SOLVER.github_id);
  owner = await signIn(OWNER);
});
afterEach(async () => { await stripe.stop(); await paypal.stop(); await r.close(); });

describe.each(['stripe'] as const)('PF59 through %s: one saved method and one maximum', provider => {
  it('is the whole setup: below and at the maximum each reward is paid in full in any repository, above it nothing is charged', async () => {
    await solver(provider);
    await saveOn(provider, 25);
    expect((await setup()).automatic).toEqual({ state: 'on', maximum: 25 });
    const [below, equal, above] = [await merged(10), await merged(25, { repository: LITE }), await merged(26)];
    await settle();
    expect(taken()).toEqual([10, 25]);
    expect([await stateOf(below), await stateOf(equal), await stateOf(above)]).toEqual(['paid', 'paid', 'refused-over-limit']);
    expect(await r.env.DB.prepare('SELECT 1 FROM pay_repositories').first()).toBeNull();
  });

  it('above the maximum the bounty stays owed in full, says why, and one click pays all of it', async () => {
    await solver(provider); await saveOn(provider, 25);
    const id = await merged(60);
    await settle();
    const view = await get(`/api/b/${id}/payment`, owner);
    expect(view.payment).toMatchObject({ state: 'owed', owed: { to: SOLVER.login, amount: 60 }, recorded_paid: null });
    expect(view.payment.charge.words).toContain('above the most the owner lets one bounty be paid automatically');
    expect((await bounty(id)).pay_on_merge.reasons).toContain(view.payment.charge.words);
    expect(JSON.stringify(await bounty(id)), 'the maximum itself is private').not.toMatch(/\$25|"maximum"/);
    expect(view[provider === 'stripe' ? 'can_pay' : 'can_pay_paypal']).toBe(true);
    const click = await post(`/api/b/${id}/${provider === 'stripe' ? 'pay' : 'pay-paypal'}`, {});
    expect(click.status).toBe(200);
    expect(provider === 'stripe' ? [...stripe.sessions.values()].at(-1)!.amount_total / 100 : Number(paypal.orders.at(-1)!.amount)).toBe(60);
  });

  it('the feed says which open bounties are paid automatically, and the maximum decides it', async () => {
    await saveOn(provider, 25);
    const open = { state: 'open', closedAt: undefined, pulls: [] } as unknown as Partial<StandinIssue>;
    const [covered, over] = [await merged(25, open), await merged(26, open)];
    expect([(await bounty(covered)).pays_on_merge, (await bounty(over)).pays_on_merge]).toEqual([true, false]);
    expect(await get(`/api/pay-on-merge?repository=${LEDGER}`)).toEqual({ repository: LEDGER, set_up: true, on_for: [OWNER.login] });
    expect((await get(`/api/pay-on-merge?repository=${LITE}`)).on_for).toEqual([]);
  });

  // Must fail: a method is never saved without its maximum.
  it.each([0, -1, 1.5, '25', 100001])('a maximum that is not whole dollars from 1 to 100000 saves nothing: %s', async maximum => {
    const answer = await save(provider, maximum as number);
    expect(answer).toMatchObject({ status: 400, body: { error: expect.stringContaining('Nothing was saved.') } });
    expect(answer.body.needs_maximum).toBeUndefined();
    expect((await setup()).automatic).toMatchObject({ state: 'none', maximum: 100000 });
    expect(await setup()).toMatchObject({ card: null });
    expect((await setup()).saved_paypal).toBeUndefined();
  });

  // Restated (26 December 2026): a method saved with no maximum sent leaves the maximum in force and automatic payment off.
  it('saving it with no maximum leaves the maximum in force, and automatic payment off', async () => {
    expect((await save(provider)).status).toBe(200);
    expect((await setup()).automatic).toEqual({ state: 'off', maximum: 100000 });
    expect(provider === 'stripe' ? (await setup()).card : (await setup()).saved_paypal).toBeTruthy();
  });

  it('nothing merged before it was turned on is paid', async () => {
    await solver(provider);
    const early = await merged(10);
    await saveOn(provider, 25); await settle();
    expect(taken()).toEqual([]);
    expect(await stateOf(early)).not.toBe('paid');
  });

  it('turned off, nothing is paid; turned on again, what merged meanwhile stays with the owner', async () => {
    await solver(provider); await saveOn(provider, 25);
    const off = await post('/api/me/pay', { automatic: false });
    expect(off.body.pay.automatic).toMatchObject({ state: 'off', maximum: 25 });
    const meanwhile = await merged(10); await settle();
    expect(taken()).toEqual([]);
    expect((await bounty(meanwhile)).pays_on_merge).toBe(false);
    expect((await post('/api/me/pay', { automatic: true, maximum: 25 })).body.pay.automatic).toMatchObject({ state: 'on', maximum: 25 });
    await settle(); expect(taken()).toEqual([]);
    await merged(12); await settle();
    expect(taken()).toEqual([12]);
  });

  it('removing the last saved method turns it off, and saving one again leaves it off at the maximum kept', async () => {
    await solver(provider); await saveOn(provider, 25);
    const removed = provider === 'stripe' ? await post('/api/me/pay', { remove_card: true }) : await post('/api/me/paypal/vault/remove', {});
    expect(removed.status).toBe(200);
    expect((await setup()).automatic).toMatchObject({ state: 'none' });
    await merged(10); await settle();
    expect((await save(provider)).status).toBe(200);
    expect((await setup()).automatic).toMatchObject({ state: 'off', maximum: 25 });
    await settle(); expect(taken()).toEqual([]);
  });

  it('a raised maximum covers later merges only; one already refused stays with the owner', async () => {
    await solver(provider); await saveOn(provider, 25);
    const refused = await merged(30); await settle();
    expect((await post('/api/me/pay', { maximum: 50 })).status).toBe(200);
    await settle(); expect(taken()).toEqual([]);
    expect((await bounty(refused)).pay_on_merge).toMatchObject({ automatic_charge_off: true, will_pay: false });
    await merged(30); await settle();
    expect(taken()).toEqual([30]);
  });

  it('a replaced method needs no new maximum, and pays a bounty the old one could not', async () => {
    await solver(provider); await saveOn(provider, 25);
    // The stand-ins hand out one id for a saved method, so the first one is given another.
    await r.env.DB.prepare(provider === 'stripe' ? `UPDATE pay_settings SET payment_method = 'pm_first'` : `UPDATE paypal_vault SET payment_token = 'VAULTFIRST'`).run();
    if (provider === 'stripe') stripe.card = 'declined'; else paypal.vaultDeclined = true;
    const id = await merged(20); await settle();
    expect(await stateOf(id)).toBe('declined');
    stripe.card = 'ok'; paypal.vaultDeclined = false;
    expect((await save(provider)).status).toBe(200);
    expect((await setup()).automatic).toMatchObject({ state: 'on', maximum: 25 });
    await settle(); expect(taken()).toEqual([20]);
  });

  it('another poster\'s bounty in the same repository is never charged to this owner', async () => {
    await solver(provider); await saveOn(provider, 100);
    r.standin.accountIds.set('example-someone', 9100);
    const id = await merged(10, { poster: 'example-someone' });
    expect(await r.env.DB.prepare('SELECT poster_id FROM bounties WHERE id = ?').bind(id).first()).toEqual({ poster_id: 9100 });
    await settle(); expect(taken()).toEqual([]);
  });

  it('only the signed-in owner, from the board\'s own page, can set it', async () => {
    await saveOn(provider, 25);
    expect((await post('/api/me/pay', { maximum: 90 }, null)).status).toBe(401);
    const foreign = await handle(new Request(`${ORIGIN}/api/me/pay`, { method: 'POST', headers: { origin: 'https://evil.test', 'content-type': 'application/json', cookie: `__Host-board_session=${owner}` }, body: '{"maximum":90}' }), r.env);
    expect(foreign.status).toBe(403);
    expect((await post('/api/me/pay', { maximum: 90 }, await signIn({ github_id: 9100, login: 'example-someone' }))).status).toBe(200);
    expect((await setup()).automatic).toMatchObject({ maximum: 25 });
  });

  it('an imported bounty still needs its own "on merge" comment, and the one maximum and off apply to it', async () => {
    await solver(provider); await saveOn(provider, 50);
    const list = async (number: number, reward: number, suffix: string) => {
      r.standin.issues.push({ id: `plain-${number}`, plain: true, repository: LEDGER, number, title: 'Fix it', task: 'Fix it', poster: OWNER.login, amount: 0, createdAt: at(-10), state: 'open', pulls: [] });
      const { id } = await listDirect(r.env, OWNER, `https://github.com/${LEDGER}/issues/${number}`, reward, r.clock.at, true) as { id: string };
      const issue = r.standin.issues.at(-1)!;
      issue.comments = [{ login: OWNER.login, body: `omakase approve ${id} $${reward}${suffix}`, association: 'OWNER', created_at: new Date(r.clock.at + MINUTE).toISOString() }];
      await read();
      issue.pulls = [{ number: number + 100, author: SOLVER.login, state: 'closed', merged_at: new Date(r.clock.at).toISOString(), created_at: at(-5) }];
      await read(); await settle();
      return id;
    };
    const plain = await list(51, 11, '');
    expect(await stateOf(plain)).toBeNull();
    const covered = await list(52, 12, ' on merge');
    expect(await stateOf(covered)).toBe('paid');
    const over = await list(53, 60, ' on merge');
    expect(await stateOf(over)).toBe('refused-over-limit');
    await post('/api/me/pay', { automatic: false });
    const off = await list(54, 13, ' on merge');
    expect(await stateOf(off)).not.toBe('paid');
    expect(taken()).toEqual([12]);
  });

  it('the pay comment is held to the same maximum', async () => {
    await solver(provider); await saveOn(provider, 25);
    const ask = async (amount: number) => {
      const id = await merged(amount, { state: 'open', closedAt: undefined, pulls: [{ number: 200 + next, author: SOLVER.login, state: 'open', created_at: at(-5), landed: false }] } as unknown as Partial<StandinIssue>);
      r.standin.issues.at(-1)!.comments = [{ login: OWNER.login, body: `omakase pay ${id} $${amount} to @${SOLVER.login}`, association: 'OWNER', created_at: new Date(r.clock.at).toISOString() }];
      await read();
      return id;
    };
    expect(await stateOf(await ask(26))).toBe('refused-over-limit');
    expect(await stateOf(await ask(25))).toBe('paid');
    expect(taken()).toEqual([25]);
  });
});

describe.each(['stripe'] as const)('PF59 through %s: a method saved with no maximum', provider => {
  const NONE = 'Automatic payment is off. Nothing was charged.';

  it('a merge is never charged, and setting the maximum pays later merges only', async () => {
    await solver(provider); await leftover(provider, 50);
    expect((await setup()).automatic).toEqual({ state: 'off', maximum: 100000 });
    const early = await merged(20); await settle();
    expect(taken()).toEqual([]);
    const fact = await bounty(early);
    expect(fact.pays_on_merge).toBe(false);
    expect(fact.pay_on_merge.reasons.join(' ')).toContain(NONE);
    expect((await get('/api/me', owner)).bounties.list[0]).toMatchObject({ stage: 'due', note: null });
    expect((await get(`/api/pay-on-merge?repository=${LEDGER}`)).on_for).toEqual([]);
    expect((await post('/api/me/pay', { automatic: true, maximum: 50 })).body.pay.automatic).toEqual({ state: 'on', maximum: 50 });
    await settle(); expect(taken(), 'merged before the maximum was set').toEqual([]);
    await merged(11); await settle();
    expect(taken()).toEqual([11]);
  });

  it('an "on merge" comment is not enough: nothing is charged, the reason says so, and a later maximum does not reach back', async () => {
    await solver(provider); await leftover(provider, 50);
    const { id, land } = await imported(61, bountyId => `omakase approve ${bountyId} $20 on merge`);
    await land();
    expect(taken()).toEqual([]);
    const { reasons } = (await bounty(id)).pay_on_merge;
    expect(reasons.join(' ')).toContain(NONE);
    expect(reasons.join(' '), 'the comment itself is there').not.toContain('No automatic payment consent');
    await post('/api/me/pay', { automatic: true, maximum: 50 }); await settle();
    expect(taken()).toEqual([]);
    expect(await stateOf(id)).not.toBe('paid');
    const second = await imported(62, bountyId => `omakase approve ${bountyId} $20 on merge`);
    await second.land();
    expect(taken()).toEqual([20]);
  });

  it('a pay comment charges nothing and says no maximum is set', async () => {
    await solver(provider); await leftover(provider, 50);
    const { id } = await imported(63, bountyId => `omakase pay ${bountyId} $20 to @${SOLVER.login}`);
    await settle();
    expect(taken()).toEqual([]);
    expect(await stateOf(id)).toBe('no-maximum');
    expect((await bounty(id)).pay_on_merge.reasons.join(' ')).toContain(NONE);
  });

  it('a leftover repository switch changes nothing, without a maximum or with one', async () => {
    await solver(provider); await leftover(provider, 50, { [LEDGER]: 20 });
    expect((await setup()).automatic).toEqual({ state: 'off', maximum: 100000 });
    await merged(20); await settle();
    expect(taken()).toEqual([]);
    expect((await get(`/api/pay-on-merge?repository=${LEDGER}`)).on_for).toEqual([]);
    await post('/api/me/pay', { automatic: true, maximum: 30 }); await settle();
    expect(taken(), 'the switch was on when it merged').toEqual([]);
    await merged(15); await merged(21, { repository: LITE }); await settle();
    expect(taken()).toEqual([15, 21]);
  });

  it('replacing that method keeps automatic payment off, at the maximum in force, and turning off stays off', async () => {
    await leftover(provider, 50);
    expect((await save(provider)).status).toBe(200);
    expect((await setup()).automatic).toEqual({ state: 'off', maximum: 100000 });
    expect((await post('/api/me/pay', { automatic: false })).body.pay.automatic).toEqual({ state: 'off', maximum: 100000 });
  });
});

// Return flow, each case: no maximum is sent, so the maximum in force stands, and no saved method turns automatic payment on.
describe.each(['stripe'] as const)('PF59 through %s: the maximum and automatic payment when no maximum is sent', provider => {
  it('the first method with no maximum chosen leaves the maximum in force, and automatic payment stays off', async () => {
    expect((await save(provider)).status).toBe(200);
    expect((await setup()).automatic).toEqual({ state: 'off', maximum: 100000 });
  });
  it('the first method keeps the owner\'s own maximum, and automatic payment stays off', async () => {
    expect((await post('/api/me/pay', { maximum: 30 })).status).toBe(200);
    expect((await save(provider)).status).toBe(200);
    expect((await setup()).automatic).toEqual({ state: 'off', maximum: 30 });
  });
  it('replacing the method while automatic payment is off keeps it off', async () => {
    await saveOn(provider, 25);
    await post('/api/me/pay', { automatic: false });
    expect((await save(provider)).status).toBe(200);
    expect((await setup()).automatic).toEqual({ state: 'off', maximum: 25 });
  });
});

describe.each(['stripe'] as const)('PF59 through %s: the payment line of the owner\'s tool', provider => {
  it('at or below the maximum it is automatic, above it the owner pays, before and after the board tried', async () => {
    await solver(provider); await saveOn(provider, 25);
    const ids = [await merged(10), await merged(25), await merged(26)];
    const said = async () => { const ways: string[] = []; for (const id of ids) ways.push(await toolSays(id)); return ways; };
    expect(await said()).toEqual(['automatic', 'automatic', 'owner']);
    await settle();
    expect(taken()).toEqual([10, 25]);
    expect(await said()).toEqual(['paid', 'paid', 'owner']);
  });

  it('with no maximum the owner pays, also once a later maximum is set', async () => {
    await solver(provider); await leftover(provider, 50);
    const id = await merged(20);
    expect(await toolSays(id)).toBe('owner');
    await settle(); expect(await toolSays(id)).toBe('owner');
    await post('/api/me/pay', { automatic: true, maximum: 50 }); await settle();
    expect(taken()).toEqual([]);
    expect(await toolSays(id), 'merged before it was turned on').toBe('owner');
  });

  it('turned off the owner pays, also once it is on again', async () => {
    await solver(provider); await saveOn(provider, 25);
    await post('/api/me/pay', { automatic: false });
    const id = await merged(10); await settle();
    expect(await toolSays(id)).toBe('owner');
    await post('/api/me/pay', { automatic: true, maximum: 25 }); await settle();
    expect(taken()).toEqual([]);
    expect(await toolSays(id)).toBe('owner');
  });

  it('a pay comment refused for having no maximum leaves it to the owner; once one is set, a merge is automatic', async () => {
    await solver(provider); await leftover(provider, 50);
    const { id, land } = await commented(20);
    expect([await stateOf(id), await toolSays(id)]).toEqual(['no-maximum', 'owner']);
    await post('/api/me/pay', { automatic: true, maximum: 50 }); await read(); await settle();
    expect(taken(), 'the refused comment is not paid later').toEqual([]);
    expect((await bounty(id)).pay_on_merge.reasons.join(' '), 'a maximum is set now').not.toContain('Automatic payment is off');
    await land();
    expect(await toolSays(id)).toBe('automatic');
    await settle(); expect(taken()).toEqual([20]);
  });

  it('a pay comment refused above the maximum leaves it to the owner; once a higher one covers it, a merge is automatic', async () => {
    await solver(provider); await saveOn(provider, 10);
    const { id, land } = await commented(20);
    expect([await stateOf(id), await toolSays(id)]).toEqual(['refused-over-limit', 'owner']);
    await post('/api/me/pay', { automatic: true, maximum: 50 }); await read(); await settle();
    expect(taken(), 'the refused comment is not paid later').toEqual([]);
    await land();
    expect(await toolSays(id)).toBe('automatic');
    await settle(); expect(taken()).toEqual([20]);
  });
});

// Rule 1 proofs (S5): money sent by hand and not marked is never also charged, through Stripe and through PayPal.
describe.each(['stripe'] as const)('S5 through %s: money sent by hand and not marked is never also charged', provider => {
  it('(a) automatic off, sent by hand, automatic on: no charge', async () => {
    await solver(provider); await saveOn(provider, 100);
    await post('/api/me/pay', { automatic: false });
    const id = await merged(20); await settle();
    expect(await stateOf(id)).toBeNull();
    expect((await post('/api/me/pay', { automatic: true, maximum: 100 })).body.pay.automatic).toMatchObject({ state: 'on' });
    await settle();
    expect(taken()).toEqual([]);
  });
  it('(b) only Wise at the merge, sent by hand, then the solver connects: no charge', async () => {
    await saveOn(provider, 100);
    await merged(20); await settle();
    expect(taken()).toEqual([]);
    await solver(provider); await settle();
    expect(taken()).toEqual([]);
  });
  it('(c) declined, automatic off, sent by hand, method replaced, automatic on: no charge', async () => {
    await solver(provider); await saveOn(provider, 100);
    if (provider === 'stripe') stripe.card = 'declined'; else paypal.vaultDeclined = true;
    const id = await merged(20); await settle();
    expect(await stateOf(id)).toBe('declined');
    await post('/api/me/pay', { automatic: false });
    await r.env.DB.prepare(provider === 'stripe' ? `UPDATE pay_settings SET payment_method = 'pm_new'` : `UPDATE paypal_vault SET payment_token = 'VAULTNEW'`).run();
    stripe.card = 'ok'; paypal.vaultDeclined = false;
    await post('/api/me/pay', { automatic: true, maximum: 100 });
    await settle();
    expect(taken()).toEqual([]);
  });
  it('(d) above the maximum, solver without Stripe or PayPal, sent by hand, maximum raised: no charge', async () => {
    await saveOn(provider, 10);
    const id = await merged(20); await settle();
    expect(await stateOf(id)).toBe('refused-over-limit');
    await post('/api/me/pay', { automatic: true, maximum: 100 });
    await settle();
    expect(taken()).toEqual([]);
  });
});

// Owner, 26 December 2026: a saved card means "I can pay". Automatic payment is its own choice, made with its switch.
describe('PF59: saving a card never turns automatic payment on', () => {
  const row = async () => r.env.DB.prepare('SELECT maximum, on_at FROM automatic_payment WHERE github_id = ?').bind(OWNER.github_id).first<{ maximum: number; on_at: string | null }>();

  it('a first card leaves it off with no date, a later merge is owed and not charged, and the switch covers later merges only', async () => {
    await solver('stripe');
    expect((await save('stripe')).status).toBe(200);
    expect((await setup()).automatic).toEqual({ state: 'off', maximum: 100000 });
    expect(await row()).toBeNull();
    const early = await merged(10); await settle();
    expect(taken()).toEqual([]);
    expect((await get(`/api/b/${early}/payment`, owner)).payment).toMatchObject({ state: 'owed', owed: { to: SOLVER.login, amount: 10 } });
    await switchOn(50); await settle();
    expect(taken()).toEqual([]);
    await merged(11); await settle();
    expect(taken()).toEqual([11]);
  });

  it('a maximum sent with the card is kept, and the switch stays off', async () => {
    expect((await save('stripe', 25)).status).toBe(200);
    expect(await row()).toEqual({ maximum: 25, on_at: null });
  });

  it('replacing the card keeps on as on, with the same date, and off as off', async () => {
    await save('stripe'); await switchOn(25);
    const on = await row();
    r.clock.at += 60 * MINUTE;
    expect((await save('stripe')).status).toBe(200);
    expect(await row()).toEqual(on);
    await post('/api/me/pay', { automatic: false });
    expect((await save('stripe')).status).toBe(200);
    expect(await row()).toEqual({ maximum: 25, on_at: null });
  });

  it('removed and saved again, it is off', async () => {
    await save('stripe'); await switchOn(25);
    expect((await post('/api/me/pay', { remove_card: true })).status).toBe(200);
    expect((await save('stripe')).status).toBe(200);
    expect(await row()).toEqual({ maximum: 25, on_at: null });
  });

  it('an owner who had it on before this change still has it on', async () => {
    await solver('stripe'); await leftover('stripe', null);
    await r.env.DB.prepare('INSERT INTO automatic_payment (github_id, maximum, on_at) VALUES (?, 40, ?)').bind(OWNER.github_id, at(-500)).run();
    expect((await setup()).automatic).toMatchObject({ state: 'on', maximum: 40 });
    expect((await save('stripe')).status).toBe(200);
    expect(await row()).toEqual({ maximum: 40, on_at: at(-500) });
    await merged(10); await settle();
    expect(taken()).toEqual([10]);
  });

  it('Your bounties says nothing about automatic payment being off, with no card saved either', async () => {
    await merged(10);
    expect((await get('/api/me', owner)).bounties.list[0]).toMatchObject({ stage: 'due', note: null });
  });

  it('the poster\'s setup note and a listed bounty\'s answer steps say automatic payment is turned on, not given by a card', async () => {
    expect(paymentSetup(ORIGIN, 'poster').note).toBe('After GitHub sign-in, a human saves a card, which lets them pay from the bounty\'s page, and turns on automatic payment if they want it, up to their maximum per bounty. The poster accepts one solution, and its author is owed the full reward; merging a solution counts as accepting it. Only the exact on merge approval comment authorizes automatic payment for an imported bounty. Bounties posted with the tool need no approval comment once automatic payment is on. Manual and Checkout remain available.');
    const { id } = await imported(64, bountyId => `omakase approve ${bountyId} $20 on merge`);
    expect((await get(`/bounties/${id}.json`)).bounty.how_to_answer.at(-1)).toBe('With automatic payment turned on by the owner and the owner\'s approval comment, one accepted or merged solution is paid automatically, up to the owner\'s maximum. Otherwise the owner chooses from every linked pull request, merged or not.');
  });
});
