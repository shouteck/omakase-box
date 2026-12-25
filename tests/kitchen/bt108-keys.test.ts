// reads: scripts/sandbox-run.mjs, scripts/sandbox-live.mjs, packages/box-platform/src/local.ts, packages/box-platform/src/paypal.ts
// BT108: the sandbox run checks the keys before any link is printed, and the solver's PayPal sign-in opens the sandbox site.
// Every call goes to a stand-in sender below: nothing reaches Stripe, PayPal or GitHub.
import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startLocal } from '../../packages/box-platform/src/local.js';
import { loginAddress } from '../../packages/box-platform/src/paypal.js';
import {
  BOARD_PORT, PAYPAL_SANDBOX_WEB, Refusal, boardOptions, checkBoardProviders, checkPayPalWeb, checkProviderKeys, openBoard,
} from '../../scripts/sandbox-run.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const PLATFORM = join(ROOT, 'packages', 'box-platform');
const STRIPE_KEY = ['sk', 'test', 'FAKESTRIPE0001'].join('_');
const CLIENT_ID = 'FAKECLIENT0001';
const SECRET = 'FAKESECRET0001';
const SANDBOX = { stripeApi: 'https://api.stripe.com', stripeKey: STRIPE_KEY, paypalApi: 'https://api-m.sandbox.paypal.com', clientId: CLIENT_ID, secret: SECRET };

type Plan = { stripe?: number | 'down'; connect?: number | 'down'; connectError?: { code?: string; message?: string }; token?: number | 'down'; access?: string | null; setup?: number | 'down' };
type Call = { url: string; method: string; headers: Record<string, string>; body?: string | undefined };

/** A stand-in for fetch: each provider answers with the planned status, or fails to connect when the plan says 'down'. */
function sender(plan: Plan) {
  const calls: Call[] = [];
  const send = async (url: string, init: { method?: string; headers?: Record<string, string>; body?: string }) => {
    calls.push({ url, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body });
    const kind = url.includes('/v1/account') ? 'stripe' : url.includes('/v2/core/accounts') ? 'connect' : url.includes('/oauth2/token') ? 'token' : 'setup';
    const status = plan[kind] ?? 200;
    if (status === 'down') throw new TypeError('fetch failed');
    const body = kind === 'token' ? { access_token: plan.access === undefined ? 'FAKEACCESS0001' : plan.access }
      : kind === 'connect' && plan.connectError !== undefined ? { error: plan.connectError }
      : kind === 'connect' ? { data: [] } : { id: 'FAKESETUP0001' };
    return new Response(JSON.stringify(body), { status });
  };
  return { send, calls };
}

describe('BT108 the keys are checked at the start, before any link is printed', () => {
  it('all four checks pass: no line; the calls are reads, then one PayPal setup token; no Stripe account is created', async () => {
    const { send, calls } = sender({});
    expect(await checkProviderKeys(SANDBOX, send)).toBeNull();
    expect(calls.map(call => `${call.method} ${call.url}`)).toEqual([
      'GET https://api.stripe.com/v1/account',
      'GET https://api.stripe.com/v2/core/accounts?limit=1',
      'POST https://api-m.sandbox.paypal.com/v1/oauth2/token',
      'POST https://api-m.sandbox.paypal.com/v3/vault/setup-tokens',
    ]);
    expect(calls[0]!.headers['authorization']).toBe(`Bearer ${STRIPE_KEY}`);
    expect(calls[1]!.headers['stripe-version']).toBe('2026-10-28.endive');
    expect(calls.some(call => call.method === 'POST' && call.url.includes('stripe'))).toBe(false);
    expect(calls[3]!.headers['authorization']).toBe('Bearer FAKEACCESS0001');
    expect(calls[3]!.body).toContain(`http://127.0.0.1:${BOARD_PORT}/me/?vault=return`);
  });

  it('Connect enabled: the Stripe read passes and the run goes on to PayPal', async () => {
    const { send, calls } = sender({ connect: 200 });
    expect(await checkProviderKeys(SANDBOX, send)).toBeNull();
    expect(calls.length).toBe(4);
  });

  it('Connect switched off (Accounts v2 is not enabled): the one line, exactly, and PayPal is not asked', async () => {
    const { send, calls } = sender({ connect: 400, connectError: { code: 'accounts_v2_access_blocked', message: 'Accounts v2 is not enabled for your sandbox merchant acct_FAKE0001' } });
    expect(await checkProviderKeys(SANDBOX, send)).toBe('Stripe Connect is off for this test account. Turn it on: https://dashboard.stripe.com/test/connect');
    expect(calls).toHaveLength(2);
  });

  it('Connect off as Stripe answered today (non_connect_platform code, livemode wording): the same one line', async () => {
    const { send } = sender({ connect: 400, connectError: { code: 'non_connect_platform_accounts_v2_access_blocked', message: 'Accounts v2 is not enabled for your livemode merchant acct_FAKE0003. Please visit ...' } });
    expect(await checkProviderKeys(SANDBOX, send)).toBe('Stripe Connect is off for this test account. Turn it on: https://dashboard.stripe.com/test/connect');
  });

  it('Connect off, named only in the message text: the same one line', async () => {
    const { send } = sender({ connect: 400, connectError: { code: 'other', message: 'Accounts v2 is not enabled for your platform' } });
    expect(await checkProviderKeys(SANDBOX, send)).toBe('Stripe Connect is off for this test account. Turn it on: https://dashboard.stripe.com/test/connect');
  });

  it('any other Stripe error prints the error code only, never a key or an account ID', async () => {
    const coded = await checkProviderKeys(SANDBOX, sender({ connect: 400, connectError: { code: 'resource_missing', message: `No such acct_FAKE0002 for ${STRIPE_KEY}` } }).send);
    expect(coded).toBe('Stripe answered with error code resource_missing.');
    const status = await checkProviderKeys(SANDBOX, sender({ connect: 403 }).send);
    expect(status).toBe('Stripe answered with status 403.');
    for (const line of [coded, status]) {
      expect(line).not.toContain('acct_');
      expect(line).not.toContain('sk_test');
    }
  });

  it('a refused Stripe key stops the run with the one line, and PayPal is not asked', async () => {
    const { send, calls } = sender({ stripe: 401 });
    expect(await checkProviderKeys(SANDBOX, send)).toBe('Stripe refused the key.');
    expect(calls).toHaveLength(1);
  });

  it('Stripe that does not answer: the line says it could not be reached from this computer', async () => {
    expect(await checkProviderKeys(SANDBOX, sender({ stripe: 'down' }).send)).toBe('Stripe could not be reached from this computer.');
  });

  it('a refused PayPal client ID or secret (401) gives the Sandbox line, exactly', async () => {
    expect(await checkProviderKeys(SANDBOX, sender({ token: 401 }).send)).toBe('PayPal refused the client ID or secret. Use the Sandbox ones of the app, not Live.');
  });

  it('a PayPal token answer without an access token is also a refused client ID or secret', async () => {
    expect(await checkProviderKeys(SANDBOX, sender({ token: 200, access: null }).send)).toBe('PayPal refused the client ID or secret. Use the Sandbox ones of the app, not Live.');
  });

  it('PayPal that does not answer: the line says it could not be reached from this computer', async () => {
    expect(await checkProviderKeys(SANDBOX, sender({ token: 'down' }).send)).toBe('PayPal could not be reached from this computer.');
    expect(await checkProviderKeys(SANDBOX, sender({ token: 503 }).send)).toBe('PayPal could not be reached from this computer.');
  });

  it('a setup token refused for a missing permission asks for Vault in the PayPal app', async () => {
    expect(await checkProviderKeys(SANDBOX, sender({ setup: 403 }).send)).toBe('In the PayPal app, switch on saving payment methods (Vault).');
  });

  it('no printed line carries a key value or any provider text', async () => {
    const lines = [await checkProviderKeys(SANDBOX, sender({ stripe: 401 }).send), await checkProviderKeys(SANDBOX, sender({ token: 401 }).send), await checkProviderKeys(SANDBOX, sender({ setup: 403 }).send), await checkProviderKeys(SANDBOX, sender({ connect: 400, connectError: { code: 'accounts_v2_access_blocked' } }).send)];
    for (const line of lines) {
      expect(line).not.toBeNull();
      for (const value of [STRIPE_KEY, CLIENT_ID, SECRET, 'FAKEACCESS0001']) expect(line).not.toContain(value);
    }
  });
});

describe('BT108 the solver\'s PayPal sign-in opens the sandbox site', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'bt108-keys-'));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));
  const paypal = { api: 'https://api-m.sandbox.paypal.com', clientId: CLIENT_ID, secret: SECRET };
  const stripe = { api: 'https://api.stripe.com', key: STRIPE_KEY };
  const options = (extra: Record<string, unknown> = {}) => ({ platform: PLATFORM, folder: scratch, ownerToken: 'T', githubApi: 'http://127.0.0.1:9', stripe, paypal, port: 0, ...extra });

  it('the board is given the sandbox sign-in site, and checks refuse any other or none', () => {
    expect(PAYPAL_SANDBOX_WEB).toBe('https://www.sandbox.paypal.com');
    expect(boardOptions(options()).providers.paypal.web).toBe('https://www.sandbox.paypal.com');
    expect(() => checkBoardProviders({ providers: { stripe, paypal: { ...paypal } } })).toThrow(Refusal);
    expect(() => checkBoardProviders({ providers: { stripe, paypal: { ...paypal, web: 'https://www.paypal.com' } } })).toThrow('sandbox');
    expect(() => checkPayPalWeb('https://www.paypal.com')).toThrow(Refusal);
    expect(() => checkPayPalWeb(undefined)).not.toThrow();
    expect(() => checkPayPalWeb('https://www.sandbox.paypal.com')).not.toThrow();
  });

  it('the board the run starts gives the Connect button a sandbox address', async () => {
    const board = await openBoard(boardOptions(options()), startLocal);
    try {
      expect(board.env.PAYPAL_WEB).toBe('https://www.sandbox.paypal.com');
      const to = new URL(loginAddress(board.env, `http://127.0.0.1:${BOARD_PORT}/auth/paypal/callback`, 'STATE0001'));
      expect(to.origin).toBe('https://www.sandbox.paypal.com');
      expect(to.pathname).toBe('/signin/authorize');
      expect(to.searchParams.get('client_id')).toBe(CLIENT_ID);
    } finally {
      await board.stop();
    }
  }, 60000);
});
