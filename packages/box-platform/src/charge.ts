// Pay on merge (PF11): whether a merge starts a charge, and what happened. decide()
// is the whole rule and calls nothing. The board never holds money: a direct charge
// goes from the owner's saved card to the solver's own Stripe account. The payee is
// enforced here and nowhere else; Stripe would accept any (K46). What an owner allows,
// and up to how much, is automatic.ts's.
import { MINIMUM_REWARD_USD } from '../../box-bounty/format.js';
import { ALLOWED_SINCE, APPROVED_AT, BEFORE_SETUP, COMMENTED, DEPLOYED_AT, notAllowed, ON_MERGE_AT, OWNER_SETUP } from './automatic.js';
import { CHARGE_WORDS, chargeWords, type ChargeState } from './charge-words.js';
import { BudgetSpent, type Env, GitHub, GitHubUnavailable } from './github.js';
import { landedWhere, notCounted, paymentCommentsCurrent, type MergedPull } from './payments.js';
import { errorCode, errorWords, isCardError, stripe, StripeUnavailable, stripeOn } from './stripe.js';
import { paypalOn, PayPalUnavailable } from './paypal.js';
import { readPaymentComments } from './payment-comment.js';
import { chargeVault } from './paypal-pay.js';
import { setupLinks } from './payment-setup.js';
import { chooseRail, paymentRail, railSettingsOf, type Rail, type RailSettings } from './payment-rail.js';
import { getMeta, getMetas, REWARD_CHANGED, setMeta } from './store.js';
import { acceptedOf } from './accept.js';

/** Nothing can change these by trying again. Everything else is looked at again when its facts change. */
const SETTLED: readonly ChargeState[] = ['paid', 'refunded', 'disputed'];
/** A solver who cannot be paid now (not ready, or disconnected): automatic payment for the bounty ends, as the owner decided. */
export const TERMINAL_SOLVER: readonly ChargeState[] = ['solver-not-ready', 'solver-disconnected'];
const STALE_CLAIM_MS = 120000;

export type Merged = MergedPull & { author_id: number | null };
export type ChargeRow = { state: ChargeState; payment_method: string | null; at: number };
export type ChargeFacts = {
  amount: number;
  poster: string;
  poster_id?: number | null;
  landed: readonly Merged[];
  /** Since when the poster allows automatic payment here, with the poster's GitHub id matched. Null: not allowed. */
  on_at: string | null;
  /** `limit`: the poster's maximum for one bounty. Null: never set. */
  card: { payment_method: string; customer: string; limit: number | null } | null;
  /** The account tied to the merged author's GitHub id. Never read from anything a solver wrote. */
  solver: { account_id: string; ready: boolean } | null;
  /** The owner has already said they paid, by hand. */
  recorded: boolean;
  row: ChargeRow | null;
  commented?: boolean;
};

export type Decision =
  | { act: 'nothing' }
  | { act: 'settle'; state: ChargeState; pull: Merged | null }
  | { act: 'charge'; pull: Merged; account: string; card: NonNullable<ChargeFacts['card']> };

/** The order is the rule: the first that applies decides. */
export function decide(facts: ChargeFacts, now: number): Decision {
  const { row, card } = facts;
  if (row !== null && SETTLED.includes(row.state)) return { act: 'nothing' };
  if (row?.state === 'owner-must-authenticate' || row?.state === 'owner-paying') return { act: 'nothing' }; // Never again off-session: the owner finishes it or it stands.
  if (row?.state === 'charging' && now - row.at < STALE_CLAIM_MS) return { act: 'nothing' };
  if (facts.amount <= 0 || facts.landed.length === 0 || facts.on_at === null || card === null || facts.recorded) return { act: 'nothing' };
  if (facts.landed.length > 1) return { act: 'settle', state: 'owner-decides', pull: null };
  const pull = facts.landed[0]!;
  if (facts.commented ? Date.parse(pull.merged_at) <= Date.parse(facts.on_at) : Date.parse(pull.merged_at) < Date.parse(facts.on_at)) return { act: 'nothing' }; // Turning it on never charges an old merge.
  if (notCounted(pull, facts.poster, facts.poster_id) !== null) return { act: 'settle', state: 'not-counted', pull };
  const refused = notAllowed(facts.amount, card.limit);
  if (refused !== null) return { act: 'settle', state: refused, pull };
  if (facts.solver === null || !facts.solver.ready) return { act: 'settle', state: 'solver-not-ready', pull };
  if ((row?.state === 'declined' || row?.state === 'stripe-refused' || row?.state === 'provider-refused') && row.payment_method === card.payment_method) return { act: 'nothing' }; // The same card gives the same answer: a new card is a new attempt.
  return { act: 'charge', pull, account: facts.solver.account_id, card };
}

const keyOf = (bounty: string, pull: number, card: string): string => `pf11/${bounty}/${pull}/${card}`;

type Attempt = { state: ChargeState; payment_intent: string | null };

/** Whether this account can be charged now, and a payment already on it answers first, so a lost key cannot charge twice. Null: nothing stands in the way. */
async function lookFirst(env: Env, bounty: string, account: string): Promise<Attempt | null> {
  const about = await stripe(env, 'GET', `/v1/accounts/${account}`);
  if (about.status === 403 || about.status === 404) return { state: 'solver-disconnected', payment_intent: null }; // Stripe: 403 is no access to the account, 404 no such account; 401 never gets here (StripeUnavailable).
  if (about.json['charges_enabled'] !== true) return { state: 'solver-not-ready', payment_intent: null };
  const found = await stripe(env, 'GET', `/v1/payment_intents/search?query=${encodeURIComponent(`metadata['bounty']:'${bounty}' AND status:'succeeded'`)}&limit=20`, undefined, { account });
  if (found.status === 403) return { state: 'solver-disconnected', payment_intent: null };
  // Only a payment this platform made counts: a solver can put any metadata on a payment of their own.
  const existing = Array.isArray(found.json['data']) ? (found.json['data'] as { id?: string; application?: unknown }[]).find(entry => typeof entry.application === 'string') : undefined;
  return existing?.id === undefined ? null : { state: 'paid', payment_intent: existing.id };
}

/** The calls, once decide() said to charge. */
async function attempt(env: Env, bounty: string, amount: number, decision: Extract<Decision, { act: 'charge' }>, allowCharge: boolean): Promise<Attempt> {
  const { account, card, pull } = decision;
  const on = { account };
  const first = await lookFirst(env, bounty, account);
  if (!allowCharge) return first?.state === 'paid' ? first : { state: 'charging', payment_intent: null };
  if (first !== null) return first;
  if (card.customer === '') return { state: 'charging', payment_intent: null };
  const key = keyOf(bounty, pull.number, card.payment_method);
  const clone = await stripe(env, 'POST', '/v1/payment_methods', { customer: card.customer, payment_method: card.payment_method }, { ...on, idempotency: `${key}/clone` });
  if (clone.status === 403) return { state: 'solver-disconnected', payment_intent: null };
  if (clone.status !== 200 || typeof clone.json['id'] !== 'string') return { state: isCardError(clone) ? 'declined' : 'stripe-refused', payment_intent: null };
  const paid = await stripe(env, 'POST', '/v1/payment_intents', {
    amount: String(amount * 100), currency: 'usd', payment_method: clone.json['id'], confirm: 'true', off_session: 'true',
    'metadata[bounty]': bounty, 'metadata[pull_request]': String(pull.number)
  }, { ...on, idempotency: key });
  if (paid.status === 200) return { state: paid.json['status'] === 'succeeded' ? 'paid' : 'charging', payment_intent: typeof paid.json['id'] === 'string' ? paid.json['id'] : null };
  if (paid.status === 403) return { state: 'solver-disconnected', payment_intent: null };
  const error = paid.json['error'] as { payment_intent?: { id?: unknown } } | undefined;
  const intent = typeof error?.payment_intent?.id === 'string' ? error.payment_intent.id : null;
  return { state: !isCardError(paid) ? 'stripe-refused' : errorCode(paid) === 'authentication_required' ? 'owner-must-authenticate' : 'declined', payment_intent: intent };
}

/** The owner's word that they paid by hand, from the tool's record, their page or their comment. `id` is SQL. */
export const RECORDED = (id: string): string => `EXISTS (SELECT 1 FROM events WHERE bounty_id = ${id} AND type = 'paid' AND withdrawn = 0 UNION SELECT 1 FROM paid_clicks WHERE bounty_id = ${id} AND withdrawn = 0)`;
const isRecorded = async (env: Env, id: string): Promise<boolean> => await env.DB.prepare(`SELECT 1 FROM bounties b WHERE b.id = ? AND ${RECORDED('b.id')}`).bind(id).first() !== null;

/**
 * Asked just before an automatic charge: the issue's comments are read now, so a payment the owner made by hand and has
 * just recorded there stops it. GitHub not answering is not a yes: the charge waits for the next look.
 */
async function stillUnpaid(env: Env, id: string, inFlight = false): Promise<boolean> {
  const at = await env.DB.prepare('SELECT repository, issue_number FROM bounties WHERE id = ?').bind(id).first<{ repository: string; issue_number: number }>();
  if (at === null) return false;
  const github = new GitHub(env, true);
  try {
    return await readPaymentComments(env, github, id, at.repository, at.issue_number, inFlight) && !await isRecorded(env, id);
  } catch (error) {
    if (error instanceof BudgetSpent || error instanceof GitHubUnavailable) return false;
    throw error;
  } finally { await github.settle(); }
}

const CHARGES_PER_RUN = 1; // Workers Free: a charge is five calls to Stripe, and this runs every minute.

const APPROVED_AMOUNT = `CASE WHEN ${COMMENTED} THEN b.approved_amount ELSE b.amount END`;
const APPROVED = `(COALESCE(b.approval, '') != 'pending' AND (NOT ${COMMENTED} OR (${APPROVED_AT} IS NOT NULL AND b.amount = ${APPROVED_AMOUNT})))`;
/** PF63: while the issue says another reward than the one promised, nothing is charged on merge. */
const REWARD_AGREES = `${REWARD_CHANGED} IS NULL`;
/** The conditions of a due charge that do not depend on the charge row: DUE and the owner's Your page both use them, so they are never copied. Joins: bounties b, OWNER_SETUP (auto, s, v). */
export const DUE_CONDITIONS = `b.amount > 0 AND (s.payment_method IS NOT NULL OR v.payment_token IS NOT NULL) AND ${ALLOWED_SINCE} IS NOT NULL
    AND ${APPROVED} AND ${REWARD_AGREES}
    AND NOT EXISTS (SELECT 1 FROM meta WHERE key = 'merge_payment_off/' || b.id)
    AND (NOT ${COMMENTED} OR ${paymentCommentsCurrent})
    AND (EXISTS (SELECT 1 FROM pull_requests p WHERE p.bounty_id = b.id AND ${landedWhere('p')} AND julianday(p.merged_at) >= julianday(${DEPLOYED_AT}))
      OR EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = b.id AND julianday(a.accepted_at) >= julianday(${DEPLOYED_AT})))`;
/** Only merged, rewarded bounties whose poster, by GitHub id, allows automatic payment on them. */
const DUE = `SELECT b.id, b.amount, b.poster, b.poster_id, b.merge_rail, auto.maximum, ${COMMENTED} AS commented, ${ALLOWED_SINCE} AS on_at, s.customer_id, s.payment_method, v.payment_token
  FROM bounties b
  ${OWNER_SETUP}
  LEFT JOIN charges c ON c.bounty_id = b.id
  WHERE ${DUE_CONDITIONS}
    AND (c.state IS NULL OR c.state NOT IN ('paid', 'refunded', 'disputed', 'owner-must-authenticate', 'owner-paying', 'solver-not-ready', 'solver-disconnected'))
    AND (c.at IS NULL OR c.at <= ?)
  ORDER BY c.at IS NOT NULL, c.at, b.id LIMIT ?`;
export type DueRow = { id: string; amount: number; poster: string; poster_id: number; merge_rail: Rail | null; commented: number; on_at: string; customer_id: string | null; payment_method: string | null; payment_token: string | null; maximum: number };

const LOOK_AGAIN_MS = 300000; // A state that may change is looked at this often, never faster.

async function retryMergeAllowed(env: Env, id: string, number: number, account: string, provider: string | null): Promise<boolean> {
  const row = await env.DB.prepare(`SELECT ${ALLOWED_SINCE} AS consent_at, ${COMMENTED} AS commented, ${DEPLOYED_AT} AS deployed_at, COALESCE(p.merged_at, a.accepted_at) AS merged_at,
    t.account_id, t.ready, t.ready_at, a.payer_id, a.at AS paypal_at FROM bounties b
    JOIN pull_requests p ON p.bounty_id = b.id AND p.number = ?
    LEFT JOIN acceptances a ON a.bounty_id = b.id AND a.pull_number = p.number
    ${OWNER_SETUP}
    LEFT JOIN stripe_accounts t ON t.github_id = p.author_id LEFT JOIN paypal_accounts a ON a.github_id = p.author_id WHERE b.id = ? AND ${REWARD_AGREES}`).bind(number, id).first<{
      consent_at: string | null; commented: number; deployed_at: string | null; merged_at: string | null;
      account_id: string | null; ready: number | null; ready_at: string | null; payer_id: string | null; paypal_at: number | null;
    }>();
  if (row === null || row.consent_at === null || row.deployed_at === null || row.merged_at === null) return false;
  const merged = Date.parse(row.merged_at);
  if (!(merged >= Date.parse(row.deployed_at)) || !(row.commented === 1 ? merged > Date.parse(row.consent_at) : merged >= Date.parse(row.consent_at))) return false;
  return provider === 'paypal' ? row.payer_id === account && row.paypal_at !== null && Number.isFinite(row.paypal_at) && row.paypal_at <= merged
    : row.account_id === account && row.ready === 1 && row.ready_at !== null && Date.parse(row.ready_at) <= merged;
}

/** Whether the first try did pay: then the provider's payment is the record, whatever a comment says. */
async function alreadyPaid(env: Env, id: string, account: string, provider: string | null): Promise<boolean> {
  if (provider === 'paypal') return false;
  try { return (await lookFirst(env, id, account))?.state === 'paid'; } catch (error) { if (error instanceof StripeUnavailable) return false; throw error; }
}

async function reconcileCharge(env: Env, now: number): Promise<boolean> {
  const held = await env.DB.prepare(`SELECT c.bounty_id, c.pull_number, c.solver, c.account_id, c.amount, c.payment_method, c.provider, c.origin, c.at, s.customer_id
    FROM charges c LEFT JOIN pay_settings s ON s.github_id = (SELECT poster_id FROM bounties WHERE id = c.bounty_id) AND s.payment_method = c.payment_method
    WHERE c.state = 'charging' AND c.at <= ? AND c.pull_number IS NOT NULL AND c.solver IS NOT NULL AND c.account_id IS NOT NULL
      AND c.amount > 0 AND c.payment_method IS NOT NULL AND ((c.provider = 'paypal' AND ?) OR (c.provider IS NULL AND ?))
      AND NOT ${RECORDED('c.bounty_id')}
    ORDER BY c.at, c.bounty_id LIMIT 1`).bind(now - STALE_CLAIM_MS, paypalOn(env) ? 1 : 0, stripeOn(env) ? 1 : 0).first<{
      bounty_id: string; pull_number: number; solver: string; account_id: string; amount: number; payment_method: string; provider: string | null; origin: string | null; at: number; customer_id: string | null;
    }>();
  if (held === null) return false;
  // A bounty off the board keeps its charge row: what was started is still looked up, and nothing new is taken.
  const onBoard = await env.DB.prepare('SELECT 1 AS yes FROM bounties WHERE id = ?').bind(held.bounty_id).first() !== null;
  const asked = held.origin === 'agent' || held.origin === 'owner';
  const allowCharge = onBoard && (asked || (await retryMergeAllowed(env, held.bounty_id, held.pull_number, held.account_id, held.provider)
    && (await alreadyPaid(env, held.bounty_id, held.account_id, held.provider) || await stillUnpaid(env, held.bounty_id, true))));
  const pull: Merged = { number: held.pull_number, author: held.solver, author_id: null, merged_at: '', association: null, on_default: null };
  if (held.provider === 'paypal') {
    try { await chargeVault(env, held.bounty_id, held.amount, pull, held.account_id, held.payment_method, held.at, now, 'merge', allowCharge); }
    catch (error) { if (!(error instanceof PayPalUnavailable)) throw error; }
  } else await chargeStripe(env, held.bounty_id, held.amount, { act: 'charge', pull, account: held.account_id,
    card: { payment_method: held.payment_method, customer: held.customer_id ?? '', limit: held.amount } }, held.at, now, 'merge', allowCharge);
  return allowCharge;
}

export type Payee = { account_id: string; ready: boolean } | null;
type BountyFacts = { source: string; poster: string; poster_id: number | null; approval: string | null; approval_at: string | null };

/** The solutions owed, from what payeeFacts reads. Pure: no reads or writes. `unknown`: a merged pull request's landing is not yet known. */
export function landedOf(p: { bounty: BountyFacts | null; commented: boolean; all: readonly Merged[]; unknown: boolean; accepted: { pull_number: number; accepted_at: string } | null; acceptedPull: Omit<Merged, 'merged_at'> | null; chosen: string | undefined }): readonly Merged[] {
  const { bounty, commented, all, unknown, accepted, acceptedPull, chosen } = p;
  let eligible = commented && bounty != null ? all.filter(pull => bounty.approval !== 'pending' && bounty.approval_at !== null && Date.parse(pull.merged_at) > Date.parse(bounty.approval_at) && notCounted(pull, bounty.poster, bounty.poster_id) === null) : all;
  if (commented && bounty != null && unknown) eligible = [];
  // PF71: an accepted solution is the one owed, whatever its state now (merged, open or closed unmerged), dated by its acceptance.
  return accepted !== null ? (acceptedPull === null ? [] : [{ ...acceptedPull, author_id: acceptedPull.author_id ?? null, merged_at: accepted.accepted_at }])
    : chosen === undefined ? eligible : all.filter(pull => pull.author.toLowerCase() === chosen.toLowerCase()).slice(-1);
}

/** The account a landed solution's author can be paid into, and whether it is ready for this charge. Pure. */
export function payeeOf(row: { account_id: string; ready: number; ready_at: string | null } | null, landed: readonly Merged[], forMerge: boolean): Payee {
  return row === null ? null : { account_id: row.account_id, ready: row.ready === 1 && (!forMerge || (row.ready_at !== null && Date.parse(row.ready_at) <= Date.parse(landed[0]!.merged_at))) };
}

/**
 * Who a payment on this bounty goes to. Without `chosen`, the merge decides (one landed pull request). With `chosen`, the
 * owner's choice (PF32): on a listed bounty any linked pull request's author, merged or not; on a posted bounty one of
 * the landed ones. The rest of the rule (connected, ready, not self-dealt) is unchanged. Shared by the machine and the owner's click.
 */
export async function payeeFacts(env: Env, id: string, chosen?: string, forMerge = false): Promise<Pick<ChargeFacts, 'landed' | 'solver' | 'recorded' | 'poster_id'>> {
  const db = env.DB;
  const bounty = await db.prepare(`SELECT source, poster, poster_id, approval, ${APPROVED_AT} AS approval_at FROM bounties b WHERE id = ?`).bind(id).first<BountyFacts>();
  const listed = chosen !== undefined && bounty?.source === 'listed';
  const commented = forMerge && (bounty?.source === 'listed' || bounty?.approval != null);
  const all = (await db.prepare(`SELECT number, author, author_id, merged_at, association, on_default, landing_sha FROM pull_requests WHERE bounty_id = ? AND ${listed ? '1 = 1' : landedWhere()} ORDER BY number`).bind(id).all<Merged>()).results;
  let unknown = false;
  if (commented && bounty != null) {
    unknown = await db.prepare(`SELECT 1 FROM pull_requests WHERE bounty_id = ? AND state = 'merged' AND merged_at > ?
      AND ((on_default IS NULL AND landing_sha IS NULL) OR landing_check IS NOT NULL OR head_sha IS NULL) LIMIT 1`).bind(id, bounty.approval_at).first() !== null;
  }
  const accepted = chosen === undefined ? await acceptedOf(env, id) : null;
  const acceptedPull = accepted === null ? null : await db.prepare(`SELECT number, author, author_id, association, on_default, landing_sha, head_on_default_at_sight FROM pull_requests
    WHERE bounty_id = ? AND number = ?`).bind(id, accepted.pull_number).first<Omit<Merged, 'merged_at'>>();
  const landed = landedOf({ bounty, commented, all, unknown, accepted, acceptedPull, chosen });
  const authorId = landed.length === 1 ? landed[0]!.author_id : null;
  const solver = authorId === null ? null : payeeOf(await db.prepare('SELECT account_id, ready, ready_at FROM stripe_accounts WHERE github_id = ?').bind(authorId).first<{ account_id: string; ready: number; ready_at: string | null }>(), landed, forMerge);
  return { landed, solver, recorded: await isRecorded(env, id), poster_id: bounty?.poster_id ?? null };
}

/** Which saved method a due charge pays from, given the solver's readiness and the owner's rail. Pure. null: no method, or its provider is off. */
export type Route = { method: string; useStripe: boolean; usePayPal: boolean };
export function routeOf(p: { row: Pick<DueRow, 'merge_rail' | 'payment_method' | 'payment_token'>; landed: readonly Merged[]; solver: Payee; paypalSolver: { payer_id: string; at: number } | null; settings: Omit<RailSettings, 'override'>; stripeOn: boolean; paypalOn: boolean }): Route | null {
  const { row, landed, solver, paypalSolver } = p;
  const paypalReady = paypalSolver !== null && Number.isFinite(paypalSolver.at) && paypalSolver.at <= Date.parse(landed[0]!.merged_at);
  const rails = chooseRail({ ...p.settings, override: row.merge_rail ?? null }, { stripe: solver?.ready === true, paypal: paypalReady });
  const useStripe = rails.selected_rail === 'stripe' && p.stripeOn && row.payment_method !== null && solver?.ready === true;
  const usePayPal = rails.selected_rail === 'paypal' && p.paypalOn && row.payment_token !== null && paypalReady;
  const method = rails.selected_rail === 'paypal' ? row.payment_token : row.payment_method;
  if (method === null || (rails.selected_rail === 'stripe' ? !p.stripeOn : !p.paypalOn)) return null;
  return { method, useStripe, usePayPal };
}

/** The charge decision for a routed due bounty, or 'held' while a charge with another method is running. Pure. */
export function decisionOf(p: { row: DueRow; route: Route; landed: readonly Merged[]; solver: Payee; paypalSolver: { payer_id: string } | null; recorded: boolean; held: (ChargeRow & { provider: string | null }) | null; now: number }): Decision | 'held' {
  const { row, route, held } = p;
  if (held?.state === 'charging' && (held.payment_method !== route.method || (held.provider === 'paypal') !== route.usePayPal)) return 'held';
  return decide({
    amount: row.amount, poster: row.poster, poster_id: row.poster_id, landed: p.landed, on_at: row.on_at,
    card: { payment_method: route.method, customer: row.customer_id ?? '', limit: row.maximum },
    solver: route.usePayPal ? { account_id: p.paypalSolver!.payer_id, ready: true } : route.useStripe ? p.solver : null,
    recorded: p.recorded, row: held, commented: row.commented === 1
  }, p.now);
}

/** Automatic payment is allowed and a merge landed: start what is due. Returns how many were looked at. */
export async function settleCharges(env: Env): Promise<number> {
  if (!stripeOn(env) && !paypalOn(env)) return 0;
  const db = env.DB;
  const now = env.now?.() ?? Date.now();
  await closeRecordedPages(env, now);
  if (await reconcileCharge(env, now)) return 1;
  const due = (await db.prepare(DUE).bind(now - LOOK_AGAIN_MS, CHARGES_PER_RUN).all<DueRow>()).results;
  for (const row of due) {
    // PF71: while no single solution is owed, a new acceptance or unaccept is read before the decision, not after it.
    let facts = await payeeFacts(env, row.id, undefined, true);
    if (row.commented === 1 && facts.landed.length !== 1) { await stillUnpaid(env, row.id); facts = await payeeFacts(env, row.id, undefined, true); }
    const { landed, solver, recorded } = facts;
    const paypalSolver = landed.length === 1 && landed[0]!.author_id !== null ? await db.prepare('SELECT payer_id, at FROM paypal_accounts WHERE github_id = ?').bind(landed[0]!.author_id).first<{ payer_id: string; at: number }>() : null;
    const settings = await railSettingsOf(env, row.poster_id);
    const route = routeOf({ row, landed, solver, paypalSolver, settings, stripeOn: stripeOn(env), paypalOn: paypalOn(env) });
    if (route === null) { await saveCharge(env, row.id, 'looked', null, null, null, null, row.amount, now); continue; }
    const held = await db.prepare('SELECT state, payment_method, provider, at FROM charges WHERE bounty_id = ?').bind(row.id).first<ChargeRow & { provider: string | null }>();
    const planned = decisionOf({ row, route, landed, solver, paypalSolver, recorded, held, now });
    if (planned === 'held') continue;
    const decision = planned;
    const usePayPal = route.usePayPal;
    const method = route.method;
    // Looked at, and its turn passes: one bounty that cannot move must not hold up the others.
    if (decision.act === 'nothing') { await db.prepare(`INSERT INTO charges (bounty_id, state, at) VALUES (?, 'looked', ?) ON CONFLICT (bounty_id) DO UPDATE SET at = excluded.at`).bind(row.id, now).run(); continue; }
    if (decision.act === 'settle') { await saveCharge(env, row.id, decision.state, decision.pull, null, null, null, row.amount, now); continue; }
    const acceptedBefore = await acceptedOf(env, row.id);
    if (!await stillUnpaid(env, row.id)) {
      await db.prepare(`INSERT INTO charges (bounty_id, state, at) VALUES (?, 'looked', ?) ON CONFLICT (bounty_id) DO UPDATE SET at = excluded.at WHERE charges.at = ?`).bind(row.id, now, held?.at ?? -1).run();
      continue;
    }
    // The acceptance moved while the comments were read: the decision is made again on the next run, not on the old one.
    if (JSON.stringify(acceptedBefore) !== JSON.stringify(await acceptedOf(env, row.id))) continue;
    if (usePayPal) {
      try { await chargeVault(env, row.id, row.amount, decision.pull, decision.account, method, held?.at ?? null, now); }
      catch (error) { if (!(error instanceof PayPalUnavailable)) throw error; }
      continue;
    }
    await chargeStripe(env, row.id, row.amount, decision, held?.at ?? null, now);
  }
  return due.length;
}

export async function claimCharge(env: Env, id: string, amount: number, pull: Merged, account: string, method: string, provider: 'paypal' | null, heldAt: number | null, now: number, origin: 'merge' | 'agent' = 'merge'): Promise<boolean> {
  const claim = await env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, provider, at, origin)
    SELECT ?, 'charging', ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT ${RECORDED('?')}
    ON CONFLICT (bounty_id) DO UPDATE SET state = 'charging', provider = excluded.provider, pull_number = excluded.pull_number, solver = excluded.solver,
      account_id = excluded.account_id, amount = excluded.amount, payment_method = excluded.payment_method, at = excluded.at,
      origin = CASE WHEN charges.state = 'charging' THEN charges.origin ELSE excluded.origin END
    WHERE charges.at = ? AND charges.state NOT IN ('paid', 'refunded', 'disputed', 'owner-paying', 'owner-must-authenticate')
      AND (charges.state != 'charging' OR (charges.at <= ? AND charges.payment_method IS excluded.payment_method AND charges.provider IS excluded.provider))
    RETURNING bounty_id`).bind(id, pull.number, pull.author, account, amount, method, provider, now, origin, id, id, heldAt ?? -1, now - STALE_CLAIM_MS).first();
  return claim !== null;
}

async function chargeStripe(env: Env, id: string, amount: number, decision: Extract<Decision, { act: 'charge' }>, heldAt: number | null, now: number, origin: 'merge' | 'agent' = 'merge', allowCharge = true): Promise<void> {
  if (!await claimCharge(env, id, amount, decision.pull, decision.account, decision.card.payment_method, null, heldAt, now, origin)) return;
  try {
    const result = await attempt(env, id, amount, decision, allowCharge);
    if (allowCharge || result.state === 'paid') await saveCharge(env, id, result.state, decision.pull, decision.account, decision.card.payment_method, result.payment_intent, amount, now);
  } catch (error) {
    if (!(error instanceof StripeUnavailable)) throw error;
  }
}

export async function paySaved(env: Env, id: string, posterId: number, amount: number, login: string, via?: Rail): Promise<void> {
  const db = env.DB;
  const bounty = await db.prepare(`SELECT b.poster, b.merge_rail, s.customer_id, s.payment_method, v.payment_token, CASE WHEN auto.on_at IS NULL THEN NULL ELSE auto.maximum END AS maximum FROM bounties b
    ${OWNER_SETUP}
    WHERE b.id = ? AND b.poster_id = ? AND b.amount = ? AND b.amount > 0 AND COALESCE(b.approval, '') != 'pending'`)
    .bind(id, posterId, amount).first<{ poster: string; merge_rail: Rail | null; customer_id: string | null; payment_method: string | null; payment_token: string | null; maximum: number | null }>();
  if (bounty === null) return;
  const held = await db.prepare('SELECT state, payment_method, at FROM charges WHERE bounty_id = ?').bind(id).first<ChargeRow>();
  if (held !== null && TERMINAL_SOLVER.includes(held.state)) await db.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)`).bind(`merge_payment_off/${id}`, held.state).run();
  if (held !== null && [...SETTLED, 'charging', 'owner-paying', 'owner-must-authenticate'].includes(held.state)) return;
  if (await isRecorded(env, id)) return;
  const accepted = await acceptedOf(env, id);
  const pull = await db.prepare(`SELECT number, author, author_id, merged_at, association, on_default, landing_sha FROM pull_requests
    WHERE bounty_id = ? AND author = ? COLLATE NOCASE AND (? IS NULL OR number = ?) ORDER BY number DESC LIMIT 1`).bind(id, login, accepted?.pull_number ?? null, accepted?.pull_number ?? null).first<Merged>();
  if (pull === null) return;
  const now = env.now?.() ?? Date.now();
  const refuse = async (state: ChargeState) => {
    if (TERMINAL_SOLVER.includes(state)) await db.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)`).bind(`merge_payment_off/${id}`, state).run();
    await db.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, amount, at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (bounty_id) DO UPDATE SET state = excluded.state, pull_number = excluded.pull_number, solver = excluded.solver,
        amount = excluded.amount, provider = NULL, payment_method = NULL, payment_intent = NULL, account_id = NULL, at = excluded.at
      WHERE charges.at = ? AND charges.state NOT IN ('paid', 'refunded', 'disputed', 'charging', 'owner-paying', 'owner-must-authenticate')`)
      .bind(id, state, pull.number, pull.author, amount, now, held?.at ?? -1).run();
  };
  if (notCounted(pull, bounty.poster, posterId) !== null) { await refuse('not-counted'); return; }
  const solver = pull.author_id === null ? null : await db.prepare('SELECT account_id, ready FROM stripe_accounts WHERE github_id = ?').bind(pull.author_id).first<{ account_id: string; ready: number }>();
  const paypal = pull.author_id === null ? null : await db.prepare('SELECT payer_id FROM paypal_accounts WHERE github_id = ?').bind(pull.author_id).first<{ payer_id: string }>();
  const rails = await paymentRail(env, posterId, via ?? bounty.merge_rail, { stripe: solver?.ready === 1, paypal: paypal !== null });
  if (rails.selected_rail === null || !rails.saved_rails.includes(rails.selected_rail) || (rails.selected_rail === 'stripe' ? !stripeOn(env) : !paypalOn(env))) { await refuse('looked'); return; }
  const useStripe = rails.selected_rail === 'stripe' && stripeOn(env) && bounty.payment_method !== null && solver?.ready === 1;
  const usePayPal = rails.selected_rail === 'paypal' && paypalOn(env) && bounty.payment_token !== null && paypal !== null;
  if (!useStripe && !usePayPal) { await refuse(bounty.payment_method === null && bounty.payment_token === null ? 'looked' : 'solver-not-ready'); return; }
  const refused = notAllowed(amount, bounty.maximum);
  if (refused !== null) { await refuse(refused); return; }
  if (usePayPal) {
    try { await chargeVault(env, id, amount, pull, paypal!.payer_id, bounty.payment_token!, held?.at ?? null, now, 'agent'); }
    catch (error) { if (!(error instanceof PayPalUnavailable)) throw error; }
  } else await chargeStripe(env, id, amount, { act: 'charge', pull, account: solver!.account_id,
    card: { payment_method: bounty.payment_method!, customer: bounty.customer_id!, limit: bounty.maximum } }, held?.at ?? null, now, 'agent');
}

async function saveCharge(env: Env, id: string, state: ChargeState, pull: Merged | null, account: string | null, card: string | null, intent: string | null, amount: number, now: number): Promise<void> {
  if (TERMINAL_SOLVER.includes(state)) await env.DB.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)`).bind(`merge_payment_off/${id}`, state).run();
  await env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, payment_intent, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (bounty_id) DO UPDATE SET state = excluded.state, pull_number = excluded.pull_number, solver = excluded.solver, account_id = excluded.account_id, amount = excluded.amount, payment_method = excluded.payment_method, payment_intent = excluded.payment_intent, at = excluded.at, provider = NULL
    WHERE charges.state NOT IN ('paid', 'refunded', 'disputed') AND (? IS NOT NULL OR charges.state NOT IN ('charging', 'owner-paying', 'owner-must-authenticate'))`)
    .bind(id, state, pull?.number ?? null, pull?.author ?? null, account, amount, card, intent, now, account).run();
}

// ---- what Stripe tells the board ---------------------------------------------

type Event = { type?: unknown; account?: unknown; created?: unknown; data?: { object?: Record<string, unknown>; previous_attributes?: Record<string, unknown> } };

export async function setStripeReady(env: Env, account: string, ready: boolean, now: number, observation: { at: number; intervalBreak?: number } = { at: now }): Promise<void> {
  // Disabled wins when Stripe's second-resolution event times are equal.
  const version = Math.floor(observation.at / 1000) * 2 + (ready ? 0 : 1);
  if (!Number.isSafeInteger(version)) return;
  const at = new Date(Math.max(now, observation.intervalBreak ?? now)).toISOString();
  await env.DB.prepare(`WITH incoming (ready, version, at, interval_break) AS (VALUES (?, ?, ?, ?)), evidence AS (
      SELECT s.account_id, (s.ready_version IS NULL OR s.ready_version < i.version OR (s.ready_version = i.version AND s.ready = 1 AND i.ready = 0)) AS wins,
        (i.interval_break IS NOT NULL AND julianday(s.ready_at) < julianday(i.interval_break)) AS interrupted
      FROM stripe_accounts s CROSS JOIN incoming i WHERE s.account_id = ?)
    UPDATE stripe_accounts SET ready_at = CASE
      WHEN e.wins AND i.ready = 0 THEN NULL
      WHEN e.wins AND (stripe_accounts.ready = 0 OR stripe_accounts.ready_at IS NULL) THEN i.at
      WHEN stripe_accounts.ready = 1 AND e.interrupted THEN i.at ELSE stripe_accounts.ready_at END,
      ready = CASE WHEN e.wins THEN i.ready ELSE stripe_accounts.ready END,
      ready_version = CASE WHEN e.wins THEN i.version ELSE stripe_accounts.ready_version END
    FROM incoming i, evidence e WHERE stripe_accounts.account_id = e.account_id AND (e.wins OR (stripe_accounts.ready = 1 AND e.interrupted))`)
    .bind(ready ? 1 : 0, version, at, observation.intervalBreak === undefined ? null : new Date(observation.intervalBreak).toISOString(), account).run();
}

/** A signed event. Only the row whose account and payment both match changes, so a stray event moves nothing. */
export async function applyEvent(env: Env, event: Event, now: number): Promise<void> {
  const db = env.DB;
  const account = typeof event.account === 'string' ? event.account : null;
  const object = event.data?.object ?? {};
  if (account === null) return;
  if (event.type === 'account.updated') {
    if (typeof event.created !== 'number' || !Number.isSafeInteger(event.created) || event.created < 0) return;
    const ready = object['charges_enabled'] === true;
    await setStripeReady(env, account, ready, now, { at: event.created * 1000,
      ...(!ready || event.data?.previous_attributes?.['charges_enabled'] === false ? { intervalBreak: (event.created + 1) * 1000 } : {}) });
    return;
  }
  if (event.type === 'account.application.deauthorized') {
    await db.prepare('DELETE FROM stripe_accounts WHERE account_id = ?').bind(account).run();
    return;
  }
  // The id must be the one this board recorded: a solver can send Stripe's events about payments of their own.
  if (event.type === 'checkout.session.completed') {
    // From here on the row holds the payment's id, because a refund or a dispute names the payment and not the session.
    if (object['payment_status'] !== 'paid' || typeof object['id'] !== 'string' || typeof object['payment_intent'] !== 'string') return;
    await db.prepare('UPDATE charges SET state = ?, payment_intent = ?, at = ? WHERE payment_intent = ? AND account_id = ?').bind('paid', object['payment_intent'], now, object['id'], account).run();
    return;
  }
  if (event.type === 'payment_intent.succeeded') {
    if (typeof object['id'] !== 'string') return;
    // An event can come twice: a repeat must not undo a refund or a dispute.
    await db.prepare(`UPDATE charges SET state = 'paid', at = ? WHERE payment_intent = ? AND account_id = ? AND state NOT IN ('refunded', 'disputed')`).bind(now, object['id'], account).run();
    return;
  }
  const intent = object['payment_intent'];
  if (typeof intent !== 'string') return;
  const state: ChargeState | null = event.type === 'charge.refunded' ? (object['refunded'] === true ? 'refunded' : null)
    : event.type === 'charge.dispute.created' ? 'disputed' : null;
  if (state === null) return;
  await db.prepare('UPDATE charges SET state = ?, at = ? WHERE payment_intent = ? AND account_id = ?').bind(state, now, intent, account).run();
}

/**
 * What every page on Stripe for this bounty carries. Cards only: a method that settles later would complete unpaid.
 * The stated reward's currency: left on, Stripe's page offered S$59.82 under a button saying $45 (PF13).
 */
const checkoutForm = (id: string, amount: number, pull: number, origin: string): Record<string, string> => ({
  mode: 'payment', success_url: `${origin}/b/${id}/`, cancel_url: `${origin}/b/${id}/`, 'payment_method_types[0]': 'card', 'adaptive_pricing[enabled]': 'false',
  'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': 'usd', 'line_items[0][price_data][unit_amount]': String(amount * 100), 'line_items[0][price_data][product_data][name]': `Bounty ${id}`,
  'payment_intent_data[metadata][bounty]': id, 'payment_intent_data[metadata][pull_request]': String(pull)
});

type Opened = { url: string } | { paid: true } | { error: string };
const RECORDED_ALREADY = 'A payment is already recorded on this bounty. Nothing was charged. Next: withdraw that record first.';
const STILL_OPEN = 'Stripe\'s page for this bounty is still open and could not be closed. Nothing was charged. Next: try again.';

/**
 * The owner finishing a card that asked to authenticate. The stopped payment is cancelled, then Stripe's own page takes the
 * same amount to the same account. A bounty has one such page: one still open is opened again, and a finished one is read.
 */
export async function authenticationPage(env: Env, id: string, origin: string, now: number): Promise<Opened> {
  const row = await env.DB.prepare('SELECT account_id, amount, payment_intent, pull_number FROM charges WHERE bounty_id = ? AND state = ?').bind(id, 'owner-must-authenticate').first<{ account_id: string; amount: number; payment_intent: string | null; pull_number: number }>();
  if (row === null) return { error: 'Nothing here is waiting for authentication. Nothing changed.' };
  if (await isRecorded(env, id)) return { error: RECORDED_ALREADY };
  const on = { account: row.account_id };
  const held = row.payment_intent;
  if (held?.startsWith('cs_') === true) {
    const read = await stripe(env, 'GET', `/v1/checkout/sessions/${held}`, undefined, on);
    if (read.status === 200 && read.json['status'] === 'open' && typeof read.json['url'] === 'string') return { url: read.json['url'] };
    const page = await closeStripePage(env, id, now);
    if (page === 'paid') return { paid: true };
    if (page === 'failed') return { error: STILL_OPEN };
  } else if (held?.startsWith('pi_') === true && (await stripe(env, 'POST', `/v1/payment_intents/${held}/cancel`, {}, on)).status !== 200) {
    // Stripe cancels a payment once, and never one that went through.
    const stopped = await stripe(env, 'GET', `/v1/payment_intents/${held}`, undefined, on);
    if (stopped.json['status'] === 'succeeded') { await recordPage(env, id, { payment_intent: held }, now); return { paid: true }; }
    if (stopped.json['status'] !== 'canceled') return { error: 'The stopped payment could not be cancelled at Stripe. Nothing was charged. Next: try again.' };
  }
  const first = await lookFirst(env, id, row.account_id);
  if (first?.state === 'paid') { await recordPage(env, id, { payment_intent: first.payment_intent }, now); return { paid: true }; }
  if (first?.state === 'solver-disconnected') await saveCharge(env, id, 'solver-disconnected', null, row.account_id, null, null, row.amount, now); // The same end as the run's: automatic payment for this bounty stops.
  if (first !== null) return { error: CHARGE_WORDS[first.state as 'solver-disconnected' | 'solver-not-ready'] };
  // The key names what this page replaces, so clicks at once share one page.
  const session = await stripe(env, 'POST', '/v1/checkout/sessions', checkoutForm(id, row.amount, row.pull_number, origin), { ...on, idempotency: `pf11/${id}/authenticate/${held ?? 'first'}` });
  if (session.status !== 200 || typeof session.json['url'] !== 'string' || typeof session.json['id'] !== 'string') return { error: `${errorWords(session)} Nothing was charged.` };
  return holdPage(env, id, 'owner-must-authenticate', { id: session.json['id'], url: session.json['url'], account: row.account_id }, now);
}

/** The new page is written down before anyone is sent to it. If the bounty was settled meanwhile, the page is closed instead. */
async function holdPage(env: Env, id: string, state: 'owner-paying' | 'owner-must-authenticate', page: { id: string; url: string; account: string }, now: number): Promise<Opened> {
  const kept = await env.DB.prepare('UPDATE charges SET payment_intent = ?, at = CASE WHEN state = \'owner-paying\' THEN at ELSE ? END WHERE bounty_id = ? AND state = ? AND provider IS NULL AND account_id = ? RETURNING bounty_id').bind(page.id, now, id, state, page.account).first();
  const recorded = await isRecorded(env, id);
  if (kept !== null && !recorded) return { url: page.url };
  await stripe(env, 'POST', `/v1/checkout/sessions/${page.id}/expire`, {}, { account: page.account });
  return { error: recorded ? RECORDED_ALREADY : 'This bounty changed while the page was opening. Nothing was charged. Next: reload this page.' };
}

// ---- the owner's own click (PF13) ---------------------------------------------

export const rewardWords = (promised: number, issue: number): string => `This bounty was listed at $${promised}, and its issue now says $${issue}.`;

export type PayFacts = Pick<ChargeFacts, 'amount' | 'poster' | 'poster_id' | 'landed' | 'solver' | 'recorded'> & { state: ChargeState | null; provider?: 'Stripe' | 'PayPal';
  /** PF63: what the issue says now, when that is not `amount`; and which of the two the owner named. */
  changed?: number | null; reward?: unknown };
export type PayDecision =
  | { act: 'open'; pull: Merged; account: string; amount: number }
  /** `shown`: a fact the owner's page states without being asked. */
  | { act: 'refuse'; words: string; shown: boolean };

/**
 * Whether the poster's click opens the provider's page. The payee rule is pay on merge's. The limit is not here:
 * it guards a charge nobody is watching, and here a person sees the amount on that page. The order is the rule.
 */
export function decidePay(facts: PayFacts): PayDecision {
  const refuse = (words: string, shown = false): PayDecision => ({ act: 'refuse', words, shown });
  const provider = facts.provider ?? 'Stripe';
  if (facts.state !== null && SETTLED.includes(facts.state)) return refuse('A provider already records a payment on this bounty. Nothing was charged.');
  if (facts.recorded) return refuse('A payment is already recorded on this bounty. Nothing was charged. Next: withdraw that record first.');
  if (facts.state === 'owner-must-authenticate') return refuse('This payment is waiting for the card to authenticate. Nothing was charged. Next: finish it on Stripe\'s page from this page.');
  if (facts.state === 'charging') return refuse('A charge has been started and has not finished. Nothing more was charged. Next: reload this page in a few minutes.');
  if (facts.amount <= 0 || facts.landed.length === 0) return refuse('Nothing is owed on this bounty. Nothing was charged.');
  if (facts.landed.length > 1) return refuse('More than one solution landed. Nothing was charged. Next: pay the one you choose by a method they listed.');
  const pull = facts.landed[0]!;
  const excluded = notCounted(pull, facts.poster, facts.poster_id);
  if (excluded !== null) return refuse(`Not paid from here: ${excluded.because}. Nothing was charged.`);
  if (facts.solver === null) return refuse(`${pull.author} has not connected ${provider}. Nothing was charged. Next: pay by a method they listed.`, true);
  if (!facts.solver.ready) return refuse(`${pull.author} has not finished connecting ${provider}. Nothing was charged. Next: pay by a method they listed.`, true);
  const changed = facts.changed ?? null;
  const choices = changed === null ? [facts.amount] : [facts.amount, changed].filter(amount => amount >= MINIMUM_REWARD_USD || amount === facts.amount);
  const reward = facts.reward === undefined && changed === null ? facts.amount : choices.find(amount => amount === facts.reward);
  if (reward === undefined) return refuse(changed === null ? `The reward is $${facts.amount}, not the amount sent. Nothing was charged. Next: reload this page.`
    : `${rewardWords(facts.amount, changed)} Nothing was charged. Next: choose the amount to pay on this page${choices.length > 1 ? '' : `, $${facts.amount}`}.`);
  return { act: 'open', pull, account: facts.solver.account_id, amount: reward };
}

const PAGE_MINUTES = 31; // Stripe's shortest life for a page is 30 minutes.
type PayRow = { state: ChargeState; provider: string | null; account_id: string | null; amount: number | null; payment_intent: string | null; at: number };

const payFacts = async (env: Env, id: string, chosen?: string, reward?: unknown): Promise<{ facts: PayFacts; row: PayRow | null; poster_id: number | null } | null> => {
  const bounty = await env.DB.prepare(`SELECT amount, poster, poster_id, ${REWARD_CHANGED} AS changed FROM bounties b WHERE id = ?`).bind(id).first<{ amount: number; poster: string; poster_id: number | null; changed: number | null }>();
  if (bounty === null) return null;
  const row = await env.DB.prepare('SELECT state, provider, account_id, amount, payment_intent, at FROM charges WHERE bounty_id = ?').bind(id).first<PayRow>();
  return { facts: { amount: bounty.amount, changed: bounty.changed, reward, poster: bounty.poster, ...await payeeFacts(env, id, chosen), state: row?.state ?? null }, row, poster_id: bounty.poster_id };
};

/** What the poster's page offers. Calls no one: the click checks with Stripe. `chosen`: the person the owner chose (PF32). */
export async function payOffer(env: Env, id: string, githubId: number, chosen?: string): Promise<{ can_pay: boolean; pay_note: string | null }> {
  const found = await payFacts(env, id, chosen);
  if (found === null || found.poster_id !== githubId || found.facts.recorded || found.facts.landed.length === 0 || found.facts.amount <= 0) return { can_pay: false, pay_note: null };
  if (!stripeOn(env)) return { can_pay: false, pay_note: 'Paying through Stripe is not available yet. The ways to pay on this page still work.' };
  const decision = decidePay({ ...found.facts, reward: found.facts.amount }); // Offered on the promised amount; the click names the one it pays.
  return { can_pay: decision.act === 'open', pay_note: decision.act === 'refuse' && decision.shown ? decision.words : null };
}

const isPaid = (session: Record<string, unknown>): boolean => session['status'] === 'complete' && session['payment_status'] === 'paid';

/** Stripe says it was paid, so the board's row does. The same words as the webhook, for when that one is late. */
async function recordPage(env: Env, id: string, session: Record<string, unknown>, now: number): Promise<void> {
  await env.DB.prepare(`UPDATE charges SET state = 'paid', payment_intent = ?, at = ? WHERE bounty_id = ? AND state IN ('owner-paying', 'owner-must-authenticate') AND provider IS NULL`).bind(typeof session['payment_intent'] === 'string' ? session['payment_intent'] : null, now, id).run();
}

/**
 * The claim on a bounty's one live page. Whoever loses it uses the winner's time, so every click at once asks the provider
 * for the same thing under the same key. Null: something else holds it, a charge or the other provider's page.
 */
export async function claimPage(env: Env, id: string, row: { at: number; state: string } | null, pull: Merged, account: string, amount: number, provider: 'paypal' | null, held: string | null, now: number): Promise<{ at: number } | null> {
  const claimed = await env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_intent, at, provider, origin) VALUES (?, 'owner-paying', ?, ?, ?, ?, ?, ?, ?, 'owner')
    ON CONFLICT (bounty_id) DO UPDATE SET state = 'owner-paying', origin = 'owner', pull_number = excluded.pull_number, solver = excluded.solver, account_id = excluded.account_id, amount = excluded.amount, payment_method = NULL, payment_intent = excluded.payment_intent, at = excluded.at, provider = excluded.provider
    WHERE charges.at = ? AND charges.state = ? RETURNING at`).bind(id, pull.number, pull.author, account, amount, held, now, provider, row?.at ?? -1, row?.state ?? '').first<{ at: number }>();
  if (claimed !== null) return claimed;
  const winner = await env.DB.prepare(`SELECT at, provider, amount, account_id FROM charges WHERE bounty_id = ? AND state = 'owner-paying'`).bind(id).first<{ at: number; provider: string | null; amount: number | null; account_id: string | null }>();
  return winner !== null && winner.provider === provider && winner.amount === amount && winner.account_id === account ? { at: winner.at } : null;
}

const PAGE_LIFE_MS = { 'owner-paying': PAGE_MINUTES * 60000, 'owner-must-authenticate': 24 * 3600000 }; // Ours, and Stripe's own when none is asked for.

/** Before another way to pay opens, or once a hand payment is recorded: Stripe's page for this bounty must not stay payable. */
export async function closeStripePage(env: Env, id: string, now: number): Promise<'paid' | 'gone' | 'failed'> {
  const row = await env.DB.prepare(`SELECT account_id, payment_intent, state, at FROM charges WHERE bounty_id = ? AND state IN ('owner-paying', 'owner-must-authenticate') AND provider IS NULL`).bind(id).first<{ account_id: string; payment_intent: string | null; state: keyof typeof PAGE_LIFE_MS; at: number }>();
  if (row === null || row.payment_intent?.startsWith('cs_') !== true) return 'gone';
  const page = `/v1/checkout/sessions/${row.payment_intent}`;
  const read = () => stripe(env, 'GET', page, undefined, { account: row.account_id });
  let seen = await read();
  if (seen.status === 200 && seen.json['status'] === 'open' && (await stripe(env, 'POST', `${page}/expire`, {}, { account: row.account_id })).status !== 200) seen = await read(); // Paid or expired between the two calls.
  else if (seen.status === 200 && seen.json['status'] === 'open') seen = { status: 200, json: { status: 'expired' } };
  if (seen.status === 200 && isPaid(seen.json)) { await recordPage(env, id, seen.json, now); return 'paid'; }
  // A page Stripe no longer lets the board read, on an account that left, is gone once its life is over.
  if (!(seen.status === 200 && seen.json['status'] === 'expired') && !(seen.status !== 200 && now > row.at + PAGE_LIFE_MS[row.state])) return 'failed';
  await setMeta(env.DB, `stripe_page_closed/${id}`, row.payment_intent);
  return 'gone';
}

/** Every minute: a bounty recorded as paid by hand, wherever that was written, has no Stripe page left open. */
async function closeRecordedPages(env: Env, now: number): Promise<void> {
  if (!stripeOn(env)) return;
  const { results } = await env.DB.prepare(`SELECT c.bounty_id FROM charges c WHERE c.state IN ('owner-paying', 'owner-must-authenticate') AND c.provider IS NULL AND c.payment_intent LIKE 'cs\\_%' ESCAPE '\\'
    AND ${RECORDED('c.bounty_id')} AND NOT EXISTS (SELECT 1 FROM meta WHERE key = 'stripe_page_closed/' || c.bounty_id AND value = c.payment_intent) ORDER BY RANDOM() LIMIT 2`).all<{ bounty_id: string }>();
  for (const { bounty_id } of results) {
    try { await closeStripePage(env, bounty_id, now); } catch (error) { if (!(error instanceof StripeUnavailable)) throw error; }
  }
}

/**
 * The poster's click. One bounty has one live page: a page still open is opened again, and clicks at once share
 * one key, so they share one page. The claim stops the machine charging while a person is on Stripe's page.
 */
export async function openPayPage(env: Env, id: string, origin: string, now: number, chosen?: string, reward?: unknown): Promise<Opened> {
  const found = await payFacts(env, id, chosen, reward);
  if (found === null) return { error: 'This bounty is not on Omakase Box. Nothing was charged.' };
  const decision = decidePay(found.facts);
  if (decision.act === 'refuse') return { error: decision.words };
  const { pull, account, amount } = decision;
  const { row } = found;
  const held = row?.state === 'owner-paying' && row.payment_intent?.startsWith('cs_') === true ? row.payment_intent : null;
  if (held !== null) {
    const read = row!.account_id === account ? await stripe(env, 'GET', `/v1/checkout/sessions/${held}`, undefined, { account }) : null;
    if (read?.status === 200 && read.json['status'] === 'open' && read.json['amount_total'] === amount * 100 && typeof read.json['url'] === 'string') return { url: read.json['url'] };
    const page = await closeStripePage(env, id, now); // Another amount or another person: the old page must not stay payable.
    if (page === 'paid') return { paid: true };
    if (page === 'failed') return { error: STILL_OPEN };
  }
  const first = await lookFirst(env, id, account);
  if (first?.state === 'paid') {
    await saveCharge(env, id, 'paid', pull, account, null, first.payment_intent, amount, now);
    return { paid: true };
  }
  if (first?.state === 'solver-disconnected') await saveCharge(env, id, 'solver-disconnected', pull, account, null, null, amount, now); // The same end as the run's: automatic payment for this bounty stops.
  if (first !== null) return { error: CHARGE_WORDS[first.state as 'solver-disconnected' | 'solver-not-ready'] };
  const now_held = await claimPage(env, id, row, pull, account, amount, null, held, now);
  if (now_held === null) return { error: 'A charge has been started and has not finished. Nothing more was charged. Next: reload this page in a few minutes.' };
  const session = await stripe(env, 'POST', '/v1/checkout/sessions', { ...checkoutForm(id, amount, pull.number, origin), expires_at: String(Math.floor(now_held.at / 1000) + PAGE_MINUTES * 60) }, { account, idempotency: `pf13/${id}/pay/${held ?? 'first'}` });
  if (session.status !== 200 || typeof session.json['url'] !== 'string' || typeof session.json['id'] !== 'string') return { error: `${errorWords(session)} Nothing was charged.` };
  return holdPage(env, id, 'owner-paying', { id: session.json['id'], url: session.json['url'], account }, now);
}

/** The poster back from Stripe's page, ahead of the webhook. Nothing to do for anyone else. */
export async function readPayPage(env: Env, id: string, githubId: number, now: number): Promise<void> {
  if (!stripeOn(env)) return;
  const row = await env.DB.prepare(`SELECT c.account_id, c.payment_intent FROM charges c JOIN bounties b ON b.id = c.bounty_id WHERE c.bounty_id = ? AND c.state IN ('owner-paying', 'owner-must-authenticate') AND c.provider IS NULL AND b.poster_id = ?`).bind(id, githubId).first<{ account_id: string; payment_intent: string | null }>();
  if (row === null || row.payment_intent?.startsWith('cs_') !== true) return;
  const read = await stripe(env, 'GET', `/v1/checkout/sessions/${row.payment_intent}`, undefined, { account: row.account_id });
  if (read.status === 200 && isPaid(read.json)) await recordPage(env, id, read.json, now);
}

/** Which of these bounties are paid automatically as things stand: allowed by the poster, a saved method, and a reward the maximum covers. */
/** PF72: the providers each bounty can be paid automatically through, in the order stripe, paypal; a bounty with none is absent. */
export async function payingRails(env: Env, ids: readonly string[]): Promise<ReadonlyMap<string, Rail[]>> {
  if ((!stripeOn(env) && !paypalOn(env)) || ids.length === 0) return new Map();
  const { results } = await env.DB.prepare(`SELECT b.id, b.merge_rail, p.rail, COALESCE(p.fallback, 0) AS fallback,
      s.payment_method IS NOT NULL AS stripe_saved, v.payment_token IS NOT NULL AS paypal_saved FROM bounties b
    ${OWNER_SETUP}
    LEFT JOIN payment_preferences p ON p.github_id = b.poster_id
    WHERE b.id IN (SELECT value FROM json_each(?)) AND b.amount > 0 AND b.amount <= auto.maximum AND ${ALLOWED_SINCE} IS NOT NULL AND ${APPROVED} AND ${REWARD_AGREES}
      AND NOT EXISTS (SELECT 1 FROM meta WHERE key = 'merge_payment_off/' || b.id)
      AND NOT EXISTS (SELECT 1 FROM charges WHERE bounty_id = b.id AND state IN ('solver-not-ready', 'solver-disconnected'))`).bind(JSON.stringify(ids)).all<{
          id: string; merge_rail: Rail | null; rail: Rail | null; fallback: number; stripe_saved: number; paypal_saved: number;
        }>();
  const rails = new Map<string, Rail[]>();
  for (const row of results) {
    const choice = chooseRail({ stripe: row.stripe_saved === 1, paypal: row.paypal_saved === 1, rail: row.rail, fallback: row.fallback === 1, override: row.merge_rail });
    if (choice.selected_rail === null) continue;
    const fits = (rail: Rail) => choice.saved_rails.includes(rail) && (rail === 'stripe' ? stripeOn(env) : paypalOn(env));
    // Both saved pay both when fallback is on; otherwise only the selected one, and only when it fits.
    const paid: Rail[] = choice.fallback
      ? (['stripe', 'paypal'] as Rail[]).filter(fits)
      : (fits(choice.selected_rail) ? [choice.selected_rail] : []);
    if (paid.length > 0) rails.set(row.id, paid);
  }
  return rails;
}

/** Whether each bounty pays automatically at all: the same answer as payingRails, never separately worked out. */
export async function payingIds(env: Env, ids: readonly string[]): Promise<ReadonlySet<string>> {
  return new Set((await payingRails(env, ids)).keys());
}

export async function mergePaymentFact(env: Env, id: string, origin: string) {
  const row = await env.DB.prepare(`SELECT b.source, b.approval, b.amount, ${REWARD_CHANGED} AS changed, auto.maximum, ${COMMENTED} AS commented, ${ON_MERGE_AT} AS on_merge_at, ${APPROVED_AT} AS approval_at, ${APPROVED_AMOUNT} AS approved_amount,
    ${ALLOWED_SINCE} AS consent_at, ${DEPLOYED_AT} AS deployed_at, s.payment_method, v.payment_token, ${paymentCommentsCurrent} AS comments_current, (SELECT provider FROM charges WHERE bounty_id = b.id) AS charge_provider, auto.on_at AS automatic_on_at
    FROM bounties b ${OWNER_SETUP} WHERE b.id = ?`).bind(id).first<{
      source: string; approval: string | null; amount: number; changed: number | null; commented: number; approval_at: string | null; approved_amount: number | null; consent_at: string | null; deployed_at: string | null; payment_method: string | null; payment_token: string | null; comments_current: number; automatic_on_at: string | null; charge_provider: string | null; maximum: number | null; on_merge_at: string | null;
    }>();
  if (row === null) return null;
  const links = setupLinks(origin, id);
  const commented = row.commented === 1;
  const reasons: string[] = [];
  const stripeSaved = stripeOn(env) && row.payment_method !== null;
  const paypalSaved = paypalOn(env) && row.payment_token !== null;
  if (row.changed !== null) reasons.push(`${rewardWords(row.amount, row.changed)} Nothing is charged on merge while they differ: the poster pays the amount they choose from the bounty page, or edits the issue back to $${row.amount}.`);
  if (row.approval === 'pending') reasons.push('The import is pending approval.');
  if (!stripeSaved && !paypalSaved) reasons.push('The poster has no saved payment method available on Omakase Box. A human can save Stripe or PayPal using the setup links.');
  // Automatic payment off is the same reason as no maximum: nothing is charged, whether or not a maximum was chosen.
  const unset = (row.maximum === null || row.automatic_on_at === null) && (stripeSaved || paypalSaved);
  if (unset) reasons.push(CHARGE_WORDS['no-maximum']);
  if (commented ? row.on_merge_at === null || (row.consent_at === null && !unset) : row.consent_at === null && !unset) reasons.push(commented ? 'No automatic payment consent, or the poster turned automatic payment off: the poster can opt in with the exact on merge approval comment, including an already-approved direct listing. The poster\'s own automatic payment setup does not authorize imported bounties or agent-prepared branch posts without it.' : 'No consent to automatic payment: the poster turns it on once, on their page, by setting one maximum with a saved Stripe card or PayPal.');
  if (commented && (row.approval_at === null || row.amount !== row.approved_amount)) reasons.push('The approval time or approved reward is not verified.');
  if (commented && row.comments_current !== 1) reasons.push('Payment comments have not been read after the verified landing.');
  const { landed, recorded } = await payeeFacts(env, id, undefined, true);
  const owner = await env.DB.prepare('SELECT poster_id, merge_rail FROM bounties WHERE id = ?').bind(id).first<{ poster_id: number | null; merge_rail: Rail | null }>();
  const baseChoice = await paymentRail(env, owner!.poster_id, owner!.merge_rail);
  const pulls = await env.DB.prepare(`SELECT p.author, MAX(COALESCE(s.ready, 0)) AS stripe, MAX(a.payer_id IS NOT NULL) AS paypal
    FROM pull_requests p LEFT JOIN stripe_accounts s ON s.github_id = p.author_id LEFT JOIN paypal_accounts a ON a.github_id = p.author_id
    WHERE p.bounty_id = ? AND (p.state IN ('open', 'merged') OR EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = p.bounty_id AND a.pull_number = p.number)) GROUP BY p.author ORDER BY p.author LIMIT 50`).bind(id).all<{ author: string; stripe: number; paypal: number }>();
  const solvers = pulls.results.map(p => {
    const choice = chooseRail({ stripe: baseChoice.saved_rails.includes('stripe'), paypal: baseChoice.saved_rails.includes('paypal'), rail: baseChoice.account_rail, fallback: baseChoice.fallback, override: baseChoice.override }, { stripe: p.stripe === 1, paypal: p.paypal === 1 });
    const can_receive = choice.selected_rail === 'stripe' ? stripeSaved && p.stripe === 1 : choice.selected_rail === 'paypal' && paypalSaved && p.paypal === 1;
    const missingPayout = (p.stripe !== 1 && p.paypal !== 1) || (choice.selected_rail === 'stripe' && p.stripe !== 1) || (choice.selected_rail === 'paypal' && p.paypal !== 1);
    return { login: p.author, stripe_ready: p.stripe === 1, paypal_connected: p.paypal === 1, can_receive,
      ...(missingPayout ? { reason: p.stripe !== 1 && p.paypal !== 1 ? 'No ready Stripe payout account or connected PayPal account.' : 'No usable payout account on the selected payment rail.', setup_urls: { stripe: links.stripe_payouts, paypal: links.paypal_payouts } } : {}) };
  });
  const solver = landed.length === 1 ? solvers.find(p => p.login.toLowerCase() === landed[0]!.author.toLowerCase()) : undefined;
  const rails = await paymentRail(env, owner!.poster_id, owner!.merge_rail, { stripe: solver?.stripe_ready === true, paypal: solver?.paypal_connected === true });
  const provider = rails.selected_rail === 'stripe' && solver?.stripe_ready && stripeSaved ? 'Stripe' : rails.selected_rail === 'paypal' && solver?.paypal_connected && paypalSaved ? 'PayPal' : null;
  if (rails.selected_rail !== null && !rails.saved_rails.includes(rails.selected_rail)) reasons.push('The selected payment rail has no saved method. Use its setup link.');
  const selectedAvailable = rails.selected_rail !== null && rails.saved_rails.includes(rails.selected_rail) && (rails.selected_rail === 'stripe' ? stripeOn(env) : paypalOn(env));
  if (rails.selected_rail !== null && !(rails.selected_rail === 'stripe' ? stripeOn(env) : paypalOn(env))) reasons.push('The selected payment provider is not available yet.');
  const refused = row.consent_at === null ? null : notAllowed(row.amount, row.maximum);
  if (refused !== null) reasons.push(CHARGE_WORDS[refused]);
  if (recorded) reasons.push('A payment is already recorded.');
  if (landed.length === 0) reasons.push('No solution is accepted or merged yet.');
  if (landed.length > 1) reasons.push('More than one solution was merged and none was accepted.');
  const predates = (pull: Merged) => row.consent_at !== null && (commented ? Date.parse(pull.merged_at) <= Date.parse(row.consent_at) : Date.parse(pull.merged_at) < Date.parse(row.consent_at));
  if (landed.length === 1 && predates(landed[0]!)) reasons.push('It was accepted or merged before automatic payment was on.');
  const poster = await env.DB.prepare('SELECT poster, poster_id FROM bounties WHERE id = ?').bind(id).first<{ poster: string; poster_id: number | null }>();
  if (landed.length === 1 && notCounted(landed[0]!, poster!.poster, poster!.poster_id) !== null) reasons.push('The author is the poster or has repository access, or GitHub did not state their association.');
  if (landed.length === 1 && selectedAvailable && provider === null) reasons.push('The solver cannot receive through the saved payment method.');
  const edited = await getMetas(env.DB, [`edited_comment/approve/${id}`, `edited_comment/pay/${id}`]);
  const charge = await chargeOf(env, id);
  const off = await getMeta(env.DB, `merge_payment_off/${id}`);
  const terminal = (charge !== null && TERMINAL_SOLVER.includes(charge.state)) || off !== null;
  const preDeployment = landed.length > 0 && landed.every(pull => row.deployed_at === null || !(Date.parse(pull.merged_at) >= Date.parse(row.deployed_at)));
  // The owner's setup does not cover it, or covered it only after it merged: their tool reads this to say that they pay.
  const notCovered = row.consent_at === null || refused !== null || (landed.length > 0 && landed.every(predates));
  const automaticChargeOff = terminal || preDeployment || notCovered;
  if ((charge === null || !TERMINAL_SOLVER.includes(charge.state)) && terminal) reasons.push(off === BEFORE_SETUP ? 'It was merged before the poster\'s automatic payment setting covered it, and a later setting never reaches back. The poster can pay it with one click or by hand.' : CHARGE_WORDS['solver-not-ready']);
  if (preDeployment) reasons.push('Automatic payment is off for pre-deployment merges. The poster can pay by one-click or record an outside payment.');
  if (charge !== null && charge.state !== 'owner-decides' && charge.state !== refused) {
    const words = chargeWords(charge.state, row.charge_provider); if (words !== null) reasons.push(words);
  }
  return { configured: (await payingIds(env, [id])).has(id), will_pay: reasons.length === 0, automatic_charge_off: automaticChargeOff, provider, reasons,
    ...(edited.size > 0 ? { edited_comments_ignored: { comments: [...edited.values()].map(Number), note: 'Omakase Box ignores an edited comment, because others with write access can edit it. If it is still needed, its author posts a new comment.' } } : {}), rail_choice: { ...rails, choice_url: links.payment_rail },
    setup_urls: { stripe: links.stripe_card, paypal: links.paypal_vault }, solvers,
    fallback: 'The owner may choose a linked author and pay through Checkout or by hand.' };
}

/**
 * Whose bounties on one repository are paid automatically (PF20): the owner's tool reads it to name the one step only the
 * signed-in page takes. Logins only, as each bounty's pays_on_merge already shows: no method, no amount, no account.
 * An owner is named once they have posted here.
 */
export async function payOnMergeOf(env: Env, repository: string): Promise<{ repository: string; set_up: boolean; on_for: string[] }> {
  if (!stripeOn(env) && !paypalOn(env)) return { repository, set_up: false, on_for: [] };
  const { results } = await env.DB.prepare(`SELECT COALESCE(
      (SELECT login FROM sessions WHERE github_id = o.github_id ORDER BY expires_at DESC LIMIT 1),
      (SELECT poster FROM bounties WHERE poster_id = o.github_id ORDER BY created_at DESC LIMIT 1)) AS login
    FROM automatic_payment o LEFT JOIN pay_settings s ON s.github_id = o.github_id LEFT JOIN paypal_vault v ON v.github_id = o.github_id
    WHERE o.on_at IS NOT NULL AND EXISTS (SELECT 1 FROM bounties WHERE poster_id = o.github_id AND repository = ?)
      AND ((? AND s.payment_method IS NOT NULL) OR (? AND v.payment_token IS NOT NULL))
    ORDER BY o.on_at LIMIT 10`).bind(repository, stripeOn(env) ? 1 : 0, paypalOn(env) ? 1 : 0).all<{ login: string | null }>();
  return { repository, set_up: true, on_for: results.map(row => row.login).filter((login): login is string => login !== null) };
}

/** One bounty's charge, for its facts. `looked` is the board's own bookkeeping and says nothing. */
export const chargeOf = async (env: Env, id: string): Promise<{ state: Exclude<ChargeState, 'looked'>; at: number; amount: number | null; solver: string | null } | null> =>
  env.DB.prepare(`SELECT state, at, amount, solver FROM charges WHERE bounty_id = ? AND state != 'looked'`).bind(id).first();
