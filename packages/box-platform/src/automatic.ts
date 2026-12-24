// PF59: whether an owner lets automatic payment run, on what, and up to how much. One saved method and one maximum, set once on
// the owner's page, cover every bounty they post with the tool. Nothing here says when a payment starts: that is charge.ts's.
// No automatic_payment row: no maximum was ever set, so nothing is paid automatically.
import type { ChargeState } from './charge-words.js';
import type { Env } from './github.js';
import { APPROVAL_UNEDITED, type Statement } from './store.js';

/** Bounties a comment on the issue approves one by one (imported, or prepared by an agent): each needs its own "on merge" comment. */
export const COMMENTED = `(b.source = 'listed' OR b.approval IS NOT NULL OR b.merge_consent = 1)`;
export const APPROVED_AT = `CASE WHEN ${COMMENTED} THEN b.approval_at ELSE b.created_at END`;
export const DEPLOYED_AT = `(SELECT value FROM meta WHERE key = 'pf52_deployed_at')`;

/** The owner's setup beside a bounty `b`: `auto` the one maximum and since when it is on, `s` the card, `v` PayPal. */
export const OWNER_SETUP = `LEFT JOIN automatic_payment auto ON auto.github_id = b.poster_id
  LEFT JOIN pay_settings s ON s.github_id = b.poster_id
  LEFT JOIN paypal_vault v ON v.github_id = b.poster_id`;

/** When the "on merge" comment that approves `b` was written, or NULL. */
export const ON_MERGE_AT = `CASE WHEN b.merge_consent = 1 AND ${APPROVAL_UNEDITED} AND julianday(b.approval_at) >= julianday(${DEPLOYED_AT}) THEN b.approval_at END`;

/** Since when the owner allows automatic payment on `b`, or NULL. Turning it on never reaches back, whatever a comment said before. */
export const ALLOWED_SINCE = `CASE WHEN auto.on_at IS NULL THEN NULL WHEN NOT ${COMMENTED} THEN auto.on_at
  WHEN julianday(${ON_MERGE_AT}) < julianday(auto.on_at) THEN auto.on_at ELSE ${ON_MERGE_AT} END`;

/** Why this reward may not be paid automatically, or null when it may. The reward itself is never lowered. */
export function notAllowed(amount: number, maximum: number | null): Extract<ChargeState, 'no-maximum' | 'refused-over-limit'> | null {
  if (maximum === null) return 'no-maximum';
  return amount > maximum ? 'refused-over-limit' : null;
}

/** Set on a bounty merged above the maximum of that time: a higher maximum never reaches back to it. */
export const BEFORE_SETUP = 'before-setup';

export type Setup = { state: 'none' | 'on' | 'off'; maximum: number | null };

/** none: no saved method. off, with no maximum: a method is saved and the owner has never set one. */
export async function setupOf(env: Env, githubId: number): Promise<Setup> {
  const row = await env.DB.prepare(`SELECT auto.maximum, auto.on_at, s.payment_method IS NOT NULL OR v.payment_token IS NOT NULL AS saved
    FROM (SELECT ? AS github_id) o LEFT JOIN automatic_payment auto ON auto.github_id = o.github_id
    LEFT JOIN pay_settings s ON s.github_id = o.github_id LEFT JOIN paypal_vault v ON v.github_id = o.github_id`)
    .bind(githubId).first<{ maximum: number | null; on_at: string | null; saved: number }>();
  if (row === null) return { state: 'none', maximum: null };
  return { state: row.saved === 0 ? 'none' : row.on_at === null ? 'off' : 'on', maximum: row.maximum };
}

export const MAXIMUM_WORDS = 'Set the most one bounty may be paid automatically, in whole dollars from 1 to 100000.';
export const isMaximum = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= 100000;

/**
 * The owner sets the maximum, which turns automatic payment on. Changing it later keeps the date it went on, so what was
 * already merged above the old maximum is marked first, and left for the owner to pay. A refusal the new maximum makes
 * untrue is removed: nothing was charged by it, and a comment that was refused is not read again.
 */
export const setMaximum = (env: Env, githubId: number, maximum: number, now: number): Statement[] => [
  env.DB.prepare(`INSERT OR IGNORE INTO meta (key, value) SELECT 'merge_payment_off/' || b.id, '${BEFORE_SETUP}' FROM bounties b
    JOIN automatic_payment auto ON auto.github_id = b.poster_id
    WHERE b.poster_id = ? AND auto.on_at IS NOT NULL AND b.amount > auto.maximum
      AND EXISTS (SELECT 1 FROM pull_requests p WHERE p.bounty_id = b.id AND p.state = 'merged')
      AND NOT EXISTS (SELECT 1 FROM charges c WHERE c.bounty_id = b.id AND c.state IN ('paid', 'refunded', 'disputed'))`).bind(githubId),
  env.DB.prepare(`DELETE FROM charges WHERE EXISTS (SELECT 1 FROM bounties b WHERE b.id = charges.bounty_id AND b.poster_id = ?
    AND (charges.state = 'no-maximum' OR (charges.state = 'refused-over-limit' AND b.amount <= ?
      AND NOT EXISTS (SELECT 1 FROM pull_requests p WHERE p.bounty_id = b.id AND p.state = 'merged'))))`).bind(githubId, maximum),
  env.DB.prepare(`INSERT INTO automatic_payment (github_id, maximum, on_at) VALUES (?, ?, ?)
    ON CONFLICT (github_id) DO UPDATE SET maximum = excluded.maximum, on_at = COALESCE(automatic_payment.on_at, excluded.on_at)`).bind(githubId, maximum, new Date(now).toISOString())
];

/** Off: nothing is paid automatically on any bounty. The method and the maximum stay saved. */
export const turnOff = (env: Env, githubId: number): Statement => env.DB.prepare('UPDATE automatic_payment SET on_at = NULL WHERE github_id = ?').bind(githubId);
