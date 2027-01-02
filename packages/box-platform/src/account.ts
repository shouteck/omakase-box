// Everything that knows who is asking: sign-in, sessions, methods, and the one
// answer that may carry an owner-only method. The feed and MCP never come here.
import { isMaximum, MAXIMUM_WORDS, setMaximum, setupOf, turnOff, turnOn } from './automatic.js';
import { authenticationPage, openPayPage, payOffer, readPayPage, setStripeReady } from './charge.js';
import { payFromSavedCard } from './saved-card.js';
import type { Env } from './github.js';
import { finishOrder, openPayPalPage, paypalOffer } from './paypal-pay.js';
import { loginAddress, payerFrom, paypalOn, PayPalUnavailable } from './paypal.js';
import { errorWords, redact, stripe, stripeOn, StripeUnavailable } from './stripe.js';
import { checkMethod, isLink, MAX_METHODS, type Method, parseStored, publicOnly } from './methods.js';
import { STRIPE_COUNTRIES } from './stripe-countries.js';
import { type BountyPayment, emptyPayment, endedOf, factsOf, landedOf, loadPayments, paymentOf } from './payments.js';
import { endedWords } from './charge-words.js';
import { freePage } from './free-page.js';
import { problem } from './problems.js';
import { dueNeeds } from './needs.js';
import { FROM_LISTED, readBounty, readKept, stateOf } from './query.js';
import { LOGIN } from './refresh.js';
import { payLine, pictureLine, unmarked } from './to-do.js';
import { GONE_TITLE, isGone, SHOWN_STATE, SOLUTION } from './store.js';
import { ownerOnlyAllowed, payeeOf, payeePull, roleOf, same } from './visibility.js';

const SESSION_COOKIE = '__Host-board_session';
const STATE_COOKIE = '__Host-board_oauth_state';
const PAYPAL_STATE_COOKIE = '__Host-board_paypal_state';
const SETUP_COOKIE = '__Host-board_setup';
const SETUP_RETURN_COOKIE = '__Host-board_setup_return';
const SESSION_DAYS = 30;
const DAY_SECONDS = 86400;
const BODY_BYTES_MAX = 16_384;
const LIST_MAX = 50;

const json = (status: 200, body: unknown, headers: Record<string, string> = {}): Response => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers }
});
const redirect = (to: string, cookies: readonly string[] = []): Response => {
  const headers = new Headers({ location: to, 'cache-control': 'no-store' });
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(null, { status: 302, headers });
};
const cookie = (name: string, value: string, maxAge: number): string => `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
const cookieOf = (request: Request, name: string): string | null => {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
};

const randomToken = (): string => [...crypto.getRandomValues(new Uint8Array(32))].map(byte => byte.toString(16).padStart(2, '0')).join('');
// PF61: PKCE (RFC 7636, S256), as GitHub supports for OAuth apps. The verifier is a secret for one sign-in: it lives in the
// __Host- state cookie beside `state` and nowhere else; the authorize address carries only its challenge.
const base64url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const newVerifier = (): string => base64url(crypto.getRandomValues(new Uint8Array(32)));
const challengeOf = async (verifier: string): Promise<string> => base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
const VERIFIER = /^[A-Za-z0-9_-]{43,128}$/;
async function withChallenge(to: URL, verifier: string): Promise<URL> {
  to.searchParams.set('code_challenge', await challengeOf(verifier));
  to.searchParams.set('code_challenge_method', 'S256');
  return to;
}
async function hashOf(token: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

type Viewer = { github_id: number; login: string };

async function viewerOf(request: Request, env: Env, now: number): Promise<Viewer | null> {
  const token = cookieOf(request, SESSION_COOKIE);
  if (token === null) return null;
  return env.DB.prepare('SELECT github_id, login FROM sessions WHERE token_hash = ? AND expires_at > ?').bind(await hashOf(token), now).first<Viewer>();
}

/** Every write: from this site's own page, as JSON, small. A missing Origin is refused too. */
function writeRefusal(request: Request, url: URL, needsBody: boolean): Response | null {
  if (request.headers.get('origin') !== url.origin) return problem('foreign-page', 'This request did not come from Omakase Box\'s own page. Next: use the page.');
  if (needsBody && !/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) return problem('unsupported-media-type', 'Send JSON. Next: use the page.');
  return null;
}
const signInFirst = (): Response => problem('not-signed-in', 'You are not signed in. Next: sign in at /sign-in/.');

async function readBody(request: Request): Promise<{ value: unknown } | { refused: Response }> {
  const text = await request.text();
  if (new TextEncoder().encode(text).length > BODY_BYTES_MAX) return { refused: problem('too-large', `At most ${BODY_BYTES_MAX} bytes. Next: send less.`) };
  try { return { value: JSON.parse(text) }; } catch { return { refused: problem('invalid-request', 'That is not JSON. Next: use the page.') }; }
}

async function startSignIn(env: Env, url: URL): Promise<Response> {
  if (env.GITHUB_OAUTH_CLIENT_ID === undefined || env.GITHUB_OAUTH_CLIENT_SECRET === undefined) return redirect('/sign-in/?error=not-set-up');
  const state = randomToken();
  const verifier = newVerifier();
  // No scope parameter: GitHub grants public information only.
  const to = new URL('/login/oauth/authorize', env.GITHUB_WEB ?? 'https://github.com');
  to.searchParams.set('client_id', env.GITHUB_OAUTH_CLIENT_ID);
  to.searchParams.set('redirect_uri', `${url.origin}/auth/github/callback`);
  to.searchParams.set('state', state);
  await withChallenge(to, verifier);
  return redirect(to.href, [cookie(STATE_COOKIE, `${state}.${verifier}`, 600)]);
}

/** A sign-in's token: exchanged for the viewer's identity, used once and dropped. Never stored. */
async function tokenFrom(env: Env, code: string, redirectUri: string, verifier: string): Promise<string | null> {
  const exchanged = await fetch(`${env.GITHUB_WEB ?? 'https://github.com'}/login/oauth/access_token`, {
    method: 'POST', signal: AbortSignal.timeout(15000),
    headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'open-bounty-board' },
    body: JSON.stringify({ client_id: env.GITHUB_OAUTH_CLIENT_ID, client_secret: env.GITHUB_OAUTH_CLIENT_SECRET, code, redirect_uri: redirectUri, code_verifier: verifier })
  });
  if (!exchanged.ok) return null;
  const token = (await exchanged.json() as { access_token?: unknown }).access_token;
  return typeof token === 'string' ? token : null;
}

/** The token is held only in this function's locals: exchanged, used once, dropped. */
async function identityFrom(env: Env, code: string, redirectUri: string, verifier: string): Promise<Viewer | null> {
  const signal = AbortSignal.timeout(15000);
  const token = await tokenFrom(env, code, redirectUri, verifier);
  if (token === null) return null;
  const user = await fetch(`${env.GITHUB_API ?? 'https://api.github.com'}/user`, { signal, headers: { accept: 'application/vnd.github+json', 'user-agent': 'open-bounty-board', authorization: `Bearer ${token}` } });
  if (!user.ok) return null;
  const { id, login } = await user.json() as { id?: unknown; login?: unknown };
  return Number.isSafeInteger(id) && typeof login === 'string' && LOGIN.test(login) ? { github_id: id as number, login } : null;
}

async function finishSignIn(request: Request, env: Env, url: URL, now: number): Promise<Response> {
  const clearState = cookie(STATE_COOKIE, '', 0);
  const state = url.searchParams.get('state');
  const code = url.searchParams.get('code');
  const [keptState, verifier] = (cookieOf(request, STATE_COOKIE) ?? '').split('.');
  // A callback whose cookie holds no verifier is refused like a bad state (PF61).
  if (state === null || code === null || state !== keptState || verifier === undefined || !VERIFIER.test(verifier)) return redirect('/sign-in/?error=try-again', [clearState]);
  let identity: Viewer | null = null;
  try { identity = await identityFrom(env, code, `${url.origin}/auth/github/callback`, verifier); } catch { identity = null; }
  if (identity === null) return redirect('/sign-in/?error=github', [clearState]);
  const { github_id, login } = identity;
  const db = env.DB;
  // A login that changed hands: what the earlier holder published is not this person's.
  await db.prepare('DELETE FROM methods WHERE login = ? COLLATE NOCASE AND github_id != ?').bind(login, github_id).run();
  await db.prepare('UPDATE methods SET login = ? WHERE github_id = ?').bind(login, github_id).run();
  // Stripe accounts, cards and switches hang on the GitHub id, so a login changing hands reaches none of them.
  await db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now).run();
  const token = randomToken();
  await db.prepare('INSERT INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)').bind(await hashOf(token), github_id, login, now + SESSION_DAYS * DAY_SECONDS * 1000).run();
  const setup = cookieOf(request, SETUP_COOKIE);
  const next = setup !== null && /^\/setup\/(stripe-card|stripe-payouts|paypal-payouts)\/(\?bounty=bt-[a-f\d]{12})?$/.test(setup) ? setup : '/me/';
  return redirect(next, [clearState, cookie(SETUP_COOKIE, '', 0), cookie(SESSION_COOKIE, token, SESSION_DAYS * DAY_SECONDS)]);
}

// PF61: `{ "all": true }` (JSON, from the board's own page) ends every session of this GitHub ID: a lost device's included.
async function signOut(request: Request, env: Env, now: number): Promise<Response> {
  let all = false;
  if (/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) {
    const body = await readBody(request);
    if ('refused' in body) return body.refused;
    all = (body.value as { all?: unknown } | null)?.all === true;
  }
  const token = cookieOf(request, SESSION_COOKIE);
  if (all) {
    const viewer = await viewerOf(request, env, now);
    if (viewer === null) return signInFirst();
    await env.DB.prepare('DELETE FROM sessions WHERE github_id = ?').bind(viewer.github_id).run();
  } else if (token !== null) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await hashOf(token)).run();
  return json(200, { signed_in: false, ...(all ? { everywhere: true } : {}) }, { 'set-cookie': cookie(SESSION_COOKIE, '', 0) });
}

const METHOD_COLUMNS = 'kind, value, chain, visibility';
const methodsOfLogin = async (env: Env, login: string): Promise<Method[]> =>
  parseStored((await env.DB.prepare(`SELECT ${METHOD_COLUMNS} FROM methods WHERE login = ? COLLATE NOCASE ORDER BY position`).bind(login).all()).results);
const shown = (method: Method) => ({ ...method, link: isLink(method) });

async function saveMethods(request: Request, env: Env, viewer: Viewer): Promise<Response> {
  const body = await readBody(request);
  if ('refused' in body) return body.refused;
  const list = (body.value as { methods?: unknown } | null)?.methods;
  if (!Array.isArray(list)) return problem('invalid-request', 'Send the list of methods. Next: use the page.');
  if (list.length > MAX_METHODS) return problem('invalid-request', `At most ${MAX_METHODS} methods. Next: remove one.`);
  const methods: Method[] = [];
  for (const [index, input] of list.entries()) {
    const checked = checkMethod(input);
    if ('error' in checked) return problem('invalid-request', checked.error, { index });
    methods.push(checked);
  }
  await env.DB.prepare('DELETE FROM methods WHERE github_id = ?').bind(viewer.github_id).run();
  for (const [position, method] of methods.entries()) {
    await env.DB.prepare('INSERT INTO methods (github_id, login, position, kind, value, chain, visibility) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(viewer.github_id, viewer.login, position, method.kind, method.value, method.chain, method.visibility).run();
  }
  return json(200, { login: viewer.login, methods: methods.map(shown) });
}

const OWING = new Set(['owed']);
const byProvider = (record: unknown): boolean => ['stripe', 'paypal'].includes((record as { source?: string } | null)?.source ?? '');

/** What the signed-in person owes and is owed, by the same facts as each bounty's page. Whom, how much, since when; never a method. Read at render, so a repository gone private leaves. */
/** `gone` (PF74): the bounty is no longer on GitHub; its pull request number stands where a title and a link would. */
type DebtRow = { id: string; title: string; amount: number; since: string; to: string; from: string; gone?: number };

/** The pull request a debt is for: the accepted one, else the one the payment names. */
const owedPull = (input: BountyPayment): number => input.accepted?.number ?? input.pulls[0]?.number ?? 0;

async function debtEntries(env: Env, login: string, now: number, where: string, mine: (input: BountyPayment, payment: ReturnType<typeof paymentOf>) => boolean) {
  const entries: { row: DebtRow; input: BountyPayment; payment: ReturnType<typeof paymentOf> }[] = [];
  for (const input of await loadPayments(env.DB, where, login)) {
    const payment = paymentOf(input);
    if (!OWING.has(payment.state) || payment.owed === null || !mine(input, payment) || entries.length >= LIST_MAX) continue;
    // Reading it may find that it is no longer on GitHub; what is owed stays on the page.
    const read = await readBounty(env, input.id, now);
    const gone = read === null && await isGone(env.DB, input.id);
    if (read === null && !gone) continue;
    const { to, amount, since } = payment.owed;
    entries.push({ row: { id: input.id, title: gone ? GONE_TITLE : input.title, amount, since, to, from: input.poster, ...(gone ? { gone: owedPull(input) } : {}) }, input, payment });
  }
  return entries;
}

async function debtRows(env: Env, login: string, now: number, where: string, mine: (input: BountyPayment, payment: ReturnType<typeof paymentOf>) => boolean): Promise<DebtRow[]> {
  return (await debtEntries(env, login, now, where, mine)).map(entry => entry.row);
}

/** The way a payment is sent, for the poster's own page: `via` is Stripe when a charge is or was on Stripe; `ways` names how the solver can be paid, in three reads for all rows together. Names only: a method's value stays on the payment page (the rule that no method rides along on Your page). */
async function withWays(env: Env, entries: readonly { row: DebtRow; input: BountyPayment; payment: ReturnType<typeof paymentOf> }[]): Promise<(DebtRow & { via: 'stripe' | null; charge: 'coming' | 'declined' | 'confirm' | null; ways: { way: string }[] })[]> {
  const solverId = (entry: (typeof entries)[number]): number | null => entry.input.pulls.find(pull => same(pull.author, entry.row.to))?.author_id ?? null;
  const ids = [...new Set(entries.map(solverId).filter((id): id is number => id !== null))];
  const logins = [...new Set(entries.map(entry => entry.row.to))];
  const marks = (list: readonly unknown[]) => list.map(() => '?').join(', ');
  const stripe = new Set<number>();
  const paypal = new Set<number>();
  const methods = new Map<string, { kind: string; value: string; visibility: string }[]>();
  if (ids.length > 0) {
    for (const row of (await env.DB.prepare(`SELECT github_id FROM stripe_accounts WHERE ready = 1 AND github_id IN (${marks(ids)})`).bind(...ids).all<{ github_id: number }>()).results) stripe.add(row.github_id);
    for (const row of (await env.DB.prepare(`SELECT github_id FROM paypal_accounts WHERE github_id IN (${marks(ids)})`).bind(...ids).all<{ github_id: number }>()).results) paypal.add(row.github_id);
  }
  if (logins.length > 0) {
    for (const row of (await env.DB.prepare(`SELECT login, kind, value, visibility FROM methods WHERE login COLLATE NOCASE IN (${marks(logins)}) ORDER BY position`).bind(...logins).all<{ login: string; kind: string; value: string; visibility: string }>()).results) {
      const key = row.login.toLowerCase();
      methods.set(key, [...(methods.get(key) ?? []), row]);
    }
  }
  return entries.map(entry => {
    const { row, payment } = entry;
    const charge = payment.charge;
    const via = charge !== null && charge.provider !== 'paypal' && ['charging', 'declined', 'stripe-refused', 'owner-must-authenticate'].includes(charge.state) ? 'stripe' as const : null;
    // What the owner's page shows on the row: on its way, declined, or to be confirmed on the provider's page (names only).
    const state = charge?.state ?? null;
    const shown = state === 'charging' ? 'coming' as const : state === 'declined' ? 'declined' as const : state === 'owner-paying' || state === 'owner-must-authenticate' ? 'confirm' as const : null;
    // A payment on its way has no ways to offer.
    if (charge?.state === 'charging') return { ...row, via, charge: shown, ways: [] };
    const id = solverId(entry);
    const ways: { way: string }[] = [];
    if (id !== null && stripe.has(id)) ways.push({ way: 'stripe' });
    if (id !== null && paypal.has(id)) ways.push({ way: 'paypal' });
    // A method's kind: public ones always; owner-only ones only while no payment is recorded.
    const unrecorded = payment.recorded_paid === null;
    for (const method of methods.get(row.to.toLowerCase()) ?? []) {
      if (method.visibility === 'everyone' || (method.visibility === 'owner-only' && unrecorded)) ways.push({ way: method.kind });
    }
    return { ...row, via, charge: shown, ways };
  });
}


/** PF73: a solution its author is owed for: accepted by the owner. */
const OWED_TO_LOGIN = `EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = p.bounty_id AND a.pull_number = p.number)`;

const youOwe = async (env: Env, login: string, now: number) => withWays(env, await debtEntries(env, login, now, 'b.poster = ? COLLATE NOCASE', (_input, payment) => !same(payment.owed!.to, login)));

/** A bounty this person owes that GitHub no longer has (gone): one bounty row, as due, with no repository and no link. */
function goneOwed(youOwe: readonly DebtRow[]) {
  return youOwe.filter(row => row.gone !== undefined).map(row => ({
    id: row.id, title: row.title, repository: '', issue_number: 0, created_at: row.since, reward: row.amount, solutions: 1, stage: 'due' as const,
    solver: row.to, note: null, card_failed: false, gone: row.gone,
  }));
}

/** KA1: the owner's paid and disputed bounties GitHub no longer has: rows as goneOwed's. */
async function gonePaid(env: Env, viewer: Viewer) {
  const inputs = await loadPayments(env.DB, 'b.gone_at IS NOT NULL AND b.poster_id = ?', viewer.github_id);
  return inputs.slice(0, OWN_MAX).flatMap(input => {
    const payment = paymentOf(input);
    const settled = endedOf(payment.state);
    if (payment.owed === null || (payment.recorded_paid === null && settled === null)) return [];
    const base = { id: input.id, title: GONE_TITLE, repository: '', issue_number: 0, created_at: payment.owed.since, reward: input.amount, solutions: 1, stage: 'paid' as const, solver: payment.owed.to, note: null, gone: owedPull(input) };
    return [settled !== null ? { ...base, settled } : { ...base, paid_by: paidBy(payment.recorded_paid!.source, input.charge?.origin) }];
  });
}

async function debtsOf(env: Env, login: string, now: number) {
  const lists = (where: string, mine: (input: BountyPayment, payment: ReturnType<typeof paymentOf>) => boolean) => debtRows(env, login, now, where, mine);
  return {
    you_owe: await youOwe(env, login, now),
    owed_to_you: await lists(`EXISTS (SELECT 1 FROM pull_requests p WHERE p.bounty_id = b.id AND ${OWED_TO_LOGIN} AND p.author = ? COLLATE NOCASE)`, (input, payment) => !same(input.poster, login) && same(payment.owed!.to, login))
  };
}

const OWN_MAX = 200;
// A charge that failed on the card: the owner's card, so the owner's to fix. Said in red on their page.
const CARD_FAILED = new Set(['declined', 'stripe-refused', 'owner-must-authenticate']);
type OwnRow = { id: string; title: string; repository: string; issue_number: number; issue_state: string; amount: number; created_at: string; solutions: number };

/** How a recorded payment was initiated, separately from its provider. */
const paidBy = (source: string, origin: string | null | undefined): string => {
  const provider = source === 'stripe' ? 'Stripe' : source === 'paypal' ? 'PayPal' : null;
  return provider === null ? 'Recorded by you' : origin === 'merge' ? `${provider}, automatic` : origin === 'owner' ? `${provider}, one click` : `${provider} payment`;
};

/**
 * Every bounty GitHub says this person opened (the issue's author id, never a typed name), newest first, each in the
 * stage its facts put it (PF21): waiting, solutions, due, paid or closed. Due holds only what waits on the owner: a bounty
 * automatic payment pays goes from accepted to paid, and is due only when the charge did not go through. Listed repositories only.
 */
async function bountiesOf(env: Env, viewer: Viewer, now: number) {
  const read = (await env.DB.prepare(`SELECT b.id, b.title, b.repository, b.issue_number, b.issue_state, b.amount, b.created_at,
      (SELECT COUNT(*) FROM pull_requests p WHERE p.bounty_id = b.id AND ${SOLUTION}) AS solutions
    ${FROM_LISTED} WHERE b.poster_id = ? ORDER BY b.created_at DESC, b.id LIMIT ?`).bind(viewer.github_id, OWN_MAX + 1).all<OwnRow>()).results;
  // The private rule at render, once per repository: one gone private leaves with all its bounties, as the debts do.
  const gone = new Set<string>();
  for (const repository of new Set(read.map(row => row.repository.toLowerCase()))) {
    if (await readBounty(env, read.find(row => row.repository.toLowerCase() === repository)!.id, now) === null) gone.add(repository);
  }
  const rows = read.filter(row => !gone.has(row.repository.toLowerCase()));
  const pulls = (await env.DB.prepare(`SELECT p.bounty_id, ${SHOWN_STATE} AS state FROM pull_requests p JOIN bounties b ON b.id = p.bounty_id WHERE b.poster_id = ? AND ${SOLUTION}`).bind(viewer.github_id).all<{ bounty_id: string; state: string }>()).results;
  // PF73: an accepted bounty is `accepted` in its stage's facts, whatever its pull requests say.
  const accepted = new Map((await env.DB.prepare('SELECT a.bounty_id, a.pull_number FROM acceptances a JOIN bounties b ON b.id = a.bounty_id WHERE b.poster_id = ?').bind(viewer.github_id).all<{ bounty_id: string; pull_number: number }>()).results.map(row => [row.bounty_id, { pull_number: row.pull_number }] as const));
  const inputs = new Map((await loadPayments(env.DB, 'b.poster_id = ?', viewer.github_id)).map(input => [input.id, input]));
  const list = rows.slice(0, OWN_MAX).map(row => {
    const base = { id: row.id, title: row.title, repository: row.repository, issue_number: row.issue_number, created_at: row.created_at, reward: row.amount, solutions: row.solutions };
    const input = inputs.get(row.id);
    // Nothing is owed or paid: the bounty's state says the stage.
    const byState = () => {
      const state = stateOf(row.issue_state, pulls.filter(pull => pull.bounty_id === row.id), accepted.get(row.id) ?? null);
      return { ...base, stage: state === 'closed-none' ? 'closed' : state === 'solutions-waiting' ? 'solutions' : 'waiting' };
    };
    if (input === undefined) return byState();
    const payment = paymentOf(input);
    const charge = payment.charge !== null && payment.charge.state !== 'looked' ? payment.charge : null;
    if (payment.state === 'owed') {
      const note = (charge?.state === 'refunded' ? null : charge?.words) ?? null;
      return { ...base, stage: 'due', solver: payment.owed!.to, note, card_failed: charge !== null && CARD_FAILED.has(charge.state) };
    }
    if (payment.state === 'recorded' || payment.state === 'confirmed') {
      return { ...base, stage: 'paid', solver: payment.owed!.to, paid_by: paidBy(payment.recorded_paid!.source, input.charge?.origin), note: null };
    }
    const settled = endedOf(payment.state);
    if (settled !== null) return { ...base, stage: 'paid', solver: payment.owed!.to, settled, note: null };
    const acceptedBy = landedOf(input)[0]?.author;
    if (payment.state === 'no-reward' && acceptedBy !== undefined) return { ...base, stage: 'paid', solver: acceptedBy, paid_by: null, note: 'No reward was stated.' };
    return accepted.has(row.id) ? { ...base, stage: 'solutions', note: null } : byState();
  });
  // Each due payment says what it waits for: four reads for all of them together (dueNeeds).
  const needs = await dueNeeds(env, list.filter(row => row.stage === 'due').map(row => row.id), now);
  return { list: list.map(row => row.stage === 'due' && needs.has(row.id) ? { ...row, ...needs.get(row.id)! } : row), more: read.length > OWN_MAX };
}

type SolutionRow = { id: string; title: string; repository: string; issue_number: number; issue_state: string; amount: number; poster: string; number: number; state: string; opened_at: string };

/**
 * PF31c: every bounty this person opened a pull request on (GitHub's author id), their latest pull request each, newest
 * first, in the stage its facts put it: progress (open, on an open issue), due (accepted, owed to them), paid (a payment
 * recorded to them), or closed (the pull request or the bounty was closed, or another solution was the one accepted or paid). Never their own bounty; listed repositories only,
 * gone-private at render, as the owner's list. The stage is decided here and nowhere else.
 */
async function solutionsOf(env: Env, viewer: Viewer, now: number) {
  const read = (await env.DB.prepare(`SELECT b.id, b.title, b.repository, b.issue_number, b.issue_state, b.amount, b.poster, p.number, ${SHOWN_STATE} AS state, p.opened_at
    ${FROM_LISTED} JOIN pull_requests p ON p.bounty_id = b.id
    WHERE p.author_id = ? AND (b.poster_id IS NULL OR b.poster_id != ?) AND p.number = (SELECT MAX(p.number) FROM pull_requests p WHERE p.bounty_id = b.id AND p.author_id = ? AND ${SOLUTION})
    ORDER BY p.opened_at DESC, b.id LIMIT ?`).bind(viewer.github_id, viewer.github_id, viewer.github_id, OWN_MAX + 1).all<SolutionRow>()).results;
  const gone = new Set<string>();
  for (const repository of new Set(read.map(row => row.repository.toLowerCase()))) {
    if (await readBounty(env, read.find(row => row.repository.toLowerCase() === repository)!.id, now) === null) gone.add(repository);
  }
  const rows = read.filter(row => !gone.has(row.repository.toLowerCase()) && !same(row.poster, viewer.login));
  // PF74, KA1: what is owed or was paid to this person on a bounty no longer on GitHub; it has no title and no repository.
  const hidden = (await env.DB.prepare(`SELECT b.id, b.amount, b.poster, p.number, p.opened_at FROM bounties b JOIN pull_requests p ON p.bounty_id = b.id
    WHERE b.gone_at IS NOT NULL AND p.author_id = ? AND (b.poster_id IS NULL OR b.poster_id != ?) GROUP BY b.id ORDER BY p.opened_at DESC, b.id LIMIT ?`)
    .bind(viewer.github_id, viewer.github_id, OWN_MAX).all<{ id: string; amount: number; poster: string; number: number; opened_at: string }>()).results;
  type Lost = { id: string; title: string; repository: string; issue_number: number; pull_number: number; gone: number; created_at: string; reward: number; from: string }
    & ({ stage: 'due'; since: string } | { stage: 'paid'; settled: 'disputed' } | { stage: 'paid'; paid_by: string; paid_at: string });
  const lost = (await Promise.all(hidden.map(async row => (await loadPayments(env.DB, 'b.id = ?', row.id))[0]))).flatMap((input, index): Lost[] => {
    const row = hidden[index]!;
    const payment = input === undefined ? null : paymentOf(input);
    if (input === undefined || payment === null || payment.owed === null || !same(payment.owed.to, viewer.login)) return [];
    const base = { id: row.id, title: GONE_TITLE, repository: '', issue_number: 0, pull_number: owedPull(input), gone: owedPull(input), created_at: row.opened_at, reward: row.amount, from: row.poster };
    if (OWING.has(payment.state)) return [{ ...base, stage: 'due' as const, since: payment.owed.since }];
    const settled = endedOf(payment.state);
    if (settled !== null) return [{ ...base, stage: 'paid' as const, settled }];
    return payment.recorded_paid === null ? [] : [{ ...base, stage: 'paid' as const, paid_by: paidBy(payment.recorded_paid.source, input.charge?.origin), paid_at: payment.recorded_paid.at }];
  });
  const ids = rows.map(row => row.id);
  const inputs = new Map(ids.length === 0 ? [] : (await loadPayments(env.DB, `b.id IN (${ids.map(() => '?').join(', ')})`, ...ids)).map(input => [input.id, input]));
  const list = rows.slice(0, OWN_MAX).map(row => {
    const base = { id: row.id, title: row.title, repository: row.repository, issue_number: row.issue_number, pull_number: row.number, created_at: row.opened_at, reward: row.amount, from: row.poster };
    const input = inputs.get(row.id);
    const payment = input === undefined ? null : paymentOf(input);
    const mine = (login: string | null | undefined) => same(login ?? null, viewer.login);
    if (payment !== null && payment.owed !== null) {
      const settled = endedOf(payment.state);
      if (settled !== null && mine(payment.owed.to)) return { ...base, stage: 'paid', settled };
      if (payment.recorded_paid !== null || settled !== null) {
        if (!mine(payment.owed.to)) return { ...base, stage: 'closed', note: 'Another solution was paid.' };
        return { ...base, stage: 'paid', paid_by: paidBy(payment.recorded_paid!.source, input?.charge?.origin), paid_at: payment.recorded_paid!.at };
      }
      if (mine(payment.owed.to)) return { ...base, stage: 'due', since: payment.owed.since };
      return { ...base, stage: 'closed', note: 'Another solution was accepted.' };
    }
    // With no reward nothing is owed, so who was accepted is all there is to say.
    const accepted = input === undefined ? undefined : landedOf(input)[0]?.author;
    if (row.amount === 0 && accepted !== undefined) return mine(accepted) ? { ...base, stage: 'paid', paid_by: null, note: 'No reward was stated.' } : { ...base, stage: 'closed', note: 'Another solution was accepted.' };
    if (row.state !== 'open') return { ...base, stage: 'closed', note: null };
    return row.issue_state === 'closed' ? { ...base, stage: 'closed', note: 'The bounty was closed.' } : { ...base, stage: 'progress' };
  });
  // A due payment says only whether it goes by itself ("coming"): the owner's card's facts and settings never reach the solver.
  list.push(...lost);
  const needs = await dueNeeds(env, list.filter(row => row.stage === 'due').map(row => row.id), now);
  return { list: list.map(row => row.stage === 'due' ? { ...row, automatic: needs.get(row.id)?.need === 'coming' } : row), more: read.length > OWN_MAX };
}

/** The payment facts of a bounty on the website, one no longer on GitHub included (KA1): its payment is as public as before. */
async function paymentInput(env: Env, id: string, now: number): Promise<BountyPayment | null> {
  const read = await readBounty(env, id, now) ?? await readKept(env, id);
  if (read === null) return null;
  return (await loadPayments(env.DB, 'b.id = ?', id))[0] ?? emptyPayment(read.row);
}

const ask = (author: string, number: number) => `Next: ask on pull request #${number} how ${author} wants to be paid.`;
const notHere = (): Response => problem('not-found', 'This bounty is not on Omakase Box. Next: search Omakase Box.');

/** The GitHub id, not the login: a login can change hands, and this spends money. */
const isPoster = async (env: Env, id: string, viewer: Viewer): Promise<boolean> =>
  (await env.DB.prepare('SELECT poster_id FROM bounties WHERE id = ?').bind(id).first<{ poster_id: number | null }>())?.poster_id === viewer.github_id;

/** What the poster may click, across the providers. A note only when no click is offered. */
async function offers(env: Env, id: string, viewer: Viewer) {
  const stripeOffer = await payOffer(env, id, viewer.github_id);
  const { can_pay_paypal, note } = await paypalOffer(env, id, viewer.github_id);
  return { can_pay: stripeOffer.can_pay, can_pay_paypal, pay_note: stripeOffer.can_pay || can_pay_paypal ? null : [stripeOffer.pay_note, note].filter(Boolean).join(' ') || null };
}

/** The public payment facts, and the solver's methods as this viewer may see them. */
async function payeeReady(env: Env, githubId: number): Promise<boolean> {
  const stripe = await env.DB.prepare('SELECT ready FROM stripe_accounts WHERE github_id = ?').bind(githubId).first<{ ready: number }>();
  if (stripe?.ready === 1) return true;
  return await env.DB.prepare('SELECT 1 FROM paypal_accounts WHERE github_id = ?').bind(githubId).first() !== null;
}

async function paymentView(env: Env, id: string, viewer: Viewer | null, now: number): Promise<Response> {
  if (viewer !== null) {
    // Stripe not answering leaves the page as it stands; the webhook still comes.
    try { await readPayPage(env, id, viewer.github_id, now); } catch (error) { if (!(error instanceof StripeUnavailable)) throw error; }
    try { if (paypalOn(env) && await isPoster(env, id, viewer)) await finishOrder(env, id, now); } catch (error) { if (!(error instanceof PayPalUnavailable)) throw error; }
  }
  const input = await paymentInput(env, id, now);
  if (input === null) return notHere();
  const facts = factsOf(input);
  const login = viewer?.login ?? null;
  const role = roleOf(facts, viewer);
  const payee = payeeOf(facts);
  const payeeNumber = payeePull(facts)?.number ?? null;
  const payees = facts.amount > 0 ? await Promise.all(facts.solvers.map(async ({ author, number }) => {
    const all = await methodsOfLogin(env, author);
    const methods = (number === payeeNumber && ownerOnlyAllowed(facts, viewer) ? all : publicOnly(all)).map(shown);
    // Once a payment is recorded, asking how to be paid is no longer the next step (PF19).
    const state = input.pulls.find(pull => pull.number === number)?.state;
    return { login: author, number, state, url: input.repository === '' ? null : `https://github.com/${input.repository}/pull/${number}`, methods, next: methods.length === 0 && facts.record === null ? ask(author, number) : null };
  })) : [];
  // What a due payment waits for (Your page and this page read the same function). While automatic payment is charging it, nothing here offers a payment.
  const needs = role === 'owner' && facts.amount > 0 && paymentOf(input).state === 'owed' ? (await dueNeeds(env, [id], now)).get(id) ?? null : null;
  const onWay = needs?.need === 'coming';
  const onMerge = input.charge?.origin === 'merge';
  // Sent only to the solver themself: whether they can receive a payment now (Stripe ready, or PayPal connected).
  const payee_ready = role === 'payee' && viewer !== null ? await payeeReady(env, viewer.github_id) : null;
  const offered = role === 'owner' && !onWay ? await offers(env, id, viewer!) : { can_pay: false, can_pay_paypal: false, pay_note: null };
  // S12: the poster's own saved card, as the pay window draws it. Words and yes/no only: no Stripe id leaves the server.
  let card: { label: string | null; saved: boolean; declined: boolean } | null = null;
  if (offered.can_pay && payee !== null && facts.record === null && await isPoster(env, id, viewer!)) {
    const held = await env.DB.prepare('SELECT customer_id, payment_method, card_label FROM pay_settings WHERE github_id = ?').bind(viewer!.github_id).first<{ customer_id: string | null; payment_method: string | null; card_label: string | null }>();
    card = { label: held?.card_label ?? null, saved: held?.customer_id != null && held.payment_method != null, declined: needs?.declined_by === 'card' };
  }
  return json(200, {
    viewer: login, role, title: input.repository === '' ? GONE_TITLE : input.title, payee, payees, on_merge: onMerge, payee_ready,
    payment: paymentOf(input),
    recorded: facts.record === null ? null : { at: facts.record.at, amount: facts.record.amount },
    owner_only_hidden: role === 'owner' && payee !== null && !ownerOnlyAllowed(facts, viewer),
    receipt: facts.receipt,
    // PF31b: the solver is asked about what is owed; Stripe's or PayPal's word is the record itself.
    can_answer: role === 'payee' && (facts.record === null ? paymentOf(input).owed !== null : !byProvider(facts.record)),
    amount: facts.amount,
    can_authenticate: role === 'owner' && input.charge?.provider !== 'paypal' && input.charge?.state === 'owner-must-authenticate' && facts.record === null && !onWay,
    needs: needs?.need ?? null, declined_by: needs?.declined_by ?? null,
    ...offered, card
  });
}

/**
 * The solver's word, S5 rule 2: with no record, "received" records the bounty paid by hand for its reward, by the solver, and nothing
 * is charged on it after that (isRecorded stops the run). Refused while a charge is running; an open, unused Stripe page is closed
 * first, as the owner's record does. The solver can take it back while the record is theirs. A record the owner made is answered as before.
 */
async function answerReceipt(env: Env, id: string, viewer: Viewer, says: 'received' | null, now: number): Promise<Response> {
  const input = await paymentInput(env, id, now);
  if (input === null) return notHere();
  const facts = factsOf(input);
  if (roleOf(facts, viewer) !== 'payee') return problem('not-allowed', (payeePull(facts)?.author_id ?? null) === null && payeePull(facts) !== null ? "Recording is refused: this bounty's account could not be confirmed by GitHub id; nothing changed. Next: Omakase Box fills the id at its next read of the issue on GitHub." : 'Only the solver owed on this bounty can answer. Nothing changed.');
  const ended = endedWords(input.charge?.state);
  if (ended !== null) return problem('conflict', `${ended} Nothing changed.`);
  const at = new Date(now).toISOString();
  if (facts.record === null) {
    if (says !== 'received') return problem('conflict', 'No payment is recorded on this bounty. Nothing to answer. Next: nothing to do until the owner records one.');
    // A page that can still be paid is closed first, at either provider. One that is held answers below.
    try {
      if (await freePage(env, id, now) === 'paid') return paymentView(env, id, viewer, now);
    } catch (error) {
      if (!(error instanceof StripeUnavailable || error instanceof PayPalUnavailable)) throw error;
      return problem('conflict', 'Couldn\'t check the open payment. Nothing changed. Try again.');
    }
    // One statement, so the run's claim (which refuses when a record exists) and this record exclude each other: a charge that is
    // running, paid, or waiting on its page stops the record in the same write, and the record stops a claim that comes later.
    const onWay = `SELECT 1 FROM charges WHERE bounty_id = ? AND state IN ('charging', 'paid', 'disputed', 'owner-paying', 'owner-must-authenticate')`;
    await env.DB.batch([env.DB.prepare(`INSERT INTO paid_clicks (bounty_id, by_login, to_login, amount, withdrawn, at)
      SELECT ?, ?, ?, ?, 0, ? WHERE NOT EXISTS (${onWay})
      ON CONFLICT (bounty_id) DO UPDATE SET by_login = excluded.by_login, to_login = excluded.to_login, amount = excluded.amount, withdrawn = 0, at = excluded.at
        WHERE NOT EXISTS (${onWay})`).bind(id, viewer.login, viewer.login, facts.amount, at, id, id), pictureLine(env.DB, now, 'b.id = ?', [id])]);
    const written = await env.DB.prepare('SELECT 1 AS yes FROM paid_clicks WHERE bounty_id = ? AND by_login = ? AND withdrawn = 0 AND at = ?').bind(id, viewer.login, at).first();
    if (written === null) {
      const state = await env.DB.prepare('SELECT state FROM charges WHERE bounty_id = ?').bind(id).first<{ state: string }>();
      const ended = endedWords(state?.state);
      if (ended !== null) return problem('conflict', `${ended} Nothing changed.`);
      if (state?.state === 'paid') return paymentView(env, id, viewer, now);
      return problem('conflict', 'A payment is on its way. Nothing changed.');
    }
    await env.DB.prepare('DELETE FROM receipts WHERE bounty_id = ?').bind(id).run();
    await env.DB.prepare('INSERT INTO receipts (bounty_id, payee, says, record_at, at) VALUES (?, ?, ?, ?, ?)').bind(id, viewer.login, 'received', at, at).run();
    return paymentView(env, id, viewer, now);
  }
  const mine = await env.DB.prepare('SELECT 1 AS yes FROM paid_clicks WHERE bounty_id = ? AND by_login = ? AND withdrawn = 0').bind(id, viewer.login).first();
  if (says === null && mine !== null && !byProvider(facts.record)) {
    // Taking it back makes the bounty owed again: it is read, and paid if it can be.
    await env.DB.batch([env.DB.prepare('UPDATE paid_clicks SET withdrawn = 1, at = ? WHERE bounty_id = ?').bind(at, id), unmarked(env.DB, id), payLine(env.DB, now, 'b.id = ?', [id]), pictureLine(env.DB, now, 'b.id = ?', [id])]);
    await env.DB.prepare('DELETE FROM receipts WHERE bounty_id = ?').bind(id).run();
    return paymentView(env, id, viewer, now);
  }
  // Saying it again changes nothing (PUT).
  if (says !== null && facts.receipt?.says === says) return paymentView(env, id, viewer, now);
  await env.DB.prepare('DELETE FROM receipts WHERE bounty_id = ?').bind(id).run();
  if (says !== null) await env.DB.prepare('INSERT INTO receipts (bounty_id, payee, says, record_at, at) VALUES (?, ?, ?, ?, ?)').bind(id, viewer.login, says, facts.record.at, at).run();
  return paymentView(env, id, viewer, now);
}

// ---- automatic payment: the solver's account, the owner's saved method and one maximum (PF11, PF59) ----

const notSetUp = (): Response => problem('not-set-up', 'Automatic payment is not available yet. Nothing changed. Next: use the other ways to pay on this page.');
const COUNTRY = /^[A-Z]{2}$/;

/** What this person has set up, for their own page only. Never an id of Stripe's. */
async function payOf(env: Env, viewer: Viewer) {
  if (!stripeOn(env) && !paypalOn(env)) return { set_up: false };
  const solver = await env.DB.prepare('SELECT ready FROM stripe_accounts WHERE github_id = ?').bind(viewer.github_id).first<{ ready: number }>();
  const owner = await env.DB.prepare('SELECT payment_method, card_label FROM pay_settings WHERE github_id = ?').bind(viewer.github_id).first<{ payment_method: string | null; card_label: string | null }>();
  return {
    ...(!stripeOn(env) ? { stripe_set_up: false } : {}), ...(paypalOn(env) ? { paypal_set_up: true } : {}),
    set_up: true, solver: { connected: solver !== null, ready: solver?.ready === 1 }, card: owner?.payment_method == null ? null : owner.card_label ?? 'a saved card',
    automatic: await automaticOf(env, viewer.github_id)
  };
}

/** The solver's "Connect Stripe": their own account, in the setup that costs the platform nothing, and Stripe's own page. */
async function connectStripe(request: Request, env: Env, url: URL, viewer: Viewer): Promise<Response> {
  const body = await readBody(request);
  if ('refused' in body) return body.refused;
  let held = await env.DB.prepare('SELECT account_id FROM stripe_accounts WHERE github_id = ?').bind(viewer.github_id).first<{ account_id: string }>();
  if (held === null) {
    const country = (body.value as { country?: unknown } | null)?.country;
    if (typeof country !== 'string' || !COUNTRY.test(country)) return problem('invalid-request', 'Say which country your bank account is in. Next: choose it on the page.');
    // Accounts v2 (PF18): a new platform's v1 call is refused. Every other call stays v1, which Stripe keeps working on these accounts.
    const made = await stripe(env, 'POST', '/v2/core/accounts', undefined, {
      idempotency: `bt108/connect/${viewer.github_id}/${country}`,
      json: {
        dashboard: 'full', identity: { country: country.toLowerCase() }, metadata: { github_id: String(viewer.github_id) },
        // BT108: the three answers Stripe's sign-up page would ask the solver. The business page is the solver's GitHub page; nothing else of the viewer is sent.
        configuration: { merchant: { capabilities: { card_payments: { requested: true } }, mcc: '7372' } },
        defaults: {
          responsibilities: { fees_collector: 'stripe', losses_collector: 'stripe' },
          profile: { business_url: `https://github.com/${encodeURIComponent(viewer.login)}`, product_description: 'Solves software tasks posted on Omakase Box' }
        }
      }
    });
    if (made.status !== 200 || typeof made.json['id'] !== 'string') return problem('payment-refused', `${errorWords(made)} Nothing changed. Next: list another way to be paid below.`);
    held = { account_id: made.json['id'] };
    await env.DB.prepare('INSERT INTO stripe_accounts (github_id, account_id) VALUES (?, ?)').bind(viewer.github_id, held.account_id).run();
  }
  const link = await stripe(env, 'POST', '/v1/account_links', { account: held.account_id, type: 'account_onboarding', refresh_url: `${url.origin}/me/`, return_url: `${url.origin}${url.pathname.startsWith('/setup/') ? '/setup/stripe-return/' : '/me/'}` });
  if (link.status !== 200 || typeof link.json['url'] !== 'string') return problem('payment-refused', `${errorWords(link)} Next: try again.`);
  return json(200, { url: link.json['url'] });
}

/**
 * Back from Stripe's page: read whether Stripe now says the account can take charges. Returns `needs` from the same answer: true when
 * charges are not on and Stripe still wants something (details not submitted, or something currently due); null when Stripe was not read.
 */
async function readReady(env: Env, viewer: Viewer): Promise<boolean | null> {
  const held = await env.DB.prepare('SELECT account_id FROM stripe_accounts WHERE github_id = ?').bind(viewer.github_id).first<{ account_id: string }>();
  if (held === null) return null;
  const observedAt = env.now?.() ?? Date.now();
  let about;
  try { about = await stripe(env, 'GET', `/v1/accounts/${held.account_id}`); } catch (error) { if (error instanceof StripeUnavailable) return null; throw error; }
  if (about.status !== 200) return null;
  const ready = about.json['charges_enabled'] === true;
  await setStripeReady(env, held.account_id, ready, env.now?.() ?? Date.now(), { at: observedAt });
  const requirements = about.json['requirements'] as { currently_due?: unknown } | undefined;
  const due = Array.isArray(requirements?.currently_due) && requirements.currently_due.length > 0;
  return !ready && (about.json['details_submitted'] !== true || due);
}

/** Saving a card happens on Stripe's page; the board only ever holds Stripe's id for it. */
async function startCard(env: Env, url: URL, viewer: Viewer, bounty: string | null = null): Promise<Response> {
  let held = await env.DB.prepare('SELECT customer_id FROM pay_settings WHERE github_id = ?').bind(viewer.github_id).first<{ customer_id: string }>();
  if (held === null) {
    const made = await stripe(env, 'POST', '/v1/customers', { 'metadata[github_id]': String(viewer.github_id) }, { idempotency: `pf11/customer/${viewer.github_id}` });
    if (made.status !== 200 || typeof made.json['id'] !== 'string') return problem('payment-refused', `${errorWords(made)} Nothing changed. Next: try again.`);
    held = { customer_id: made.json['id'] };
    await env.DB.prepare('INSERT INTO pay_settings (github_id, customer_id) VALUES (?, ?)').bind(viewer.github_id, held.customer_id).run();
  }
  const [back, hash] = bounty === null ? ['/me/', ''] : [`/b/${bounty}/`, '#pay'];
  const session = await stripe(env, 'POST', '/v1/checkout/sessions', { mode: 'setup', customer: held.customer_id, 'allowed_payment_method_types[0]': 'card', success_url: `${url.origin}${back}?card={CHECKOUT_SESSION_ID}${hash}`, cancel_url: `${url.origin}${back}${hash}` });
  if (session.status !== 200 || typeof session.json['url'] !== 'string') return problem('payment-refused', `${errorWords(session)} Nothing changed. Next: try again.`);
  return json(200, { url: session.json['url'] });
}

/**
 * Where Stripe's card page sends the owner back: Your page, or the bounty whose pay window asked. The request names a
 * bounty, never an address: no body, or `{ bounty: "bt-<12 hex>" }`, and nothing else.
 */
async function cardReturn(request: Request): Promise<{ bounty: string | null } | { refused: Response }> {
  const refused = { refused: problem('invalid-request', 'That is not a bounty here. Nothing changed. Next: use the page.') };
  const text = await request.text();
  if (text === '') return { bounty: null };
  if (new TextEncoder().encode(text).length > BODY_BYTES_MAX) return refused;
  let value: unknown;
  try { value = JSON.parse(text); } catch { return refused; }
  if (typeof value !== 'object' || value === null || Array.isArray(value) || Object.keys(value).some(key => key !== 'bounty')) return refused;
  if (!Object.hasOwn(value, 'bounty')) return { bounty: null };
  const { bounty } = value as { bounty?: unknown };
  return typeof bounty === 'string' && /^bt-[a-f\d]{12}$/.test(bounty) ? { bounty } : refused;
}

/** The page's automatic payment: its state and the maximum, which is the default until the owner chooses one. */
async function automaticOf(env: Env, githubId: number): Promise<{ state: string; maximum: number }> {
  const { state, maximum } = await setupOf(env, githubId);
  return { state, maximum };
}

/** Back from Stripe's page. The session must be this person's own customer's: an address can carry anyone's session id. */
async function finishCard(request: Request, env: Env, viewer: Viewer, now: number): Promise<Response> {
  const body = await readBody(request);
  if ('refused' in body) return body.refused;
  const { session, maximum } = (body.value ?? {}) as { session?: unknown; maximum?: unknown };
  if (typeof session !== 'string' || !/^cs_[A-Za-z\d_]{1,200}$/.test(session)) return problem('invalid-request', 'That is not a Stripe session. Nothing changed. Next: save the card again.');
  const held = await env.DB.prepare('SELECT customer_id, payment_method FROM pay_settings WHERE github_id = ?').bind(viewer.github_id).first<{ customer_id: string; payment_method: string | null }>();
  if (maximum !== undefined && !isMaximum(maximum)) return problem('invalid-request', `${MAXIMUM_WORDS} Nothing was saved.`);
  const read = await stripe(env, 'GET', `/v1/checkout/sessions/${session}?expand[]=setup_intent.payment_method`);
  const intent = read.json['setup_intent'] as { payment_method?: { id?: unknown; card?: { brand?: unknown; last4?: unknown } } } | null | undefined;
  const method = intent?.payment_method;
  if (held === null || read.status !== 200 || read.json['customer'] !== held.customer_id || read.json['status'] !== 'complete' || typeof method?.id !== 'string') return problem('conflict', 'Stripe does not show a card saved by you in that session. Nothing changed. Next: save the card again.');
  const { brand, last4 } = method.card ?? {};
  const label = typeof brand === 'string' && typeof last4 === 'string' && /^[a-z_ ]{1,20}$/.test(brand) && /^\d{4}$/.test(last4) ? `${brand} ending ${last4}` : null;
  // A newly saved card becomes the method in use. Saving one never turns automatic payment on (owner, 26 December 2026): on and
  // off stay as they were, and a maximum is written only when one is sent.
  await env.DB.batch([
    ...(maximum === undefined ? [] : setMaximum(env, viewer.github_id, maximum, now, false)),
    // With no card saved there was no switch to press: whatever date is held, a first card comes with automatic payment off.
    ...(held.payment_method === null ? [turnOff(env, viewer.github_id)] : []),
    env.DB.prepare('UPDATE pay_settings SET payment_method = ?, card_label = ? WHERE github_id = ?').bind(method.id, label, viewer.github_id),
    // A new card is a new attempt on what an older one could not pay.
    payLine(env.DB, now, 'b.poster_id = ?', [viewer.github_id])
  ]);
  return json(200, { pay: await payOf(env, viewer) });
}

/** Detaches the card at Stripe and turns automatic payment off. */
async function removeCard(env: Env, viewer: Viewer): Promise<Response> {
  const owner = await env.DB.prepare('SELECT payment_method FROM pay_settings WHERE github_id = ?').bind(viewer.github_id).first<{ payment_method: string | null }>();
  if (owner?.payment_method != null) await stripe(env, 'POST', `/v1/payment_methods/${owner.payment_method}/detach`, {});
  await env.DB.batch([
    env.DB.prepare('UPDATE pay_settings SET payment_method = NULL, card_label = NULL WHERE github_id = ?').bind(viewer.github_id),
    turnOff(env, viewer.github_id)
  ]);
  return json(200, { pay: await payOf(env, viewer) });
}

const SETTINGS = ['maximum', 'automatic'];

/**
 * The maximum, on and off: PATCH with either or both. Any signed-in owner may save a maximum, with no method saved, and it
 * never turns anything on. Turning automatic payment on needs a saved method and a maximum the owner has chosen (or sends
 * now). Only this signed-in page can turn it on (D-2026-11-01-pay-switch-on-board); removing the last saved method turns it off.
 */
async function savePay(request: Request, env: Env, viewer: Viewer, now: number): Promise<Response> {
  const body = await readBody(request);
  if ('refused' in body) return body.refused;
  const sent = typeof body.value === 'object' && body.value !== null && !Array.isArray(body.value) ? body.value as Record<string, unknown> : {};
  const { maximum, automatic } = sent;
  const names = Object.keys(sent);
  if (names.length === 0 || names.some(name => !SETTINGS.includes(name)) || (automatic !== undefined && typeof automatic !== 'boolean')) return problem('invalid-request', 'Send maximum, automatic (true or false) or both. Nothing changed. Next: use the page.');
  const wrongMaximum = () => problem('invalid-request', `${MAXIMUM_WORDS} Nothing changed. Next: reload this page if it does not ask for a maximum.`);
  const saved = async () => json(200, { pay: await payOf(env, viewer) });
  if (automatic === false) {
    if (maximum !== undefined && !isMaximum(maximum)) return wrongMaximum();
    await env.DB.batch([...(maximum === undefined ? [] : setMaximum(env, viewer.github_id, maximum, now, false)), turnOff(env, viewer.github_id)]);
    return saved();
  }
  if (automatic === true) {
    const owner = await env.DB.prepare('SELECT payment_method FROM pay_settings WHERE github_id = ?').bind(viewer.github_id).first<{ payment_method: string | null }>();
    if (owner?.payment_method == null) return problem('no-saved-card', 'Save a card first. Nothing changed. Next: save a card on this page.');
    if (maximum === undefined) {
      if (!(await setupOf(env, viewer.github_id)).chosen) return problem('invalid-request', `${MAXIMUM_WORDS} Nothing changed. Next: send a maximum with automatic payment.`);
      await env.DB.batch(turnOn(env, viewer.github_id, now));
      return saved();
    }
  }
  if (!isMaximum(maximum)) return wrongMaximum();
  await env.DB.batch(setMaximum(env, viewer.github_id, maximum, now, automatic === true));
  return saved();
}

async function payRoute(request: Request, env: Env, url: URL, viewer: Viewer, now: number): Promise<Response> {
  const route = `${request.method} ${url.pathname}`;
  // The settings and removing the card work where only PayPal is set up; the rest is Stripe's.
  const either = route === 'PATCH /api/me/payment-settings' || route === 'DELETE /api/me/card';
  if (!stripeOn(env) && !(either && paypalOn(env))) return notSetUp();
  try {
    switch (route) {
      case 'POST /api/me/stripe': return await connectStripe(request, env, url, viewer);
      case 'POST /api/me/stripe/refresh': {
        const needs = await readReady(env, viewer);
        const pay = await payOf(env, viewer);
        return json(200, { pay: needs === null || !('solver' in pay) ? pay : { ...pay, solver: { ...pay.solver, needs } } });
      }
      case 'POST /api/me/card': {
        const from = await cardReturn(request);
        return 'refused' in from ? from.refused : await startCard(env, url, viewer, from.bounty);
      }
      case 'PUT /api/me/card': return await finishCard(request, env, viewer, now);
      case 'DELETE /api/me/card': return await removeCard(env, viewer);
      default: return await savePay(request, env, viewer, now);
    }
  } catch (error) {
    if (error instanceof StripeUnavailable) return problem('provider-unavailable', `${redact(error.message)}. Nothing was charged. Next: try again.`);
    throw error;
  }
}
/** Connecting PayPal: their own page, the fewest details, and only the account ID kept. */
function startPayPal(env: Env, url: URL): Response {
  const state = randomToken();
  return redirect(loginAddress(env, `${url.origin}/auth/paypal/callback`, state), [cookie(PAYPAL_STATE_COOKIE, state, 600)]);
}

async function finishPayPal(request: Request, env: Env, url: URL, viewer: Viewer, now: number): Promise<Response> {
  const clear = cookie(PAYPAL_STATE_COOKIE, '', 0);
  const state = url.searchParams.get('state');
  const code = url.searchParams.get('code');
  if (state === null || code === null || state !== cookieOf(request, PAYPAL_STATE_COOKIE)) return redirect('/me/?paypal=try-again#paypal', [clear]);
  let payer: string | null = null;
  try { payer = await payerFrom(env, code); } catch (error) { if (!(error instanceof PayPalUnavailable)) throw error; }
  if (payer === null) return redirect('/me/?paypal=refused#paypal', [clear]);
  await env.DB.prepare('INSERT INTO paypal_accounts (github_id, payer_id, at) VALUES (?, ?, ?) ON CONFLICT (github_id) DO UPDATE SET payer_id = excluded.payer_id, at = CASE WHEN paypal_accounts.payer_id = excluded.payer_id THEN paypal_accounts.at ELSE excluded.at END').bind(viewer.github_id, payer, now).run();
  return redirect(cookieOf(request, SETUP_RETURN_COOKIE) === null ? '/me/#paypal' : '/setup/finish/', [clear]);
}

const paypalOf = async (env: Env, viewer: Viewer) => paypalOn(env)
  ? { set_up: true, connected: await env.DB.prepare('SELECT 1 FROM paypal_accounts WHERE github_id = ?').bind(viewer.github_id).first() !== null }
  : { set_up: false, connected: false };

const SETUP_KINDS = ['stripe-card', 'stripe-payouts', 'paypal-payouts'];
const PAY_ROUTES = ['POST /api/me/stripe', 'POST /api/me/stripe/refresh', 'POST /api/me/card', 'PUT /api/me/card', 'DELETE /api/me/card', 'PATCH /api/me/payment-settings'];

/** What the poster's `method` opens or does; the provider each needs. */
const PAY_METHODS = ['stripe', 'paypal', 'saved_card'];

/** The routes that know who is asking, or null for every other address. */
export async function accountResponse(request: Request, env: Env, url: URL, now: number): Promise<Response | null> {
  const { pathname: path } = url;
  const { method } = request;
  if (method === 'GET' && (path === '/setup/finish/' || path === '/setup/stripe-return/')) {
    const viewer = await viewerOf(request, env, now);
    if (viewer === null) return redirect('/auth/github');
    if (path === '/setup/stripe-return/' && stripeOn(env)) await readReady(env, viewer);
    const target = cookieOf(request, SETUP_RETURN_COOKIE);
    return redirect(target !== null && /^\/b\/bt-[a-f\d]{12}\/$/.test(target) ? target : '/me/', [cookie(SETUP_RETURN_COOKIE, '', 0)]);
  }
  const setup = /^\/setup\/([^/]+)\/$/.exec(path);
  if (method === 'GET' && setup !== null && SETUP_KINDS.includes(setup[1]!)) {
    const viewer = await viewerOf(request, env, now);
    const bounty = /^bt-[a-f\d]{12}$/.test(url.searchParams.get('bounty') ?? '') ? url.searchParams.get('bounty') : null;
    const carry = (response: Response) => { if (bounty !== null) response.headers.append('set-cookie', cookie(SETUP_RETURN_COOKIE, `/b/${bounty}/`, 3600)); return response; };
    if (viewer === null) return carry(redirect('/auth/github', [cookie(SETUP_COOKIE, `${path}${bounty === null ? '' : `?bounty=${bounty}`}`, 600)]));
    if (setup[1] === 'paypal-payouts') return carry(paypalOn(env) ? startPayPal(env, url) : redirect('/me/?paypal=not-set-up#paypal'));
    try {
      if (!stripeOn(env)) return notSetUp();
      if (setup[1] === 'stripe-card') {
        const started = await startCard(env, url, viewer);
        const answered = started.clone();
        const body = await started.json() as { url?: string };
        return carry(typeof body.url === 'string' ? redirect(body.url) : answered);
      }
      return carry(new Response(`<!doctype html><html><head><title>Connect Stripe payouts</title></head><body><h1>Connect Stripe payouts</h1><form method="post" action="/setup/stripe-payouts/"><label>Bank account country <select name="country">${STRIPE_COUNTRIES.map(code => `<option value="${code}">${code}</option>`).join('')}</select></label><button>Continue to Stripe</button></form></body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } }));
    } catch (error) {
      if (error instanceof StripeUnavailable || error instanceof PayPalUnavailable) return problem('provider-unavailable', 'The payment provider could not be reached. Next: try again.');
      throw error;
    }
  }
  if (method === 'POST' && path === '/setup/stripe-payouts/') {
    const refusal = writeRefusal(request, url, false);
    if (refusal !== null) return refusal;
    const viewer = await viewerOf(request, env, now);
    if (viewer === null) return redirect('/auth/github');
    if (!/^application\/x-www-form-urlencoded\b/i.test(request.headers.get('content-type') ?? '')) return problem('unsupported-media-type', 'Use the country form on this page.');
    const text = await request.text();
    if (new TextEncoder().encode(text).length > 512) return problem('too-large', 'The country form is too large.');
    const form = new URLSearchParams(text);
    const made = await connectStripe(new Request(url, { method: 'POST', body: JSON.stringify({ country: form.get('country') }) }), env, url, viewer);
    const answered = made.clone();
    const body = await made.json() as { url?: string };
    return typeof body.url === 'string' ? redirect(body.url) : answered;
  }
  if (method === 'GET' && path === '/auth/github') return await startSignIn(env, url);
  if (method === 'GET' && path === '/auth/github/callback') return finishSignIn(request, env, url, now);
  if (method === 'POST' && path === '/auth/sign-out') return writeRefusal(request, url, false) ?? signOut(request, env, now);
  if (method === 'GET' && (path === '/auth/paypal' || path === '/auth/paypal/callback')) {
    if (!paypalOn(env)) return redirect('/me/?paypal=not-set-up#paypal');
    const viewer = await viewerOf(request, env, now);
    if (viewer === null) return redirect('/me/');
    return path === '/auth/paypal' ? startPayPal(env, url) : finishPayPal(request, env, url, viewer, now);
  }
  if (method === 'DELETE' && (path === '/api/me/stripe' || path === '/api/me/paypal')) {
    const refusal = writeRefusal(request, url, false);
    if (refusal !== null) return refusal;
    const viewer = await viewerOf(request, env, now);
    if (viewer === null) return signInFirst();
    const stripeAccount = path === '/api/me/stripe';
    await env.DB.prepare(`DELETE FROM ${stripeAccount ? 'stripe_accounts' : 'paypal_accounts'} WHERE github_id = ?`).bind(viewer.github_id).run();
    return json(200, stripeAccount ? { pay: await payOf(env, viewer) } : { paypal: await paypalOf(env, viewer) });
  }
  if (method === 'GET' && path === '/api/me/due') {
    const viewer = await viewerOf(request, env, now);
    return json(200, { due: viewer === null ? 0 : (await youOwe(env, viewer.login, now)).length });
  }
  if (method === 'GET' && path === '/api/me') {
    const viewer = await viewerOf(request, env, now);
    if (viewer === null) return json(200, { signed_in: false });
    // The owed and the owner's list read the same debts once: a bounty no longer on GitHub is listed here, once, as due (PF74 gone).
    const debts = await debtsOf(env, viewer.login, now);
    const bounties = await bountiesOf(env, viewer, now);
    return json(200, { signed_in: true, login: viewer.login, sponsors_page: `https://github.com/sponsors/${viewer.login}`, methods: (await methodsOfLogin(env, viewer.login)).map(shown), pay: await payOf(env, viewer), paypal: await paypalOf(env, viewer), ...debts, bounties: { ...bounties, list: [...bounties.list, ...goneOwed(debts.you_owe), ...await gonePaid(env, viewer)] }, solutions: await solutionsOf(env, viewer, now) });
  }
  if (PAY_ROUTES.includes(`${method} ${path}`)) {
    const refusal = writeRefusal(request, url, method !== 'DELETE');
    if (refusal !== null) return refusal;
    const viewer = await viewerOf(request, env, now);
    return viewer === null ? signInFirst() : payRoute(request, env, url, viewer, now);
  }
  if (method === 'PUT' && path === '/api/me/methods') {
    const refusal = writeRefusal(request, url, true);
    if (refusal !== null) return refusal;
    const viewer = await viewerOf(request, env, now);
    return viewer === null ? signInFirst() : saveMethods(request, env, viewer);
  }
  const payment = /^\/api\/bounties\/(bt-[a-f\d]{12})\/(payment|payment\/authentication|receipt)$/.exec(path);
  if (payment === null) return null;
  const id = payment[1]!;
  const what = payment[2]!;
  if (method === 'GET' && what === 'payment') return paymentView(env, id, await viewerOf(request, env, now), now);
  // A receipt is put and taken away with no body.
  const refusal = writeRefusal(request, url, what !== 'receipt');
  if (refusal !== null) return refusal;
  const viewer = await viewerOf(request, env, now);
  if (viewer === null) return signInFirst();
  if (what === 'receipt') return answerReceipt(env, id, viewer, method === 'PUT' ? 'received' : null, now);
  return payByPoster(request, env, url, id, what === 'payment', viewer, now);
}

/** The poster's click on a bounty: a provider's page, the saved card, or the confirmation Stripe asks for. */
async function payByPoster(request: Request, env: Env, url: URL, id: string, paying: boolean, viewer: Viewer, now: number): Promise<Response> {
  const input = await paymentInput(env, id, now);
  if (input === null) return notHere();
  if (roleOf(factsOf(input), viewer) !== 'owner' || !await isPoster(env, id, viewer)) return problem('not-allowed', 'Only the poster of this bounty can pay from this page. Nothing changed.');
  let way = 'authentication';
  let reward: unknown;
  if (paying) {
    const body = await readBody(request);
    if ('refused' in body) return body.refused;
    const sent = (body.value ?? {}) as { method?: unknown; reward?: unknown };
    // Before anything of a provider's is read or asked.
    if (typeof sent.method !== 'string' || !PAY_METHODS.includes(sent.method)) return problem('invalid-request', `Say how to pay: ${PAY_METHODS.join(', ')}. Nothing was charged. Next: use the page.`);
    way = sent.method;
    reward = sent.reward;
  }
  try {
    if (way === 'saved_card') {
      // Stripe only; the automatic payment's settings do not apply to it.
      if (typeof reward !== 'number' || !Number.isInteger(reward) || reward <= 0) return problem('invalid-request', 'Send the amount as a whole number of dollars. Nothing was charged.');
      const answer = await payFromSavedCard(env, id, viewer.github_id, reward, now);
      return answer.state === 'refused' ? problem('payment-refused', answer.message ?? '', { state: answer.state }) : json(200, { state: answer.state, message: answer.message });
    }
    const via = way === 'paypal' ? { on: paypalOn(env), name: 'PayPal' } : { on: stripeOn(env), name: 'Stripe' };
    if (!via.on) return problem('not-set-up', `Paying through ${via.name} is not available yet. Nothing changed. Next: use the other ways to pay on this page.`);
    // An order the owner already approved is finished first: it must not be left for a second payment beside it.
    if (way === 'stripe' && paypalOn(env) && await finishOrder(env, id, now) === 'paid') return json(200, { paid: true });
    const page = way === 'paypal' ? await openPayPalPage(env, id, url.origin, now, reward) : way === 'stripe' ? await openPayPage(env, id, url.origin, now, reward) : await authenticationPage(env, id, url.origin, now);
    return 'error' in page ? problem('payment-refused', page.error) : json(200, page);
  } catch (error) {
    if (error instanceof StripeUnavailable || error instanceof PayPalUnavailable) return problem('provider-unavailable', `${redact(error.message)}. Nothing was charged. Next: try again.`);
    throw error;
  }
}
