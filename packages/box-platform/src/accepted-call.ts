// POST /api/bounties/<id>/accepted, body {"comment": <comment id>}: the tool saying a poster has just accepted. There is
// no sign-in and nothing in the call is believed: it only makes the website read GitHub for this bounty now. What it
// records, it records through the code the minute run uses (accept.ts, payment-comment.ts, refresh.ts). When that is an
// acceptance, the payment due on it starts after the answer, by the run's own code (charge.ts).
import { decisionOf } from '../../box-bounty/decisions.js';
import { acceptedOf, commentsDecide } from './accept.js';
import { startPayment } from './charge.js';
import { bountyDetail, notOnBoard } from './feed.js';
import { BudgetSpent, type Env, GitHub, GitHubUnavailable } from './github.js';
import { commentOf, readPaymentComments } from './payment-comment.js';
import { readPullRequests } from './refresh.js';
import { type Db, getMeta, log } from './store.js';
import { readLine } from './to-do.js';

/** The comment, one page of pull requests, one page of comments. A longer list is the minute run's. */
const READS = 3;
/** One reading of a bounty in this long, and this many readings in a minute for the whole site. */
const PER_BOUNTY_MS = 5000;
const PER_MINUTE = 20;
/** One row: the readings of the last minute, as [bounty id, time]; never more than PER_MINUTE of them. */
export const CALLS_KEY = 'accept_calls';

export const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
});

/** Counts this reading if both limits allow it: one in PER_BOUNTY_MS for `id`, `perMinute` in a minute under `key`. The write
    holds only while the row is as it was read. */
export async function mayRead(db: Db, key: string, perMinute: number, id: string, now: number): Promise<boolean> {
  const held = await getMeta(db, key);
  const recent = (held === null ? [] : JSON.parse(held) as [string, number][]).filter(([, at]) => now - at < 60000);
  if (recent.length >= perMinute || recent.some(([bounty, at]) => bounty === id && now - at < PER_BOUNTY_MS)) return false;
  return await db.prepare('INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?2 WHERE value IS ?3 RETURNING 1 AS taken')
    .bind(key, JSON.stringify([...recent, [id, now]]), held).first() !== null;
}

interface Listed { readonly poster: string; readonly poster_id: number | null; readonly created_at: string; readonly repository: string; readonly issue_number: number }

/** `finished`: GitHub was read as far as this call needs. 'not-an-accept': the comment named is none. */
async function read(env: Env, github: GitHub, id: string, row: Listed, comment: number): Promise<'finished' | 'unfinished' | 'not-an-accept'> {
  const answer = await github.get(`/repos/${row.repository}/issues/comments/${comment}`);
  if (answer.status !== 200 && answer.status !== 404) return 'unfinished';
  const facts = answer.status === 200 ? commentOf(answer.json) : null;
  const issue = (answer.json as { issue_url?: unknown } | null)?.issue_url;
  if (facts === null || facts.id !== comment || typeof issue !== 'string' || !issue.toLowerCase().endsWith(`/repos/${row.repository}/issues/${row.issue_number}`.toLowerCase())
    || decisionOf(facts, { id, poster: { login: row.poster, id: row.poster_id }, openedAt: row.created_at }) === null) return 'not-an-accept';
  if (!await readPullRequests(env, github, id, row.repository)) return 'unfinished';
  // The comment just read is handed over: the list may not show a new comment yet.
  return await readPaymentComments(env, github, id, row.repository, row.issue_number, facts) ? 'finished' : 'unfinished';
}

export async function acceptedCall(request: Request, env: Env, id: string, now: number): Promise<Response> {
  const origin = new URL(request.url).origin;
  const document = async (status: number): Promise<Response> => {
    const detail = await bountyDetail(env, id, now, origin);
    return detail === null ? notOnBoard(env, id) : json(status, detail);
  };
  if (await bountyDetail(env, id, now, origin) === null) return notOnBoard(env, id);
  if (await commentsDecide(env.DB, id) === null) return document(200);
  let comment: unknown;
  try { comment = (JSON.parse(await request.text()) as { comment?: unknown } | null)?.comment; } catch { comment = undefined; }
  if (!Number.isSafeInteger(comment) || (comment as number) < 1) return json(400, { error: 'Send {"comment": <the id of the accept comment>}. Nothing changed.' });
  if (!await mayRead(env.DB, CALLS_KEY, PER_MINUTE, id, now)) return document(202);
  const row = (await env.DB.prepare('SELECT poster, poster_id, created_at, repository, issue_number FROM bounties WHERE id = ?').bind(id).first<Listed>())!;
  const github = new GitHub({ ...env, tickReads: READS }, true);
  const before = await acceptedOf(env, id);
  let outcome: Awaited<ReturnType<typeof read>> = 'unfinished';
  try {
    outcome = await read(env, github, id, row, comment as number);
  } catch (error) {
    if (!(error instanceof BudgetSpent) && !(error instanceof GitHubUnavailable)) throw error;
  } finally {
    await github.settle();
  }
  if (outcome === 'not-an-accept') return json(409, { error: 'That comment is not an accept of this bounty by its poster. Nothing changed.' });
  const after = await acceptedOf(env, id);
  // What this call recorded is paid for now, after the answer: the answer never waits for a provider.
  const pay = async (status: number): Promise<Response> => {
    const answer = await document(status);
    if (after === null || JSON.stringify(after) === JSON.stringify(before)) return answer;
    const work = startPayment(env, id).catch(() => log(env.DB, now, 'payment-start-failed', null));
    if (env.defer === undefined) await work; else env.defer(work);
    return answer;
  };
  if (outcome === 'finished') return pay(200);
  // The minute run finishes it, and takes this bounty first.
  await env.DB.batch([env.DB.prepare('UPDATE bounties SET details_read_at = 0 WHERE id = ?').bind(id), readLine(env.DB, id, 0)]);
  return pay(202);
}
