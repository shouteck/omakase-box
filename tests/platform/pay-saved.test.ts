import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { settleCharges } from '../../packages/box-platform/src/charge.js';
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
