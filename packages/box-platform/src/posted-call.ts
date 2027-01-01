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
import { IS_OPEN, log, SOLUTION } from './store.js';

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

const WHOLE = /^[1-9]\d{0,14}$/;

/**
 * GET /api/posting-allowed?poster=<GitHub id>&reward=<dollars>, asked by `post` before it creates anything: exactly
 * {"allowed": true} or {"allowed": false}. It never says the maximum or whether the poster has an account.
 */
export async function allowedCall(env: Env, query: URLSearchParams): Promise<Response> {
  const poster = query.get('poster');
  const reward = query.get('reward');
  if (poster === null || reward === null || !WHOLE.test(poster) || !WHOLE.test(reward)) return json(400, { error: 'Send ?poster=<GitHub account id>&reward=<whole dollars>.' });
  return json(200, { allowed: await mayPost(env.DB, Number(poster), Number(reward), defaultMaximum(env)) });
}

const HASH = /^[a-f\d]{64}$/;
const ASK_KEYS = 'poster,repository,reward,task';

const whole = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) < 1e15;

interface Open { id: string; issue: number; reward: number; commit: string; accepted: number; solutions: number }

/**
 * POST /api/posting-allowed, with exactly {"poster": <GitHub id>, "reward": <dollars>, "repository": "owner/name",
 * "task": <fingerprint>}. The same task already open is answered with that bounty, the newest issue when there are several,
 * and its solutions that are not the poster's own; else a reward above the poster's maximum is refused, never saying the
 * maximum; else yes. Nothing is read from GitHub and nothing is written.
 */
export async function sameTaskCall(request: Request, env: Env): Promise<Response> {
  const malformedAsk = (): Response => json(400, { error: 'Send {"poster":<GitHub account id>,"reward":<whole dollars>,"repository":"owner/name","task":"<64 hex>"}. Nothing changed.' });
  let body: Record<string, unknown> | null;
  try { body = JSON.parse(await request.text()) as typeof body; } catch { return malformedAsk(); }
  if (body === null || typeof body !== 'object' || Object.keys(body).sort().join() !== ASK_KEYS) return malformedAsk();
  const { poster, reward, repository, task } = body;
  if (!whole(poster) || !whole(reward) || typeof repository !== 'string' || !REPOSITORY.test(repository)
    || typeof task !== 'string' || !HASH.test(task)) return malformedAsk();

  const found = await env.DB.prepare(`SELECT b.id AS id, b.issue_number AS issue, b.amount AS reward, b.work_commit AS "commit",
      EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = b.id) AS accepted,
      (SELECT COUNT(*) FROM pull_requests p WHERE p.bounty_id = b.id AND ${SOLUTION} AND ${IS_OPEN}
        AND CASE WHEN p.author_id IS NOT NULL AND b.poster_id IS NOT NULL THEN p.author_id != b.poster_id ELSE p.author != b.poster COLLATE NOCASE END) AS solutions
    FROM bounties b WHERE b.repository = ? AND b.poster_id = ? AND b.task_key = ? AND b.issue_state = 'open' AND b.gone_at IS NULL
    ORDER BY b.issue_number DESC, b.id LIMIT 1`).bind(repository, poster, task).first<Open>();
  if (found !== null) return json(200, { allowed: false, reason: 'already-open', bounty: { ...found, accepted: found.accepted === 1 } });
  if (!await mayPost(env.DB, poster, reward, defaultMaximum(env))) return json(200, { allowed: false, reason: 'above-maximum' });
  return json(200, { allowed: true });
}
