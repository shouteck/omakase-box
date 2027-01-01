// POST /api/bounties/<id>/posted, body {"repository": "owner/name", "issue": <number>}: the tool saying a bounty has just
// been posted. There is no sign-in and nothing in the call is believed: the website reads that issue from GitHub now and
// lists it (refresh.ts). The amount is the one of this first reading; a bounty already listed is answered without a read.
// Nothing else lists a bounty: what this call cannot finish, the tool's next `post` of the task asks again.
import { json, mayRead } from './accepted-call.js';
import { bountyDetail, notOnBoard } from './feed.js';
import { defaultMaximum } from './automatic.js';
import { BudgetSpent, type Env, GitHub, GitHubUnavailable } from './github.js';
import { makePictures } from './picture.js';
import { listNamedIssue, mayPost } from './refresh.js';
import { type Db, IS_OPEN, log, SOLUTION } from './store.js';

/** The issue, the repository when it is not held, and a member's branch. */
const READS = 3;
/** Readings in a minute for the whole site, counted apart from the accept call's. */
const PER_MINUTE = 5;
/** One row: the readings of the last minute, as ["<id> <repository>#<issue>", time]; never more than PER_MINUTE of them. */
export const POSTS_KEY = 'post_calls';

const ID = /^bt-[a-f\d]{12}$/;
const REPOSITORY = /^[A-Za-z\d][A-Za-z\d-]{0,38}\/(?!\.{1,2}$)[A-Za-z\d._-]{1,100}$/;
const ISSUE_MAX = 999_999_999;

const malformed = (): Response => json(400, { error: 'Send {"repository":"owner/name","issue":<number>}. Nothing changed.' });
const later = (): Response => json(202, { error: 'Not listed yet. Run post again.' });

export async function postedCall(request: Request, env: Env, id: string, now: number): Promise<Response> {
  let body: { repository?: unknown; issue?: unknown } | null;
  try { body = JSON.parse(await request.text()) as typeof body; } catch { return malformed(); }
  const repository = body?.repository;
  const issue = body?.issue;
  if (!ID.test(id) || typeof repository !== 'string' || !REPOSITORY.test(repository)
    || !Number.isSafeInteger(issue) || (issue as number) < 1 || (issue as number) > ISSUE_MAX) return malformed();
  const origin = new URL(request.url).origin;
  // A listed bounty's picture is made before the answer, so it is there when the issue is first opened. The answer is
  // the same when that fails: the line stays for the minute run.
  const found = async (detail: unknown): Promise<Response> => {
    await makePictures(env, id).catch(() => log(env.DB, now, 'picture-not-saved', null));
    return json(200, detail);
  };
  const listed = await bountyDetail(env, id, now, origin);
  if (listed !== null) return found(listed);
  if (!await mayRead(env.DB, POSTS_KEY, PER_MINUTE, `${id} ${repository.toLowerCase()}#${issue as number}`, now)) return later();
  const github = new GitHub({ ...env, tickReads: READS }, true);
  try {
    await listNamedIssue(env, github, id, repository, issue as number, now);
  } catch (error) {
    if (error instanceof BudgetSpent || error instanceof GitHubUnavailable) return later();
    throw error;
  } finally {
    await github.settle();
  }
  const detail = await bountyDetail(env, id, now, origin);
  return detail === null ? notOnBoard(env, id) : found(detail);
}

const HASH = /^[a-f\d]{64}$/;
const ASK_KEYS = 'poster,repository,reward,run,task';
/** How long the run that holds a post may work on it. The row outlives it: that is how a stopped post goes on. */
const LEASE_MS = 120_000;
const KEEP_MS = 7 * 24 * 3600_000;
const ROWS_MAX = 1000;
/** Reservations written in a minute for the whole site. At the limit nothing is written, not even their count. */
const WRITES_PER_MINUTE = 20;
/** One row of meta: when the reservations of the last minute were written. */
export const POSTING_KEY = 'posting_writes';

const whole = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) < 1e15;

/** Whether the minute has room for one more write, in SQL. Its one value is the start of the minute. */
const HELD = `COALESCE((SELECT value FROM meta WHERE key = '${POSTING_KEY}'), '[]')`;
const ROOM = `(SELECT COUNT(*) FROM json_each(${HELD}) WHERE value > ?) < ${WRITES_PER_MINUTE}`;

interface Open { id: string; issue: number; reward: number; commit: string; accepted: number; solutions: number }

/** The open bounty of this repository, poster and task, the newest issue when there are several, with its solutions: not the
    poster's own. */
const OPEN_SAME = `b.repository = ? AND b.poster_id = ? AND b.task_key = ? AND b.issue_state = 'open' AND b.gone_at IS NULL`;
async function openBounty(db: Db, same: readonly (string | number)[]): Promise<Response | null> {
  const found = await db.prepare(`SELECT b.id AS id, b.issue_number AS issue, b.amount AS reward, b.work_commit AS "commit",
      EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = b.id) AS accepted,
      (SELECT COUNT(*) FROM pull_requests p WHERE p.bounty_id = b.id AND ${SOLUTION} AND ${IS_OPEN}
        AND CASE WHEN p.author_id IS NOT NULL AND b.poster_id IS NOT NULL THEN p.author_id != b.poster_id ELSE p.author != b.poster COLLATE NOCASE END) AS solutions
    FROM bounties b WHERE ${OPEN_SAME} ORDER BY b.issue_number DESC, b.id LIMIT 1`).bind(...same).first<Open>();
  return found === null ? null : json(200, { allowed: false, reason: 'already-open', bounty: { ...found, accepted: found.accepted === 1 } });
}

const newBountyId = (): string => `bt-${[...crypto.getRandomValues(new Uint8Array(6))].map(byte => byte.toString(16).padStart(2, '0')).join('')}`;

interface Row { bounty_id: string; run: string; until: number; started_at: number }

/**
 * POST /api/posting-allowed, asked by `post` before it creates anything, with exactly {"poster": <GitHub id>,
 * "reward": <dollars>, "repository": "owner/name", "task": <fingerprint>, "run": <64 hex, one per command>}, and
 * "stopped": true when that run gives up. The same task already open is answered with that bounty; a reward above the
 * poster's maximum is refused, never saying the maximum; else the post is reserved for this run, under a bounty id made
 * here that stays the task's until the bounty is saved. Nothing is read from GitHub.
 */
export async function allowedCall(request: Request, env: Env, now: number): Promise<Response> {
  const malformedAsk = (): Response => json(400, { error: 'Send {"poster":<GitHub account id>,"reward":<whole dollars>,"repository":"owner/name","task":"<64 hex>","run":"<64 hex>"}, and "stopped":true to give a post up. Nothing changed.' });
  let body: Record<string, unknown> | null;
  try { body = JSON.parse(await request.text()) as typeof body; } catch { return malformedAsk(); }
  if (body === null || typeof body !== 'object') return malformedAsk();
  const { stopped, ...rest } = body;
  if (Object.keys(rest).sort().join() !== ASK_KEYS || 'stopped' in body && stopped !== true) return malformedAsk();
  const { poster, reward, repository, task, run } = rest;
  if (!whole(poster) || !whole(reward) || typeof repository !== 'string' || !REPOSITORY.test(repository)
    || typeof task !== 'string' || !HASH.test(task) || typeof run !== 'string' || !HASH.test(run)) return malformedAsk();

  const db = env.DB;
  const same = [repository, poster, task] as const;
  if (stopped === true) {
    // Only a live row of this run is written, so each reservation allows one.
    await db.prepare('UPDATE posting SET until = ? WHERE repository = ? AND poster_id = ? AND task_key = ? AND run = ? AND until > ?').bind(now, ...same, run, now).run();
    return json(200, { allowed: false, reason: 'stopped' });
  }
  const open = await openBounty(db, same);
  if (open !== null) return open;
  if (!await mayPost(db, poster, reward, defaultMaximum(env))) return json(200, { allowed: false, reason: 'above-maximum' });

  const minute = now - 60_000;
  const proposed = newBountyId();
  const until = now + LEASE_MS;
  const notThis = 'NOT (repository = ? AND poster_id = ? AND task_key = ?)';
  const [, , reserved] = await db.batch([
    db.prepare(`DELETE FROM posting WHERE started_at < ? AND ${notThis} AND ${ROOM}`).bind(now - KEEP_MS, ...same, minute),
    db.prepare(`DELETE FROM posting WHERE (repository, poster_id, task_key) IN (SELECT repository, poster_id, task_key FROM posting
        WHERE until <= ? AND ${notThis} ORDER BY started_at LIMIT MAX(0, (SELECT COUNT(*) FROM posting) - ${ROWS_MAX})) AND ${ROOM}`).bind(now, ...same, minute),
    // One statement decides: no open bounty of the task, and no other run's live row. The id of a row never changes.
    db.prepare(`INSERT INTO posting (repository, poster_id, task_key, bounty_id, run, until, started_at)
      SELECT ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM bounties b WHERE ${OPEN_SAME}) AND ${ROOM}
      ON CONFLICT (repository, poster_id, task_key) DO UPDATE SET run = excluded.run, until = excluded.until
        WHERE posting.until <= ? OR posting.run = excluded.run
      RETURNING bounty_id, started_at`).bind(...same, proposed, run, until, now, ...same, minute, now),
    // Counted only when the row above was written.
    db.prepare(`INSERT INTO meta (key, value)
      SELECT '${POSTING_KEY}', (SELECT json_group_array(at) FROM (SELECT value AS at FROM json_each(${HELD}) WHERE value > ? UNION ALL SELECT ?))
      WHERE EXISTS (SELECT 1 FROM posting WHERE repository = ? AND poster_id = ? AND task_key = ? AND run = ? AND until = ?)
      ON CONFLICT (key) DO UPDATE SET value = excluded.value`).bind(minute, now, ...same, run, until)
  ]) as readonly { readonly results: readonly Row[] }[];

  const yes = (id: string, startedAt: number, left: number): Response =>
    json(200, { allowed: true, id, resumed: id !== proposed, started: new Date(startedAt).toISOString(), seconds: Math.floor(left / 1000) });
  const taken = reserved!.results[0];
  if (taken !== undefined) return yes(taken.bounty_id, taken.started_at, LEASE_MS);
  const listed = await openBounty(db, same);
  if (listed !== null) return listed;
  const row = await db.prepare('SELECT bounty_id, run, until, started_at FROM posting WHERE repository = ? AND poster_id = ? AND task_key = ?').bind(...same).first<Row>();
  if (row !== null && row.run !== run && row.until > now) return json(200, { allowed: false, reason: 'being-posted', seconds: Math.ceil((row.until - now) / 1000) });
  // The minute's writes are used up: the post is allowed and nothing is written. A run never gets more time than its row holds.
  if (row === null) return yes(proposed, now, LEASE_MS);
  return yes(row.bounty_id, row.started_at, row.run === run && row.until > now ? row.until - now : LEASE_MS);
}
