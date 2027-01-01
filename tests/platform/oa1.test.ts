// OA1: only `accept` makes a solver owed. Merging, however it is done, says nothing about the deal. On the real routes and
// the real runs, against the GitHub, Stripe and PayPal stand-ins.
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { settleCharges } from '../../packages/box-platform/src/charge.js';
import type { Env } from '../../packages/box-platform/src/github.js';
import { settlePayPal } from '../../packages/box-platform/src/paypal-pay.js';
import type { StandinIssue, StandinPull } from '../../packages/box-platform/standin/standin.js';
import { PayPalStandin } from './paypal-standin.js';
import { StripeStandin } from './stripe-standin.js';
import { byCommand, MINUTE, NOW, recordByHand, refreshUntilDone, rig, schemaFileAt, type Rig } from './support.js';

const ORIGIN = 'https://board.test';
const REPO = 'owner/project';
const ID = 'bt-0000000000c1';
const OWNER = { github_id: 8001, login: 'owner' };
const SOLVER = { github_id: 7001, login: 'solver' };
const OTHER = { github_id: 7002, login: 'other' };
const SECRET = 'standin-signing';
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();

let r: Rig;
let env: Env;
let stripe: StripeStandin;
let paypal: PayPalStandin;
let issue: StandinIssue;

const run = (sql: string, ...values: (string | number | null)[]) => r.env.DB.prepare(sql).bind(...values).run();
const rows = async (sql: string) => (await r.env.DB.prepare(sql).bind().all<Record<string, unknown>>()).results;

async function setUp(schema?: string): Promise<void> {
  r = await rig('standin-read', schema);
  stripe = new StripeStandin();
  paypal = new PayPalStandin();
  env = { ...r.env, STRIPE_SECRET_KEY: 'standin', STRIPE_API: await stripe.start(), STRIPE_WEBHOOK_SECRET: SECRET, PAYPAL_CLIENT_ID: 'standin', PAYPAL_SECRET: 'standin', PAYPAL_API: await paypal.start() };
  r.standin.repositories.set(REPO, { visibility: 'public', language: 'TypeScript' });
  for (const who of [OWNER, SOLVER, OTHER]) r.standin.accountIds.set(who.login, who.github_id);
  issue = { id: ID, repository: REPO, number: 12, title: 'Fix it', task: 'Fix it.', poster: OWNER.login, amount: 45, createdAt: at(-10), state: 'open', pulls: [] };
  r.standin.issues = [issue];
}
beforeEach(() => setUp());
const tearDown = async () => { await stripe.stop(); await paypal.stop(); await r.close(); };
afterEach(tearDown);

const open = (number: number, who = SOLVER, over: Partial<StandinPull> = {}): StandinPull => ({ number, author: who.login, state: 'open', created_at: at(1), ...over });
const merged = (number: number, who = SOLVER, over: Partial<StandinPull> = {}): StandinPull => open(number, who, { state: 'closed', merged_at: at(5), ...over });

async function reread(): Promise<void> {
  r.clock.at += 20 * MINUTE;
  issue.updatedAt = new Date(r.clock.at).toISOString();
  await refreshUntilDone({ ...r, env: env as Rig['env'] });
}
/** The poster's accept comment, written now, and the board's read of it. */
async function accept(number: number): Promise<void> {
  r.clock.at += MINUTE;
  const now = new Date(r.clock.at).toISOString();
  (issue.comments ??= []).push(byCommand({ login: OWNER.login, association: 'OWNER', body: `omakase accept ${ID} #${number} ${'a'.repeat(40)}`, created_at: now, updated_at: now }));
  await reread();
}
async function card(): Promise<void> {
  await run("INSERT INTO pay_settings (github_id, customer_id, payment_method) VALUES (?, 'cus_owner', 'pm_owner')", OWNER.github_id);
}
/** The owner's card and switch, and these solvers' Stripe, all as of now. */
async function paying(...solvers: (typeof SOLVER)[]): Promise<void> {
  const now = new Date(r.clock.at).toISOString();
  await card();
  await run('INSERT INTO automatic_payment (github_id, maximum, on_at) VALUES (?, 100, ?)', OWNER.github_id, now);
  for (const who of solvers) await connect(who);
}
async function connect(who: typeof SOLVER): Promise<void> {
  stripe.accounts.set(`acct_${who.login}`, { charges_enabled: true });
  await run('INSERT INTO stripe_accounts (github_id, account_id, ready, ready_at) VALUES (?, ?, 1, ?)', who.github_id, `acct_${who.login}`, new Date(r.clock.at).toISOString());
}
async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) { r.clock.at += 10 * MINUTE; await settleCharges(env); await settlePayPal(env); }
}
async function cookie(who: typeof OWNER): Promise<string> {
  const token = `session-${who.login}`;
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  await run('INSERT OR REPLACE INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)', digest, who.github_id, who.login, r.clock.at + 86400000);
  return `__Host-board_session=${token}`;
}
async function send(path: string, who?: typeof OWNER, body?: unknown, using: Env = env): Promise<{ status: number; body: any }> {
  const headers = { origin: ORIGIN, 'content-type': 'application/json', ...(who ? { cookie: await cookie(who) } : {}) };
  const response = await handle(new Request(`${ORIGIN}${path}`, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) }), using);
  return { status: response.status, body: await response.json() };
}
const bounty = async () => (await send(`/bounties/${ID}.json`)).body.bounty;
const charged = () => stripe.charged().length;
const paid = async () => (await rows('SELECT state, pull_number, solver FROM charges'))[0] ?? null;
const payLines = () => rows("SELECT bounty_id FROM to_do WHERE what = 'pay'");

/** Stripe says the charge was returned in full. */
async function refund(intent: string): Promise<void> {
  r.clock.at += MINUTE;
  stripe.refund(intent);
  const account = 'acct_solver';
  const body = JSON.stringify({ type: 'charge.refunded', account, data: { object: { payment_intent: intent } } });
  const time = Math.floor(r.clock.at / 1000);
  const signature = `t=${time},v1=${createHmac('sha256', SECRET).update(`${time}.${body}`).digest('hex')}`;
  expect((await handle(new Request(`${ORIGIN}/api/stripe/webhook`, { method: 'POST', headers: { 'stripe-signature': signature }, body }), env)).status).toBe(200);
}

const WAYS: ReadonlyArray<readonly [string, Partial<StandinPull>]> = [
  ['a merge commit', { merge_commit_sha: 'b'.repeat(40) }],
  ['a squash', { merge_commit_sha: 'c'.repeat(40) }],
  ['a rebase', { merge_commit_sha: 'd'.repeat(40) }],
  ['a push by hand', { pushed: true }]
];

describe('OA1 a: merged and never accepted', () => {
  it.each(WAYS)('%s: open on the website, nothing owed, no pay line, no charge after many runs', async (_name, how) => {
    issue.pulls = [open(41)];
    await reread();
    await paying(SOLVER);
    issue.pulls = [merged(41, SOLVER, how)];
    await reread();
    await settle();
    await reread();
    await settle();
    expect(await bounty()).toMatchObject({ state: 'solutions-waiting', accepted: null, payment: { state: 'nothing-owed', owed: null } });
    expect((await send('/api/bounties')).body.open_total).toBe(1);
    expect((await send('/bounties.json')).body.bounties).toMatchObject([{ state: 'solutions-waiting' }]);
    expect(await payLines()).toEqual([]);
    expect(charged()).toBe(0);
    expect(await paid()).toBeNull();
    expect((await send('/api/me', OWNER)).body.bounties.list[0]).toMatchObject({ stage: 'solutions' });
    const theirs = (await send('/api/me', SOLVER)).body.solutions.list[0];
    expect(theirs).toMatchObject({ stage: 'progress' });
    expect(theirs).not.toHaveProperty('note');
  });
});

describe('OA1 b: merged first, accepted later', () => {
  it('owed, and charged once when the switch and the solver\'s Stripe were in place at the accept, both after the merge', async () => {
    issue.pulls = [merged(41)];
    await reread();
    await paying(SOLVER);
    await accept(41);
    await settle();
    await settle();
    expect((await bounty()).payment).toMatchObject({ state: 'recorded', owed: { to: SOLVER.login } });
    expect(charged()).toBe(1);
  });
  it('owed, and not charged when they were put in place only after the accept', async () => {
    issue.pulls = [merged(41)];
    await reread();
    await accept(41);
    r.clock.at += MINUTE;
    await paying(SOLVER);
    await settle();
    await reread();
    await settle();
    expect((await bounty()).payment).toMatchObject({ state: 'owed', owed: { to: SOLVER.login } });
    expect(charged()).toBe(0);
  });
});

describe('OA1 c and d: only the accepted solution is owed', () => {
  it.each<[string, () => StandinPull[]]>([
    ['c: two merged, one accepted', () => [merged(41), merged(42, OTHER)]],
    ['d: one merged, another accepted', () => [merged(41), open(42, OTHER)]]
  ])('%s: that one is owed and paid, once', async (_name, pulls) => {
    issue.pulls = pulls();
    await reread();
    await paying(SOLVER, OTHER);
    await accept(42);
    await settle();
    await settle();
    expect(await bounty()).toMatchObject({ state: 'accepted', accepted: { pull_request: 42 }, payment: { owed: { to: OTHER.login } } });
    expect(charged()).toBe(1);
    expect(await paid()).toMatchObject({ state: 'paid', pull_number: 42, solver: OTHER.login });
    expect((await send('/api/me', SOLVER)).body.solutions.list[0]).toMatchObject({ stage: 'closed' });
  });
});

describe('OA1 e: a full refund of a merged solution, then another accepted', () => {
  it('that one is owed, and never charged by itself', async () => {
    issue.pulls = [merged(41), open(42, OTHER)];
    await reread();
    await paying(SOLVER, OTHER);
    await accept(41);
    await settle();
    expect(charged()).toBe(1);
    await refund(stripe.charged()[0]!.id);
    await settle();
    await accept(42);
    await settle();
    await reread();
    await settle();
    expect(await bounty()).toMatchObject({ accepted: { pull_request: 42 }, payment: { state: 'owed', owed: { to: OTHER.login }, refunded: true } });
    expect(charged()).toBe(1);
  });
});

describe('OA1 f: a payment recorded without an acceptance', () => {
  it('a provider\'s payment still shows as paid to its solver, and nothing is charged again', async () => {
    issue.pulls = [merged(41)];
    await reread();
    await paying(SOLVER);
    await accept(41);
    await settle();
    expect(charged()).toBe(1);
    await run('DELETE FROM acceptances');
    delete issue.comments;
    const before = await paid();
    await reread();
    await settle();
    expect((await bounty()).payment).toMatchObject({ state: 'recorded', owed: { to: SOLVER.login }, recorded_paid: { source: 'stripe' } });
    expect((await send(`/api/bounties/${ID}/payment`, OWNER, { method: 'saved_card', reward: 45 })).body).not.toMatchObject({ state: 'confirm' });
    expect(charged()).toBe(1);
    expect(await paid()).toEqual(before);
  });
  it('a solver\'s "I got paid" still shows as paid to them, and nothing is charged', async () => {
    issue.pulls = [merged(41)];
    await reread();
    await paying(SOLVER);
    await recordByHand(r.env.DB, ID, SOLVER.login, at(8));
    await settle();
    expect((await bounty()).payment).toMatchObject({ state: 'recorded', owed: { to: SOLVER.login }, recorded_paid: { source: 'board' } });
    await accept(41);
    await settle();
    expect(charged()).toBe(0);
  });
});

/** The acceptance moves to another pull request at the moment the claim is written: the change runs inside the claim's read. */
function acceptanceMoves(statement: string): Env {
  const real = env.DB;
  const DB = new Proxy(real, { get(target, key) {
    if (key !== 'prepare') { const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value; }
    return (sql: string) => {
      const prepared = target.prepare(sql);
      if (!sql.includes(statement)) return prepared;
      return { bind: (...args: (string | number | null)[]) => {
        const bound = prepared.bind(...args);
        const first = async () => { await target.prepare('UPDATE acceptances SET pull_number = 42').bind().run(); return bound.first(); };
        return { first, run: () => bound.run(), all: () => bound.all() };
      } };
    };
  } });
  return { ...env, DB } as Env;
}

describe('OA1: the claim requires that the recorded acceptance still names the pull request being paid', () => {
  const CHARGE = "DO UPDATE SET state = 'charging'";
  const PAGE = "DO UPDATE SET state = 'owner-paying'";
  async function accepted(): Promise<void> {
    issue.pulls = [merged(41), open(42, OTHER)];
    await reread();
    await paying(SOLVER);
    await accept(41);
  }
  const nothing = async () => {
    expect(charged()).toBe(0);
    expect(stripe.sessions.size).toBe(0);
    expect(paypal.orders).toEqual([]);
    expect((await paid())?.['pull_number'] ?? null).toBeNull();
    expect(await rows('SELECT pull_number FROM acceptances')).toEqual([{ pull_number: 42 }]);
  };

  it('the minute run', async () => {
    await accepted();
    r.clock.at += 10 * MINUTE;
    await settleCharges(acceptanceMoves(CHARGE));
    await nothing();
  });
  it('the saved-card click', async () => {
    await accepted();
    await run('DELETE FROM automatic_payment');
    const answer = await send(`/api/bounties/${ID}/payment`, OWNER, { method: 'saved_card', reward: 45 }, acceptanceMoves(CHARGE));
    expect(answer.body.state).not.toBe('paid');
    await nothing();
  });
  it('the Stripe pay page', async () => {
    await accepted();
    await run('DELETE FROM automatic_payment');
    expect((await send(`/api/bounties/${ID}/payment`, OWNER, { method: 'stripe' }, acceptanceMoves(PAGE))).status).toBe(409);
    await nothing();
  });
  it('the PayPal pay page', async () => {
    await accepted();
    await run('DELETE FROM automatic_payment');
    await run("INSERT INTO paypal_accounts (github_id, payer_id, at) VALUES (?, 'SOLVERPAYPAL1', ?)", SOLVER.github_id, NOW);
    expect((await send(`/api/bounties/${ID}/payment`, OWNER, { method: 'paypal' }, acceptanceMoves(PAGE))).status).toBe(409);
    await nothing();
  });
});

describe('OA1: the provider is asked for an earlier payment before a new charge', () => {
  it('the saved-card click records the payment it finds and charges nothing', async () => {
    issue.pulls = [open(41)];
    await reread();
    await paying(SOLVER);
    await run('DELETE FROM automatic_payment');
    await accept(41);
    stripe.intents.push({ id: 'pi_earlier', account: 'acct_solver', amount: 4500, status: 'succeeded', metadata: { bounty: ID }, application: 'ca_platform' });
    expect((await send(`/api/bounties/${ID}/payment`, OWNER, { method: 'saved_card', reward: 45 })).body).toMatchObject({ state: 'paid' });
    expect(stripe.calls.filter(call => call.startsWith('POST /v1/payment_intents'))).toEqual([]);
    expect(await paid()).toMatchObject({ state: 'paid', pull_number: 41 });
  });
});

describe('pf79.sql', () => {
  it('a board that still has pull_requests.pushed is read and paid, and the same after the column is dropped', async () => {
    await tearDown();
    await setUp(schemaFileAt('cafe35924119ebbf234f65f5e4c7cdee5e2a3c7f'));
    // pf80.sql, pf81.sql, cr1.sql and dk1.sql run before a deploy, so the code under test always finds what they add.
    for (const file of ['pf80.sql', 'pf81.sql', 'cr1.sql', 'dk1.sql']) {
      const added = readFileSync(new URL(`../../packages/box-platform/migrations/${file}`, import.meta.url), 'utf8').replace(/^--.*$/gm, '');
      for (const statement of added.split(';').filter(one => one.trim() !== '')) await run(statement);
    }
    issue.pulls = [merged(41)];
    await reread();
    await paying(SOLVER);
    await accept(41);
    await settle();
    expect(charged()).toBe(1);
    const columns = async () => (await rows('SELECT name FROM pragma_table_info(\'pull_requests\')')).map(row => row['name']);
    expect(await columns()).toContain('pushed');
    const sql = readFileSync(new URL('../../packages/box-platform/migrations/pf79.sql', import.meta.url), 'utf8').replace(/^--.*$/gm, '');
    for (const statement of sql.split(';').filter(one => one.trim() !== '')) await run(statement);
    expect(await columns()).not.toContain('pushed');
    await reread();
    expect((await bounty()).payment.state).toBe('recorded');
  });
});
