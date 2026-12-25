// Accepting (PF71): the owner's comment that picks one solution. Accepting is not merging, and it starts a payment.
// Only the poster's own unedited comment counts (payment-comment.ts reads it). Nothing here calls a payment provider.
import type { Env, GitHub } from './github.js';
import { landedWhere } from './payments.js';

/** Done: handled, spent or refused. Retry: GitHub did not answer, so the comment is read again next time. */
export type AcceptOutcome = 'done' | 'retry';

const COMMITS_PER_PAGE = 100;
const COMMIT_PAGES = 3; // A solution with more commits than this is refused, not guessed at.

/** The commit must be on the pull request, as GitHub lists it now. */
async function onPull(github: GitHub, repository: string, number: number, sha: string): Promise<boolean | null> {
  for (let page = 1; page <= COMMIT_PAGES; page += 1) {
    const read = await github.get(`/repos/${repository}/pulls/${number}/commits?per_page=${COMMITS_PER_PAGE}&page=${page}`);
    if (read.status !== 200 || !Array.isArray(read.json)) return null;
    if ((read.json as { sha?: unknown }[]).some(commit => commit?.sha === sha)) return true;
    if (read.json.length < COMMITS_PER_PAGE) return false;
  }
  return false;
}

/**
 * `omakase accept <id> #<n> <sha>`. Refused, and spent, when: a row already exists (one reward per bounty); the pull
 * request is not on the bounty or is closed unmerged; another solution landed before this comment, unless two or more
 * landed and this one is among them; or the commit is not on the pull request.
 */
export async function acceptSaved(env: Env, github: GitHub, id: string, repository: string, comment: { id: number; created_at: string }, number: number, sha: string): Promise<AcceptOutcome> {
  const db = env.DB;
  if (await db.prepare('SELECT 1 FROM acceptances WHERE bounty_id = ?').bind(id).first() !== null) return 'done';
  const pull = await db.prepare(`SELECT number, state, ${landedWhere()} AS landed FROM pull_requests WHERE bounty_id = ? AND number = ? AND state IN ('open', 'merged')`)
    .bind(id, number).first<{ number: number; state: string; landed: number }>();
  if (pull === null) return 'done';
  const earlier = await db.prepare(`SELECT 1 FROM pull_requests WHERE bounty_id = ? AND number != ? AND ${landedWhere()} AND merged_at <= ? LIMIT 1`)
    .bind(id, number, comment.created_at).first();
  const landedCount = (await db.prepare(`SELECT COUNT(*) AS n FROM pull_requests WHERE bounty_id = ? AND ${landedWhere()}`).bind(id).first<{ n: number }>())?.n ?? 0;
  if (earlier !== null && !(landedCount >= 2 && pull.landed === 1)) return 'done';
  const onThePull = await onPull(github, repository, number, sha);
  if (onThePull === null) return 'retry';
  if (!onThePull) return 'done';
  await db.prepare(`INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (bounty_id) DO NOTHING`)
    .bind(id, number, sha, comment.id, comment.created_at).run();
  return 'done';
}

/**
 * `omakase unaccept <id>`: removes the acceptance unless a payment has started. A payment that did start stands, and
 * nobody else is paid in its place.
 */
export async function unacceptSaved(env: Env, id: string): Promise<void> {
  await env.DB.prepare(`DELETE FROM acceptances WHERE bounty_id = ? AND NOT EXISTS (SELECT 1 FROM charges WHERE bounty_id = ? AND (state IN ('paid', 'refunded', 'disputed', 'charging', 'owner-paying', 'owner-must-authenticate')))`)
    .bind(id, id).run();
}

/** The accepted pull request, or null. Read by every rule that asks who is owed. */
export async function acceptedOf(env: Env, id: string): Promise<{ pull_number: number; commit_sha: string; accepted_at: string } | null> {
  return await env.DB.prepare('SELECT pull_number, commit_sha, accepted_at FROM acceptances WHERE bounty_id = ?').bind(id).first<{ pull_number: number; commit_sha: string; accepted_at: string }>() ?? null;
}
