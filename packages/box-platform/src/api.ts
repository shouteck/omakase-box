// What a browser may have: only facts about bounties on public repositories,
// filtered here on the server. No unfiltered record ever leaves this file.
import { accountResponse } from './account.js';
import { acceptedCall } from './accepted-call.js';
import { problem } from './problems.js';
import { methodsOf } from './routes.js';
import { changedCall } from './changed-call.js';
import { allowedCall, postedCall } from './posted-call.js';
import { applyEvent, payingIds } from './charge.js';
import { applyPayPalEvent } from './paypal-pay.js';
import { PayPalUnavailable, webhookHolds } from './paypal.js';
import { signatureHolds, StripeUnavailable } from './stripe.js';
import { feedResponse, detailResponse } from './feed.js';
import type { Env } from './github.js';
import { llmsResponse } from './llms.js';
import { openapiResponse } from './openapi.js';
import { sitemapResponse } from './sitemap.js';
import { mcpResponse } from './mcp.js';
import { secured } from './security-headers.js';
import { GONE_TITLE, IS_OPEN } from './store.js';
import { chipFactsOf, COMPLETED_AT, COMPLETED_WHERE, DAY, filterOf, freshness, FROM_LISTED, languagesOf, OPEN_COUNT, OPEN_WHERE, paymentsOf, solverOf, summaryOf, readBounty, readKept, stateOf } from './query.js';

const PAGE_SIZE = 20;
const SOLUTIONS_MAX = 50;

const NOT_ON_BOARD = 'This bounty is not on Omakase Box. The address may be mistyped, on a private repository (those are never listed), or not listed yet. Next: search Omakase Box.';

const json = (status: 200, body: unknown): Response => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
});

type CardRow = { id: string; title: string; task: string; amount: number; repository: string; language: string | null; languages: string | null; created_at: string; poster: string; solutions_open: number };

/** PF72: the board's own sorts, on top of the shared newest and reward. */
const BOARD_SORTS = ['newest', 'reward', 'fewest'];
const BOARD_QUERY_MAX = 100;

const COMPLETED_SORTS = ['newest', 'reward'];
const COMPLETED_KEYS = new Set(['show', 'query', 'sort', 'page']);
const COMPLETED_FROM = `${FROM_LISTED} WHERE ${COMPLETED_WHERE.join(' AND ')}`;
const OPEN_FROM = `${FROM_LISTED} WHERE ${OPEN_WHERE.join(' AND ')}`;

async function board(env: Env, url: URL, now: number): Promise<Response> {
  const q = url.searchParams;
  // S8: show=completed is the other list; its own answer, with its own (smaller) set of words.
  const show = q.get('show') ?? 'open';
  if (show !== 'open' && show !== 'completed') return problem('invalid-request', `show: "${show.slice(0, 40)}" is not allowed. Next: open or completed.`);
  if (show === 'completed') return completedBoard(env, url, now);
  // The shared filters come from filterOf, which the feed and the machine interface use too. The board's own (several
  // languages, the task in the search, automatic payment, the fewest sort) are added here, so those answers do not change.
  const shared = new URLSearchParams(q);
  for (const name of ['language', 'query', 'sort', 'automatic', 'solutions']) shared.delete(name);
  const filter = filterOf(shared, ['min_reward', 'page']);
  if ('error' in filter) return problem('invalid-request', filter.error);
  const sort = q.get('sort') ?? 'newest';
  if (!BOARD_SORTS.includes(sort)) return problem('invalid-request', `sort: "${sort.slice(0, 40)}" is not allowed. Next: one of ${BOARD_SORTS.join(', ')}.`);
  const query = q.get('query') ?? '';
  if (query.length > BOARD_QUERY_MAX) return problem('invalid-request', `query: at most ${BOARD_QUERY_MAX} characters. Next: shorten it.`);
  if (q.get('automatic') !== null && q.get('automatic') !== '1') return problem('invalid-request', 'automatic: "' + (q.get('automatic') ?? '').slice(0, 40) + '" is not allowed. Next: 1, or leave it out.');
  const solutions = q.get('solutions');
  if (solutions && solutions !== 'none') return problem('invalid-request', `solutions: "${solutions.slice(0, 40)}" is not allowed. Next: none, or leave it out.`);
  const { where, values } = filter;
  if (solutions) where.push(`${OPEN_COUNT} = 0`);
  const languageNames = q.getAll('language').filter(name => name !== '');
  if (languageNames.length > 0) {
    // Any of the named languages matches: the main language, or any of the held list.
    where.push(`(${languageNames.map(() => `(r.language = ? COLLATE NOCASE OR EXISTS (SELECT 1 FROM json_each(COALESCE(r.languages, '[]')) WHERE value = ? COLLATE NOCASE))`).join(' OR ')})`);
    for (const name of languageNames) values.push(name, name);
  }
  if (query) {
    const like = `%${query.replace(/[\\%_]/g, c => `\\${c}`)}%`;
    where.push(`(b.title LIKE ? ESCAPE '\\' OR b.task LIKE ? ESCAPE '\\' OR b.repository LIKE ? ESCAPE '\\')`);
    values.push(like, like, like);
  }
  if (q.get('automatic') === '1') {
    const matching = await env.DB.prepare(`SELECT b.id AS id ${FROM_LISTED} WHERE ${where.join(' AND ')}`).bind(...values).all<{ id: string }>();
    const paying = await payingIds(env, matching.results.map(row => row.id));
    where.push('b.id IN (SELECT value FROM json_each(?))');
    values.push(JSON.stringify([...paying]));
  }
  const from = `${FROM_LISTED} WHERE ${where.join(' AND ')}`;
  const total = (await env.DB.prepare(`SELECT COUNT(*) AS n ${from}`).bind(...values).first<{ n: number }>())?.n ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(Math.max(1, Number(q.get('page') ?? 1)), pages);
  const order = sort === 'reward' ? 'b.amount DESC, b.created_at DESC, b.id'
    : sort === 'fewest' ? `${OPEN_COUNT} ASC, b.created_at DESC, b.id`
      : 'b.created_at DESC, b.id';
  const rows = await env.DB.prepare(`SELECT b.id, b.title, b.task, b.amount, b.repository, r.language, r.languages, b.created_at, b.poster, ${OPEN_COUNT} AS solutions_open ${from} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .bind(...values, PAGE_SIZE, (page - 1) * PAGE_SIZE).all<CardRow>();
  const allOpen = `${FROM_LISTED} WHERE ${OPEN_WHERE.join(' AND ')}`;
  const openTotal = (await env.DB.prepare(`SELECT COUNT(*) AS n ${allOpen}`).first<{ n: number }>())?.n ?? 0;
  const completedTotal = (await env.DB.prepare(`SELECT COUNT(*) AS n ${COMPLETED_FROM}`).first<{ n: number }>())?.n ?? 0;
  // The languages of all open bounties, most bounties first, then by name.
  const openLanguages = await env.DB.prepare(`SELECT r.language, r.languages ${allOpen}`).all<{ language: string | null; languages: string | null }>();
  const counted = new Map<string, number>();
  for (const row of openLanguages.results) for (const name of languagesOf(row.language, row.languages)) counted.set(name, (counted.get(name) ?? 0) + 1);
  const languages = [...counted].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([name]) => name);
  const repositories = await env.DB.prepare(`SELECT DISTINCT b.repository AS v ${allOpen} ORDER BY v`).all<{ v: string }>();
  const paying = await payingIds(env, rows.results.map(row => row.id));
  const items = [];
  for (const row of rows.results) {
    // Up to three different authors of open solutions, by when they first answered.
    const solvers = await env.DB.prepare(`SELECT p.author AS login FROM pull_requests p WHERE p.bounty_id = ? AND ${IS_OPEN} GROUP BY p.author ORDER BY MIN(p.opened_at), p.author LIMIT 3`)
      .bind(row.id).all<{ login: string }>();
    items.push({
      id: row.id, title: row.title, amount: row.amount, repository: row.repository, language: row.language,
      languages: languagesOf(row.language, row.languages), summary: summaryOf(row.task, row.title),
      poster: row.poster, solutions_open: row.solutions_open,
      solvers: solvers.results.map(one => one.login), automatic: paying.has(row.id),
      age_days: Math.max(0, Math.floor((now - Date.parse(row.created_at)) / DAY))
    });
  }
  return json(200, {
    ...await freshness(env),
    open_total: openTotal, completed_total: completedTotal, count: total, page, pages, page_size: PAGE_SIZE,
    languages,
    repositories: repositories.results.map(row => row.v),
    bounties: items
  });
}

/** S8: the completed list. Search and sort only; no filters. Its payment facts are read for the rows shown, and no GitHub request is made. */
async function completedBoard(env: Env, url: URL, now: number): Promise<Response> {
  const q = url.searchParams;
  for (const name of new Set(q.keys())) {
    if (!COMPLETED_KEYS.has(name)) return problem('invalid-request', `${name.slice(0, 40)}: not on the completed list. Next: remove it. This list takes only query and sort.`);
  }
  const sort = q.get('sort') ?? 'newest';
  if (!COMPLETED_SORTS.includes(sort)) return problem('invalid-request', `sort: "${sort.slice(0, 40)}" is not allowed on the completed list. Next: one of ${COMPLETED_SORTS.join(', ')}.`);
  const query = q.get('query') ?? '';
  if (query.length > BOARD_QUERY_MAX) return problem('invalid-request', `query: at most ${BOARD_QUERY_MAX} characters. Next: shorten it.`);
  if (q.get('page') && !/^\d{1,9}$/.test(q.get('page')!)) return problem('invalid-request', 'page: must be a whole number. Next: remove it or give a number.');
  const where = [...COMPLETED_WHERE];
  const values: (string | number)[] = [];
  if (query) {
    const like = `%${query.replace(/[\\%_]/g, c => `\\${c}`)}%`;
    where.push(`(b.title LIKE ? ESCAPE '\\' OR b.task LIKE ? ESCAPE '\\' OR b.repository LIKE ? ESCAPE '\\')`);
    values.push(like, like, like);
  }
  const from = `${FROM_LISTED} WHERE ${where.join(' AND ')}`;
  const total = (await env.DB.prepare(`SELECT COUNT(*) AS n ${from}`).bind(...values).first<{ n: number }>())?.n ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(Math.max(1, Number(q.get('page') ?? 1)), pages);
  const order = sort === 'reward' ? `b.amount DESC, ${COMPLETED_AT} DESC, b.id` : `${COMPLETED_AT} DESC, b.id`;
  const rows = await env.DB.prepare(`SELECT b.id, b.title, b.amount, b.repository, b.poster, b.poster_id, r.language, r.languages, ${COMPLETED_AT} AS completed_at ${from} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .bind(...values, PAGE_SIZE, (page - 1) * PAGE_SIZE).all<CardRow & { poster_id: number | null; completed_at: string }>();
  const facts = await paymentsOf(env.DB, rows.results);
  const items = rows.results.map(row => {
    const { input, payment } = facts.get(row.id)!;
    return {
      id: row.id, title: row.title, amount: row.amount, repository: row.repository,
      languages: languagesOf(row.language, row.languages),
      completed_at: new Date(row.completed_at).toISOString(),
      age_days: Math.max(0, Math.floor((now - Date.parse(row.completed_at)) / DAY)),
      solver: solverOf(input, payment),
      payment: chipFactsOf(payment)
    };
  });
  const openTotal = (await env.DB.prepare(`SELECT COUNT(*) AS n ${OPEN_FROM}`).first<{ n: number }>())?.n ?? 0;
  const completedTotal = (await env.DB.prepare(`SELECT COUNT(*) AS n ${COMPLETED_FROM}`).first<{ n: number }>())?.n ?? 0;
  return json(200, {
    ...await freshness(env),
    open_total: openTotal, completed_total: completedTotal, count: total, page, pages, page_size: PAGE_SIZE,
    bounties: items
  });
}

async function bounty(env: Env, id: string, now: number): Promise<Response> {
  const onGitHub = await readBounty(env, id, now);
  const facts = onGitHub ?? await readKept(env, id);
  if (facts === null) return problem('not-found', NOT_ON_BOARD);
  const { row, pulls, accepted } = facts;
  const gone = onGitHub === null;
  const base = `https://github.com/${row.repository}`;
  const paying = (await payingIds(env, [row.id])).has(row.id);
  return json(200, {
    ...await freshness(env),
    bounty: {
      id: row.id,
      ...(gone ? { gone: true } : {}),
      title: gone ? GONE_TITLE : row.title,
      task: row.task,
      poster: row.poster,
      amount: row.amount,
      state: stateOf(row.issue_state, pulls, accepted),
      issue_number: row.issue_number,
      repository: row.repository,
      languages: languagesOf(row.language, row.languages),
      automatic_with: paying ? ['stripe'] : [],
      posted_at: row.created_at,
      links: { issue: gone ? null : `${base}/issues/${row.issue_number}` },
      solutions: pulls.slice(0, SOLUTIONS_MAX).map(pull => ({ number: pull.number, author: pull.author, state: pull.state, url: `${base}/pull/${pull.number}` })),
      // PF73: the solution the owner accepted, or null. Accepting is not merging; its author is owed the full reward.
      accepted: accepted === null ? null : { pull_request: accepted.pull_number }
    }
  });
}

/** A provider reads these answers, not a program of ours: the webhooks keep their own form. */
const said = (status: number, body: unknown): Response => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
});

/** Stripe telling the board what happened. Nothing is believed unless Stripe's signature holds. */
async function webhook(request: Request, env: Env, now: number): Promise<Response> {
  const body = await request.text();
  if (env.STRIPE_WEBHOOK_SECRET === undefined || !await signatureHolds(env.STRIPE_WEBHOOK_SECRET, request.headers.get('stripe-signature'), body, now)) return said(400, { error: 'The signature does not hold. Nothing changed.' });
  try { await applyEvent(env, JSON.parse(body) as Parameters<typeof applyEvent>[1], now); } catch (error) {
    if (error instanceof SyntaxError) return said(400, { error: 'That is not JSON. Nothing changed.' });
    if (error instanceof StripeUnavailable) return said(503, { error: 'Stripe could not be reached. Nothing changed.' }); // Stripe sends it again.
    throw error;
  }
  return said(200, { received: true });
}

/** PayPal telling the board what happened. Nothing is believed unless PayPal itself says its signature holds. Unavailable: PayPal sends it again. */
async function paypalWebhook(request: Request, env: Env, now: number): Promise<Response> {
  const body = await request.text();
  try {
    const event: unknown = JSON.parse(body);
    if (!await webhookHolds(env, request.headers, body, now)) return said(400, { error: 'The signature does not hold. Nothing changed.' });
    await applyPayPalEvent(env, event as Parameters<typeof applyPayPalEvent>[1], now);
  } catch (error) {
    if (error instanceof SyntaxError) return said(400, { error: 'That is not JSON. Nothing changed.' });
    if (error instanceof PayPalUnavailable) return said(503, { error: 'PayPal could not be reached. Nothing changed.' });
    throw error;
  }
  return said(200, { received: true });
}

/** Routes: the machine interface, the two data answers, the one shell for every bounty address, then the static export. */
// PF38: every answer, the pages included, leaves with the security headers (security-headers.ts).
export async function handle(request: Request, env: Env): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (!anyOrigin(path)) return secured(await route(request, env));
  if (request.method === 'OPTIONS') return secured(preflight(path));
  const answer = await secured(await route(request, env));
  answer.headers.set('access-control-allow-origin', '*');
  answer.headers.set('access-control-expose-headers', 'etag');
  return answer;
}

// The public read-only addresses, which a page on any origin may call. Never with credentials: they read none.
const anyOrigin = (path: string): boolean => ['/bounties.json', '/llms.txt', '/openapi.json', '/mcp'].includes(path) || /^\/bounties\/[^/]+\.json$/.test(path);
const preflight = (path: string): Response => new Response(null, { status: 204, headers: {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': path === '/mcp' ? 'POST, OPTIONS' : 'GET, HEAD, OPTIONS',
  'access-control-allow-headers': 'content-type, if-none-match, mcp-protocol-version, mcp-session-id',
  'access-control-max-age': '86400'
} });

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const now = env.now?.() ?? Date.now();
  if (path === '/mcp') return mcpResponse(request, env, now);
  const methods = methodsOf(path);
  if (methods !== null && !methods.includes(request.method)) return problem('method-not-allowed', `That method is not used at this address. Next: ${methods.join(' or ')}.`, {}, { allow: methods.join(', ') });
  if (methods === null && path.startsWith('/api/')) return problem('not-found', 'No such address. Next: /api/bounties.');
  if (path === '/version.json') {
    if (env.ASSETS === undefined) return problem('not-built', 'The version is not built.');
    const asset = await env.ASSETS.fetch(new Request(url));
    if (!asset.ok) return problem('not-built', 'The version is not built.');
    return new Response(asset.body, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
  }
  const account = await accountResponse(request, env, url, now);
  if (account !== null) return account;
  if (path === '/api/stripe/webhook') return webhook(request, env, now);
  if (path === '/api/paypal/webhook') return paypalWebhook(request, env, now);
  const one = /^\/api\/bounties\/([^/]+)(\/acceptance|\/refresh)?$/.exec(path);
  if (one !== null) {
    const id = decodeURIComponent(one[1]!);
    if (one[2] === '/acceptance') return acceptedCall(request, env, id, now);
    if (one[2] === '/refresh') return changedCall(env, id, now);
    return request.method === 'PUT' ? postedCall(request, env, id, now) : bounty(env, id, now);
  }
  // A known address with its method has its answer above or below; what is left is a page or a file, which is only read.
  if (request.method !== 'GET' && request.method !== 'HEAD') return problem('method-not-allowed', 'Read-only. Next: use GET.', {}, { allow: 'GET, HEAD' });
  if (path === '/api/posting-allowed') return allowedCall(env, url.searchParams);
  if (path === '/api/bounties') return board(env, url, now);
  if (path === '/bounties.json') return feedResponse(request, env, now);
  if (path === '/llms.txt') return llmsResponse(request);
  if (path === '/openapi.json') return openapiResponse(request);
  if (path === '/sitemap.xml') return sitemapResponse();
  const file = /^\/bounties\/([^/]+)\.json$/.exec(path);
  if (file !== null) return detailResponse(request, env, decodeURIComponent(file[1]!), now);
  if (env.ASSETS === undefined) return problem('not-built', 'The pages are not built. Next: node packages/box-platform/local.mjs.');
  // Any /b/<something>/ gets the same shell, so the shell says nothing about whether it exists.
  if (/^\/b\/[^/]+\/?$/.test(path)) return env.ASSETS.fetch(new Request(new URL('/b/', url), request));
  return env.ASSETS.fetch(request);
}
