// The machine interface's facts: one entry and one detail,
// built here and only here, for the feed, the detail file and MCP. A stranger's
// text is only ever under poster_says.
import { automaticTo, payingIds } from './charge.js';
import { FIND_BOUNTIES, LIMIT_DEFAULT, LIMIT_MAX } from './calls.js';
import type { Env } from './github.js';
import { emptyPayment, loadPayments, paymentOf } from './payments.js';
import { type BountyRow, DAY, filterOf, freshness, FROM_LISTED, OPEN_COUNT, readBounty, stateOf } from './query.js';
import { notListedIssues, REWARD_CHANGED, SOLUTION } from './store.js';

/** Stated bounds, tested on maximum-size bounties. MCP carries the same JSON twice, as the specification recommends. */
export const PAGE_BYTES_MAX = 100_000;
export const DETAIL_BYTES_MAX = 40_000;
const TASK_CHARS_MAX = 4000;
const TASK_JSON_BYTES_MAX = 12_000;
const SOLUTIONS_MAX = 50;
const FEED_INPUTS = Object.keys(FIND_BOUNTIES.inputs);

export const NOT_ON_BOARD = 'This bounty is not on Omakase Box. It may be mistyped, on a private repository (never listed), or not yet read from GitHub. Next: search the list (find_bounties, or /bounties.json).';

type EntryRow = Pick<BountyRow, 'id' | 'title' | 'amount' | 'poster' | 'repository' | 'language' | 'created_at' | 'work_commit' | 'issue_number' | 'changed'>;

type Solutions = { open: number; total: number };

function entryOf(row: EntryRow, state: string, solutions: Solutions, origin: string, now: number, paying: boolean) {
  const base = `https://github.com/${row.repository}`;
  return {
    id: row.id,
    poster_says: { title: row.title },
    reward: { amount: row.amount, currency: 'USD', ...(row.changed == null ? {} : { issue_amount: row.changed }) },
    automatic_payment: paying,
    poster: row.poster,
    repository: { name: row.repository, language: row.language, url: base },
    state,
    solutions,
    posted_at: row.created_at,
    age_days: Math.max(0, Math.floor((now - Date.parse(row.created_at)) / DAY)),
    answer: { branch: `box-bounty/${row.id}`, base_commit: row.work_commit },
    links: { page: `${origin}/b/${row.id}/`, issue: `${base}/issues/${row.issue_number}`, detail: `${origin}/bounties/${row.id}.json` }
  };
}
export type Entry = ReturnType<typeof entryOf>;

const facts = async (env: Env) => {
  const { sample, ...rest } = await freshness(env);
  return { ...rest, ...(sample ? { sample_data: true as const } : {}) };
};

const toCursor = (sort: string, row: { amount: number; created_at: string; id: string }): string =>
  btoa(JSON.stringify([sort, row.amount, row.created_at, row.id])).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function fromCursor(cursor: string, sort: string): { amount: number; created_at: string; id: string } | null {
  try {
    const value: unknown = JSON.parse(atob(cursor.replace(/-/g, '+').replace(/_/g, '/')));
    if (!Array.isArray(value) || value.length !== 4) return null;
    const [from, amount, created_at, id] = value as unknown[];
    if (from !== sort || typeof amount !== 'number' || typeof created_at !== 'string' || typeof id !== 'string') return null;
    return { amount, created_at, id };
  } catch { return null; }
}

/** One page of the list, or the words of what is wrong with the request. */
export async function findBounties(env: Env, q: URLSearchParams, now: number, origin: string) {
  for (const name of q.keys()) {
    if (!FEED_INPUTS.includes(name)) return { error: `${name.slice(0, 40)}: not a filter. Next: one of ${FEED_INPUTS.join(', ')}.` };
  }
  const filter = filterOf(q, ['min_reward', 'limit']);
  if ('error' in filter) return filter;
  const limit = q.get('limit') ? Number(q.get('limit')) : LIMIT_DEFAULT;
  if (limit < 1 || limit > LIMIT_MAX) return { error: `limit: at most ${LIMIT_MAX}, at least 1. Next: give a number in that range.` };
  const sort = q.get('sort') ?? 'newest';
  const { where, values } = filter;
  const total = (await env.DB.prepare(`SELECT COUNT(*) AS n ${FROM_LISTED} WHERE ${where.join(' AND ')}`).bind(...values).first<{ n: number }>())?.n ?? 0;
  const after: (string | number)[] = [];
  if (q.get('cursor')) {
    const at = fromCursor(q.get('cursor')!, sort);
    if (at === null) return { error: 'cursor: not one this list gave for this sort. Next: start again without it.' };
    const newer = '(b.created_at < ? OR (b.created_at = ? AND b.id > ?))';
    if (sort === 'reward') { where.push(`(b.amount < ? OR (b.amount = ? AND ${newer}))`); after.push(at.amount, at.amount, at.created_at, at.created_at, at.id); }
    else { where.push(newer); after.push(at.created_at, at.created_at, at.id); }
  }
  const order = sort === 'reward' ? 'b.amount DESC, b.created_at DESC, b.id' : 'b.created_at DESC, b.id';
  const rows = (await env.DB.prepare(`SELECT b.id, b.title, b.amount, b.poster, b.repository, r.language, b.created_at, b.work_commit, b.issue_number, ${REWARD_CHANGED} AS changed, ${OPEN_COUNT} AS open_pulls, (SELECT COUNT(*) FROM pull_requests p WHERE p.bounty_id = b.id AND ${SOLUTION}) AS all_pulls ${FROM_LISTED} WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ?`)
    .bind(...values, ...after, limit + 1).all<EntryRow & { open_pulls: number; all_pulls: number }>()).results;
  const shown = rows.slice(0, limit);
  const last = shown[shown.length - 1];
  const paying = await payingIds(env, shown.map(row => row.id));
  return {
    ...await facts(env), count: total,
    next_cursor: rows.length > limit && last !== undefined ? toCursor(sort, last) : null,
    bounties: shown.map(row => entryOf(row, row.open_pulls > 0 ? 'solutions-waiting' : 'open', { open: row.open_pulls, total: row.all_pulls }, origin, now, paying.has(row.id)))
  };
}

/** The first characters of the task, bounded in what they cost once encoded: a hostile task is mostly escapes. */
function capTask(task: string, bytes = TASK_JSON_BYTES_MAX): string {
  let cut = task.slice(0, TASK_CHARS_MAX);
  const encoder = new TextEncoder();
  while (encoder.encode(JSON.stringify(cut)).length > bytes) cut = cut.slice(0, Math.floor(cut.length * 0.8));
  return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/** One bounty in full, or null. The private rule at render is readBounty's. */
export async function bountyDetail(env: Env, id: string, now: number, origin: string) {
  const read = await readBounty(env, id, now);
  if (read === null) return null;
  const { row, pulls, accepted } = read;
  const task = capTask(row.task);
  const payment = paymentOf((await loadPayments(env.DB, 'b.id = ?', id))[0] ?? emptyPayment(row));
  const paying = (await payingIds(env, [id])).has(id);
  const open = pulls.filter(pull => pull.state === 'open');
  const entry = entryOf(row, stateOf(row.issue_state, pulls, accepted), { open: open.length, total: pulls.length }, origin, now, paying);
  const detail = {
    ...await facts(env),
    bounty: {
      ...entry,
      poster_says: { title: row.title, task, task_truncated: task.length < row.task.length },
      closed_at: row.closed_at,
      payment,
      automatic_payment_to: await automaticTo(env, id, now),
      solution_list: pulls.slice(0, SOLUTIONS_MAX).map(pull => ({ number: pull.number, author: pull.author, state: pull.state, opened_at: pull.opened_at, merged_at: pull.merged_at, url: `${entry.repository.url}/pull/${pull.number}` })),
      accepted: accepted === null ? null : { pull_request: accepted.pull_number, commit: accepted.commit_sha, author: accepted.author, at: accepted.accepted_at }
    }
  };
  const encoder = new TextEncoder();
  const remaining = DETAIL_BYTES_MAX - encoder.encode(JSON.stringify(detail)).length + encoder.encode(JSON.stringify(task)).length;
  if (remaining < TASK_JSON_BYTES_MAX) {
    detail.bounty.poster_says.task = capTask(row.task, Math.max(2, remaining));
    detail.bounty.poster_says.task_truncated = detail.bounty.poster_says.task.length < row.task.length;
  }
  return detail;
}

const JSON_TYPE = 'application/json; charset=utf-8';

/** A body with its tag; a repeat request with the tag costs a 304. Anyone may keep it for a minute: an answer may be up to a minute old. */
async function tagged(request: Request, body: string, type: string): Promise<Response> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)));
  const etag = `"${[...digest.slice(0, 16)].map(byte => byte.toString(16).padStart(2, '0')).join('')}"`;
  const headers = { etag, 'cache-control': 'public, max-age=60', 'x-content-type-options': 'nosniff' };
  const asked = request.headers.get('if-none-match');
  if (asked !== null && asked.split(',').some(tag => tag.trim().replace(/^W\//, '') === etag)) return new Response(null, { status: 304, headers });
  return new Response(body, { status: 200, headers: { ...headers, 'content-type': type } });
}
const refused = (status: number, error: string, extra: Record<string, unknown> = {}): Response => new Response(JSON.stringify({ error, ...extra }), { status, headers: { 'content-type': JSON_TYPE, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });

export async function feedResponse(request: Request, env: Env, now: number): Promise<Response> {
  const url = new URL(request.url);
  const page = await findBounties(env, url.searchParams, now, url.origin);
  return 'error' in page ? refused(400, page.error) : tagged(request, JSON.stringify(page), JSON_TYPE);
}

export async function detailResponse(request: Request, env: Env, id: string, now: number): Promise<Response> {
  const detail = await bountyDetail(env, id, now, new URL(request.url).origin);
  return detail !== null ? tagged(request, JSON.stringify(detail), JSON_TYPE) : notOnBoard(env, id);
}

export async function notOnBoard(env: Env, id: string): Promise<Response> {
  // PF68: an issue above its owner's maximum is not listed. Its address names the issue only, never the maximum or the reward.
  const issues = await notListedIssues(env.DB, id);
  return refused(404, NOT_ON_BOARD, issues.length === 0 ? {} : { not_listed: { reason: 'above-maximum', issues } });
}
