// POST /api/bounties/<id>/posted, body {"repository": "owner/name", "issue": <number>}: the tool saying a bounty has just
// been posted. There is no sign-in and nothing in the call is believed: the website reads that issue from GitHub now and
// lists it (refresh.ts). The amount is the one of this first reading; a bounty already listed is answered without a read.
// Nothing else lists a bounty: the tool asks again until it is listed, and takes its post back if it is not.
import { json, mayRead } from './accepted-call.js';
import { bountyDetail, notOnBoard } from './feed.js';
import { defaultMaximum } from './automatic.js';
import { BudgetSpent, type Env, GitHub, GitHubUnavailable } from './github.js';
import { makePictures } from './picture.js';
import { listNamedIssue, mayPost, type SameAs } from './refresh.js';
import { type Db, IS_OPEN, log, SOLUTION } from './store.js';

/** The issue, the repository when it is not held, and a member's branch. */
const READS = 3;
/** Readings in a minute for the whole site, counted apart from the accept call's. */
const PER_MINUTE = 10;
/** One row: the readings of the last minute, as ["<id> <repository>#<issue>", time]; never more than PER_MINUTE of them. */
export const POSTS_KEY = 'post_calls';

const ID = /^bt-[a-f\d]{12}$/;
const REPOSITORY = /^[A-Za-z\d][A-Za-z\d-]{0,38}\/(?!\.{1,2}$)[A-Za-z\d._-]{1,100}$/;
const ISSUE_MAX = 999_999_999;

const malformed = (): Response => json(400, { error: 'Send {"repository":"owner/name","issue":<number>}. Nothing changed.' });
const later = (): Response => json(202, { error: 'Not listed yet. Ask again.' });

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
  let refused: SameAs | void;
  try {
    refused = await listNamedIssue(env, github, id, repository, issue as number, now);
  } catch (error) {
    if (error instanceof BudgetSpent || error instanceof GitHubUnavailable) return later();
    throw error;
  } finally {
    await github.settle();
  }
  if (refused) {
    const open = await openBounty(env.DB, refused);
    return open === null ? later() : json(409, { reason: 'already-open', bounty: open });
  }
  const detail = await bountyDetail(env, id, now, origin);
  return detail === null ? notOnBoard(env, id) : found(detail);
}

const HASH = /^[a-f\d]{64}$/;
const ASK_KEYS = 'poster,repository,reward,task';
const WHOLE = /^[1-9]\d{0,14}$/;

/** The open bounty of this repository, poster and task, the newest issue when there are several, with its solutions: not the
    poster's own. */
async function openBounty(db: Db, same: SameAs): Promise<object | null> {
  const found = await db.prepare(`SELECT b.id AS id, b.issue_number AS issue, b.amount AS reward, b.work_commit AS "commit",
      EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = b.id) AS accepted,
      (SELECT COUNT(*) FROM pull_requests p WHERE p.bounty_id = b.id AND ${SOLUTION} AND ${IS_OPEN}
        AND CASE WHEN p.author_id IS NOT NULL AND b.poster_id IS NOT NULL THEN p.author_id != b.poster_id ELSE p.author != b.poster COLLATE NOCASE END) AS solutions
    FROM bounties b WHERE b.repository = ? AND b.poster_id = ? AND b.task_key = ? AND b.issue_state = 'open' AND b.gone_at IS NULL
    ORDER BY b.issue_number DESC, b.id LIMIT 1`).bind(...same).first<{ accepted: number }>();
  return found === null ? null : { ...found, accepted: found.accepted === 1 };
}

/**
 * GET /api/posting-allowed?poster=<GitHub id>&reward=<dollars>&repository=<owner/name>&task=<fingerprint>, asked by `post`
 * before it creates anything. The same task already open is answered with that bounty; a reward above the poster's maximum
 * is refused, never saying the maximum. Nothing is written, and nothing is read from GitHub.
 */
export async function allowedCall(env: Env, query: URLSearchParams): Promise<Response> {
  const [poster, reward, repository, task] = ['poster', 'reward', 'repository', 'task'].map(name => query.get(name) ?? '') as [string, string, string, string];
  if ([...query.keys()].sort().join() !== ASK_KEYS || !WHOLE.test(poster) || !WHOLE.test(reward) || !REPOSITORY.test(repository) || !HASH.test(task)) {
    return json(400, { error: 'Send ?poster=<GitHub account id>&reward=<whole dollars>&repository=<owner/name>&task=<64 hex>.' });
  }
  const open = await openBounty(env.DB, [repository, Number(poster), task]);
  if (open !== null) return json(200, { allowed: false, reason: 'already-open', bounty: open });
  return json(200, await mayPost(env.DB, Number(poster), Number(reward), defaultMaximum(env)) ? { allowed: true } : { allowed: false, reason: 'above-maximum' });
}
