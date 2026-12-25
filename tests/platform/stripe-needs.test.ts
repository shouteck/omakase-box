// The solver's Stripe read (S7): `needs` says whether Stripe still wants something, from the same answer that sets ready.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { NOW, rig, type Rig } from './support.js';
import { StripeStandin } from './stripe-standin.js';

const ORIGIN = 'https://board.test';
const SOLVER = 'example-quill';
const SOLVER_ID = 7001;
const WEBHOOK_SECRET = 'standin-webhook-word';

let r: Rig;
let s: StripeStandin;
let env: Rig['env'];

async function signIn(github_id: number, login: string): Promise<string> {
  const token = `session-${github_id}`;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  await env.DB.prepare('INSERT OR REPLACE INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)')
    .bind([...digest].map(byte => byte.toString(16).padStart(2, '0')).join(''), github_id, login, NOW + 60 * 60 * 1000).run();
  return token;
}
const send = async (path: string, token: string, body: unknown = {}) => {
  const response = await handle(new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: `__Host-board_session=${token}` }, body: JSON.stringify(body) }), env);
  return { status: response.status, body: await response.json() as any };
};

beforeEach(async () => {
  r = await rig();
  s = new StripeStandin();
  env = { ...r.env, STRIPE_SECRET_KEY: 'standin-key', STRIPE_API: await s.start(), STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET };
});
afterEach(async () => { await s.stop(); await r.close(); });

/** The solver connects through the route; the account is Stripe's, not yet ready. */
async function connected(): Promise<{ token: string; account: string }> {
  const token = await signIn(SOLVER_ID, SOLVER);
  expect((await send('/api/me/stripe/connect', token, { country: 'US' })).status).toBe(200);
  const row = await env.DB.prepare('SELECT account_id FROM stripe_accounts WHERE github_id = ?').bind(SOLVER_ID).first<{ account_id: string }>();
  return { token, account: row!.account_id };
}

describe('the Stripe read says whether Stripe still needs something (needs)', () => {
  it.each([
    ['submitted, nothing due', { details_submitted: true, requirements: { currently_due: [] } }, false, false],
    ['submitted, something due', { details_submitted: true, requirements: { currently_due: ['individual.verification.document'] } }, false, true],
    ['not submitted', { details_submitted: false, requirements: { currently_due: [] } }, false, true],
    ['approved', { charges_enabled: true, details_submitted: true, requirements: { currently_due: [] } }, true, false],
  ])('%s: ready and needs as Stripe says', async (_name, facts, ready, needs) => {
    const { token, account } = await connected();
    Object.assign(s.accounts.get(account)!, facts);
    const solver = (await send('/api/me/stripe/read', token)).body.pay.solver;
    expect(solver).toMatchObject({ connected: true, ready, needs });
    expect((await env.DB.prepare('SELECT ready FROM stripe_accounts WHERE github_id = ?').bind(SOLVER_ID).first<{ ready: number }>())?.ready ?? 0).toBe(ready ? 1 : 0);
  });

  it('Stripe unreachable: the field is left out, the row is not told anything', async () => {
    const { token } = await connected();
    await s.stop();
    const answer = await send('/api/me/stripe/read', token);
    expect(answer.status).toBe(200);
    expect(answer.body.pay.solver).toEqual({ connected: true, ready: false });
  });
});
