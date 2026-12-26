import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { settleCharges } from '../../packages/box-platform/src/charge.js';
import { settlePayPal } from '../../packages/box-platform/src/paypal-pay.js';
import type { Env } from '../../packages/box-platform/src/github.js';
import { refreshUntilDone, rig, MINUTE, NOW, type Rig, listDirect } from './support.js';
import { StripeStandin } from './stripe-standin.js';
import { PayPalStandin } from './paypal-standin.js';
import type { StandinIssue } from '../../packages/box-platform/standin/standin.js';

// The owner's click on the saved card (POST /api/b/<id>/pay-saved). Stripe only. It shares one claim with the scheduled run.
const ORIGIN = 'https://board.test';
const REPO = 'owner/project';
const OWNER = { github_id: 8001, login: 'owner' };
const SOLVER = 'solver';
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();
let r: Rig;
let stripe: StripeStandin;
let paypal: PayPalStandin;
let id: string;
let issue: StandinIssue;
const get = async (path: string, token?: string) => handle(new Request(`${ORIGIN}${path}`, { headers: token ? { cookie: `__Host-board_session=${token}` } : {} }), r.env);
const post = async (path: string, body: unknown, token?: string) => handle(new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', ...(token ? { cookie: `__Host-board_session=${token}` } : {}) }, body: JSON.stringify(body) }), r.env);
async function session(githubId = OWNER.github_id, login = OWNER.login) {
  const token = `session-${githubId}`;
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))].map(b => b.toString(16).padStart(2, '0')).join('');
  await r.env.DB.prepare('INSERT OR REPLACE INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)').bind(digest, githubId, login, NOW + 86400000).run();
  return token;
}
/** A saved card with NO automatic payment switched on: only the owner's click can charge. */
async function cardOnly() {
  await r.env.DB.prepare(`INSERT INTO pay_settings (github_id, customer_id, payment_method, limit_per_bounty) VALUES (?, 'cus_owner', 'pm_owner', 50)`).bind(OWNER.github_id).run();
}
/** A saved card and the automatic payment on, with a maximum above the reward. */
async function cardAndAutomatic() {
  await cardOnly();
  await r.env.DB.prepare('INSERT OR IGNORE INTO automatic_payment (github_id, maximum, on_at) VALUES (?, 50, ?)').bind(OWNER.github_id, at(-1000)).run();
}
async function connectedStripe(ready = true) {
  stripe.accounts.set('acct_solver', { charges_enabled: ready });
  await r.env.DB.prepare(`INSERT INTO stripe_accounts (github_id, account_id, ready, ready_at) VALUES (7001, 'acct_solver', ?, ?)`).bind(ready ? 1 : 0, ready ? at(0) : null).run();
}
async function approve(suffix = ' on merge', minutes = 1) {
  issue.comments = [{ login: OWNER.login, body: `OMAKASE APPROVE ${id.toUpperCase()} $45${suffix.toUpperCase()}`, association: 'OWNER', created_at: at(minutes) }];
  r.clock.at = NOW + 20 * MINUTE;
  await refreshUntilDone(r);
}
const click = (amount = 45, token?: string) => post(`/api/b/${id}/pay-saved`, { amount }, token ?? undefined);
const clickAsOwner = async (amount = 45) => click(amount, await session());
async function state() { return (await r.env.DB.prepare('SELECT state, provider FROM charges WHERE bounty_id = ?').bind(id).first<{ state: string; provider: string | null }>()) ?? null; }
async function settleTwice() { await settleCharges(r.env); r.clock.at += 10 * MINUTE; await settleCharges(r.env); }
const answer = async (res: Response) => ({ status: res.status, body: (await res.json()) as { state?: string; error?: string } });

beforeEach(async () => {
  r = await rig('standin-read'); stripe = new StripeStandin(); paypal = new PayPalStandin();
  Object.assign(r.env, { STRIPE_SECRET_KEY: 'standin', STRIPE_API: await stripe.start(), PAYPAL_CLIENT_ID: 'standin', PAYPAL_SECRET: 'standin', PAYPAL_API: await paypal.start(), GITHUB_WEB: r.env.GITHUB_API, GITHUB_OAUTH_CLIENT_ID: r.standin.oauthClientId });
  r.standin.repositories.set(REPO, { visibility: 'public', language: 'TypeScript' });
  r.standin.accountIds.set(OWNER.login, OWNER.github_id); r.standin.accountIds.set(SOLVER, 7001);
  issue = { id: 'plain-12', plain: true, repository: REPO, number: 12, title: 'Fix it', task: 'Fix it', poster: OWNER.login, amount: 0, createdAt: at(-10), state: 'open',
    pulls: [{ number: 41, author: SOLVER, state: 'closed', merged_at: at(5), created_at: at(2) }] };
  r.standin.issues.push(issue);
  const listed = await listDirect(r.env, OWNER, `https://github.com/${REPO}/issues/12`, 45, NOW, true);
  expect(listed).toHaveProperty('id'); id = (listed as { id: string }).id;
});
afterEach(async () => { await stripe.stop(); await paypal.stop(); await r.close(); });

describe('pay-saved: the owner\'s click on the saved card (Stripe only)', () => {
  it('pays once with no automatic payment on, and a second click says already paid', async () => {
    await cardOnly(); await connectedStripe(); await approve();
    expect(await answer(await clickAsOwner())).toEqual({ status: 200, body: { state: 'paid', message: expect.any(String) } });
    expect(stripe.charged()).toHaveLength(1);
    expect(await answer(await clickAsOwner())).toMatchObject({ status: 200, body: { state: 'paid' } });
    expect(stripe.charged()).toHaveLength(1);
  });
  it('the scheduled run after the click charges nothing more', async () => {
    await cardAndAutomatic(); await connectedStripe(); await approve();
    await clickAsOwner(); await settleTwice();
    expect(stripe.charged()).toHaveLength(1);
  });
  it('the scheduled run first, then the click, charges once', async () => {
    await cardAndAutomatic(); await connectedStripe(); await approve();
    await settleTwice(); expect(stripe.charged()).toHaveLength(1);
    expect(await answer(await clickAsOwner())).toMatchObject({ status: 200, body: { state: 'paid' } });
    expect(stripe.charged()).toHaveLength(1);
  });
  it('two clicks at the same moment charge once: one paid, one on its way', async () => {
    await cardOnly(); await connectedStripe(); await approve();
    const [a, b] = await Promise.all([clickAsOwner(), clickAsOwner()]);
    const states = [(await a.json() as { state: string }).state, (await b.json() as { state: string }).state].sort();
    expect(states).toEqual(['coming', 'paid']);
    expect(stripe.charged()).toHaveLength(1);
  });
  it('a click while a run holds a fresh claim charges nothing, and neither does the run', async () => {
    await cardOnly(); await connectedStripe(); await approve();
    // A run took the claim a moment ago; it has not finished, so neither the click nor the next run may charge.
    await r.env.DB.prepare("INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, provider, origin, at) VALUES (?, 'charging', 41, 'solver', 'acct_solver', 45, 'pm_owner', NULL, 'merge', ?)").bind(id, r.clock.at).run();
    expect(await answer(await clickAsOwner())).toMatchObject({ status: 200, body: { state: 'coming' } });
    await settleTwice();
    expect(stripe.charged()).toHaveLength(0);
  });
  it('a wrong amount is refused and charges nothing', async () => {
    await cardOnly(); await connectedStripe(); await approve();
    expect(await answer(await clickAsOwner(40))).toMatchObject({ status: 409, body: { state: 'refused' } });
    expect(stripe.charged()).toHaveLength(0);
  });
  it('a read that is not the poster is refused and charges nothing', async () => {
    await cardOnly(); await connectedStripe(); await approve();
    expect((await click(45, await session(7001, SOLVER))).status).toBe(403);
    expect(stripe.charged()).toHaveLength(0);
  });
  it('a solver not ready on Stripe is refused, and PayPal is never used instead', async () => {
    await cardOnly(); await connectedStripe(false); await approve();
    expect(await answer(await clickAsOwner())).toMatchObject({ status: 409 });
    expect(stripe.charged()).toHaveLength(0); expect(paypal.orders).toHaveLength(0);
    expect(await state()).not.toMatchObject({ provider: 'paypal' });
  });
  it('no saved card is refused and charges nothing', async () => {
    await connectedStripe(); await approve();
    expect(await answer(await clickAsOwner())).toMatchObject({ status: 409 });
    expect(stripe.charged()).toHaveLength(0);
  });
  it('with Stripe not set up the click is refused and charges nothing', async () => {
    await cardOnly(); await connectedStripe(); await approve();
    delete (r.env as { STRIPE_SECRET_KEY?: string }).STRIPE_SECRET_KEY;
    expect(await answer(await clickAsOwner())).toMatchObject({ status: 409, body: { state: 'refused', message: expect.stringContaining('not set up') } });
  });
  it('a declined card says so; the same card tried again says so; a working card then pays once', async () => {
    await cardOnly(); await connectedStripe(); await approve();
    stripe.card = 'declined';
    expect(await answer(await clickAsOwner())).toMatchObject({ body: { state: 'declined' } });
    expect(await answer(await clickAsOwner())).toMatchObject({ body: { state: 'declined' } });
    expect(stripe.charged()).toHaveLength(0);
    stripe.card = 'ok';
    expect(await answer(await clickAsOwner())).toMatchObject({ body: { state: 'declined' } });
    expect(stripe.charged()).toHaveLength(0);
    // Replacing the card is the way on: the new card is tried once and pays.
    await r.env.DB.prepare("UPDATE pay_settings SET payment_method = 'pm_owner_new' WHERE github_id = ?").bind(OWNER.github_id).run();
    expect(await answer(await clickAsOwner())).toMatchObject({ body: { state: 'paid' } });
    expect(stripe.charged()).toHaveLength(1);
  });
});

describe('/api/me: how a you_owe payment is sent', () => {
  const me = async (token?: string) => (await (await get('/api/me', token ?? await session())).json() as { you_owe: { id: string; via: string | null; ways: { way: string; value?: string }[] }[] }).you_owe;
  /** The owner accepted the one solution (automatic payment off), so the bounty owes its author. */
  const accepted = async () => r.env.DB.prepare('INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES (?, 41, ?, 9001, ?)').bind(id, 'a'.repeat(40), at(3)).run();
  it('names the ways (Stripe, public and owner-only kinds) with no method value, and a paid row leaves the list', async () => {
    await cardOnly(); await connectedStripe(); await approve(); await accepted();
    await r.env.DB.prepare(`INSERT INTO methods (github_id, login, position, kind, value, chain, visibility) VALUES (7001, 'solver', 0, 'paypal', 'https://paypal.me/solver', NULL, 'everyone')`).run();
    await r.env.DB.prepare(`INSERT INTO methods (github_id, login, position, kind, value, chain, visibility) VALUES (7001, 'solver', 1, 'wallet', 'WALLETADDRESS0000000000', 'Base', 'owner-only')`).run();
    expect(await me()).toEqual([expect.objectContaining({ id, via: null, ways: [{ way: 'stripe' }, { way: 'paypal' }, { way: 'wallet' }] })]);
    await r.env.DB.prepare("INSERT INTO paid_clicks (bounty_id, by_login, to_login, at, amount, withdrawn) VALUES (?, ?, ?, ?, 45, 0)").bind(id, OWNER.login, SOLVER, at(30)).run();
    expect(await me()).toEqual([]);
  });
  it('shows via Stripe for a charge that is on its way, and offers no ways while it is on its way', async () => {
    await cardOnly(); await connectedStripe(); await approve(); await accepted();
    await r.env.DB.prepare("INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, provider, origin, at) VALUES (?, 'charging', 41, 'solver', 'acct_solver', 45, 'pm_owner', NULL, 'owner', ?)").bind(id, r.clock.at).run();
    expect(await me()).toEqual([expect.objectContaining({ id, via: 'stripe', ways: [] })]);
  });
  it('a declined Stripe charge still says via Stripe, and a solver with neither Stripe nor PayPal has no ways', async () => {
    await cardOnly(); await approve(); await accepted();
    expect(await me()).toEqual([expect.objectContaining({ id, via: null, ways: [] })]);
    await r.env.DB.prepare("INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, provider, origin, at) VALUES (?, 'declined', 41, 'solver', 'acct_solver', 45, 'pm_owner', NULL, 'owner', ?)").bind(id, r.clock.at).run();
    expect(await me()).toEqual([expect.objectContaining({ id, via: 'stripe' })]);
  });
  it('a PayPal-only solver is offered PayPal and never Stripe', async () => {
    await cardOnly(); await approve(); await accepted();
    await r.env.DB.prepare(`INSERT INTO paypal_accounts (github_id, payer_id, at) VALUES (7001, 'SOLVERPAYPAL1', ?)`).bind(NOW).run();
    expect(await me()).toEqual([expect.objectContaining({ id, ways: [{ way: 'paypal' }] })]);
  });
  it('reads 200 owed bounties (the list shows at most 50) with the same number of ways queries as one row', async () => {
    await cardOnly(); await connectedStripe(); await approve(); await accepted();
    const extra = async () => {
      const seen: string[] = [];
      const real = r.env.DB.prepare.bind(r.env.DB);
      const env = { ...r.env, DB: Object.assign(Object.create(r.env.DB), { prepare: (sql: string) => { seen.push(sql); return real(sql); } }) };
      await handle(new Request(`${ORIGIN}/api/me`, { headers: { cookie: `__Host-board_session=${await session()}` } }), env);
      return seen.filter(sql => /stripe_accounts|paypal_accounts|FROM methods/.test(sql)).length;
    };
    const one = await extra();
    for (let k = 2; k <= 200; k++) {
      const next = `bt-${k.toString(16).padStart(12, '0')}`;
      await r.env.DB.prepare(`INSERT INTO bounties (id, repository, issue_number, title, task, poster, poster_id, issue_state, amount, created_at, work_commit, seen_at, source) SELECT ?, repository, issue_number + ?, title, task, poster, poster_id, issue_state, amount, created_at, work_commit, seen_at, source FROM bounties WHERE id = ?`).bind(next, k * 1000, id).run();
      for (const table of ['pull_requests', 'acceptances']) {
        for (const row of (await r.env.DB.prepare(`SELECT * FROM ${table} WHERE bounty_id = ?`).bind(id).all<Record<string, unknown>>()).results) {
          const cols = Object.keys(row);
          await r.env.DB.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).bind(...cols.map(c => c === 'bounty_id' ? next : (row[c] as string | number | null) ?? null)).run();
        }
      }
    }
    expect((await me()).length).toBe(50);
    expect(await extra()).toBe(one);
  });
});

describe('the saved card over a page left open, and the answers', () => {
  const oneClick = async () => { const res = await post(`/api/b/${id}/pay`, { amount: 45 }, await session()); return (await res.json() as { url: string }).url; };
  const payPal = async () => { const res = await post(`/api/b/${id}/pay-paypal`, {}, await session()); expect(res.status).toBe(200); return (await res.json() as { url: string }).url; };
  const connectPayPal = () => r.env.DB.prepare(`INSERT INTO paypal_accounts (github_id, payer_id, at) VALUES (7001, 'SOLVERPAYPAL1', ?)`).bind(NOW).run();
  const sessionOf = (url: string) => stripe.sessions.get(url.split('/').pop()!)!;
  /** The claim finds a row another run or click wrote a moment before it: the change runs first, inside the claim's own read. */
  const racing = (change: string): Env => {
    const real = r.env.DB;
    const DB = new Proxy(real, { get(target, key) {
      if (key !== 'prepare') { const v = Reflect.get(target, key); return typeof v === 'function' ? v.bind(target) : v; }
      return (sql: string) => {
        const stmt = target.prepare(sql);
        if (!sql.includes("DO UPDATE SET state = 'charging'")) return stmt;
        return { bind: (...args: (string | number | null)[]) => { const bound = stmt.bind(...args); return { first: async () => { await target.prepare(change).run(); return bound.first(); }, run: () => bound.run(), all: () => bound.all() }; } };
      };
    } });
    return { ...r.env, DB } as Env;
  };
  const insertRow = (state: string, at: number) => `INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, provider, origin, at) VALUES ('${id}', '${state}', 41, 'solver', 'acct_solver', 45, 'pm_owner', NULL, 'owner', ${at})`;
  const clickIn = async (env: Env) => handle(new Request(`${ORIGIN}/api/b/${id}/pay-saved`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: `__Host-board_session=${await session()}` }, body: JSON.stringify({ amount: 45 }) }), env);

  it('an abandoned Stripe page does not block the saved card: charged once, and the old page is expired', async () => {
    await cardOnly(); await connectedStripe(); await approve();
    const url = await oneClick(); const page = sessionOf(url);
    expect(await answer(await clickAsOwner())).toMatchObject({ status: 200, body: { state: 'paid' } });
    expect(stripe.charged()).toHaveLength(1);
    expect(page.status).toBe('expired');
    expect(await state()).toMatchObject({ state: 'paid' });
  });
  it('a Stripe page paid just before it is closed: answered paid, the saved card charges nothing more', async () => {
    await cardOnly(); await connectedStripe(); await approve();
    const page = sessionOf(await oneClick());
    stripe.payPage(page.id);
    expect(await answer(await clickAsOwner())).toMatchObject({ status: 200, body: { state: 'paid' } });
    expect(stripe.charged()).toHaveLength(1);
  });
  it('an open PayPal order does not block the saved card: charged once, and a later approval captures nothing', async () => {
    await cardOnly(); await connectedStripe(); await connectPayPal(); await approve();
    await payPal();
    const order = paypal.orders[0]!;
    expect(order.status).toBe('PAYER_ACTION_REQUIRED');
    expect(await answer(await clickAsOwner())).toMatchObject({ status: 200, body: { state: 'paid' } });
    expect(stripe.charged()).toHaveLength(1);
    paypal.approve(order.id);
    r.clock.at += 2 * MINUTE; await settlePayPal(r.env); // The sweep takes orders a minute old or more.
    expect(paypal.captures).toHaveLength(0);
    expect(stripe.charged()).toHaveLength(1);
  });
  it('an approved PayPal order that PayPal will not capture: the saved card answers coming, and nothing is charged', async () => {
    await cardOnly(); await connectedStripe(); await connectPayPal(); await approve();
    await payPal(); paypal.approve(paypal.orders[0]!.id); paypal.captureRefused = true;
    expect(await answer(await clickAsOwner())).toMatchObject({ status: 200, body: { state: 'coming' } });
    expect(stripe.charged()).toHaveLength(0); expect(paypal.captures).toHaveLength(0);
  });
  it('an approved PayPal order that captures: the saved card answers paid and charges nothing', async () => {
    await cardOnly(); await connectedStripe(); await connectPayPal(); await approve();
    await payPal(); paypal.approve(paypal.orders[0]!.id);
    expect(await answer(await clickAsOwner())).toMatchObject({ status: 200, body: { state: 'paid' } });
    expect(stripe.charged()).toHaveLength(0); expect(paypal.captures).toHaveLength(1);
  });
  it('a PayPal capture and the saved card at the same moment: one payment, whichever order they run in', async () => {
    await cardOnly(); await connectedStripe(); await connectPayPal(); await approve();
    await payPal(); paypal.approve(paypal.orders[0]!.id);
    r.clock.at += 2 * MINUTE;
    await Promise.all([settlePayPal(r.env), clickAsOwner()]);
    expect(paypal.captures.length + stripe.charged().length).toBe(1);
  });
  it('the saved card first, then the capture: one payment; the capture finds the order replaced and captures nothing', async () => {
    await cardOnly(); await connectedStripe(); await connectPayPal(); await approve();
    await payPal();
    expect(await answer(await clickAsOwner())).toMatchObject({ status: 200, body: { state: 'paid' } });
    paypal.approve(paypal.orders[0]!.id);
    r.clock.at += 2 * MINUTE; await settlePayPal(r.env); // The sweep takes orders a minute old or more.
    expect(paypal.captures).toHaveLength(0); expect(stripe.charged()).toHaveLength(1);
  });
  it('the capture first, then the saved card: one payment, and the card answers paid', async () => {
    await cardOnly(); await connectedStripe(); await connectPayPal(); await approve();
    await payPal(); paypal.approve(paypal.orders[0]!.id);
    r.clock.at += 2 * MINUTE; await settlePayPal(r.env); // The sweep takes orders a minute old or more.
    expect(paypal.captures).toHaveLength(1);
    expect(await answer(await clickAsOwner())).toMatchObject({ status: 200, body: { state: 'paid' } });
    expect(stripe.charged()).toHaveLength(0);
  });
  it('Stripe says the solver cannot receive: refused, and nothing is charged', async () => {
    await cardOnly(); await connectedStripe(); await approve();
    stripe.accounts.delete('acct_solver');
    expect(await answer(await clickAsOwner())).toMatchObject({ status: 409, body: { state: 'refused', message: expect.stringContaining("can't receive through Stripe right now. Nothing was charged.") } });
    expect(stripe.charged()).toHaveLength(0);
  });
  it('the claim finds a fresh run on the bounty: coming, nothing charged', async () => {
    await cardOnly(); await connectedStripe(); await approve();
    expect(await answer(await clickIn(racing(insertRow('charging', r.clock.at))))).toMatchObject({ status: 200, body: { state: 'coming' } });
    expect(stripe.charged()).toHaveLength(0);
  });
  it('the claim finds the bounty already paid: paid, nothing charged again', async () => {
    await cardOnly(); await connectedStripe(); await approve();
    expect(await answer(await clickIn(racing(insertRow('paid', r.clock.at))))).toMatchObject({ status: 200, body: { state: 'paid' } });
    expect(stripe.charged()).toHaveLength(0);
  });
  it('the claim finds the bounty changed to something else: refused, and the page says so', async () => {
    await cardOnly(); await connectedStripe(); await approve();
    expect(await answer(await clickIn(racing(insertRow('owner-must-authenticate', r.clock.at))))).toMatchObject({ status: 409, body: { state: 'refused', message: 'This payment just changed. Nothing was charged. Next: reload the page.' } });
    expect(stripe.charged()).toHaveLength(0);
  });
});

describe('the card is never held by a page that cannot be used', () => {
  const click = async () => (await clickAsOwner());
  const rowAt = (provider: string | null, at: number) => r.env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, provider, payment_intent, origin, at) VALUES (?, 'owner-paying', 41, 'solver', 'acct_solver', 45, NULL, ?, NULL, 'owner', ?)`).bind(id, provider, at).run();
  const connectPayPal = () => r.env.DB.prepare(`INSERT INTO paypal_accounts (github_id, payer_id, at) VALUES (7001, 'SOLVERPAYPAL1', ?)`).bind(NOW).run();

  it.each([null, 'paypal'] as (string | null)[])('a page with provider %s that never got an intent is replaced once it is stale: paid by the card', async provider => {
    await cardOnly(); await connectedStripe(); await connectPayPal(); await approve();
    await rowAt(provider, r.clock.at - 3 * MINUTE);
    expect(await answer(await click())).toMatchObject({ status: 200, body: { state: 'paid' } });
    expect(stripe.charged()).toHaveLength(1);
  });
  it.each([null, 'paypal'] as (string | null)[])('a page with provider %s and no intent, younger than a stale claim, stays coming and charges nothing', async provider => {
    await cardOnly(); await connectedStripe(); await connectPayPal(); await approve();
    await rowAt(provider, r.clock.at - 30 * 1000);
    expect(await answer(await click())).toMatchObject({ status: 200, body: { state: 'coming' } });
    expect(stripe.charged()).toHaveLength(0);
  });
  it('a PayPal order PayPal no longer has (404) is free: the card pays', async () => {
    await cardOnly(); await connectedStripe(); await connectPayPal(); await approve();
    await (await post(`/api/b/${id}/pay-paypal`, {}, await session())).json();
    paypal.orders.length = 0;
    expect(await answer(await click())).toMatchObject({ status: 200, body: { state: 'paid' } });
    expect(stripe.charged()).toHaveLength(1);
  });
  it('a voided PayPal order is free: the card pays, and PayPal captures nothing later', async () => {
    await cardOnly(); await connectedStripe(); await connectPayPal(); await approve();
    await (await post(`/api/b/${id}/pay-paypal`, {}, await session())).json();
    paypal.orders[0]!.status = 'VOIDED';
    expect(await answer(await click())).toMatchObject({ status: 200, body: { state: 'paid' } });
    expect(stripe.charged()).toHaveLength(1); expect(paypal.captures).toHaveLength(0);
  });
  it('Stripe refusing the payment is refused, not declined, and charges nothing', async () => {
    await cardOnly(); await connectedStripe(); await approve();
    stripe.card = 'refused';
    expect(await answer(await click())).toMatchObject({ status: 409, body: { state: 'refused', message: 'Stripe refused this payment. Nothing was charged.' } });
    expect(stripe.charged()).toHaveLength(0);
  });
});
