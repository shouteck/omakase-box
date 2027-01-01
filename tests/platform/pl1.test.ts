// PL1: a payment holds a bounty only while money may be moving. The claim on a bounty notes, right before Stripe is asked
// for the payment, that it is asking. Until then a Stripe that gives no usable answer ends the claim at once: nothing was
// charged, every way to pay is open, and the run tries again. From then on only Stripe's own records say what happened.
// Real routes and both stand-ins.
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { settleCharges } from '../../packages/box-platform/src/charge.js';
import { freePages } from '../../packages/box-platform/src/free-page.js';
import { settlePayPal } from '../../packages/box-platform/src/paypal-pay.js';
import { isOwed } from '../../packages/box-platform/src/store.js';
import type { StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { PayPalStandin } from './paypal-standin.js';
import { type Fault, StripeStandin } from './stripe-standin.js';
import { accepting, MINUTE, NOW, type Rig, refreshUntilDone, rig, schemaAt, asSent } from './support.js';

const ORIGIN = 'https://board.test';
const REPO = 'owner/project';
const OWNER = { github_id: 8001, login: 'owner' };
const SOLVER = 'solver';
const ID = 'bt-000000000012';
const NOT_REACHED = 'Stripe could not be reached. Nothing was charged.';
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();
let r: Rig;
let stripe: StripeStandin;
let paypal: PayPalStandin;

const post = async (path: string, body: unknown, token: string) => {
  const response = await handle(new Request(`${ORIGIN}${path}`, { ...asSent(path, body), headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: `__Host-board_session=${token}` } }), r.env);
  return { status: response.status, body: await response.json() as { state?: string; message?: string; url?: string; detail?: string } };
};
async function session(): Promise<string> {
  const token = `session-${OWNER.github_id}`;
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))].map(b => b.toString(16).padStart(2, '0')).join('');
  await r.env.DB.prepare('INSERT OR REPLACE INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)').bind(digest, OWNER.github_id, OWNER.login, NOW + 86400000 * 30).run();
  return token;
}
const byCard = async () => post(`/api/bounties/${ID}/payment`, { method: 'saved_card', reward: 45 }, await session());
const openStripe = async () => post(`/api/bounties/${ID}/payment`, { method: 'stripe' }, await session());
const openPayPal = async () => post(`/api/bounties/${ID}/payment`, { method: 'paypal' }, await session());
const view = async () => {
  const response = await handle(new Request(`${ORIGIN}/api/bounties/${ID}/payment`, { headers: { cookie: `__Host-board_session=${await session()}` } }), r.env);
  return await response.json() as { needs: string | null; can_pay: boolean; can_pay_paypal: boolean; payment: { state: string; charge: { state: string; words: string } | null } };
};
type Row = { state: string; provider: string | null; at: number; unsent: number | null; payment_intent: string | null };
const row = () => r.env.DB.prepare('SELECT state, provider, at, unsent, payment_intent FROM charges WHERE bounty_id = ?').bind(ID).first<Row>();
const due = async () => (await r.env.DB.prepare(`SELECT due_at FROM to_do WHERE bounty_id = ? AND what = 'pay'`).bind(ID).first<{ due_at: number }>())?.due_at ?? null;
const run = () => settleCharges(r.env);
const later = (minutes: number) => { r.clock.at += minutes * MINUTE; };
const asked = () => stripe.sent.filter(call => call.method === 'POST' && call.path === '/v1/payment_intents').length;

/** The owner's card, automatic payment on (or off), a ready solver, and the merged and accepted solution. */
async function setUp(automatic = true): Promise<void> {
  await r.env.DB.prepare(`INSERT INTO pay_settings (github_id, customer_id, payment_method) VALUES (?, 'cus_owner', 'pm_owner')`).bind(OWNER.github_id).run();
  if (automatic) await r.env.DB.prepare('INSERT INTO automatic_payment (github_id, maximum, on_at) VALUES (?, 50, ?)').bind(OWNER.github_id, at(-1000)).run();
  stripe.accounts.set('acct_solver', { charges_enabled: true });
  await r.env.DB.prepare(`INSERT INTO stripe_accounts (github_id, account_id, ready, ready_at) VALUES (7001, 'acct_solver', 1, ?)`).bind(at(0)).run();
  await r.env.DB.prepare(`INSERT INTO paypal_accounts (github_id, payer_id, at) VALUES (7001, 'SOLVERPAYPAL1', ?)`).bind(NOW).run();
  r.clock.at = NOW + 20 * MINUTE;
  await refreshUntilDone(r);
}

type Call = 'account lookup' | 'payment search' | 'payment read' | 'card copy' | 'payment request';
const isCall = (call: Call, method: string, path: string): boolean => ({
  'account lookup': method === 'GET' && path === '/v1/accounts/acct_solver',
  'payment search': path === '/v1/payment_intents/search',
  'payment read': method === 'GET' && /^\/v1\/payment_intents\/(?!search$)[\w-]+$/.test(path),
  'card copy': method === 'POST' && path === '/v1/payment_methods',
  'payment request': method === 'POST' && path === '/v1/payment_intents'
})[call];
const ANSWERS: Record<string, Fault> = {
  'no connection': 'drop', '500': { status: 500 }, '401': { status: 401 }, '403': { status: 403, json: { error: { code: 'permission_denied' } } },
  '429': { status: 429, json: { error: { code: 'rate_limit' } } }, '409': { status: 409 }, 'lock_timeout': { status: 429, json: { error: { code: 'lock_timeout' } } }
};
const failing = (call: Call, answer: Fault) => { stripe.fault = (method, path) => isCall(call, method, path) ? answer : null; };
const REFUSED_CARD: Fault = { status: 402, json: { error: { type: 'card_error', code: 'card_declined', message: 'Your card was declined.' } } };

async function held(): Promise<void> {
  expect(await row()).toMatchObject({ state: 'charging', unsent: null });
  expect(await byCard()).toMatchObject({ body: { state: 'coming' } });
  expect((await openStripe()).status).toBe(409);
  expect((await view()).needs).toBe('coming');
}
async function notHeld(): Promise<void> {
  expect(await row()).toMatchObject({ state: 'not-sent', unsent: null, payment_intent: null });
  expect(await isOwed(r.env.DB, ID)).toBe(true);
  expect(await view()).toMatchObject({ needs: 'pay', can_pay: true, can_pay_paypal: true, payment: { state: 'owed', charge: { state: 'not-sent', words: NOT_REACHED } } });
}

beforeEach(async () => {
  r = await rig('standin-read'); stripe = new StripeStandin(); paypal = new PayPalStandin();
  Object.assign(r.env, { STRIPE_SECRET_KEY: 'standin', STRIPE_API: await stripe.start(), PAYPAL_CLIENT_ID: 'standin', PAYPAL_SECRET: 'standin', PAYPAL_API: await paypal.start(), GITHUB_WEB: r.env.GITHUB_API, GITHUB_OAUTH_CLIENT_ID: r.standin.oauthClientId });
  r.standin.repositories.set(REPO, { visibility: 'public', language: 'TypeScript' });
  r.standin.accountIds.set(OWNER.login, OWNER.github_id); r.standin.accountIds.set(SOLVER, 7001);
  const issue: StandinIssue = { id: ID, repository: REPO, number: 12, title: 'Fix it', task: 'Fix it', poster: OWNER.login, amount: 45, createdAt: at(-10), state: 'open',
    pulls: [{ number: 41, author: SOLVER, state: 'closed', merged_at: at(5), created_at: at(2) }] };
  r.standin.issues.push(accepting(issue));
});
afterEach(async () => { await stripe.stop(); await paypal.stop(); await r.close(); });

describe('a: no usable answer before the payment request', () => {
  const calls: Call[] = ['account lookup', 'payment search', 'payment read', 'card copy'];
  it.each(calls.flatMap(call => ['no connection', '500', '401', '429'].map(answer => [call, answer] as const)))('%s, %s: not held, owed, tried again after 5 minutes, paid exactly once', async (call, answer) => {
    await setUp();
    // A payment that never went through, so there is one to read.
    if (call === 'payment read') {
      stripe.listAll = true;
      stripe.intents.push({ id: 'pi_old', account: 'acct_solver', amount: 4500, status: 'requires_payment_method', metadata: { bounty: ID }, application: 'ca_platform' });
    }
    failing(call, ANSWERS[answer]);
    await run();
    expect(asked()).toBe(0);
    await notHeld();
    expect(await due()).toBe(r.clock.at + 5 * MINUTE);
    stripe.fault = null;
    later(4); await run();
    expect(stripe.charged()).toHaveLength(0);
    later(1); await run(); later(10); await run();
    expect(await row()).toMatchObject({ state: 'paid' });
    expect(stripe.charged()).toHaveLength(1);
  });

  it('the saved-card click says Stripe could not be reached, also while automatic payment is on', async () => {
    await setUp();
    failing('card copy', 'drop');
    expect(await byCard()).toMatchObject({ status: 409, body: { state: 'refused', detail: `${NOT_REACHED} Next: try again.` } });
    await notHeld();
  });

  it.each(['401', '403', '429'])('the payment request itself refused with %s: no money moved, so not held, then paid once', async answer => {
    await setUp();
    failing('payment request', ANSWERS[answer]);
    await run();
    expect(asked()).toBe(1);
    await notHeld();
    stripe.fault = null;
    later(5); await run();
    expect(stripe.charged()).toHaveLength(1);
  });
});

describe('b: the poster pays another way while the run waits to try again', () => {
  async function ended(): Promise<void> {
    await setUp();
    failing('account lookup', 'drop');
    await run();
    await notHeld();
    stripe.fault = null;
  }
  const nothingMore = async () => { later(5); await run(); later(20); await run(); };

  it('by the saved card: paid once', async () => {
    await ended();
    expect(await byCard()).toMatchObject({ body: { state: 'paid' } });
    await nothingMore();
    expect(stripe.charged()).toHaveLength(1);
  });

  it('by Stripe\'s page: paid once', async () => {
    await ended();
    stripe.payPage((await openStripe()).body.url!.split('/').at(-1)!);
    await view();
    await nothingMore();
    expect(await row()).toMatchObject({ state: 'paid' });
    expect(stripe.charged()).toHaveLength(1);
    expect(asked()).toBe(0);
  });

  it('by PayPal: paid once', async () => {
    await ended();
    paypal.approve((await openPayPal()).body.url!.split('token=').at(-1)!);
    later(2); await settlePayPal(r.env);
    await nothingMore();
    expect(await row()).toMatchObject({ state: 'paid', provider: 'paypal' });
    expect(paypal.captures).toHaveLength(1);
    expect(stripe.charged()).toHaveLength(0);
  });
});

describe('c and d: no usable answer to the payment request', () => {
  it('c: Stripe did charge: held, then recorded as paid, one payment', async () => {
    await setUp();
    stripe.loseAnswer = true;
    await run();
    await held();
    later(3); await run();
    expect(await row()).toMatchObject({ state: 'paid', payment_intent: stripe.charged()[0]!.id });
    expect(stripe.charged()).toHaveLength(1);
  });

  it.each(['no connection', '500', '409', 'lock_timeout'])('d: %s and Stripe did not charge: held, then the run asks again and pays once', async answer => {
    await setUp();
    failing('payment request', ANSWERS[answer]);
    await run();
    await held();
    stripe.fault = null;
    later(3); await run(); later(10); await run();
    expect(await row()).toMatchObject({ state: 'paid' });
    expect(stripe.charged()).toHaveLength(1);
  });

  it.each(['401', '403', '429'])('a later attempt of an asked claim refused with %s stays held', async answer => {
    await setUp();
    failing('payment request', 'drop');
    await run();
    failing('payment request', ANSWERS[answer]);
    later(3); await run();
    expect(asked()).toBe(2);
    await held();
  });
});

describe('e: a run that stalls before the payment request while another takes over', () => {
  /** The first card copy waits while `other` runs three minutes on, then gets `answer`. */
  function stall(other: () => Promise<unknown>, answer: Fault = null): void {
    stripe.fault = async (method, path) => {
      if (!isCall('card copy', method, path)) return null;
      stripe.fault = null;
      later(3);
      await other();
      return answer;
    };
  }

  it('the click takes over and pays: the stalled run sends nothing', async () => {
    await setUp();
    stall(async () => expect(await byCard()).toMatchObject({ body: { state: 'paid' } }));
    await run();
    expect(asked()).toBe(1);
    expect(stripe.charged()).toHaveLength(1);
    expect(await row()).toMatchObject({ state: 'paid' });
  });

  it('a run ends the click\'s claim meanwhile: the stalled click sends nothing', async () => {
    await setUp();
    stall(run);
    await byCard();
    expect(asked()).toBe(0);
    await notHeld();
    later(5); await run();
    expect(stripe.charged()).toHaveLength(1);
  });

  it('the stalled run\'s refused card is not saved over the newer claim, which has asked for the payment', async () => {
    await setUp();
    stall(async () => { failing('payment request', 'drop'); await byCard(); }, REFUSED_CARD);
    await run();
    expect(await row()).toMatchObject({ state: 'charging', unsent: null });
  });
});

describe('f: a takeover of a claim that asked for the payment, and a lookup fails', () => {
  async function askedClaim(): Promise<void> {
    await setUp();
    failing('payment request', 'drop');
    await run();
    later(3);
  }

  it.each(['account lookup', 'payment search', 'card copy'] as Call[])('by a click, %s: stays held', async call => {
    await askedClaim();
    failing(call, 'drop');
    expect(await byCard()).toMatchObject({ body: { state: 'coming' } });
    expect(await row()).toMatchObject({ state: 'charging', unsent: null });
  });

  it('by the run, account lookup: stays held', async () => {
    await askedClaim();
    failing('account lookup', 'drop');
    await run(); later(20); await run();
    expect(await row()).toMatchObject({ state: 'charging', unsent: null });
  });
});

describe('h and i: a click takes over an asked claim and the card is refused at the copy', () => {
  const searchBehind: Fault = { status: 200, json: { data: [], has_more: false } };
  const fault = () => { stripe.fault = (method, path) => isCall('payment search', method, path) ? searchBehind : isCall('card copy', method, path) ? REFUSED_CARD : null; };

  it('h: the search does not show the payment yet: still held, then recorded as paid from the list', async () => {
    await setUp();
    stripe.loseAnswer = true;
    await run();
    later(3);
    fault();
    expect(await byCard()).toMatchObject({ body: { state: 'coming' } });
    await held();
    later(3); await run();
    expect(await row()).toMatchObject({ state: 'paid', payment_intent: stripe.charged()[0]!.id });
    expect(stripe.charged()).toHaveLength(1);
  });

  it('i: Stripe never charged: the run reads the list and the claim ends as declined, not held', async () => {
    await setUp();
    failing('payment request', 'drop');
    await run();
    later(3);
    fault();
    expect(await byCard()).toMatchObject({ body: { state: 'coming' } });
    expect(await row()).toMatchObject({ state: 'charging' });
    later(3); await run();
    expect(await row()).toMatchObject({ state: 'declined' });
    later(20); await run();
    expect(await row()).toMatchObject({ state: 'declined' });
    expect(stripe.charged()).toHaveLength(0);
  });
});

describe('a claim left behind by a run that stopped', () => {
  const claim = (unsent: number | null, claimedAt: number) => r.env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, at, origin, unsent) VALUES (?, 'charging', 41, 'solver', 'acct_solver', 45, 'pm_owner', ?, 'merge', ?)`).bind(ID, claimedAt, unsent).run();

  it('before the payment request: ended by the next run once stale, with no call to Stripe and no 15 minutes', async () => {
    await setUp();
    const claimedAt = r.clock.at;
    await claim(claimedAt, claimedAt);
    later(1); await run();
    expect(await row()).toMatchObject({ state: 'charging' });
    later(1); await run();
    expect(stripe.calls).toEqual([]);
    await notHeld();
    later(5); await run();
    expect(stripe.charged()).toHaveLength(1);
  });

  it.each([['no value', null], ['an earlier claim\'s value', NOW]])('g: a claim with %s in the column counts as asked for: held while the list cannot be read', async (_name, unsent) => {
    await setUp();
    await claim(unsent, r.clock.at);
    stripe.fault = (_method, path) => path.startsWith('/v1/payment_intents') ? 'drop' : null;
    later(20); await run();
    expect(await row()).toMatchObject({ state: 'charging' });
    expect(asked()).toBe(0);
  });

  it('g: pf80.sql leaves an existing charging row with no value, so it counts as asked for', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(schemaAt('46268331'));
    db.exec(`INSERT INTO charges (bounty_id, state, at) VALUES ('${ID}', 'charging', 1)`);
    db.exec(readFileSync(new URL('../../packages/box-platform/migrations/pf80.sql', import.meta.url), 'utf8'));
    expect(db.prepare('SELECT state, unsent, unsent IS at AS unsent_claim FROM charges').get()).toEqual({ state: 'charging', unsent: null, unsent_claim: 0 });
    expect(db.prepare(`SELECT note FROM migrations WHERE name = 'pf80.sql'`).get()).toBeDefined();
    db.close();
  });
});

describe('a page that could not be made, or came back late', () => {
  it.each(['Stripe', 'PayPal'])('%s: the minute run frees a row with no page after 2 minutes, and automatic payment goes on', async provider => {
    await setUp();
    if (provider === 'Stripe') stripe.fault = (method, path) => method === 'POST' && path === '/v1/checkout/sessions' ? 'drop' : null;
    else paypal.fault = (method, path) => method === 'POST' && path === '/v2/checkout/orders' ? 500 : undefined;
    expect((await (provider === 'Stripe' ? openStripe() : openPayPal())).status).toBe(503);
    expect(await row()).toMatchObject({ state: 'owner-paying', payment_intent: null });
    stripe.fault = null;
    later(1); await freePages(r.env);
    expect(await row()).toMatchObject({ state: 'owner-paying' });
    later(2); await freePages(r.env);
    expect(await row()).toMatchObject({ state: 'looked' });
    later(5); await run();
    expect(stripe.charged()).toHaveLength(1);
  });

  it('Stripe\'s page made after the row was freed is closed and its address is not given out', async () => {
    await setUp(false);
    stripe.fault = async (method, path) => {
      if (method !== 'POST' || path !== '/v1/checkout/sessions') return;
      stripe.fault = null;
      later(3); await freePages(r.env);
    };
    const answer = await openStripe();
    expect(answer.body.url).toBeUndefined();
    expect(answer.body.detail).toContain('This bounty changed while the page was opening.');
    expect([...stripe.sessions.values()].map(one => one.status)).toEqual(['expired']);
    expect(await row()).toMatchObject({ state: 'looked', payment_intent: null });
  });

  it('a second click while the first is making Stripe\'s page: the page given out stays open', async () => {
    await setUp(false);
    let second: Awaited<ReturnType<typeof openStripe>> | null = null;
    stripe.fault = async (method, path) => {
      if (method !== 'POST' || path !== '/v1/checkout/sessions') return;
      stripe.fault = null;
      later(1); second = await openStripe();
    };
    const first = await openStripe();
    const url = second!.body.url!;
    expect(first.body.url === undefined || first.body.url === url).toBe(true);
    expect(stripe.sessions.get(url.split('/').at(-1)!)!.status).toBe('open');
    expect(await row()).toMatchObject({ state: 'owner-paying', payment_intent: url.split('/').at(-1) });
  });

  it('PayPal\'s order made after the row was freed is not recorded and its address is not given out', async () => {
    await setUp(false);
    paypal.fault = async (method, path) => {
      if (method !== 'POST' || path !== '/v2/checkout/orders') return;
      paypal.fault = null;
      later(3); await freePages(r.env);
    };
    const answer = await openPayPal();
    expect(answer.body.url).toBeUndefined();
    expect(answer.body.detail).toContain('This bounty changed while the page was opening.');
    expect(await row()).toMatchObject({ state: 'looked', payment_intent: null });
  });
});
