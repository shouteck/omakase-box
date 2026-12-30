// The only file that talks to Stripe. Plain fetch, no SDK. Stripe's own text can
// echo a masked key (K46), so nothing leaves here without passing redact().

export type StripeEnv = { readonly STRIPE_SECRET_KEY?: string; readonly STRIPE_WEBHOOK_SECRET?: string; readonly STRIPE_API?: string };
export type StripeAnswer = { readonly status: number; readonly json: Record<string, unknown> };
type Options = { readonly account?: string; readonly idempotency?: string; readonly json?: object };

/** Every call names its version, so a Stripe account's own default can never change what the board sends or reads. */
export const STRIPE_VERSION = '2026-10-28.endive';

/**
 * Stripe could not be reached or read. Named; what was asked may or may not have happened, unless `refused`: Stripe turned
 * the request away for the board's key or for its rate limit, before running it.
 */
export class StripeUnavailable extends Error {
  constructor(message: string, readonly refused = false) { super(message); }
}

const KEY = /\b(?:sk|rk|pk|whsec)_[A-Za-z\d_*]+/g;
const MASKED = /[A-Za-z\d_]*\*{3,}[A-Za-z\d_]*/g;
const SECRET = /\b(?:pi|seti|cs)_[A-Za-z\d_]*_secret_[A-Za-z\d]+/g;
export const redact = (text: string): string => text.replace(KEY, '[removed]').replace(SECRET, '[removed]').replace(MASKED, '[removed]');

export const stripeOn = (env: StripeEnv): boolean => env.STRIPE_SECRET_KEY !== undefined && env.STRIPE_SECRET_KEY !== '';

export async function stripe(env: StripeEnv, method: 'GET' | 'POST' | 'DELETE', path: string, form?: Record<string, string>, options: Options = {}): Promise<StripeAnswer> {
  let response: Response;
  try {
    response = await fetch(`${env.STRIPE_API ?? 'https://api.stripe.com'}${path}`, {
      method, signal: AbortSignal.timeout(15000),
      headers: {
        authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
        ...(form === undefined ? {} : { 'content-type': 'application/x-www-form-urlencoded' }),
        'stripe-version': STRIPE_VERSION,
        ...(options.json === undefined ? {} : { 'content-type': 'application/json' }),
        ...(options.account === undefined ? {} : { 'stripe-account': options.account }),
        ...(options.idempotency === undefined ? {} : { 'idempotency-key': options.idempotency })
      },
      ...(form === undefined ? {} : { body: new URLSearchParams(form).toString() }),
      ...(options.json === undefined ? {} : { body: JSON.stringify(options.json) })
    });
  } catch { throw new StripeUnavailable('Stripe could not be reached'); }
  // 409 is the same key still in flight and 429 is Stripe's rate limit: neither says anything about the card.
  // 401 is our own key refused: a problem with us, never a solver who disconnected, so it is unavailable, not a state.
  if (response.status >= 500 || response.status === 409) throw new StripeUnavailable(`Stripe answered ${response.status}`);
  if (response.status === 401) throw new StripeUnavailable('Stripe answered 401', true);
  if (response.status === 429) {
    // `lock_timeout` is another request at work on the same object, not the rate limit: it counts as no answer.
    let code: string | null | undefined;
    try { code = errorCode({ status: 429, json: await response.json() as Record<string, unknown> }); } catch { code = undefined; }
    throw new StripeUnavailable('Stripe answered 429', code !== undefined && code !== 'lock_timeout');
  }
  let answer: StripeAnswer;
  try {
    const json: unknown = await response.json();
    answer = { status: response.status, json: json !== null && typeof json === 'object' ? json as Record<string, unknown> : {} };
  } catch { throw new StripeUnavailable('Stripe sent an answer that could not be read'); }
  // The board's own key, wrong or short of a permission: says nothing about the solver or the card (PF18). A gone account is 403 account_invalid
  // (Stripe's error codes page); any other 403 is our key lacking a permission, so it is unavailable, never a solver's state.
  if ((response.status === 403 && errorCode(answer) !== 'account_invalid') || errorCode(answer) === 'more_permissions_required') throw new StripeUnavailable('Stripe refused this board\'s key', response.status === 403);
  return answer;
}

/** The solver's Stripe account is gone: not connected to the platform or no longer granted (account_invalid, 403). Only on a call that reads the account itself; a 404 elsewhere is about our own card or customer. */
export const accountGone = (answer: StripeAnswer): boolean => answer.status === 403 && errorCode(answer) === 'account_invalid';

const errorOf = (answer: StripeAnswer): Record<string, unknown> => {
  const error = answer.json['error'];
  return error !== null && typeof error === 'object' ? error as Record<string, unknown> : {};
};
export const errorCode = (answer: StripeAnswer): string | null => {
  const { code, decline_code: decline } = errorOf(answer);
  return typeof code === 'string' ? code : typeof decline === 'string' ? decline : null;
};
export const isCardError = (answer: StripeAnswer): boolean => errorOf(answer)['type'] === 'card_error';
/** Stripe's words, safe to show. */
export const errorWords = (answer: StripeAnswer): string => {
  const { message } = errorOf(answer);
  return redact(typeof message === 'string' ? message.slice(0, 300) : `Stripe answered ${answer.status}`);
};

// ---- webhooks ---------------------------------------------------------------

const TOLERANCE_MS = 300000;
const unhex = (text: string): Uint8Array<ArrayBuffer> | null => /^(?:[a-f\d]{2})+$/.test(text) ? Uint8Array.from(text.match(/../g)!, pair => parseInt(pair, 16)) : null;

/** Stripe's scheme: HMAC-SHA256 of "<t>.<body>", compared in constant time by the platform. */
export async function signatureHolds(secret: string, header: string | null, body: string, now: number): Promise<boolean> {
  if (header === null) return false;
  const parts = header.split(',').map(part => part.trim().split('='));
  const at = Number(parts.find(([name]) => name === 't')?.[1]);
  if (!Number.isSafeInteger(at) || Math.abs(now - at * 1000) > TOLERANCE_MS) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  for (const [name, value] of parts) {
    const signature = name === 'v1' && value !== undefined ? unhex(value) : null;
    if (signature !== null && await crypto.subtle.verify('HMAC', key, signature, new TextEncoder().encode(`${at}.${body}`))) return true;
  }
  return false;
}
