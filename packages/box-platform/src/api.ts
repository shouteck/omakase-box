// What a browser may have: only facts about bounties on public repositories,
// filtered here on the server. No unfiltered record ever leaves this file.
import { accountResponse } from './account.js';
import { attemptOf } from './attempt.js';
import { applyEvent, payingIds, payOnMergeOf, mergePaymentFact } from './charge.js';
import { owedNow } from './payment-agent.js';
import { paymentSetupFacts } from './payment-setup.js';
import { applyPayPalEvent, authorTakes } from './paypal-pay.js';
import { PayPalUnavailable, webhookHolds } from './paypal.js';
import { waysOfBounty } from './pay-ways.js';
import { signatureHolds } from './stripe.js';
import { feedResponse, detailResponse, schemaResponse, waysOn } from './feed.js';
import type { Env } from './github.js';
import { hintResponse } from './hint.js';
import { llmsResponse } from './llms.js';
import { sitemapResponse } from './sitemap.js';
import { mcpResponse } from './mcp.js';
import { ownerRecords } from './payments.js';
import { secured } from './security-headers.js';
import { addOwnerRecord, chipFactsOf, COMPLETED_AT, COMPLETED_WHERE, DAY, filterOf, freshness, FROM_LISTED, languagesOf, OPEN_COUNT, OPEN_WHERE, paymentsOf, solverOf, summaryOf, UNSETTLED_WHERE, readBounty, stateOf } from './query.js';
import { approvalLine } from './refresh.js';

const PAGE_SIZE = 20;
/** Addresses taken away with the board's statistics and RSS (owner, 24 December 2026): each answers 410 with the feed's address. */
const REMOVED = new Set(['/rss.xml', '/numbers.json', '/numbers.schema.json']);
/** GitHub's own login form: letters and digits, single hyphens inside, at most 39. */
const GITHUB_LOGIN = /^[A-Za-z\d]+(?:-[A-Za-z\d]+)*$/;
/** PF70 (coordinator, 24 December 2026): the track-record pages under /owner/ and /solver/ are withdrawn. A GitHub login goes to its GitHub page; anything else goes to the board. The target host never comes from the address. */
function formerPage(url: URL): Response | null {
  if (!/^\/(owner|solver)(\/|$)/.test(url.pathname)) return null;
  const login = /^\/(?:owner|solver)\/([^/]+)\/?$/.exec(url.pathname)?.[1];
  if (login !== undefined && login.length <= 39 && GITHUB_LOGIN.test(login)) return Response.redirect(`https://github.com/${login}`, 308);
  return Response.redirect(new URL('/board/', url), 308);
}
const SOLUTIONS_MAX = 50;

const NOT_ON_BOARD = 'This bounty is not on Omakase Box. The address may be mistyped, on a private repository (those are never listed), or posted in the last few minutes. Next: search Omakase Box.';

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), {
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
  if (show !== 'open' && show !== 'completed') return json(400, { error: `show: "${show.slice(0, 40)}" is not allowed. Next: open or completed.` });
  if (show === 'completed') return completedBoard(env, url, now);
  // The shared filters come from filterOf, which the feed and the machine interface use too. The board's own (several
  // languages, the task in the search, automatic payment, the fewest sort) are added here, so those answers do not change.
  const shared = new URLSearchParams(q);
  for (const name of ['language', 'query', 'sort', 'automatic']) shared.delete(name);
  const filter = filterOf(shared, now, ['min_reward', 'max_age_days', 'page']);
  if ('error' in filter) return json(400, { error: filter.error });
  const sort = q.get('sort') ?? 'newest';
  if (!BOARD_SORTS.includes(sort)) return json(400, { error: `sort: "${sort.slice(0, 40)}" is not allowed. Next: one of ${BOARD_SORTS.join(', ')}.` });
  const query = q.get('query') ?? '';
  if (query.length > BOARD_QUERY_MAX) return json(400, { error: `query: at most ${BOARD_QUERY_MAX} characters. Next: shorten it.` });
  if (q.get('automatic') !== null && q.get('automatic') !== '1') return json(400, { error: 'automatic: "' + (q.get('automatic') ?? '').slice(0, 40) + '" is not allowed. Next: 1, or leave it out.' });
  await addOwnerRecord(env.DB, q, filter, now);
  const { where, values } = filter;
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
  const records = await ownerRecords(env.DB, rows.results.map(row => row.poster), now);
  const paying = await payingIds(env, rows.results.map(row => row.id));
  const items = [];
  for (const row of rows.results) {
    // Up to three different authors of open solutions, by when they first answered.
    const solvers = await env.DB.prepare(`SELECT p.author AS login FROM pull_requests p WHERE p.bounty_id = ? AND p.state = 'open' GROUP BY p.author ORDER BY MIN(p.opened_at), p.author LIMIT 3`)
      .bind(row.id).all<{ login: string }>();
    items.push({
      id: row.id, title: row.title, amount: row.amount, repository: row.repository, language: row.language,
      languages: languagesOf(row.language, row.languages), summary: summaryOf(row.task, row.title),
      poster: row.poster, record: records.get(row.poster.toLowerCase()), solutions_open: row.solutions_open,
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
    if (!COMPLETED_KEYS.has(name)) return json(400, { error: `${name.slice(0, 40)}: not on the completed list. Next: remove it. This list takes only query and sort.` });
  }
  const sort = q.get('sort') ?? 'newest';
  if (!COMPLETED_SORTS.includes(sort)) return json(400, { error: `sort: "${sort.slice(0, 40)}" is not allowed on the completed list. Next: one of ${COMPLETED_SORTS.join(', ')}.` });
  const query = q.get('query') ?? '';
  if (query.length > BOARD_QUERY_MAX) return json(400, { error: `query: at most ${BOARD_QUERY_MAX} characters. Next: shorten it.` });
  if (q.get('page') && !/^\d{1,9}$/.test(q.get('page')!)) return json(400, { error: 'page: must be a whole number. Next: remove it or give a number.' });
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
  const rows = await env.DB.prepare(`SELECT b.id, b.title, b.amount, b.repository, b.poster, b.poster_id, b.source, r.language, r.languages, ${COMPLETED_AT} AS completed_at ${from} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .bind(...values, PAGE_SIZE, (page - 1) * PAGE_SIZE).all<CardRow & { poster_id: number | null; source: string; completed_at: string }>();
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

async function bounty(env: Env, id: string, now: number, origin: string): Promise<Response> {
  const facts = await readBounty(env, id, now);
  if (facts === null) return json(404, { error: NOT_ON_BOARD });
  const { row, pulls, history, accepted } = facts;
  const base = `https://github.com/${row.repository}`;
  const listed = row.source === 'listed';
  const paying = (await payingIds(env, [row.id])).has(row.id);
  const settled = (await env.DB.prepare(`SELECT NOT (${UNSETTLED_WHERE.join(' AND ')}) AS settled FROM bounties b WHERE b.id = ?`).bind(row.id).first<{ settled: number }>())?.settled === 1;
  const state = stateOf(row.issue_state, pulls, accepted);
  const pending = row.approval === 'pending';
  return json(200, {
    ...await freshness(env),
    bounty: {
      id: row.id,
      title: row.title,
      task: row.task,
      poster: row.poster,
      amount: row.amount,
      reward_changed: row.changed == null ? null : { promised: row.amount, issue: row.changed },
      state,
      source: listed ? 'listed' : 'posted',
      issue_number: row.issue_number,
      issue_author: listed ? row.issue_author ?? null : row.poster,
      listed_by: listed ? row.listed_by ?? null : null,
      open_to_answers: !pending && !settled && accepted === null && (listed ? row.issue_state === 'open' : state === 'open' || state === 'solutions-waiting'),
      closed_at: row.closed_at,
      repository: row.repository,
      language: row.language,
      languages: languagesOf(row.language, row.languages),
      automatic_with: paying ? ['stripe'] : [],
      default_branch: row.default_branch,
      posted_at: row.created_at,
      approved_by: row.approved_by,
      work_commit: row.work_commit,
      branch: listed ? null : `box-bounty/${row.id}`,
      links: { issue: `${base}/issues/${row.issue_number}`, branch: listed ? null : `${base}/tree/box-bounty/${row.id}` },
      solutions: pulls.slice(0, SOLUTIONS_MAX).map(pull => ({ number: pull.number, author: pull.author, state: pull.state, opened_at: pull.opened_at, merged_at: pull.merged_at, url: `${base}/pull/${pull.number}` })),
      history,
      // PF73: the solution the owner accepted, or null. Accepting is not merging; its author is owed the full reward.
      accepted: accepted === null ? null : { pull_request: accepted.pull_number, commit: accepted.commit_sha, author: accepted.author, at: accepted.accepted_at },
      pays_on_merge: paying,
      pay_on_merge: await mergePaymentFact(env, row.id, origin),
      owed_now: pending ? null : await owedNow(env, row.id, origin),
      how_it_pays: { ways: pending ? [] : waysOfBounty(row.amount, waysOn(env), paying) },
      // PF44: whether the issue's owner approved this listing, and how. Pending: nothing is promised and nothing can be paid.
      ...(listed || row.approval != null ? { approval: pending
        ? { state: 'pending' as const, approve_with: approvalLine(row.id, row.amount), proof: null }
        : { state: 'approved' as const, approve_with: null, proof: row.approval === 'comment' ? row.approval_proof ?? null : null } } : {}),
      ...await authorTakes(env, row.id),
      agents_welcome: true,
      attempt: attemptOf(row)
    }
  });
}

/** Stripe telling the board what happened. Nothing is believed unless Stripe's signature holds. */
async function webhook(request: Request, env: Env, now: number): Promise<Response> {
  const body = await request.text();
  if (env.STRIPE_WEBHOOK_SECRET === undefined || !await signatureHolds(env.STRIPE_WEBHOOK_SECRET, request.headers.get('stripe-signature'), body, now)) return json(400, { error: 'The signature does not hold. Nothing changed.' });
  try { await applyEvent(env, JSON.parse(body) as Parameters<typeof applyEvent>[1], now); } catch (error) {
    if (error instanceof SyntaxError) return json(400, { error: 'That is not JSON. Nothing changed.' });
    throw error;
  }
  return json(200, { received: true });
}

/** PayPal telling the board what happened. Nothing is believed unless PayPal itself says its signature holds. Unavailable: PayPal sends it again. */
async function paypalWebhook(request: Request, env: Env, now: number): Promise<Response> {
  const body = await request.text();
  try {
    const event: unknown = JSON.parse(body);
    if (!await webhookHolds(env, request.headers, body, now)) return json(400, { error: 'The signature does not hold. Nothing changed.' });
    await applyPayPalEvent(env, event as Parameters<typeof applyPayPalEvent>[1], now);
  } catch (error) {
    if (error instanceof SyntaxError) return json(400, { error: 'That is not JSON. Nothing changed.' });
    if (error instanceof PayPalUnavailable) return json(503, { error: 'PayPal could not be reached. Nothing changed.' });
    throw error;
  }
  return json(200, { received: true });
}

/** Routes: the machine interface, the two data answers, the one shell for every bounty address, then the static export. */
// PF38: every answer, the pages included, leaves with the security headers (security-headers.ts).
export async function handle(request: Request, env: Env): Promise<Response> {
  return secured(await route(request, env));
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === '/version.json') {
    if (request.method !== 'GET') return new Response(null, { status: 405, headers: { allow: 'GET', 'cache-control': 'no-store' } });
    if (env.ASSETS === undefined) return json(503, { error: 'The version is not built.' });
    const asset = await env.ASSETS.fetch(new Request(url));
    if (!asset.ok) return json(503, { error: 'The version is not built.' });
    return new Response(asset.body, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
  }
  const now = env.now?.() ?? Date.now();
  if (url.pathname === '/mcp') return mcpResponse(request, env, now);
  const account = await accountResponse(request, env, url, now);
  if (account !== null) return account;
  if (url.pathname === '/api/hint' && request.method === 'POST') return hintResponse(request, env, now);
  if (url.pathname === '/api/stripe/webhook' && request.method === 'POST') return webhook(request, env, now);
  if (url.pathname === '/api/paypal/webhook' && request.method === 'POST') return paypalWebhook(request, env, now);
  if (request.method !== 'GET' && request.method !== 'HEAD') return json(405, { error: 'Read-only. Next: use GET.' });
  if (url.pathname === '/bounties.json') return feedResponse(request, env, now);
  if (url.pathname === '/bounties.schema.json') return schemaResponse(request);
  if (url.pathname === '/llms.txt') return llmsResponse(request);
  if (url.pathname === '/sitemap.xml') return sitemapResponse();
  // The pages that were here are Get started now (the redirects are permanent; a fragment on the old address is kept by the browser).
  if (['/post', '/post/', '/docs', '/docs/', '/how', '/how/', '/agents', '/agents/', '/delegate', '/delegate/'].includes(url.pathname)) return Response.redirect(new URL('/start/', url), 308);
  if (url.pathname === '/earn' || url.pathname === '/earn/') return Response.redirect(new URL('/start/#solve', url), 308);
  if (url.pathname === '/numbers' || url.pathname === '/numbers/') return Response.redirect(new URL('/board/', url), 308);
  const former = formerPage(url);
  if (former !== null) return former;
  if (REMOVED.has(url.pathname) || /^\/api\/(solver|owner)\/[^/]+$/.test(url.pathname)) return json(410, { error: 'Removed. Next: /bounties.json.' });
  const file = /^\/bounties\/([^/]+)\.json$/.exec(url.pathname);
  if (file !== null) return detailResponse(request, env, decodeURIComponent(file[1]!), now);
  if (url.pathname === '/api/board') return board(env, url, now);
  if (url.pathname === '/api/ways') return json(200, waysOn(env));
  if (url.pathname === '/api/payment-setup/poster' || url.pathname === '/api/payment-setup/solver') {
    const id = url.searchParams.get('bounty') ?? undefined;
    if (id !== undefined && !/^bt-[a-f\d]{12}$/.test(id)) return json(400, { error: 'Use a bounty id: bt- followed by twelve hex digits.' });
    return json(200, await paymentSetupFacts(env, url.origin, url.pathname.endsWith('/poster') ? 'poster' : 'solver', id));
  }
  if (url.pathname === '/api/pay-on-merge') {
    const repository = url.searchParams.get('repository') ?? '';
    if (!/^[A-Za-z\d-]{1,39}\/[A-Za-z\d._-]{1,100}$/.test(repository)) return json(400, { error: 'Name one repository as owner/name. Next: /api/pay-on-merge?repository=owner/name.' });
    return json(200, await payOnMergeOf(env, repository));
  }
  const detail = /^\/api\/b\/([^/]+)$/.exec(url.pathname);
  if (detail !== null) return bounty(env, decodeURIComponent(detail[1]!), now, url.origin);
  if (url.pathname.startsWith('/api/')) return json(404, { error: 'No such address. Next: /api/board.' });
  if (env.ASSETS === undefined) return json(503, { error: 'The pages are not built. Next: node packages/box-platform/local.mjs.' });
  // Any /b/<something>/ gets the same shell, so the shell says nothing about whether it exists.
  if (/^\/b\/[^/]+\/?$/.test(url.pathname)) return env.ASSETS.fetch(new Request(new URL('/b/', url), request));
  return env.ASSETS.fetch(request);
}
