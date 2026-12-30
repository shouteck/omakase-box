// PF59: whether an owner lets automatic payment run, on what, and up to how much. One saved method and one maximum, set once on
// the owner's page, cover every bounty they post with the tool. Nothing here says when a payment starts: that is charge.ts's.
// No automatic_payment row: no maximum was ever set, so nothing is paid automatically.
import type { ChargeState } from './charge-words.js';
import type { Env } from './github.js';
import { countsSql } from './merge-counts.js';
import type { Statement } from './store.js';
import { DEPLOYED_AT, OWNER_SETUP, payLine } from './to-do.js';

export { DEPLOYED_AT, OWNER_SETUP };

/** Why this reward may not be paid automatically, or null when it may. The reward itself is never lowered. */
export function notAllowed(amount: number, maximum: number | null): Extract<ChargeState, 'no-maximum' | 'refused-over-limit'> | null {
  if (maximum === null) return 'no-maximum';
  return amount > maximum ? 'refused-over-limit' : null;
}

/** Set on a bounty accepted or merged above the maximum of that time: a higher maximum never reaches back to it. */
export const BEFORE_SETUP = 'before-setup';

export type Setup = { state: 'none' | 'on' | 'off'; maximum: number; chosen: boolean };

/**
 * PF68: every owner has a maximum per bounty from the start, DEFAULT_MAXIMUM until they change it (owner decision, 25 December
 * 2026). The only place this number is written. It decides what the board lists, never what is charged.
 */
export const DEFAULT_MAXIMUM = 1;
/** The default in force: the test rig and the local board replace it with DEFAULT_MAXIMUM_FOR_TESTING, never the live board (wrangler.toml, and a test). */
export const defaultMaximum = (env: Env): number => env.DEFAULT_MAXIMUM_FOR_TESTING === undefined ? DEFAULT_MAXIMUM : Number(env.DEFAULT_MAXIMUM_FOR_TESTING);

/** none: no saved method. off: a method is saved and automatic payment is off. `maximum` is always a number; `chosen` says the owner set it. */
export async function setupOf(env: Env, githubId: number): Promise<Setup> {
  const row = await env.DB.prepare(`SELECT auto.maximum, auto.on_at, s.payment_method IS NOT NULL AS saved
    FROM (SELECT ? AS github_id) o LEFT JOIN automatic_payment auto ON auto.github_id = o.github_id
    LEFT JOIN pay_settings s ON s.github_id = o.github_id`)
    .bind(githubId).first<{ maximum: number | null; on_at: string | null; saved: number }>();
  const chosen = row?.maximum != null;
  const maximum = row?.maximum ?? defaultMaximum(env);
  if (row === null) return { state: 'none', maximum, chosen };
  return { state: row.saved === 0 ? 'none' : row.on_at === null ? 'off' : 'on', maximum, chosen };
}

/** A solution is owed on a bounty `b`: the poster accepted one, or a merge counts. */
const SOLVED = `(EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = b.id)
  OR EXISTS (SELECT 1 FROM pull_requests p WHERE p.bounty_id = b.id AND ${countsSql('p')}))`;

export const MAXIMUM_WORDS = 'Set the maximum per bounty, in whole dollars from 1 to 100000.';
export const isMaximum = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= 100000;

/** meta `maximum_raised/<github_id>`: when the owner last raised their maximum, as ISO. An accept made before it is never paid by itself (accept.ts). */
export const RAISED_KEY = 'maximum_raised/';

/**
 * The owner sets the maximum. `turnOn` also turns automatic payment on (a first setting or a later one keeps the date it went on);
 * without it the maximum alone is written and the date stays as it is. Changing it marks what was already accepted or merged above
 * the old maximum, and removes a refusal the new maximum makes untrue: nothing was charged by it. A raise writes its time.
 */
export const setMaximum = (env: Env, githubId: number, maximum: number, now: number, turnOn: boolean): Statement[] => [
  // Before the maximum is written: a raise is over the row's value, or over the default when there is none.
  env.DB.prepare(`INSERT INTO meta (key, value) SELECT '${RAISED_KEY}' || CAST(?1 AS INTEGER), ?2
    WHERE ?3 > COALESCE((SELECT maximum FROM automatic_payment WHERE github_id = ?1), ?4)
    ON CONFLICT (key) DO UPDATE SET value = excluded.value`).bind(githubId, new Date(now).toISOString(), maximum, defaultMaximum(env)),
  env.DB.prepare(`INSERT OR IGNORE INTO meta (key, value) SELECT 'merge_payment_off/' || b.id, '${BEFORE_SETUP}' FROM bounties b
    JOIN automatic_payment auto ON auto.github_id = b.poster_id
    WHERE b.poster_id = ? AND auto.on_at IS NOT NULL AND b.amount > auto.maximum
      AND ${SOLVED}
      AND NOT EXISTS (SELECT 1 FROM charges c WHERE c.bounty_id = b.id AND c.state IN ('paid', 'disputed'))`).bind(githubId),
  env.DB.prepare(`DELETE FROM charges WHERE EXISTS (SELECT 1 FROM bounties b WHERE b.id = charges.bounty_id AND b.poster_id = ?
    AND ((charges.state = 'no-maximum' AND ?) OR (charges.state = 'refused-over-limit' AND b.amount <= ?
      AND NOT ${SOLVED})))`).bind(githubId, turnOn ? 1 : 0, maximum),
  env.DB.prepare(`INSERT INTO automatic_payment (github_id, maximum, on_at) VALUES (?, ?, ?)
    ON CONFLICT (github_id) DO UPDATE SET maximum = excluded.maximum, on_at = COALESCE(automatic_payment.on_at, excluded.on_at)`).bind(githubId, maximum, turnOn ? new Date(now).toISOString() : null),
  payLine(env.DB, now, 'b.poster_id = ?', [githubId])
];

/** On, with the date it went on: only an owner who has a maximum. Nothing is paid by this; charging still needs a saved method and consent. */
export const turnOn = (env: Env, githubId: number, now: number): Statement[] => [
  env.DB.prepare('UPDATE automatic_payment SET on_at = COALESCE(on_at, ?) WHERE github_id = ? AND maximum IS NOT NULL').bind(new Date(now).toISOString(), githubId),
  // A refusal for having no maximum is removed once automatic payment is on.
  env.DB.prepare(`DELETE FROM charges WHERE state = 'no-maximum' AND EXISTS (SELECT 1 FROM bounties b WHERE b.id = charges.bounty_id AND b.poster_id = ?)
    AND EXISTS (SELECT 1 FROM automatic_payment WHERE github_id = ? AND on_at IS NOT NULL AND maximum IS NOT NULL)`).bind(githubId, githubId),
  payLine(env.DB, now, 'b.poster_id = ?', [githubId])
];

/** Off: nothing is paid automatically on any bounty. The method and the maximum stay saved. */
export const turnOff = (env: Env, githubId: number): Statement => env.DB.prepare('UPDATE automatic_payment SET on_at = NULL WHERE github_id = ?').bind(githubId);
