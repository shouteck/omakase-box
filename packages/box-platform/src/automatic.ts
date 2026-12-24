// PF59: whether an owner lets automatic payment run, on what, and up to how much. One saved method and one maximum, set once on
// the owner's page, cover every bounty they post with the tool. Nothing here says when a payment starts: that is charge.ts's.
// An owner who has not confirmed this setup has no automatic_payment row, and what they had before it still decides.
import type { ChargeState } from './charge-words.js';
import type { Env } from './github.js';
import { APPROVAL_UNEDITED, type Statement } from './store.js';

/** Bounties a comment on the issue approves one by one (imported, or prepared by an agent): each needs its own "on merge" comment. */
export const COMMENTED = `(b.source = 'listed' OR b.approval IS NOT NULL OR b.merge_consent = 1)`;
export const APPROVED_AT = `CASE WHEN ${COMMENTED} THEN b.approval_at ELSE b.created_at END`;
export const DEPLOYED_AT = `(SELECT value FROM meta WHERE key = 'pf52_deployed_at')`;

/** The owner's setup beside a bounty `b`: `auto` the one setup, `s` the card, `v` PayPal, `r` the repository switch from before PF59. */
export const OWNER_SETUP = `LEFT JOIN automatic_payment auto ON auto.github_id = b.poster_id
  LEFT JOIN pay_settings s ON s.github_id = b.poster_id
  LEFT JOIN paypal_vault v ON v.github_id = b.poster_id
  LEFT JOIN pay_repositories r ON r.github_id = b.poster_id AND r.repository = b.repository`;

/** Since when the owner allows automatic payment on `b`, or NULL. A switch from before PF59 keeps its date for its one exact reward. */
export const ALLOWED_SINCE = `CASE WHEN auto.github_id IS NOT NULL AND auto.on_at IS NULL THEN NULL
  WHEN ${COMMENTED} THEN CASE WHEN b.merge_consent = 1 AND ${APPROVAL_UNEDITED} AND julianday(b.approval_at) >= julianday(${DEPLOYED_AT}) THEN b.approval_at END
  WHEN auto.on_at IS NULL THEN r.on_at
  WHEN b.amount = r.limit_per_bounty AND julianday(r.on_at) < julianday(auto.on_at) THEN r.on_at ELSE auto.on_at END`;

export const STRIPE_MAXIMUM = 'COALESCE(auto.maximum, s.limit_per_bounty)';
export const PAYPAL_MAXIMUM = 'COALESCE(auto.maximum, v.limit_per_bounty)';
/** Before PF59 a repository's bounties were paid at one exact reward. NULL: any reward up to the maximum. */
export const EXACT_REWARD = (maximum: string): string => `CASE WHEN ${COMMENTED} OR auto.github_id IS NOT NULL THEN NULL ELSE COALESCE(r.limit_per_bounty, ${maximum}) END`;

/** Why this reward may not be paid automatically, or null when it may. The reward itself is never lowered. */
export function notAllowed(amount: number, maximum: number | null, exact: number | null): Extract<ChargeState, 'no-maximum' | 'reward-not-approved' | 'refused-over-limit'> | null {
  if (maximum === null) return 'no-maximum';
  if (exact !== null && amount !== exact) return 'reward-not-approved';
  return amount > maximum ? 'refused-over-limit' : null;
}

/** Set on a bounty merged before the owner's setting covered it: a later, higher maximum never reaches back to it. */
export const BEFORE_SETUP = 'before-setup';

export type Setup = { state: 'none' | 'confirm' | 'on' | 'off'; maximum: number | null };

/** none: no saved method. confirm: a method saved before PF59, and the one maximum not yet set. */
export async function setupOf(env: Env, githubId: number): Promise<Setup> {
  const row = await env.DB.prepare(`SELECT auto.github_id IS NOT NULL AS confirmed, auto.maximum, auto.on_at, s.payment_method IS NOT NULL OR v.payment_token IS NOT NULL AS saved
    FROM (SELECT ? AS github_id) o LEFT JOIN automatic_payment auto ON auto.github_id = o.github_id
    LEFT JOIN pay_settings s ON s.github_id = o.github_id LEFT JOIN paypal_vault v ON v.github_id = o.github_id`)
    .bind(githubId).first<{ confirmed: number; maximum: number | null; on_at: string | null; saved: number }>();
  if (row === null) return { state: 'none', maximum: null };
  return { state: row.saved === 0 ? 'none' : row.confirmed === 0 ? 'confirm' : row.on_at === null ? 'off' : 'on', maximum: row.maximum };
}

export const MAXIMUM_WORDS = 'Set the most one bounty may be paid automatically, in whole dollars from 1 to 100000.';
export const isMaximum = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= 100000;

/**
 * The owner sets the maximum, which turns automatic payment on. Changing it later keeps the date it went on. Run it before the
 * statement that saves a method: what was already merged above what the owner allowed until now is left for them to pay.
 */
export const setMaximum = (env: Env, githubId: number, maximum: number, now: number): Statement[] => [
  env.DB.prepare(`INSERT OR IGNORE INTO meta (key, value) SELECT 'merge_payment_off/' || b.id, '${BEFORE_SETUP}' FROM bounties b
    LEFT JOIN automatic_payment auto ON auto.github_id = b.poster_id LEFT JOIN pay_settings s ON s.github_id = b.poster_id LEFT JOIN paypal_vault v ON v.github_id = b.poster_id
    WHERE b.poster_id = ? AND (auto.github_id IS NOT NULL OR s.payment_method IS NOT NULL OR v.payment_token IS NOT NULL)
      AND b.amount > CASE WHEN auto.github_id IS NOT NULL THEN CASE WHEN auto.on_at IS NULL THEN 0 ELSE auto.maximum END
        WHEN v.payment_token IS NULL THEN COALESCE(s.limit_per_bounty, 0) WHEN s.payment_method IS NULL THEN v.limit_per_bounty
        ELSE MIN(COALESCE(s.limit_per_bounty, 0), v.limit_per_bounty) END
      AND EXISTS (SELECT 1 FROM pull_requests p WHERE p.bounty_id = b.id AND p.state = 'merged')
      AND NOT EXISTS (SELECT 1 FROM charges c WHERE c.bounty_id = b.id AND c.state IN ('paid', 'refunded', 'disputed'))`).bind(githubId),
  env.DB.prepare(`INSERT INTO automatic_payment (github_id, maximum, on_at) VALUES (?, ?, ?)
    ON CONFLICT (github_id) DO UPDATE SET maximum = excluded.maximum, on_at = COALESCE(automatic_payment.on_at, excluded.on_at)`).bind(githubId, maximum, new Date(now).toISOString())
];

/** Off: nothing is paid automatically on any bounty, and the switches from before PF59 go with it. The method stays saved. */
export const turnOff = (env: Env, githubId: number): Statement[] => [
  env.DB.prepare('INSERT INTO automatic_payment (github_id, maximum, on_at) VALUES (?, NULL, NULL) ON CONFLICT (github_id) DO UPDATE SET on_at = NULL').bind(githubId),
  env.DB.prepare('DELETE FROM pay_repositories WHERE github_id = ?').bind(githubId)
];
