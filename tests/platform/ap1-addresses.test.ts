// AP1: every address of the website that takes a request, each method, and what it answers to whom (docs/box-v4/API.md).
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { PROBLEMS } from '../../packages/box-platform/src/problems.js';
import { ADDRESSES } from '../../packages/box-platform/src/routes.js';
import type { StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { PayPalStandin } from './paypal-standin.js';
import { StripeStandin } from './stripe-standin.js';
import { accepting, NOW, refreshUntilDone, rig, type Rig } from './support.js';

const ORIGIN = 'https://board.test';
const REPOSITORY = 'example-org/ledger';
const ID = 'bt-00000000000a';
const WHO = { another: { id: 7200, login: 'example-pike' }, poster: { id: 8001, login: 'example-mara' }, solver: { id: 7001, login: 'example-quill' } };
const ROLES = ['signed out', 'another', 'poster', 'solver'] as const;
type Role = typeof ROLES[number];

let r: Rig;
let env: Rig['env'];
const p = new PayPalStandin();
const s = new StripeStandin();

/** A bounty whose merged solution the poster accepted: the solver is owed. */
async function start(): Promise<void> {
  r = await rig('standin-token');
  r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
  for (const who of Object.values(WHO)) r.standin.accountIds.set(who.login, who.id);
  const issue: StandinIssue = { id: ID, repository: REPOSITORY, number: 1, title: 'Fix it', task: 'Fix it.', poster: WHO.poster.login, amount: 45, createdAt: new Date(NOW).toISOString(), state: 'open',
    pulls: [{ number: 7, author: WHO.solver.login, state: 'closed', merged: true, created_at: new Date(NOW).toISOString(), merged_at: new Date(NOW).toISOString(), commits: ['a'.repeat(40)] }] };
  r.standin.issues = [accepting(issue)];
  env = { ...r.env, PAYPAL_CLIENT_ID: 'standin-id', PAYPAL_SECRET: 'standin-word', PAYPAL_WEBHOOK_ID: 'standin-hook', PAYPAL_API: await p.start(), PAYPAL_WEB: 'https://www.sandbox.paypal.test', STRIPE_SECRET_KEY: 'standin-key', STRIPE_API: await s.start(), STRIPE_WEBHOOK_SECRET: 'standin-webhook-word' };
  await refreshUntilDone(r);
  for (const who of Object.values(WHO)) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`session-${who.id}`)));
    await env.DB.prepare('INSERT OR REPLACE INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)').bind([...digest].map(byte => byte.toString(16).padStart(2, '0')).join(''), who.id, who.login, NOW + 86400000).run();
  }
}
const stop = async (): Promise<void> => { await r.close(); await p.stop(); await s.stop(); };

async function ask(method: string, path: string, role: Role, body?: object, origin: string | null = ORIGIN): Promise<Response> {
  const headers: Record<string, string> = {};
  if (origin !== null) headers.origin = origin;
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (role !== 'signed out') headers.cookie = `__Host-board_session=session-${WHO[role].id}`;
  return handle(new Request(`${ORIGIN}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env);
}
/** An error is a problem of a listed type, with its status. */
async function problemOf(response: Response): Promise<string> {
  expect(response.headers.get('content-type')).toBe('application/problem+json');
  const body = await response.json() as { type: string; title: string; status: number; detail: string };
  const name = body.type.replace('https://omakasebox.dev/problems/', '') as keyof typeof PROBLEMS;
  expect([body.status, body.title]).toEqual(PROBLEMS[name]);
  expect(body.status).toBe(response.status);
  expect(body.detail.length).toBeGreaterThan(0);
  return name;
}

/** method, address, body, then the answers to: signed out, another, the poster, the solver. */
type Row = [string, string, object | undefined, ...(number | string)[]];
const B = `/api/bounties/${ID}`;
const all = (answer: number | string) => [answer, answer, answer, answer];
const posters = (answer: number | string) => ['not-signed-in', 'not-allowed', answer, 'not-allowed'];
const signedIn = (answer: number | string) => ['not-signed-in', answer, answer, answer];
const TABLE: Row[] = [
  ['GET', '/api/bounties', undefined, ...all(200)],
  ['GET', '/api/bounties?show=nothing', undefined, ...all('invalid-request')],
  ['GET', B, undefined, ...all(200)],
  ['GET', '/api/bounties/bt-0000000000ff', undefined, ...all('not-found')],
  ['PUT', B, { repository: REPOSITORY, issue_number: 1 }, ...all(200)],
  ['PUT', `${B}/acceptance`, { comment_id: 1 }, ...all(200)],
  ['POST', `${B}/refresh`, undefined, ...all(204)],
  ['GET', `/api/posting-allowed?poster=${WHO.poster.id}&reward=45&repository=${REPOSITORY}&task=${'a'.repeat(64)}`, undefined, ...all(200)],
  ['GET', `${B}/payment`, undefined, ...all(200)],
  ['POST', `${B}/payment`, {}, ...posters('invalid-request')],
  ['POST', `${B}/payment`, { method: 'cash' }, ...posters('invalid-request')],
  ['POST', `${B}/payment`, { method: 'saved_card', reward: 45 }, ...posters('payment-refused')],
  ['POST', `${B}/payment`, { method: 'stripe' }, ...posters('payment-refused')],
  ['POST', `${B}/payment`, { method: 'paypal' }, ...posters('payment-refused')],
  ['POST', `${B}/payment/authentication`, {}, ...posters('payment-refused')],
  ['PUT', `${B}/receipt`, undefined, 'not-signed-in', 'not-allowed', 'not-allowed', 200],
  ['DELETE', `${B}/receipt`, undefined, 'not-signed-in', 'not-allowed', 'not-allowed', 'conflict'],
  ['GET', '/api/me', undefined, ...all(200)],
  ['GET', '/api/me/due', undefined, ...all(200)],
  ['PUT', '/api/me/methods', { methods: [] }, ...signedIn(200)],
  ['POST', '/api/me/stripe', { country: 'US' }, ...signedIn(200)],
  ['POST', '/api/me/stripe/refresh', {}, ...signedIn(200)],
  ['DELETE', '/api/me/stripe', undefined, ...signedIn(200)],
  ['DELETE', '/api/me/paypal', undefined, ...signedIn(200)],
  ['POST', '/api/me/card', {}, ...signedIn(200)],
  ['PUT', '/api/me/card', { session: 'cs_test_1' }, ...signedIn('conflict')],
  ['DELETE', '/api/me/card', undefined, ...signedIn(200)],
  ['PATCH', '/api/me/payment-settings', { automatic: false }, ...signedIn(200)],
  ['PATCH', '/api/me/payment-settings', {}, ...signedIn('invalid-request')],
  ['PATCH', '/api/me/payment-settings', { automatic: true, other: 1 }, ...signedIn('invalid-request')],
  ['PATCH', '/api/me/payment-settings', { automatic: true }, ...signedIn('no-saved-card')],
  ['POST', '/api/stripe/webhook', {}, ...all(400)],
  ['POST', '/api/paypal/webhook', {}, ...all(400)]
];
/** What a page of ours sends that changes something: refused unless it comes from our own page. */
const FROM_OUR_PAGE: [string, string][] = [
  ['POST', `${B}/payment`], ['POST', `${B}/payment/authentication`], ['PUT', `${B}/receipt`], ['DELETE', `${B}/receipt`],
  ['PUT', '/api/me/methods'], ['POST', '/api/me/stripe'], ['POST', '/api/me/stripe/refresh'], ['DELETE', '/api/me/stripe'], ['DELETE', '/api/me/paypal'],
  ['POST', '/api/me/card'], ['PUT', '/api/me/card'], ['DELETE', '/api/me/card'], ['PATCH', '/api/me/payment-settings'],
  ['POST', '/auth/sign-out'], ['POST', '/setup/stripe-payouts/']
];
/** One of each address of routes.ts. */
const EACH = ['/api/bounties', B, `${B}/payment`, `${B}/payment/authentication`, `${B}/receipt`, `${B}/acceptance`, `${B}/refresh`, '/api/posting-allowed',
  '/api/me', '/api/me/due', '/api/me/methods', '/api/me/stripe', '/api/me/stripe/refresh', '/api/me/paypal', '/api/me/card', '/api/me/payment-settings',
  '/api/stripe/webhook', '/api/paypal/webhook', '/auth/github', '/auth/sign-out', '/auth/paypal', '/setup/finish/', '/setup/stripe-payouts/',
  '/version.json', '/bounties.json', `/bounties/${ID}.json`];

describe.each(TABLE)('%s %s %o', (method, path, body, ...expected) => {
  it.each(ROLES.map((role, n) => [role, expected[n]!] as const))('%s: %s', async (role, answer) => {
    await start();
    try {
      const response = await ask(method, path, role, body);
      const webhook = path.endsWith('/webhook');
      expect(response.status < 400 || webhook ? response.status : await problemOf(response)).toBe(answer);
    } finally { await stop(); }
  });
});

describe('around the table', () => {
  beforeAll(start);
  afterAll(stop);

  it('every address in routes.ts is tried here', () => {
    for (const [pattern] of ADDRESSES) expect(EACH.some(path => pattern.test(path)), String(pattern)).toBe(true);
  });

  it('a known address with another method is 405 and says which it takes', async () => {
    for (const path of EACH) {
      const methods = ADDRESSES.find(([pattern]) => pattern.test(path))![1];
      for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].filter(one => !methods.includes(one))) {
        const response = await ask(method, path, 'poster');
        expect([method, path, response.status, response.headers.get('allow')]).toEqual([method, path, 405, methods.join(', ')]);
        expect(await problemOf(response)).toBe('method-not-allowed');
      }
    }
  });

  it.each([['a foreign Origin', 'https://elsewhere.test'], ['no Origin', null]])('%s changes nothing, at every address of our pages', async (_name, origin) => {
    const changes = async () => (await env.DB.prepare('SELECT total_changes() AS n').first<{ n: number }>())!.n;
    const before = await changes();
    const asked = s.calls.length + p.calls.length;
    for (const [method, path] of FROM_OUR_PAGE) {
      const response = await ask(method, path, path.endsWith('/receipt') ? 'solver' : 'poster', method === 'DELETE' || path.endsWith('/receipt') ? undefined : {}, origin);
      expect([method, path, response.status]).toEqual([method, path, 403]);
      expect(await problemOf(response)).toBe('foreign-page');
    }
    expect([await changes(), s.calls.length + p.calls.length]).toEqual([before, asked]);
  });

  it('every old address is 404', async () => {
    const old: [string, string][] = [['GET', '/api/board'], ['GET', `/api/b/${ID}`], ['GET', `/api/b/${ID}/payment`],
      ...['pay', 'pay-paypal', 'pay-saved', 'authenticate', 'receipt'].map(step => ['POST', `/api/b/${ID}/${step}`] as [string, string]),
      ...['posted', 'accepted', 'changed'].map(step => ['POST', `${B}/${step}`] as [string, string]),
      ...['stripe/connect', 'stripe/read', 'stripe/disconnect', 'paypal/disconnect', 'card/saved', 'pay'].map(step => ['POST', `/api/me/${step}`] as [string, string])];
    for (const [method, path] of old) {
      const response = await ask(method, path, 'poster', method === 'POST' ? {} : undefined);
      expect([method, path, response.status]).toEqual([method, path, 404]);
      expect(await problemOf(response)).toBe('not-found');
    }
  });

  // local.ts serves the built pages on a developer's machine and is no part of the website; mcp.ts answers JSON-RPC.
  it('every error answer in the source goes through the one helper; the webhooks and /mcp keep their own form', () => {
    const src = fileURLToPath(new URL('../../packages/box-platform/src/', import.meta.url));
    const own = readdirSync(src).filter(name => name.endsWith('.ts') && !['problems.ts', 'mcp.ts', 'local.ts'].includes(name)).flatMap(name =>
      readFileSync(src + name, 'utf8').split('\n').filter(line => !line.includes('errorCode({ status: 429') && /\b(json|said|answer|Response)\(\s*[45]\d\d\b|\bstatus:\s*[45]\d\d\b/.test(line)).map(line => `${name}: ${line.match(/said\([45]\d\d/)?.[0] ?? line.trim()}`));
    // The six are the two webhooks' own: a signature that does not hold, a body that is not JSON, a provider away.
    expect(own).toEqual(['400', '400', '503', '400', '400', '503'].map(status => `api.ts: said(${status}`));
  });
});
