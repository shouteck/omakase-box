import type { Env } from './github.js';

export type Rail = 'stripe' | 'paypal';
export type RailSettings = { stripe: boolean; paypal: boolean; rail: Rail | null; fallback: boolean; override?: Rail | null };

/**
 * Which saved method pays. One saved: that one. Both saved: the one in use (the stored choice, Stripe for old data with none),
 * and the other is used by itself only when the solver cannot receive through the one in use. A declined payment never
 * switches (the caller charges once). A payment whose owner comment says `via stripe` or `via paypal` is used as written.
 */
export function chooseRail(settings: RailSettings, ready?: { stripe: boolean; paypal: boolean }) {
  const saved_rails = (['stripe', 'paypal'] as const).filter(rail => settings[rail]);
  const chosen_rail = settings.override ?? (saved_rails.length === 1 ? saved_rails[0]! : saved_rails.length === 2 ? settings.rail ?? 'stripe' : settings.rail);
  // The stored fallback flag is no longer read: with both saved, falling back is always on.
  const fallback = settings.override == null && saved_rails.length === 2;
  const other = chosen_rail === 'stripe' ? 'paypal' : 'stripe';
  const selected_rail = chosen_rail !== null && fallback && ready !== undefined && !ready[chosen_rail] && settings[other] && ready[other] ? other : chosen_rail;
  return { saved_rails, chosen_rail, selected_rail, fallback, account_rail: settings.rail, override: settings.override ?? null };
}

/** The saved methods of an owner and the rail they chose, read once. No override: the caller adds it. */
export async function railSettingsOf(env: Env, githubId: number | null): Promise<Omit<RailSettings, 'override'>> {
  const row = await env.DB.prepare(`SELECT s.payment_method IS NOT NULL AS stripe, v.payment_token IS NOT NULL AS paypal, p.rail, COALESCE(p.fallback, 0) AS fallback
    FROM (SELECT ? AS github_id) a LEFT JOIN pay_settings s ON s.github_id = a.github_id LEFT JOIN paypal_vault v ON v.github_id = a.github_id LEFT JOIN payment_preferences p ON p.github_id = a.github_id`)
    .bind(githubId).first<{ stripe: number; paypal: number; rail: Rail | null; fallback: number }>();
  return { stripe: row?.stripe === 1, paypal: row?.paypal === 1, rail: row?.rail ?? null, fallback: row?.fallback === 1 };
}

export async function paymentRail(env: Env, githubId: number | null, override?: Rail | null, ready?: { stripe: boolean; paypal: boolean }) {
  return chooseRail({ ...(await railSettingsOf(env, githubId)), override: override ?? null }, ready);
}

/** A newly saved method becomes the one in use at once, so payments never wait for a choice. */
export function setRailInUse(env: Env, githubId: number, rail: Rail) {
  return env.DB.prepare(`INSERT INTO payment_preferences (github_id, rail, fallback) VALUES (?, ?, 0)
    ON CONFLICT (github_id) DO UPDATE SET rail = excluded.rail`).bind(githubId, rail);
}
