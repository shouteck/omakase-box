// What each due payment waits for, for the owner's Your page and the bounty's own page. Read-only: one set of reads for
// many bounties (four at most), then the same pure functions a charge run uses. Nothing here writes, claims or calls a provider.
import { ALLOWED_SINCE, APPROVED_AT, COMMENTED, OWNER_SETUP } from './automatic.js';
import { decisionOf, DUE_CONDITIONS, type DueRow, landedOf, type Merged, payeeOf, RECORDED, routeOf, type Route } from './charge.js';
import type { ChargeState } from './charge-words.js';
import type { Env } from './github.js';
import { landedWhere } from './payments.js';
import { paypalOn } from './paypal.js';
import { stripeOn } from './stripe.js';

export type Need = 'coming' | 'confirm' | 'declined' | 'choose' | 'pay';
export type NeedFacts = { need: Need; declined_by: 'card' | 'paypal' | null; declined_pays: boolean };

const CONFIRM: readonly string[] = ['owner-must-authenticate', 'owner-paying'];
const DECLINED: readonly string[] = ['declined', 'stripe-refused', 'provider-refused'];

type BountyRow = {
  id: string; amount: number; poster: string; poster_id: number; source: string; approval: string | null; approval_at: string | null; merge_rail: 'stripe' | 'paypal' | null;
  maximum: number; commented: number; on_at: string | null; customer_id: string | null; payment_method: string | null; payment_token: string | null;
  rail: 'stripe' | 'paypal' | null; fallback: number; held_state: string | null; held_method: string | null; held_provider: string | null; held_at: number | null; covered: number; recorded: number;
};
type PullRow = Merged & { bounty_id: string; state: string; head_sha: string | null; landing_check: string | null; head_on_default_at_sight: number | null; landed_ok: number };
type AcceptedRow = { bounty_id: string; pull_number: number; accepted_at: string };
type PayeeRow = { github_id: number; account_id: string | null; ready: number | null; ready_at: string | null; payer_id: string | null; at: number | null; kind: 'stripe' | 'paypal' };

/**
 * The need of each bounty in `ids`, which the caller has already checked are the owner's and due. A bounty that is not
 * covered by automatic payment, or whose facts cannot tell, is `pay` (or `declined` / `confirm` / `choose` when that is
 * what it says), never `coming`.
 */
export async function dueNeeds(env: Env, ids: readonly string[], now: number): Promise<Map<string, NeedFacts>> {
  const out = new Map<string, NeedFacts>();
  if (ids.length === 0) return out;
  const db = env.DB;
  const list = JSON.stringify(ids);
  const bounties = (await db.prepare(`SELECT b.id, b.amount, b.poster, b.poster_id, b.source, b.approval, ${APPROVED_AT} AS approval_at, b.merge_rail, auto.maximum, ${COMMENTED} AS commented,
      ${ALLOWED_SINCE} AS on_at, s.customer_id, s.payment_method, v.payment_token, p.rail, COALESCE(p.fallback, 0) AS fallback,
      c.state AS held_state, c.payment_method AS held_method, c.provider AS held_provider, c.at AS held_at,
      (${DUE_CONDITIONS}) AS covered, ${RECORDED('b.id')} AS recorded
    FROM bounties b ${OWNER_SETUP} LEFT JOIN payment_preferences p ON p.github_id = b.poster_id LEFT JOIN charges c ON c.bounty_id = b.id
    WHERE b.id IN (SELECT value FROM json_each(?))`).bind(list).all<BountyRow>()).results;
  if (bounties.length === 0) return out;
  const pulls = (await db.prepare(`SELECT bounty_id, number, author, author_id, merged_at, association, on_default, landing_sha, head_on_default_at_sight, state, head_sha, landing_check,
      ${landedWhere()} AS landed_ok FROM pull_requests WHERE bounty_id IN (SELECT value FROM json_each(?)) ORDER BY number`).bind(list).all<PullRow>()).results;
  const accepted = (await db.prepare('SELECT bounty_id, pull_number, accepted_at FROM acceptances WHERE bounty_id IN (SELECT value FROM json_each(?))').bind(list).all<AcceptedRow>()).results;
  const perBounty = bounties.map(row => {
    const own = pulls.filter(pull => pull.bounty_id === row.id);
    const commented = row.source === 'listed' || row.approval != null;
    const bounty = { source: row.source, poster: row.poster, poster_id: row.poster_id, approval: row.approval, approval_at: row.approval_at };
    const unknown = commented && row.approval_at !== null && own.some(pull => pull.state === 'merged' && pull.merged_at !== null && pull.merged_at > row.approval_at! && ((pull.on_default == null && pull.landing_sha == null) || pull.landing_check != null || pull.head_sha == null));
    const found = accepted.find(entry => entry.bounty_id === row.id) ?? null;
    const acceptedPull = found === null ? null : own.find(pull => pull.number === found.pull_number) ?? null;
    const landed = landedOf({
      bounty, commented, unknown, all: own.filter(pull => pull.landed_ok === 1), chosen: undefined,
      accepted: found === null ? null : { pull_number: found.pull_number, accepted_at: found.accepted_at },
      acceptedPull: acceptedPull === null ? null : { number: acceptedPull.number, author: acceptedPull.author, author_id: acceptedPull.author_id, association: acceptedPull.association, on_default: acceptedPull.on_default, landing_sha: acceptedPull.landing_sha ?? null, head_on_default_at_sight: acceptedPull.head_on_default_at_sight }
    });
    return { row, landed };
  });
  const authors = [...new Set(perBounty.filter(entry => entry.landed.length === 1 && entry.landed[0]!.author_id != null).map(entry => entry.landed[0]!.author_id!))];
  const payees = new Map<string, PayeeRow>();
  if (authors.length > 0) {
    const ids2 = JSON.stringify(authors);
    const found = (await db.prepare(`SELECT github_id, account_id, ready, ready_at, NULL AS payer_id, NULL AS at, 'stripe' AS kind FROM stripe_accounts WHERE github_id IN (SELECT value FROM json_each(?))
      UNION ALL SELECT github_id, NULL, NULL, NULL, payer_id, at, 'paypal' FROM paypal_accounts WHERE github_id IN (SELECT value FROM json_each(?))`).bind(ids2, ids2).all<PayeeRow>()).results;
    for (const entry of found) payees.set(`${entry.kind}/${entry.github_id}`, entry);
  }
  for (const { row, landed } of perBounty) {
    const author = landed.length === 1 ? landed[0]!.author_id ?? null : null;
    const stripe = author === null ? undefined : payees.get(`stripe/${author}`);
    const solver = author === null ? null : payeeOf(stripe === undefined ? null : { account_id: stripe.account_id!, ready: stripe.ready!, ready_at: stripe.ready_at }, landed, true);
    const paypal = landed.length === 1 && author !== null ? payees.get(`paypal/${author}`) : undefined;
    const paypalSolver = paypal === undefined ? null : { payer_id: paypal.payer_id!, at: paypal.at! };
    const route: Route | null = routeOf({
      row: { merge_rail: row.merge_rail, payment_method: row.payment_method, payment_token: row.payment_token }, landed, solver, paypalSolver,
      settings: { stripe: row.payment_method !== null, paypal: row.payment_token !== null, rail: row.rail, fallback: row.fallback === 1 },
      stripeOn: stripeOn(env), paypalOn: paypalOn(env)
    });
    const held = row.held_state === null ? null : { state: row.held_state as ChargeState, payment_method: row.held_method, provider: row.held_provider, at: row.held_at! };
    const need = needOf({ row, held, route, landed, solver, paypalSolver, now, covered: row.covered === 1, recorded: row.recorded === 1 });
    const declinedPays = need.need === 'declined' && replacementPays({ row, held, landed, solver, paypalSolver, now, provider: need.declined_by!, recorded: row.recorded === 1 });
    out.set(row.id, { ...need, declined_pays: declinedPays });
  }
  return out;
}

/** The need, in the order that decides it. Pure: the caller read the facts. */
export function needOf(p: { row: BountyRow; held: { state: ChargeState; payment_method: string | null; provider: string | null; at: number } | null; route: Route | null; landed: readonly Merged[]; solver: { account_id: string; ready: boolean } | null; paypalSolver: { payer_id: string; at: number } | null; now: number; covered: boolean; recorded: boolean }): { need: Need; declined_by: 'card' | 'paypal' | null } {
  const { row, held, route } = p;
  if (held !== null && CONFIRM.includes(held.state)) return { need: 'confirm', declined_by: null };
  if (held?.state === 'charging') return { need: 'coming', declined_by: null };
  // The run no longer tries this bounty: a disconnected solver ends automatic payment for it (TERMINAL_SOLVER in charge.ts). The owner pays by click after they connect.
  if (held?.state === 'solver-disconnected') return { need: 'pay', declined_by: null };
  if (p.landed.length > 1) return { need: 'choose', declined_by: null };
  if (route !== null && held !== null && DECLINED.includes(held.state) && held.payment_method === route.method) return { need: 'declined', declined_by: route.usePayPal ? 'paypal' : 'card' };
  if (p.covered && route !== null) {
    const dueRow = { id: row.id, amount: row.amount, poster: row.poster, poster_id: row.poster_id, merge_rail: row.merge_rail, commented: row.commented, on_at: row.on_at, customer_id: row.customer_id, payment_method: row.payment_method, payment_token: row.payment_token, maximum: row.maximum } as DueRow;
    const decision = decisionOf({ row: dueRow, route, landed: p.landed, solver: p.solver, paypalSolver: p.paypalSolver, recorded: p.recorded, held, now: p.now });
    if (decision === 'held' || decision.act === 'charge') return { need: 'coming', declined_by: null };
  }
  return { need: 'pay', declined_by: null };
}

/** Whether a new card (or PayPal) would make this declined payment come by itself: automatic payment covers it, and the decision with the new method is a charge. Pure. */
export function replacementPays(p: { row: BountyRow; held: { state: ChargeState; payment_method: string | null; provider: string | null; at: number } | null; landed: readonly Merged[]; solver: { account_id: string; ready: boolean } | null; paypalSolver: { payer_id: string; at: number } | null; now: number; provider: 'card' | 'paypal'; recorded: boolean }): boolean {
  const { row, landed } = p;
  if (row.covered !== 1) return false;
  const paypalReady = p.paypalSolver !== null && Number.isFinite(p.paypalSolver.at) && landed.length === 1 && p.paypalSolver.at <= Date.parse(landed[0]!.merged_at);
  const route: Route = { method: 'replacement', useStripe: p.provider === 'card' && p.solver?.ready === true, usePayPal: p.provider === 'paypal' && paypalReady };
  if (!route.useStripe && !route.usePayPal) return false;
  const dueRow = { id: row.id, amount: row.amount, poster: row.poster, poster_id: row.poster_id, merge_rail: row.merge_rail, commented: row.commented, on_at: row.on_at, customer_id: row.customer_id, payment_method: row.payment_method, payment_token: row.payment_token, maximum: row.maximum } as DueRow;
  const decision = decisionOf({ row: dueRow, route, landed, solver: p.solver, paypalSolver: p.paypalSolver, recorded: p.recorded, held: p.held, now: p.now });
  return decision !== 'held' && decision.act === 'charge';
}
