// BT108, relay off: a pull request by the poster's own account is never paid, by accept and by merge. The owner is poster and solver;
// the owner has a saved card, automatic payment on, and a connected Stripe account, so the only reason for no payment is the rule itself.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { settleCharges } from '../../packages/box-platform/src/charge.js';
import { type StandinIssue, type StandinPull } from '../../packages/box-platform/standin/standin.js';
import { MINUTE, NOW, rig, type Rig, refreshUntilDone } from './support.js';
import { StripeStandin } from './stripe-standin.js';

type Comment = NonNullable<StandinIssue['comments']>[number];
const ORIGIN = 'https://board.test';
const OWNER = 'example-mara';
const OWNER_ID = 8001;
const REPOSITORY = 'example-org/ledger';
const WEBHOOK_SECRET = 'standin-webhook-word';
const ID = 'bt-00000000000b';
const SHA_A = 'a'.repeat(40);
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();

let r: Rig;
let s: StripeStandin;
let env: Rig['env'];
let accountId = '';

async function signIn(github_id: number, login: string): Promise<string> {
  const token = `session-${github_id}`;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  await env.DB.prepare('INSERT OR REPLACE INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)').bind([...digest].map(byte => byte.toString(16).padStart(2, '0')).join(''), github_id, login, NOW + 30 * 24 * 60 * 60 * 1000).run();
  return token;
}
const post = async (path: string, token: string, body: unknown = {}) => {
  const response = await handle(new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: `__Host-board_session=${token}` }, body: JSON.stringify(body) }), env);
  return { status: response.status, body: await response.json() as any };
};

/** The owner saves a card and allows automatic payment up to 45 dollars. */
async function ownerOn(): Promise<void> {
  const token = await signIn(OWNER_ID, OWNER);
  expect((await post('/api/me/card', token)).status).toBe(200);
  s.sessionCustomer = (await env.DB.prepare('SELECT customer_id FROM pay_settings WHERE github_id = ?').bind(OWNER_ID).first<{ customer_id: string }>())!.customer_id;
  expect((await post('/api/me/card/saved', token, { session: 'cs_test_1', maximum: 45 })).status).toBe(200);
  expect((await post('/api/me/pay', token, { automatic: true, maximum: 45 })).status).toBe(200);
}
/** The owner, as solver, connects Stripe; Stripe then says the account is ready. */
async function ownerSolverReady(): Promise<string> {
  const token = await signIn(OWNER_ID, OWNER);
  expect((await post('/api/me/stripe/connect', token, { country: 'US' })).status).toBe(200);
  const { account_id } = (await env.DB.prepare('SELECT account_id FROM stripe_accounts WHERE github_id = ?').bind(OWNER_ID).first<{ account_id: string }>())!;
  s.accounts.get(account_id)!.charges_enabled = true;
  await post('/api/me/stripe/read', token);
  return account_id;
}
const board = () => r.standin.issues[0]!;
async function look(): Promise<void> {
  r.clock.at += 16 * MINUTE;
  await refreshUntilDone(r);
  await settleCharges(env);
}
const say = (body: string, minute: number): Comment => {
  const comment: Comment = { login: OWNER, association: 'OWNER', body, created_at: at(minute), updated_at: at(minute) };
  board().comments!.push(comment);
  return comment;
};
const charged = () => s.charged(accountId);

/** An open bounty whose only pull request is by the poster. */
async function open(): Promise<void> {
  await ownerOn();
  accountId = await ownerSolverReady();
  r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
  const own: StandinPull = { number: 7, author: OWNER, state: 'open', created_at: at(-5), commits: [SHA_A] };
  r.standin.issues = [{ id: ID, repository: REPOSITORY, number: 1, title: 'Fix it', task: 'Fix it.', poster: OWNER, amount: 45, createdAt: at(-1), state: 'open', pulls: [own], comments: [] }];
  r.clock.at = NOW + MINUTE;
  await refreshUntilDone(r);
}

beforeEach(async () => {
  r = await rig();
  s = new StripeStandin();
  r.standin.accountIds.set(OWNER, OWNER_ID);
  env = { ...r.env, STRIPE_SECRET_KEY: 'standin-key', STRIPE_API: await s.start(), STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET };
});
afterEach(async () => { await s.stop(); await r.close(); });

describe('BT108, relay off: the poster\'s own pull request is never paid', () => {
  it('accepted by the owner, with the owner connected and the card saved: not charged, by accept', async () => {
    await open();
    say(`omakase accept ${ID} #7 ${SHA_A}`, 3);
    await look(); await look();
    expect(charged()).toEqual([]);
  });

  it('merged by the owner, with nothing accepted: not charged, by merge', async () => {
    await open();
    const target = board().pulls!.find(entry => entry.number === 7)!;
    Object.assign(target, { state: 'closed', merged: true, merged_at: at(6) });
    board().state = 'closed';
    board().closedAt = at(6);
    await look(); await look();
    expect(charged()).toEqual([]);
  });
});
