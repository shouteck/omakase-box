// The minute run's list of what still needs something, so the run reads only that. A line says "look at this bounty at this
// time" and nothing else: no amount, no solver, no decision. Every check before a charge is made again when the line is looked
// at, so a line too many does nothing. A line is written in the same batch as the fact that makes it due, and a pass once a
// day adds any that is missing.
import { ON_GITHUB, SOLVER_SAID, UNSETTLED_WHERE } from './conditions.js';
import { type Db, metaStatement, type Statement } from './store.js';

export const MINUTE_MS = 60000;
export const HOUR_MS = 3600000;
export const DAY_MS = 86400000;
/** A bounty closed with nothing accepted stays in the circle for this long after it closed. */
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

/** The conditions of a due charge that do not depend on the charge row. A bounty no longer on GitHub is paid as any other (KA1). The run and the owner's Your page both use them, so they are never copied. Joins: bounties b, OWNER_SETUP (auto, s). */
export const DUE_CONDITIONS = `b.amount > 0 AND s.payment_method IS NOT NULL AND auto.on_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM meta WHERE key = 'merge_payment_off/' || b.id)
    AND EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = b.id AND julianday(a.accepted_at) >= julianday(${DEPLOYED_AT}))`;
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

// ---- picture ------------------------------------------------------------------
// A `picture` line: make the bounty's picture again (picture.ts). It is written in the same batch as every change that can
// change the picture, before a statement that removes what it selects. A line too many does nothing but save the same
// picture again. A new change of one of these facts belongs on this list and in the test that goes through it:
//   refresh.ts     issueStatements (listed, closed, opened again), comingBack, readPullRequests (a pull request not held
//                  yet, on a bounty with a payment record)
//   accept.ts      writeChoice (an acceptance, and the one that takes its place)
//   charge.ts      recordRefund, settleStanding, saveCharge (paid, disputed), applyEvent (paid), recordPage
//   paypal-pay.ts  recordCapture, applyPayPalEvent (disputed, and the dispute's end)
//   account.ts     answerReceipt (the solver's "I got paid", and taking it back)
//   store.ts       hidden and removal, which removeBounty and purgeRepository use
// The daily pass adds none. The amount never changes once a bounty is listed.

/** A run that takes a picture line has it this long; then the line is due again. */
export const PICTURE_HELD_MS = 120000;
/** How many pictures one run makes. */
const PICTURES_PER_RUN = 10;
/** A change to a bounty whose line a run holds moves it by one, so the run sees the change and no second run takes it. */
const PICTURE_AGAIN = `ON CONFLICT (bounty_id, what) DO UPDATE SET due_at = CASE WHEN to_do.due_at > excluded.due_at THEN to_do.due_at + 1 ELSE excluded.due_at END`;

/** A `picture` line, due `at`, for each bounty of `where` (SQL over `b`). */
export const pictureLine = (db: Db, at: number, where: string, values: readonly (string | number | null)[]): Statement =>
  db.prepare(`INSERT INTO to_do (bounty_id, what, due_at) SELECT b.id, 'picture', ? FROM bounties b WHERE ${where} ${PICTURE_AGAIN}`).bind(at, ...values);

/** Before an issue is stored: a line for one not held yet, or whose state is about to change. */
export const pictureLineOnChange = (db: Db, id: string, state: string, at: number): Statement =>
  db.prepare(`INSERT INTO to_do (bounty_id, what, due_at) SELECT ?1, 'picture', ?3 WHERE NOT EXISTS (SELECT 1 FROM bounties WHERE id = ?1 AND issue_state = ?2) ${PICTURE_AGAIN}`).bind(id, state, at);

/** Before pull requests are stored: a payment record counts only about a pull request the website holds. */
export const pictureLineForPulls = (db: Db, id: string, pulls: readonly (readonly [number, string])[], at: number): Statement =>
  pictureLine(db, at, `b.id = ? AND (EXISTS (SELECT 1 FROM charges c WHERE c.bounty_id = b.id AND c.state IN ('paid', 'disputed'))
      OR EXISTS (SELECT 1 FROM paid_clicks k WHERE k.bounty_id = b.id AND ${SOLVER_SAID('k')}))
    AND EXISTS (SELECT 1 FROM json_each(?) j WHERE NOT EXISTS (SELECT 1 FROM pull_requests p
      WHERE p.bounty_id = b.id AND p.number = json_extract(j.value, '$[0]') AND p.author = json_extract(j.value, '$[1]')))`, [id, JSON.stringify(pulls)]);

/** Takes the due lines, longest due first, in one statement, so of two runs one gets each. `only`: that bounty's. */
export async function takePictureLines(db: Db, now: number, only?: string): Promise<string[]> {
  const { results } = await db.prepare(`UPDATE to_do SET due_at = ? WHERE what = 'picture' AND bounty_id IN
      (SELECT bounty_id FROM to_do WHERE what = 'picture' AND due_at <= ?${only === undefined ? '' : ' AND bounty_id = ?'} ORDER BY due_at, bounty_id LIMIT ${PICTURES_PER_RUN})
    RETURNING bounty_id`).bind(now + PICTURE_HELD_MS, now, ...(only === undefined ? [] : [only])).all<{ bounty_id: string }>();
  return results.map(row => row.bounty_id);
}

/**
 * After the lines taken at `takenAt`: a saved one is removed if it is as it was taken. What is left of them, not saved or
 * changed meanwhile, is due again now.
 */
export const pictureLinesDone = (db: Db, held: readonly string[], saved: readonly string[], takenAt: number, now: number): Statement[] => {
  const taken = takenAt + PICTURE_HELD_MS;
  return [
    db.prepare(`DELETE FROM to_do WHERE what = 'picture' AND due_at = ? AND bounty_id IN (SELECT value FROM json_each(?))`).bind(taken, JSON.stringify(saved)),
    db.prepare(`UPDATE to_do SET due_at = ? WHERE what = 'picture' AND due_at >= ? AND due_at < ? AND bounty_id IN (SELECT value FROM json_each(?))`)
      .bind(now, taken, taken + PICTURE_HELD_MS, JSON.stringify(held))
  ];
};

// ---- the circle ----------------------------------------------------------------
// Who the minute run asks GitHub about (circle.ts) is `bounties.mark`, not a line of this list.

const UNSETTLED = UNSETTLED_WHERE.join(' AND ');
const SOLVED = `EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = b.id)`;
/** Whether `b` is in the circle. Takes one value: the time 30 days ago, as ISO. A settled bounty is not. */
export const WATCHED = `(${ON_GITHUB} AND ${UNSETTLED} AND (b.issue_state = 'open' OR ${SOLVED} OR b.closed_at IS NULL OR julianday(b.closed_at) >= julianday(?)))`;
export const closedSince = (now: number): string => new Date(now - CLOSED_WATCH_MS).toISOString();

/** The circle reads this bounty when it next comes to it, whatever GitHub says, also one that had left it. */
export const unmarked = (db: Db, id: string): Statement =>
  db.prepare(`UPDATE bounties SET mark = '' WHERE id = ? AND gone_at IS NULL`).bind(id);
/** As `unmarked`, for the pull requests alone: what the circle holds of the issue stays. */
export const pullsUnmarked = (db: Db, id: string): Statement =>
  db.prepare(`UPDATE bounties SET mark = substr(mark, 1, instr(mark, '.')) WHERE id = ? AND mark IS NOT NULL`).bind(id);

// ---- the daily pass -------------------------------------------------------------

/** Adds every line that is missing, with the conditions above, puts back in the circle every bounty that belongs there, and
    removes nothing. The one pass that reads whole tables. */
export async function fillToDo(db: Db, now: number): Promise<void> {
  await db.batch([
    payLine(db, now, '1', [], true),
    db.prepare(`UPDATE bounties AS b SET mark = '' WHERE b.mark IS NULL AND ${WATCHED}`).bind(closedSince(now)),
    db.prepare(`INSERT INTO to_do (bounty_id, what, due_at) SELECT bounty_id, 'refund', at + ${DAY_MS} FROM charges
      WHERE state IN ('paid', 'disputed') AND provider = 'paypal' AND at > ? ON CONFLICT (bounty_id, what) DO NOTHING`).bind(now - WATCH_MS),
    metaStatement(db, PASS_KEY, String(now))
  ]);
}
