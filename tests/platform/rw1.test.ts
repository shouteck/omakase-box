// RW1: a bounty has one reward, the amount the board read when it first listed it. Posted at $45, the issue is then edited,
// before or after the owner accepts, down to $3 or up to $90; or the database holds a `reward_changed` mark that an earlier
// version left. Through every way of paying, what is owed, charged and shown is $45, once. The tool reads the same answer
// the website gives, and states the same amount.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { listedReward } from '../../packages/box-bounty/board.js';
import { checkedPaying, paymentLine } from '../../packages/box-bounty/pay.js';
import { handle } from '../../packages/box-platform/src/api.js';
import { settleCharges } from '../../packages/box-platform/src/charge.js';
import { settlePayPal } from '../../packages/box-platform/src/paypal-pay.js';
import type { StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { setBoardAddress } from '../box/bounty/test-env.js';
import { runRoot } from '../box/bounty/support.js';
import { PayPalStandin } from './paypal-standin.js';
import { StripeStandin } from './stripe-standin.js';
import { byCommand, MINUTE, NOW, refreshUntilDone, rig, type Rig, asSent } from './support.js';

const ORIGIN = 'https://board.test';
const REPO = 'example-org/ledger';
const OWNER = { github_id: 8001, login: 'example-mara' };
const SOLVER = { github_id: 7001, login: 'example-quill' };
const ID = 'bt-00000000000a';
const POSTED = 45;
const MAXIMUM = 100; // Above both edits: only the posted amount keeps them from being charged.
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();

const CASES = [
  ['edited to $3 before accept', 'before', 3], ['edited to $3 after accept', 'after', 3],
  ['edited to $90 before accept', 'before', 90], ['edited to $90 after accept', 'after', 90],
  ['with an old reward_changed mark', 'mark', 3]
] as const;

let r: Rig;
let stripe: StripeStandin;
let paypal: PayPalStandin;
let issue: StandinIssue;
let owner: string;
let solver: string;
let folder: string;
let server: ChildProcess;
let standin: string;

beforeAll(async () => {
  folder = runRoot('rw1-board');
  mkdirSync(folder, { recursive: true });
  server = spawn(process.execPath, [fileURLToPath(new URL('../box/bounty/board-standin.cjs', import.meta.url)), folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  standin = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
});
afterAll(() => { server.kill(); });

const get = async (path: string, token?: string) => (await handle(new Request(`${ORIGIN}${path}`, { headers: token ? { cookie: `__Host-board_session=${token}` } : {} }), r.env)).json() as Promise<any>;
const post = async (path: string, token: string, body: unknown = {}) => {
  const response = await handle(new Request(`${ORIGIN}${path}`, { ...asSent(path, body), headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: `__Host-board_session=${token}` } }), r.env);
  return { status: response.status, body: await response.json() as any };
};
async function signIn(who: { github_id: number; login: string }): Promise<string> {
  const token = `session-${who.github_id}`;
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  await r.env.DB.prepare('INSERT INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)').bind(digest, who.github_id, who.login, NOW + 86400000 * 10).run();
  return token;
}
async function read(): Promise<void> { r.clock.at += 20 * MINUTE; await refreshUntilDone(r); }
async function settle(): Promise<void> { for (let turn = 0; turn < 3; turn++) { await settleCharges(r.env); await settlePayPal(r.env); r.clock.at += 10 * MINUTE; } }

/** The owner accepts, the issue is edited before or after, or an old mark sits in the database; the board has read it all. */
async function accepted(when: 'before' | 'after' | 'mark', edited: number): Promise<void> {
  const accept = async () => {
    issue.comments = [byCommand({ login: OWNER.login, association: 'OWNER', body: `omakase accept ${ID} #7 ${'a'.repeat(40)}`, created_at: new Date(r.clock.at).toISOString() })];
    await read();
  };
  const edit = async () => { issue.amount = edited; issue.updatedAt = new Date(r.clock.at + 19 * MINUTE).toISOString(); await read(); };
  if (when === 'mark') await r.env.DB.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').bind(`reward_changed/${ID}`, String(edited)).run();
  if (when === 'before') await edit();
  await accept();
  if (when === 'after') await edit();
  expect(await r.env.DB.prepare('SELECT pull_number FROM acceptances WHERE bounty_id = ?').bind(ID).first()).toEqual({ pull_number: 7 });
}

/** What the tool states, from the answer the website gives now: the reward, and its payment line. */
async function toolSays(): Promise<{ reward: number | null; line: string }> {
  const detail = await get(`/bounties/${ID}.json`);
  writeFileSync(join(folder, 'routes.json'), JSON.stringify({ [`/bounties/${ID}.json`]: { status: 200, body: detail } }));
  const reward = listedReward(ID, REPO, 1);
  return { reward, line: paymentLine(ID, reward!, SOLVER.login, checkedPaying(detail, ID, SOLVER.login, ORIGIN)) };
}

/** Every public and signed-in answer states the posted amount and no other. */
async function shown(): Promise<void> {
  const detail = (await get(`/bounties/${ID}.json`)).bounty;
  expect(detail.reward).toEqual({ amount: POSTED, currency: 'USD' });
  expect((await get('/bounties.json')).bounties.map((entry: any) => entry.reward)).toEqual(detail.state === 'open' || detail.state === 'solutions-waiting' ? [{ amount: POSTED, currency: 'USD' }] : expect.anything());
  const page = (await get(`/api/bounties/${ID}`)).bounty;
  expect(page.amount).toBe(POSTED);
  const view = await get(`/api/bounties/${ID}/payment`, owner);
  expect(view.amount).toBe(POSTED);
  expect(view.payment.owed?.amount).toBe(POSTED);
  expect(JSON.stringify([detail, page, view])).not.toMatch(/reward_changed|issue_amount/);
  const tool = await toolSays();
  expect(tool.reward).toBe(POSTED);
  expect(tool.line).toContain(`$${POSTED}`);
}

async function paidAt(source: 'stripe' | 'paypal' | 'solver'): Promise<void> {
  const view = await get(`/api/bounties/${ID}/payment`, owner);
  expect(view.payment.recorded_paid).toMatchObject({ source: source === 'solver' ? expect.any(String) : source, amount: POSTED });
  await shown();
}
const charged = () => [...stripe.charged().map(intent => intent.amount / 100), ...paypal.orders.filter(order => paypal.captures.includes(order.id)).map(order => Number(order.amount))];

beforeEach(async () => {
  setBoardAddress(standin);
  r = await rig('standin-read');
  stripe = new StripeStandin(); paypal = new PayPalStandin();
  Object.assign(r.env, { STRIPE_SECRET_KEY: 'standin', STRIPE_API: await stripe.start(), PAYPAL_CLIENT_ID: 'standin', PAYPAL_SECRET: 'standin', PAYPAL_API: await paypal.start() });
  delete (r.env as unknown as Record<string, unknown>)['ALLOW_ZERO_FOR_TESTING']; // The live board's rule on low rewards.
  r.standin.repositories.set(REPO, { visibility: 'public', language: 'TypeScript' });
  r.standin.accountIds.set(OWNER.login, OWNER.github_id); r.standin.accountIds.set(SOLVER.login, SOLVER.github_id);
  issue = { id: ID, repository: REPO, number: 1, title: 'Fix it', task: 'Fix it.', poster: OWNER.login, amount: POSTED, createdAt: at(-1), pulls: [{ number: 7, author: SOLVER.login, state: 'open', created_at: at(1) }] };
  r.standin.issues.push(issue);
  owner = await signIn(OWNER);
  solver = await signIn(SOLVER);
  await read();
});
afterEach(async () => { await stripe.stop(); await paypal.stop(); await r.close(); });

const card = () => r.env.DB.prepare(`INSERT INTO pay_settings (github_id, customer_id, payment_method) VALUES (?, 'cus_owner', 'pm_owner')`).bind(OWNER.github_id).run();
async function stripeSolver(): Promise<void> {
  stripe.accounts.set('acct_solver', { charges_enabled: true });
  await r.env.DB.prepare(`INSERT INTO stripe_accounts (github_id, account_id, ready, ready_at) VALUES (?, 'acct_solver', 1, ?)`).bind(SOLVER.github_id, at(0)).run();
}

describe.each(CASES)('RW1: posted at 45 dollars, %s', (_name, when, edited) => {
  // @guards PY2
  it('automatic payment charges $45, once', async () => {
    await card(); await stripeSolver();
    await r.env.DB.prepare('INSERT INTO automatic_payment (github_id, maximum, on_at) VALUES (?, ?, ?)').bind(OWNER.github_id, MAXIMUM, at(0)).run();
    await accepted(when, edited);
    await settle(); await read(); await settle();
    expect(charged()).toEqual([POSTED]);
    await paidAt('stripe');
  });

  // @guards PY2
  it('one click through Stripe\'s page charges $45, once, and another named amount is refused', async () => {
    await stripeSolver();
    await accepted(when, edited);
    await shown();
    for (const reward of [edited, String(POSTED)]) expect((await post(`/api/bounties/${ID}/payment`, owner, { method: 'stripe', reward })).status).toBe(409);
    expect(stripe.sessions.size).toBe(0);
    expect((await post(`/api/bounties/${ID}/payment`, owner, { method: 'stripe' })).body.url).toBeTypeOf('string');
    stripe.payPage([...stripe.sessions.keys()].at(-1)!);
    await paidAt('stripe');
    expect((await post(`/api/bounties/${ID}/payment`, owner, { method: 'stripe', reward: POSTED })).status).toBe(409);
    expect(charged()).toEqual([POSTED]);
  });

  // @guards PY2
  it('one click with the saved card charges $45, once, and another named amount is refused', async () => {
    await card(); await stripeSolver();
    await accepted(when, edited);
    await shown();
    expect((await post(`/api/bounties/${ID}/payment`, owner, { method: 'saved_card', reward: edited })).status).toBe(409);
    expect(charged()).toEqual([]);
    expect((await post(`/api/bounties/${ID}/payment`, owner, { method: 'saved_card', reward: POSTED })).body.state).toBe('paid');
    await post(`/api/bounties/${ID}/payment`, owner, { method: 'saved_card', reward: POSTED });
    expect(charged()).toEqual([POSTED]);
    await paidAt('stripe');
  });

  // @guards PY2
  it('PayPal charges $45, once, and another named amount is refused', async () => {
    await r.env.DB.prepare(`INSERT INTO paypal_accounts (github_id, payer_id, at) VALUES (?, 'SOLVERPAYPAL1', ?)`).bind(SOLVER.github_id, NOW).run();
    await accepted(when, edited);
    await shown();
    expect((await post(`/api/bounties/${ID}/payment`, owner, { method: 'paypal', reward: edited })).status).toBe(409);
    expect(paypal.orders).toEqual([]);
    expect((await post(`/api/bounties/${ID}/payment`, owner, { method: 'paypal' })).body.url).toBeTypeOf('string');
    paypal.approve(paypal.orders.at(-1)!.id);
    await settle();
    await paidAt('paypal');
    expect((await post(`/api/bounties/${ID}/payment`, owner, { method: 'paypal' })).status).not.toBe(500);
    expect(charged()).toEqual([POSTED]);
    expect(paypal.orders).toHaveLength(1);
  });

  // @guards PY2
  it('by hand, "I got paid" records $45, once, and nothing is charged', async () => {
    await accepted(when, edited);
    await shown();
    expect((await post(`/api/bounties/${ID}/receipt`, solver, { says: 'received' })).status).toBe(200);
    await post(`/api/bounties/${ID}/receipt`, solver, { says: 'received' });
    expect((await r.env.DB.prepare('SELECT amount FROM paid_clicks').all()).results).toEqual([{ amount: POSTED }]);
    await settle();
    expect(charged()).toEqual([]);
    await paidAt('solver');
  });
});
