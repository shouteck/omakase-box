// Accepting (PF71): the poster's comment that picks one solution. Accepting is not merging, and it starts a payment.
// accepted-call.ts reads the one comment it is told of; what that and the pull requests add up to is decided by the module
// the tool uses too (box-bounty/decisions.ts). The `acceptances` row holds that answer. Nothing here calls a payment provider.
import { BEFORE_SETUP, RAISED_KEY } from './automatic.js';
import { answerOf, replacementOf, type Decision, type PullFacts } from '../../box-bounty/decisions.js';
import { type Db, getMeta, SOLVER_SAID, type Statement } from './store.js';
import type { Env } from './github.js';
import { payLine, pictureLine } from './to-do.js';

/**
 * Once a payment has started or is recorded, no row is written or replaced: these charge states, or the solver's own
 * record. `bounty` is SQL, and the writes below carry this in the statement itself.
 */
const choiceFixed = (bounty: string): string => `(EXISTS (SELECT 1 FROM charges WHERE bounty_id = ${bounty} AND state IN ('charging', 'owner-paying', 'owner-must-authenticate', 'paid', 'disputed'))
  OR EXISTS (SELECT 1 FROM paid_clicks WHERE bounty_id = ${bounty} AND ${SOLVER_SAID()}))`;

/** The bounty's stored pull requests as facts: the board reads only those into the bounty's own branch. */
export const pullsOf = async (db: Db, id: string): Promise<PullFacts[]> => (await db.prepare('SELECT number, author, author_id FROM pull_requests WHERE bounty_id = ?').bind(id).all<{ number: number; author: string; author_id: number | null }>()).results
  .map(row => ({ number: row.number, author: { login: row.author, id: row.author_id }, intoBranch: true }));

/** A full refund's marker under `merge_payment_off/<id>`: `refunded/<payment>/<time of the refund>`. */
interface Refund { readonly marker: string; readonly since: string }

/**
 * Whether an accept comment can still decide anything, and why. The record of an acceptance is final, so with a row none
 * can; the one exception is a full refund of the recorded solution, until another has been accepted.
 */
export async function choiceOpen(db: Db, id: string): Promise<'no-record' | Refund | null> {
  const row = await db.prepare(`SELECT pull_number, accepted_at, ${choiceFixed('?1')} AS fixed FROM acceptances WHERE bounty_id = ?1`).bind(id).first<{ pull_number: number; accepted_at: string; fixed: number }>();
  if (row === null) return 'no-record';
  const marker = await getMeta(db, `merge_payment_off/${id}`);
  if (row.fixed === 1 || marker === null || !marker.startsWith('refunded/')) return null;
  const since = marker.slice(marker.lastIndexOf('/') + 1);
  return Date.parse(row.accepted_at) <= Date.parse(since) ? { marker, since } : null;
}

/**
 * An accept made before its poster last raised their maximum stays for the poster to pay, whenever the board is told of it.
 * `when`: holds only where the batch this is in records that accept. A marker already there stays as it is.
 */
const offIfBeforeRaise = (db: Db, id: string, acceptedAt: string, when: string): Statement =>
  db.prepare(`INSERT OR IGNORE INTO meta (key, value) SELECT 'merge_payment_off/' || b.id, '${BEFORE_SETUP}' FROM bounties b
    JOIN meta raised ON raised.key = '${RAISED_KEY}' || b.poster_id
    WHERE b.id = ?1 AND julianday(?2) < julianday(raised.value) AND ${when}`).bind(id, acceptedAt);

/** Writes the accept that stands, once; after a full refund, the accept that takes its place. */
export async function writeChoice(db: Db, id: string, poster: { id: number | null; login: string }, decisions: readonly Decision[], refund: Refund | null, now: number): Promise<void> {
  const pulls = await pullsOf(db, id);
  if (refund !== null) {
    const recorded = await db.prepare('SELECT pull_number FROM acceptances WHERE bounty_id = ?').bind(id).first<{ pull_number: number }>();
    const next = recorded === null ? null : replacementOf(decisions, pulls, poster, recorded.pull_number, refund.since);
    if (next === null) return;
    await db.batch([db.prepare(`UPDATE acceptances SET pull_number = ?2, commit_sha = ?3, comment_id = ?4, accepted_at = ?5 WHERE bounty_id = ?1 AND julianday(accepted_at) <= julianday(?6)
      AND EXISTS (SELECT 1 FROM meta WHERE key = 'merge_payment_off/' || ?1 AND value = ?7) AND NOT ${choiceFixed('?1')}`)
      .bind(id, next.number, next.commit, next.id, next.at, refund.since, refund.marker),
      // The refund's marker is there and stops the charge by itself.
      offIfBeforeRaise(db, id, next.at, `EXISTS (SELECT 1 FROM acceptances WHERE bounty_id = ?1 AND accepted_at = ?2)`),
      payLine(db, now, 'b.id = ?', [id]), pictureLine(db, now, 'b.id = ?', [id])]);
    return;
  }
  const answer = answerOf(decisions, pulls, poster);
  if (answer.kind !== 'accepted') return;
  const comment = decisions.find(decision => decision.at === answer.at && decision.number === answer.number && decision.commit === answer.commit)!;
  // An acceptance is never written without its line: the run pays from the list.
  await db.batch([
    // Ahead of the insert, under its own condition: a reading of an accept already recorded writes nothing.
    offIfBeforeRaise(db, id, answer.at, `NOT EXISTS (SELECT 1 FROM acceptances WHERE bounty_id = ?1) AND NOT ${choiceFixed('?1')}`),
    db.prepare(`INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at)
    SELECT ?1, ?2, ?3, ?4, ?5 WHERE NOT ${choiceFixed('?1')} ON CONFLICT (bounty_id) DO NOTHING`)
    .bind(id, answer.number, answer.commit, comment.id, answer.at),
    payLine(db, now, 'b.id = ?', [id]),
    pictureLine(db, now, 'b.id = ?', [id])
  ]);
}

/** The accepted pull request, or null. Read by every rule that asks who is owed. */
export async function acceptedOf(env: Env, id: string): Promise<{ pull_number: number; commit_sha: string; accepted_at: string } | null> {
  return await env.DB.prepare('SELECT pull_number, commit_sha, accepted_at FROM acceptances WHERE bounty_id = ?').bind(id).first<{ pull_number: number; commit_sha: string; accepted_at: string }>() ?? null;
}
