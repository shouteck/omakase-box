// Accepting (PF71): the poster's comment that picks one solution. Accepting is not merging, and it starts a payment.
// payment-comment.ts reads the comments; what they and the pull requests add up to is decided by the module the tool uses
// too (box-bounty/decisions.ts). The `acceptances` row holds that answer. Nothing here calls a payment provider.
import { answerOf, type Decision } from '../../box-bounty/decisions.js';
import { pullFacts, type MergeRow } from './merge-counts.js';
import { type Db, SOLVER_SAID } from './store.js';
import type { Env } from './github.js';

/**
 * Once a payment has started or is recorded, the choice is fixed: these charge states, or the solver's own record.
 * `bounty` is SQL, and the writes below carry this in the statement itself.
 */
const choiceFixed = (bounty: string): string => `(EXISTS (SELECT 1 FROM charges WHERE bounty_id = ${bounty} AND state IN ('charging', 'owner-paying', 'owner-must-authenticate', 'paid', 'refunded', 'disputed'))
  OR EXISTS (SELECT 1 FROM paid_clicks WHERE bounty_id = ${bounty} AND ${SOLVER_SAID()}))`;

type Row = MergeRow & { number: number; merged_at: string | null };

/** Makes the row say what the poster's decisions, all of them, add up to now: inserted, replaced or deleted. */
export async function writeChoice(db: Db, id: string, poster: { id: number | null; login: string }, decisions: readonly Decision[]): Promise<void> {
  const { results } = await db.prepare('SELECT number, author, author_id, merged_at, pushed FROM pull_requests WHERE bounty_id = ?').bind(id).all<Row>();
  const answer = answerOf(decisions, results.map(pullFacts), poster);
  if (answer.kind !== 'accepted') {
    await db.prepare(`DELETE FROM acceptances WHERE bounty_id = ?1 AND NOT ${choiceFixed('?1')}`).bind(id).run();
    return;
  }
  const comment = decisions.find(decision => decision.kind === 'accept' && decision.at === answer.at && decision.number === answer.number && decision.commit === answer.commit)!;
  await db.prepare(`INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at)
    SELECT ?1, ?2, ?3, ?4, ?5 WHERE NOT ${choiceFixed('?1')}
    ON CONFLICT (bounty_id) DO UPDATE SET pull_number = excluded.pull_number, commit_sha = excluded.commit_sha, comment_id = excluded.comment_id, accepted_at = excluded.accepted_at
    WHERE acceptances.comment_id != excluded.comment_id OR acceptances.pull_number != excluded.pull_number OR acceptances.commit_sha != excluded.commit_sha OR acceptances.accepted_at != excluded.accepted_at`)
    .bind(id, answer.number, answer.commit, comment.id, answer.at).run();
}

/** The accepted pull request, or null. Read by every rule that asks who is owed. */
export async function acceptedOf(env: Env, id: string): Promise<{ pull_number: number; commit_sha: string; accepted_at: string } | null> {
  return await env.DB.prepare('SELECT pull_number, commit_sha, accepted_at FROM acceptances WHERE bounty_id = ?').bind(id).first<{ pull_number: number; commit_sha: string; accepted_at: string }>() ?? null;
}
