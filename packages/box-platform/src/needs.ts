// What each due payment waits for, for the owner's Your page and the bounty's own page. Read-only: one set of reads for
// many bounties (four at most), then the same pure functions a charge run uses. Nothing here writes, claims or calls a provider.
import { ALLOWED_SINCE, APPROVED_AT, COMMENTED, OWNER_SETUP } from './automatic.js';
import { decisionOf, DUE_CONDITIONS, type DueRow, landedOf, type Merged, payeeOf, RECORDED, routeOf, type Route } from './charge.js';
import type { ChargeState } from './charge-words.js';
import type { Env } from './github.js';
import { KEPT, SINCE } from './merge-counts.js';
import { stripeOn } from './stripe.js';

export type Need = 'coming' | 'confirm' | 'declined' | 'choose' | 'pay';
export type NeedFacts = { need: Need; declined_by: 'card' | null; declined_pays: boolean };

const CONFIRM: readonly string[] = ['owner-must-authenticate', 'owner-paying'];
const DECLINED: readonly string[] = ['declined', 'stripe-refused', 'provider-refused'];

type BountyRow = {
  id: string; amount: number; poster: string; poster_id: number; source: string; approval: string | null; approval_at: string | null;
  maximum: number; commented: number; on_at: string | null; customer_id: string | null; payment_method: string | null;
  held_state: string | null; held_method: string | null; held_provider: string | null; held_at: number | null; covered: number; recorded: number;
  since: string | null; kept: number;
};
type PullRow = Merged & { bounty_id: string; state: string; head_sha: string | null; landing_check: string | null };
type AcceptedRow = { bounty_id: string; pull_number: number; accepted_at: string };
type PayeeRow = { github_id: number; account_id: string; ready: number; ready_at: string | null };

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
  const bounties = (await db.prepare(`SELECT b.id, b.amount, b.poster, b.poster_id, b.source, b.approval, ${APPROVED_AT} AS approval_at, auto.maximum, ${COMMENTED} AS commented,
      ${ALLOWED_SINCE} AS on_at, s.customer_id, s.payment_method,
      c.state AS held_state, c.payment_method AS held_method, c.provider AS held_provider, c.at AS held_at,
      (${DUE_CONDITIONS}) AS covered, ${RECORDED('b.id')} AS recorded, ${SINCE} AS since, ${KEPT('b.id')} AS kept
    FROM bounties b ${OWNER_SETUP} LEFT JOIN charges c ON c.bounty_id = b.id
    WHERE b.id IN (SELECT value FROM json_each(?))`).bind(list).all<BountyRow>()).results;
  if (bounties.length === 0) return out;
  const pulls = (await db.prepare(`SELECT bounty_id, number, author, author_id, merged_at, association, on_default, landing_sha, head_on_default_at_sight, pushed, pushed_new, state, head_sha, landing_check FROM pull_requests WHERE bounty_id IN (SELECT value FROM json_each(?)) ORDER BY number`).bind(list).all<PullRow>()).results;
  const accepted = (await db.prepare('SELECT bounty_id, pull_number, accepted_at FROM acceptances WHERE bounty_id IN (SELECT value FROM json_each(?))').bind(list).all<AcceptedRow>()).results;
  const perBounty = bounties.map(row => {
    const own = pulls.filter(pull => pull.bounty_id === row.id);
    const commented = row.source === 'listed' || row.approval != null;
    const bounty = { source: row.source, poster: row.poster, poster_id: row.poster_id, approval: row.approval, approval_at: row.approval_at };
    const unknown = commented && row.approval_at !== null && own.some(pull => pull.state === 'merged' && pull.merged_at !== null && pull.merged_at > row.approval_at! && ((pull.on_default == null && pull.landing_sha == null) || pull.landing_check != null || pull.head_sha == null));
    const found = accepted.find(entry => entry.bounty_id === row.id) ?? null;
    const acceptedPull = found === null ? null : own.find(pull => pull.number === found.pull_number) ?? null;
    const landed = landedOf({
      bounty, commented, unknown, merged: own.filter(pull => pull.state === 'merged'), since: row.since, kept: row.kept === 1, chosen: undefined,
      accepted: found === null ? null : { pull_number: found.pull_number, accepted_at: found.accepted_at },
      acceptedPull: acceptedPull === null ? null : { number: acceptedPull.number, author: acceptedPull.author, author_id: acceptedPull.author_id, association: acceptedPull.association, on_default: acceptedPull.on_default, landing_sha: acceptedPull.landing_sha ?? null, head_on_default_at_sight: acceptedPull.head_on_default_at_sight ?? null }
    });
    return { row, landed };
  });
  const authors = [...new Set(perBounty.filter(entry => entry.landed.length === 1 && entry.landed[0]!.author_id != null).map(entry => entry.landed[0]!.author_id!))];
  const payees = new Map<number, PayeeRow>();
  if (authors.length > 0) {
    const found = (await db.prepare('SELECT github_id, account_id, ready, ready_at FROM stripe_accounts WHERE github_id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(authors)).all<PayeeRow>()).results;
    for (const entry of found) payees.set(entry.github_id, entry);
  }
  for (const { row, landed } of perBounty) {
    const author = landed.length === 1 ? landed[0]!.author_id ?? null : null;
    const stripe = author === null ? undefined : payees.get(author);
    const solver = author === null ? null : payeeOf(stripe === undefined ? null : { account_id: stripe.account_id, ready: stripe.ready, ready_at: stripe.ready_at }, landed, true);
    const route = routeOf({ row, solver, stripeOn: stripeOn(env) });
    const held = row.held_state === null ? null : { state: row.held_state as ChargeState, payment_method: row.held_method, provider: row.held_provider, at: row.held_at! };
    const need = needOf({ row, held, route, landed, solver, now, covered: row.covered === 1, recorded: row.recorded === 1 });
    const declinedPays = need.need === 'declined' && replacementPays({ row, held, landed, solver, now, recorded: row.recorded === 1 });
    out.set(row.id, { ...need, declined_pays: declinedPays });
  }
  return out;
}

/** The need, in the order that decides it. Pure: the caller read the facts. */
export function needOf(p: { row: BountyRow; held: { state: ChargeState; payment_method: string | null; provider: string | null; at: number } | null; route: Route | null; landed: readonly Merged[]; solver: { account_id: string; ready: boolean } | null; now: number; covered: boolean; recorded: boolean }): { need: Need; declined_by: 'card' | null } {
  const { row, held, route } = p;
  if (held !== null && CONFIRM.includes(held.state)) return { need: 'confirm', declined_by: null };
  if (held?.state === 'charging') return { need: 'coming', declined_by: null };
  // The run no longer tries this bounty: a disconnected solver ends automatic payment for it (TERMINAL_SOLVER in charge.ts). The owner pays by click after they connect.
  if (held?.state === 'solver-disconnected') return { need: 'pay', declined_by: null };
  if (p.landed.length > 1) return { need: 'choose', declined_by: null };
  if (route !== null && held !== null && DECLINED.includes(held.state) && held.payment_method === route.method) return { need: 'declined', declined_by: 'card' };
  if (p.covered && route !== null) {
    const dueRow = { id: row.id, amount: row.amount, poster: row.poster, poster_id: row.poster_id, commented: row.commented, on_at: row.on_at, customer_id: row.customer_id, payment_method: row.payment_method, maximum: row.maximum } as DueRow;
    const decision = decisionOf({ row: dueRow, route, landed: p.landed, solver: p.solver, recorded: p.recorded, held, now: p.now });
    if (decision === 'held' || decision.act === 'charge') return { need: 'coming', declined_by: null };
  }
  return { need: 'pay', declined_by: null };
}

/** Whether a new card would make this declined payment come by itself: automatic payment covers it, and the decision with the new card is a charge. Pure. */
export function replacementPays(p: { row: BountyRow; held: { state: ChargeState; payment_method: string | null; provider: string | null; at: number } | null; landed: readonly Merged[]; solver: { account_id: string; ready: boolean } | null; now: number; recorded: boolean }): boolean {
  const { row, landed } = p;
  if (row.covered !== 1 || p.solver?.ready !== true) return false;
  const route: Route = { method: 'replacement', useStripe: true };
  const dueRow = { id: row.id, amount: row.amount, poster: row.poster, poster_id: row.poster_id, commented: row.commented, on_at: row.on_at, customer_id: row.customer_id, payment_method: row.payment_method, maximum: row.maximum } as DueRow;
  const decision = decisionOf({ row: dueRow, route, landed, solver: p.solver, recorded: p.recorded, held: p.held, now: p.now });
  return decision !== 'held' && decision.act === 'charge';
}
