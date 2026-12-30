// The minute run's list of what still needs something, so the run reads only that. A line says "look at this bounty at this
// time" and nothing else: no amount, no solver, no decision. Every check before a charge is made again when the line is looked
// at, so a line too many does nothing. A line is written in the same batch as the fact that makes it due, and a pass once a
// day adds any that is missing.
import { countsSql } from './merge-counts.js';
import { type Db, metaStatement, ON_GITHUB, type Statement, UNSETTLED_WHERE } from './store.js';

export const MINUTE_MS = 60000;
export const HOUR_MS = 3600000;
export const DAY_MS = 86400000;
/** A bounty closed with nothing accepted or merged is read once a day for this long after it closed. */
const CLOSED_WATCH_MS = 30 * DAY_MS;
/** How long a paid PayPal capture is read again for a refund. Our choice: after this the record stays as it stands. */
export const WATCH_MS = 180 * DAY_MS;
/** A payment state that may change is looked at this often, never faster. */
export const LOOK_AGAIN_MS = 300000;
/** When the daily pass last ran. No value: it is due. */
export const PASS_KEY = 'to_do_pass_at';

export const DEPLOYED_AT = `(SELECT value FROM meta WHERE key = 'pf52_deployed_at')`;
/** The owner's setup beside a bounty `b`: `auto` the one maximum and since when it is on, `s` the saved card. */
export const OWNER_SETUP = `LEFT JOIN automatic_payment auto ON auto.github_id = b.poster_id
  LEFT JOIN pay_settings s ON s.github_id = b.poster_id`;

/** The conditions of a due charge that do not depend on the charge row: the run and the owner's Your page both use them, so they are never copied. Joins: bounties b, OWNER_SETUP (auto, s). */
export const DUE_CONDITIONS = `${ON_GITHUB} AND b.amount > 0 AND s.payment_method IS NOT NULL AND auto.on_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM meta WHERE key = 'merge_payment_off/' || b.id)
    AND (EXISTS (SELECT 1 FROM pull_requests p WHERE p.bounty_id = b.id AND ${countsSql('p')} AND julianday(p.merged_at) >= julianday(${DEPLOYED_AT}))
      OR EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = b.id AND julianday(a.accepted_at) >= julianday(${DEPLOYED_AT})))`;
/** The charge rows, as `c`, the run may look at. */
export const DUE_STATES = `(c.state IS NULL OR c.state NOT IN ('paid', 'refunded', 'disputed', 'owner-must-authenticate', 'owner-paying', 'solver-not-ready', 'solver-disconnected'))
    AND NOT (c.state = 'charging' AND c.provider IS 'paypal')`;

// ---- pay ----------------------------------------------------------------------

/**
 * A `pay` line, due `at`, for each bounty of `where` (SQL over `b`) that the run could charge. It goes in the batch of the
 * fact that makes it so, after that fact's statement. `keep`: a line already there stays as it is.
 */
export const payLine = (db: Db, at: number, where: string, values: readonly (string | number | null)[], keep = false): Statement =>
  db.prepare(`INSERT INTO to_do (bounty_id, what, due_at) SELECT b.id, 'pay', ? FROM bounties b ${OWNER_SETUP} LEFT JOIN charges c ON c.bounty_id = b.id
    WHERE ${where} AND ${DUE_CONDITIONS} AND ${DUE_STATES}
    ON CONFLICT (bounty_id, what) ${keep ? 'DO NOTHING' : 'DO UPDATE SET due_at = excluded.due_at'}`).bind(at, ...values);

// ---- read ---------------------------------------------------------------------

const UNSETTLED = UNSETTLED_WHERE.join(' AND ');
const SOLVED = `(EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = b.id) OR EXISTS (SELECT 1 FROM pull_requests m WHERE m.bounty_id = b.id AND ${countsSql('m')}))`;
/**
 * A bounty `b` read every minute: open, nothing accepted, not settled. Merging a pull request does not change the issue on
 * GitHub, so search does not say when to read one of these.
 */
export const LIVE = `(b.issue_state = 'open' AND NOT EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = b.id) AND ${UNSETTLED})`;
/** How long after a read the next one is due: a minute while live, an hour once accepted or merged, else a day. */
const PACE = `CASE WHEN ${LIVE} THEN ${MINUTE_MS} WHEN ${SOLVED} THEN ${HOUR_MS} ELSE ${DAY_MS} END`;
/** Whether `b` is read at a pace at all. Takes one value: the time 30 days ago, as ISO. A settled bounty is not. */
const WATCHED = `(${ON_GITHUB} AND ${UNSETTLED} AND (b.issue_state = 'open' OR ${SOLVED} OR b.closed_at IS NULL OR julianday(b.closed_at) >= julianday(?)))`;
const closedSince = (now: number): string => new Date(now - CLOSED_WATCH_MS).toISOString();

/** Read this bounty, due `at`. 0: first in line. */
export const readLine = (db: Db, id: string, at: number): Statement =>
  db.prepare(`INSERT INTO to_do (bounty_id, what, due_at) SELECT id, 'read', ? FROM bounties WHERE id = ? AND gone_at IS NULL
    ON CONFLICT (bounty_id, what) DO UPDATE SET due_at = excluded.due_at`).bind(at, id);

/** Before an issue is stored: one not held yet, or whose state is about to change, is read first. */
export const readLineOnChange = (db: Db, id: string, state: string): Statement =>
  db.prepare(`INSERT INTO to_do (bounty_id, what, due_at) SELECT ?1, 'read', 0 WHERE NOT EXISTS (SELECT 1 FROM bounties WHERE id = ?1 AND issue_state = ?2)
    ON CONFLICT (bounty_id, what) DO UPDATE SET due_at = 0`).bind(id, state);

/** A full search did not return these: each gets a read, which finds an issue that is gone. */
export const readLinesUnseen = (db: Db, completeAt: number): Statement =>
  db.prepare(`INSERT INTO to_do (bounty_id, what, due_at) SELECT id, 'read', 0 FROM bounties WHERE gone_at IS NULL AND seen_at < ?
    ON CONFLICT (bounty_id, what) DO NOTHING`).bind(completeAt);

/** After a read that was taken at `taken`: the next one is due at the bounty's pace, or the line goes. A line written meanwhile stays. */
export const readAgain = (db: Db, id: string, taken: number, now: number): Statement[] => [
  db.prepare(`UPDATE to_do SET due_at = ? + (SELECT ${PACE} FROM bounties b WHERE b.id = to_do.bounty_id)
    WHERE bounty_id = ? AND what = 'read' AND due_at = ? AND EXISTS (SELECT 1 FROM bounties b WHERE b.id = to_do.bounty_id AND ${WATCHED})`)
    .bind(now, id, taken, closedSince(now)),
  db.prepare(`DELETE FROM to_do WHERE bounty_id = ? AND what = 'read' AND due_at = ?`).bind(id, taken)
];

// ---- the daily pass -------------------------------------------------------------

/** Adds every line that is missing, with the conditions above, and removes none. The one pass that reads whole tables. */
export async function fillToDo(db: Db, now: number): Promise<void> {
  await db.batch([
    payLine(db, now, '1', [], true),
    db.prepare(`INSERT INTO to_do (bounty_id, what, due_at) SELECT b.id, 'read', CASE WHEN b.details_read_at = 0 THEN 0 ELSE b.details_read_at + ${PACE} END
      FROM bounties b WHERE ${ON_GITHUB} AND (b.details_read_at = 0 OR ${WATCHED}) ON CONFLICT (bounty_id, what) DO NOTHING`).bind(closedSince(now)),
    db.prepare(`INSERT INTO to_do (bounty_id, what, due_at) SELECT bounty_id, 'refund', at + ${DAY_MS} FROM charges
      WHERE state IN ('paid', 'disputed') AND provider = 'paypal' AND at > ? ON CONFLICT (bounty_id, what) DO NOTHING`).bind(now - WATCH_MS),
    metaStatement(db, PASS_KEY, String(now))
  ]);
}
