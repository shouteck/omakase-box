// Pay on merge (PF11): whether a merge starts a charge, and what happened. decide()
// is the whole rule and calls nothing. The board never holds money: a direct charge
// goes from the owner's saved card to the solver's own Stripe account. The limit and
// the payee are enforced here and nowhere else; Stripe would accept any (K46).
import { MINIMUM_REWARD_USD } from '../../box-bounty/format.js';
import { CHARGE_WORDS, chargeWords, type ChargeState } from './charge-words.js';
import type { Env } from './github.js';
import { landedWhere, notCounted, paymentCommentsCurrent, type MergedPull } from './payments.js';
import { APPROVAL_UNEDITED, getMetas } from './store.js';
import { errorCode, errorWords, isCardError, stripe, StripeUnavailable, stripeOn } from './stripe.js';
import { paypalOn, PayPalUnavailable } from './paypal.js';
import { chargeVault } from './paypal-pay.js';
import { payComment, setupLinks } from './payment-setup.js';
import { chooseRail, paymentRail, type Rail } from './payment-rail.js';
import { REWARD_CHANGED } from './store.js';

/** Nothing can change these by trying again. Everything else is looked at again when its facts change. */
const SETTLED: readonly ChargeState[] = ['paid', 'refunded', 'disputed'];
const STALE_CLAIM_MS = 120000;

export type Merged = MergedPull & { author_id: number | null };
export type ChargeRow = { state: ChargeState; payment_method: string | null; at: number };
export type ChargeFacts = {
  amount: number;
  poster: string;
  poster_id?: number | null;
  landed: readonly Merged[];
  /** When the poster's switch for this repository went on, with the poster's GitHub id matched. Null: off. */
  on_at: string | null;
  card: { payment_method: string; customer: string; limit: number } | null;
  /** The account tied to the merged author's GitHub id. Never read from anything a solver wrote. */
  solver: { account_id: string; ready: boolean } | null;
  /** The owner has already said they paid, by hand. */
  recorded: boolean;
  row: ChargeRow | null;
  maximum?: boolean;
  reward?: number;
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
  if (facts.maximum ? Date.parse(pull.merged_at) <= Date.parse(facts.on_at) : Date.parse(pull.merged_at) < Date.parse(facts.on_at)) return { act: 'nothing' }; // Turning it on never charges an old merge.
  if (notCounted(pull, facts.poster, facts.poster_id) !== null) return { act: 'settle', state: 'not-counted', pull };
  // One fixed amount (PF20, the owner): the reward approved for this repository. Any other waits for the owner.
  if (facts.amount > card.limit || (!facts.maximum && facts.amount !== (facts.reward ?? card.limit))) return { act: 'settle', state: 'refused-over-limit', pull };
  if (facts.solver === null || !facts.solver.ready) return { act: 'settle', state: 'solver-not-ready', pull };
  if ((row?.state === 'declined' || row?.state === 'stripe-refused' || row?.state === 'provider-refused') && row.payment_method === card.payment_method) return { act: 'nothing' }; // The same card gives the same answer: a new card is a new attempt.
  return { act: 'charge', pull, account: facts.solver.account_id, card };
}

const keyOf = (bounty: string, pull: number, card: string): string => `pf11/${bounty}/${pull}/${card}`;

type Attempt = { state: ChargeState; payment_intent: string | null };

/** Whether this account can be charged now, and a payment already on it answers first, so a lost key cannot charge twice. Null: nothing stands in the way. */
async function lookFirst(env: Env, bounty: string, account: string): Promise<Attempt | null> {
  const about = await stripe(env, 'GET', `/v1/accounts/${account}`);
  if (about.status === 401 || about.status === 403 || about.status === 404) return { state: 'solver-disconnected', payment_intent: null };
  if (about.json['charges_enabled'] !== true) return { state: 'solver-not-ready', payment_intent: null };
  const found = await stripe(env, 'GET', `/v1/payment_intents/search?query=${encodeURIComponent(`metadata['bounty']:'${bounty}' AND status:'succeeded'`)}&limit=20`, undefined, { account });
  if (found.status === 401 || found.status === 403) return { state: 'solver-disconnected', payment_intent: null };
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
  if (clone.status === 401 || clone.status === 403) return { state: 'solver-disconnected', payment_intent: null };
  if (clone.status !== 200 || typeof clone.json['id'] !== 'string') return { state: isCardError(clone) ? 'declined' : 'stripe-refused', payment_intent: null };
  const paid = await stripe(env, 'POST', '/v1/payment_intents', {
    amount: String(amount * 100), currency: 'usd', payment_method: clone.json['id'], confirm: 'true', off_session: 'true',
    'metadata[bounty]': bounty, 'metadata[pull_request]': String(pull.number)
  }, { ...on, idempotency: key });
  if (paid.status === 200) return { state: paid.json['status'] === 'succeeded' ? 'paid' : 'charging', payment_intent: typeof paid.json['id'] === 'string' ? paid.json['id'] : null };
  if (paid.status === 401 || paid.status === 403) return { state: 'solver-disconnected', payment_intent: null };
  const error = paid.json['error'] as { payment_intent?: { id?: unknown } } | undefined;
  const intent = typeof error?.payment_intent?.id === 'string' ? error.payment_intent.id : null;
  return { state: !isCardError(paid) ? 'stripe-refused' : errorCode(paid) === 'authentication_required' ? 'owner-must-authenticate' : 'declined', payment_intent: intent };
}

const CHARGES_PER_RUN = 1; // Workers Free: a charge is five calls to Stripe, and this runs every minute.

/** Only merged, rewarded bounties whose poster's GitHub id has switched this repository on. */
const COMMENTED = `(b.source = 'listed' OR b.approval IS NOT NULL OR b.merge_consent = 1)`;
const APPROVED_AT = `CASE WHEN ${COMMENTED} THEN b.approval_at ELSE b.created_at END`;
const APPROVED_AMOUNT = `CASE WHEN ${COMMENTED} THEN b.approved_amount ELSE b.amount END`;
const DEPLOYED_AT = `(SELECT value FROM meta WHERE key = 'pf52_deployed_at')`;
const CONSENT_AT = `CASE WHEN ${COMMENTED} THEN CASE WHEN b.merge_consent = 1 AND ${APPROVAL_UNEDITED} AND julianday(${APPROVED_AT}) >= julianday(${DEPLOYED_AT}) THEN ${APPROVED_AT} END ELSE r.on_at END`;
const STRIPE_LIMIT = `CASE WHEN ${COMMENTED} THEN s.limit_per_bounty ELSE MIN(s.limit_per_bounty, COALESCE(r.limit_per_bounty, s.limit_per_bounty)) END`;
const PAYPAL_LIMIT = `CASE WHEN ${COMMENTED} THEN v.limit_per_bounty ELSE MIN(v.limit_per_bounty, COALESCE(r.limit_per_bounty, v.limit_per_bounty)) END`;
const APPROVED = `(COALESCE(b.approval, '') != 'pending' AND (NOT ${COMMENTED} OR (${APPROVED_AT} IS NOT NULL AND b.amount = ${APPROVED_AMOUNT})))`;
/** PF63: while the issue says another reward than the one promised, nothing is charged on merge. */
const REWARD_AGREES = `${REWARD_CHANGED} IS NULL`;
const DUE = `SELECT b.id, b.amount, b.poster, b.poster_id, b.merge_rail, r.limit_per_bounty AS repository_reward, ${COMMENTED} AS commented, ${STRIPE_LIMIT} AS stripe_limit, ${PAYPAL_LIMIT} AS paypal_limit, ${CONSENT_AT} AS on_at, s.customer_id, s.payment_method, v.payment_token
  FROM bounties b
  LEFT JOIN pay_repositories r ON r.github_id = b.poster_id AND r.repository = b.repository
  LEFT JOIN pay_settings s ON s.github_id = b.poster_id
  LEFT JOIN paypal_vault v ON v.github_id = b.poster_id
  LEFT JOIN charges c ON c.bounty_id = b.id
  WHERE b.amount > 0 AND (s.payment_method IS NOT NULL OR v.payment_token IS NOT NULL) AND ${CONSENT_AT} IS NOT NULL
    AND ${APPROVED} AND ${REWARD_AGREES}
    AND NOT EXISTS (SELECT 1 FROM meta WHERE key = 'merge_payment_off/' || b.id)
    AND (NOT ${COMMENTED} OR ${paymentCommentsCurrent})
    AND EXISTS (SELECT 1 FROM pull_requests p WHERE p.bounty_id = b.id AND ${landedWhere('p')} AND julianday(p.merged_at) >= julianday(${DEPLOYED_AT}))
    AND (c.state IS NULL OR c.state NOT IN ('paid', 'refunded', 'disputed', 'owner-must-authenticate', 'owner-paying', 'solver-not-ready'))
    AND (c.at IS NULL OR c.at <= ?)
  ORDER BY c.at IS NOT NULL, c.at, b.id LIMIT ?`;
type DueRow = { id: string; amount: number; poster: string; poster_id: number; merge_rail: Rail | null; repository_reward: number | null; commented: number; stripe_limit: number | null; paypal_limit: number | null; on_at: string; customer_id: string | null; payment_method: string | null; payment_token: string | null };

const LOOK_AGAIN_MS = 300000; // A state that may change is looked at this often, never faster.

async function retryMergeAllowed(env: Env, id: string, number: number, account: string, provider: string | null): Promise<boolean> {
  const row = await env.DB.prepare(`SELECT ${CONSENT_AT} AS consent_at, ${COMMENTED} AS commented, ${DEPLOYED_AT} AS deployed_at, p.merged_at,
    s.account_id, s.ready, s.ready_at, a.payer_id, a.at AS paypal_at FROM bounties b
    JOIN pull_requests p ON p.bounty_id = b.id AND p.number = ?
    LEFT JOIN pay_repositories r ON r.github_id = b.poster_id AND r.repository = b.repository
    LEFT JOIN stripe_accounts s ON s.github_id = p.author_id LEFT JOIN paypal_accounts a ON a.github_id = p.author_id WHERE b.id = ? AND ${REWARD_AGREES}`).bind(number, id).first<{
      consent_at: string | null; commented: number; deployed_at: string | null; merged_at: string | null;
      account_id: string | null; ready: number | null; ready_at: string | null; payer_id: string | null; paypal_at: number | null;
    }>();
  if (row === null || row.consent_at === null || row.deployed_at === null || row.merged_at === null) return false;
  const merged = Date.parse(row.merged_at);
  if (!(merged >= Date.parse(row.deployed_at)) || !(row.commented === 1 ? merged > Date.parse(row.consent_at) : merged >= Date.parse(row.consent_at))) return false;
  return provider === 'paypal' ? row.payer_id === account && row.paypal_at !== null && Number.isFinite(row.paypal_at) && row.paypal_at <= merged
    : row.account_id === account && row.ready === 1 && row.ready_at !== null && Date.parse(row.ready_at) <= merged;
}

async function reconcileCharge(env: Env, now: number): Promise<boolean> {
  const held = await env.DB.prepare(`SELECT c.bounty_id, c.pull_number, c.solver, c.account_id, c.amount, c.payment_method, c.provider, c.origin, c.at, s.customer_id
    FROM charges c LEFT JOIN pay_settings s ON s.github_id = (SELECT poster_id FROM bounties WHERE id = c.bounty_id) AND s.payment_method = c.payment_method
    WHERE c.state = 'charging' AND c.at <= ? AND c.pull_number IS NOT NULL AND c.solver IS NOT NULL AND c.account_id IS NOT NULL
      AND c.amount > 0 AND c.payment_method IS NOT NULL AND ((c.provider = 'paypal' AND ?) OR (c.provider IS NULL AND ?))
      AND NOT EXISTS (SELECT 1 FROM events WHERE bounty_id = c.bounty_id AND type = 'paid' AND withdrawn = 0
        UNION SELECT 1 FROM paid_clicks WHERE bounty_id = c.bounty_id AND withdrawn = 0)
    ORDER BY c.at, c.bounty_id LIMIT 1`).bind(now - STALE_CLAIM_MS, paypalOn(env) ? 1 : 0, stripeOn(env) ? 1 : 0).first<{
      bounty_id: string; pull_number: number; solver: string; account_id: string; amount: number; payment_method: string; provider: string | null; origin: string | null; at: number; customer_id: string | null;
    }>();
  if (held === null) return false;
  // A bounty off the board keeps its charge row: what was started is still looked up, and nothing new is taken.
  const onBoard = await env.DB.prepare('SELECT 1 AS yes FROM bounties WHERE id = ?').bind(held.bounty_id).first() !== null;
  const allowCharge = onBoard && (held.origin === 'agent' || held.origin === 'owner' || await retryMergeAllowed(env, held.bounty_id, held.pull_number, held.account_id, held.provider));
  const pull: Merged = { number: held.pull_number, author: held.solver, author_id: null, merged_at: '', association: null, on_default: null };
  if (held.provider === 'paypal') {
    try { await chargeVault(env, held.bounty_id, held.amount, pull, held.account_id, held.payment_method, held.at, now, 'merge', allowCharge); }
    catch (error) { if (!(error instanceof PayPalUnavailable)) throw error; }
  } else await chargeStripe(env, held.bounty_id, held.amount, { act: 'charge', pull, account: held.account_id,
    card: { payment_method: held.payment_method, customer: held.customer_id ?? '', limit: held.amount } }, held.at, now, 'merge', allowCharge);
  return allowCharge;
}

/** Who can be paid here, by GitHub's facts and the account tied to the merged author's id. Shared by the machine and the owner's click. */
/**
 * Who a payment on this bounty goes to. Without `chosen`, the merge decides (one landed pull request). With `chosen`, the
 * owner's choice (PF32): on a listed bounty any linked pull request's author, merged or not; on a posted bounty one of
 * the landed ones. The rest of the rule (connected, ready, not self-dealt) is unchanged.
 */
export async function payeeFacts(env: Env, id: string, chosen?: string, forMerge = false): Promise<Pick<ChargeFacts, 'landed' | 'solver' | 'recorded' | 'poster_id'>> {
  const db = env.DB;
  const bounty = await db.prepare(`SELECT source, poster, poster_id, approval, ${APPROVED_AT} AS approval_at FROM bounties b WHERE id = ?`).bind(id).first<{ source: string; poster: string; poster_id: number | null; approval: string | null; approval_at: string | null }>();
  const listed = chosen !== undefined && bounty?.source === 'listed';
  const commented = forMerge && (bounty?.source === 'listed' || bounty?.approval != null);
  const all = (await db.prepare(`SELECT number, author, author_id, merged_at, association, on_default, landing_sha FROM pull_requests WHERE bounty_id = ? AND ${listed ? '1 = 1' : landedWhere()} ORDER BY number`).bind(id).all<Merged>()).results;
  let eligible = commented && bounty != null ? all.filter(pull => bounty.approval !== 'pending' && bounty.approval_at !== null && Date.parse(pull.merged_at) > Date.parse(bounty.approval_at) && notCounted(pull, bounty.poster, bounty.poster_id) === null) : all;
  if (commented && bounty != null) {
    const unknown = await db.prepare(`SELECT 1 FROM pull_requests WHERE bounty_id = ? AND state = 'merged' AND merged_at > ?
      AND ((on_default IS NULL AND landing_sha IS NULL) OR landing_check IS NOT NULL OR head_sha IS NULL) LIMIT 1`).bind(id, bounty.approval_at).first();
    if (unknown !== null) eligible = [];
  }
  const landed = chosen === undefined ? eligible : all.filter(pull => pull.author.toLowerCase() === chosen.toLowerCase()).slice(-1);
  const authorId = landed.length === 1 ? landed[0]!.author_id : null;
  const solver = authorId === null ? null : await db.prepare('SELECT account_id, ready, ready_at FROM stripe_accounts WHERE github_id = ?').bind(authorId).first<{ account_id: string; ready: number; ready_at: string | null }>();
  const events = await db.prepare(`SELECT 1 FROM events WHERE bounty_id = ? AND type = 'paid' AND withdrawn = 0 UNION SELECT 1 FROM paid_clicks WHERE bounty_id = ? AND withdrawn = 0 LIMIT 1`).bind(id, id).first();
  return { landed, solver: solver === null ? null : { account_id: solver.account_id, ready: solver.ready === 1 && (!forMerge || (solver.ready_at !== null && Date.parse(solver.ready_at) <= Date.parse(landed[0]!.merged_at))) }, recorded: events !== null, poster_id: bounty?.poster_id ?? null };
}

/** The switch is on, a merge landed: start what is due. Returns how many were looked at. */
export async function settleCharges(env: Env): Promise<number> {
  if (!stripeOn(env) && !paypalOn(env)) return 0;
  const db = env.DB;
  const now = env.now?.() ?? Date.now();
  if (await reconcileCharge(env, now)) return 1;
  const due = (await db.prepare(DUE).bind(now - LOOK_AGAIN_MS, CHARGES_PER_RUN).all<DueRow>()).results;
  for (const row of due) {
    const { landed, solver, recorded } = await payeeFacts(env, row.id, undefined, true);
    const paypalSolver = landed.length === 1 && landed[0]!.author_id !== null ? await db.prepare('SELECT payer_id, at FROM paypal_accounts WHERE github_id = ?').bind(landed[0]!.author_id).first<{ payer_id: string; at: number }>() : null;
    const paypalReady = paypalSolver !== null && Number.isFinite(paypalSolver.at) && paypalSolver.at <= Date.parse(landed[0]!.merged_at);
    const rails = await paymentRail(env, row.poster_id, row.merge_rail, { stripe: solver?.ready === true, paypal: paypalReady });
    if (rails.needs_choice) { await saveCharge(env, row.id, 'choose-rail', landed.length === 1 ? landed[0]! : null, null, null, null, row.amount, now); continue; }
    const useStripe = rails.selected_rail === 'stripe' && stripeOn(env) && row.payment_method !== null && solver?.ready === true;
    const usePayPal = rails.selected_rail === 'paypal' && paypalOn(env) && row.payment_token !== null && paypalReady;
    const method = rails.selected_rail === 'paypal' ? row.payment_token : row.payment_method;
    if (method === null || (rails.selected_rail === 'stripe' ? !stripeOn(env) : !paypalOn(env))) { await saveCharge(env, row.id, 'looked', null, null, null, null, row.amount, now); continue; }
    const held = await db.prepare('SELECT state, payment_method, provider, at FROM charges WHERE bounty_id = ?').bind(row.id).first<ChargeRow & { provider: string | null }>();
    if (held?.state === 'charging' && (held.payment_method !== method || (held.provider === 'paypal') !== usePayPal)) continue;
    const limit = rails.selected_rail === 'paypal' ? row.paypal_limit : row.stripe_limit;
    const decision = decide({
      amount: row.amount, poster: row.poster, poster_id: row.poster_id, landed, on_at: row.on_at,
      card: { payment_method: method, customer: row.customer_id ?? '', limit: limit ?? 0 },
      solver: usePayPal ? { account_id: paypalSolver!.payer_id, ready: true } : useStripe ? solver : null,
      recorded, row: held, maximum: row.commented === 1, reward: row.repository_reward ?? limit ?? 0
    }, now);
    // Looked at, and its turn passes: one bounty that cannot move must not hold up the others.
    if (decision.act === 'nothing') { await db.prepare(`INSERT INTO charges (bounty_id, state, at) VALUES (?, 'looked', ?) ON CONFLICT (bounty_id) DO UPDATE SET at = excluded.at`).bind(row.id, now).run(); continue; }
    if (decision.act === 'settle') { await saveCharge(env, row.id, decision.state, decision.pull, null, null, null, row.amount, now); continue; }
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
    SELECT ?, 'charging', ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS
      (SELECT 1 FROM events WHERE bounty_id = ? AND type = 'paid' AND withdrawn = 0 UNION SELECT 1 FROM paid_clicks WHERE bounty_id = ? AND withdrawn = 0)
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
  const bounty = await db.prepare(`SELECT b.poster, b.merge_rail, s.customer_id, s.payment_method, s.limit_per_bounty AS stripe_limit,
    v.payment_token, v.limit_per_bounty AS paypal_limit FROM bounties b
    LEFT JOIN pay_settings s ON s.github_id = b.poster_id LEFT JOIN paypal_vault v ON v.github_id = b.poster_id
    WHERE b.id = ? AND b.poster_id = ? AND b.amount = ? AND b.amount > 0 AND COALESCE(b.approval, '') != 'pending'`)
    .bind(id, posterId, amount).first<{ poster: string; merge_rail: Rail | null; customer_id: string | null; payment_method: string | null; stripe_limit: number | null; payment_token: string | null; paypal_limit: number | null }>();
  if (bounty === null) return;
  const held = await db.prepare('SELECT state, payment_method, at FROM charges WHERE bounty_id = ?').bind(id).first<ChargeRow>();
  if (held?.state === 'solver-not-ready') await db.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES (?, 'solver-not-ready')`).bind(`merge_payment_off/${id}`).run();
  if (held !== null && [...SETTLED, 'charging', 'owner-paying', 'owner-must-authenticate'].includes(held.state)) return;
  if (await db.prepare(`SELECT 1 FROM events WHERE bounty_id = ? AND type = 'paid' AND withdrawn = 0 UNION SELECT 1 FROM paid_clicks WHERE bounty_id = ? AND withdrawn = 0`).bind(id, id).first() !== null) return;
  const pull = await db.prepare(`SELECT number, author, author_id, merged_at, association, on_default, landing_sha FROM pull_requests
    WHERE bounty_id = ? AND author = ? COLLATE NOCASE ORDER BY number DESC LIMIT 1`).bind(id, login).first<Merged>();
  if (pull === null) return;
  const now = env.now?.() ?? Date.now();
  const refuse = async (state: ChargeState) => {
    if (state === 'solver-not-ready') await db.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES (?, 'solver-not-ready')`).bind(`merge_payment_off/${id}`).run();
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
  if (rails.needs_choice) { await refuse('choose-rail'); return; }
  if (rails.selected_rail === null || !rails.saved_rails.includes(rails.selected_rail) || (rails.selected_rail === 'stripe' ? !stripeOn(env) : !paypalOn(env))) { await refuse('looked'); return; }
  const useStripe = rails.selected_rail === 'stripe' && stripeOn(env) && bounty.payment_method !== null && solver?.ready === 1;
  const usePayPal = rails.selected_rail === 'paypal' && paypalOn(env) && bounty.payment_token !== null && paypal !== null;
  if (!useStripe && !usePayPal) { await refuse(bounty.payment_method === null && bounty.payment_token === null ? 'looked' : 'solver-not-ready'); return; }
  const limit = usePayPal ? bounty.paypal_limit : bounty.stripe_limit;
  if (limit === null || amount > limit) { await refuse('refused-over-limit'); return; }
  if (usePayPal) {
    try { await chargeVault(env, id, amount, pull, paypal!.payer_id, bounty.payment_token!, held?.at ?? null, now, 'agent'); }
    catch (error) { if (!(error instanceof PayPalUnavailable)) throw error; }
  } else await chargeStripe(env, id, amount, { act: 'charge', pull, account: solver!.account_id,
    card: { payment_method: bounty.payment_method!, customer: bounty.customer_id!, limit } }, held?.at ?? null, now, 'agent');
}

async function saveCharge(env: Env, id: string, state: ChargeState, pull: Merged | null, account: string | null, card: string | null, intent: string | null, amount: number, now: number): Promise<void> {
  if (state === 'solver-not-ready') await env.DB.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES (?, 'solver-not-ready')`).bind(`merge_payment_off/${id}`).run();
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

/**
 * The owner finishing a card that asked to authenticate. The stopped payment is cancelled, then Stripe's own
 * page takes the same amount to the same account. The session id is what the completed event must name.
 */
export async function authenticationPage(env: Env, id: string, origin: string, now: number): Promise<{ url: string } | { error: string }> {
  const row = await env.DB.prepare('SELECT account_id, amount, payment_intent, pull_number FROM charges WHERE bounty_id = ? AND state = ?').bind(id, 'owner-must-authenticate').first<{ account_id: string; amount: number; payment_intent: string | null; pull_number: number }>();
  if (row === null) return { error: 'Nothing here is waiting for authentication. Nothing changed.' };
  const on = { account: row.account_id };
  if (row.payment_intent?.startsWith('pi_') === true) await stripe(env, 'POST', `/v1/payment_intents/${row.payment_intent}/cancel`, {}, on);
  const session = await stripe(env, 'POST', '/v1/checkout/sessions', checkoutForm(id, row.amount, row.pull_number, origin), { ...on, idempotency: `pf11/${id}/authenticate/${Math.floor(now / 3600000)}` });
  if (session.status !== 200 || typeof session.json['url'] !== 'string' || typeof session.json['id'] !== 'string') return { error: `${errorWords(session)} Nothing was charged.` };
  await env.DB.prepare('UPDATE charges SET payment_intent = ?, at = ? WHERE bounty_id = ?').bind(session.json['id'], now, id).run();
  return { url: session.json['url'] };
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
  if (!stripeOn(env)) return { can_pay: false, pay_note: 'Paying through Stripe is not set up on this board. The ways to pay on this page still work.' };
  const decision = decidePay({ ...found.facts, reward: found.facts.amount }); // Offered on the promised amount; the click names the one it pays.
  return { can_pay: decision.act === 'open', pay_note: decision.act === 'refuse' && decision.shown ? decision.words : null };
}

const isPaid = (session: Record<string, unknown>): boolean => session['status'] === 'complete' && session['payment_status'] === 'paid';

/** Stripe's page says it was paid, so the board's row does. The same words as the webhook, for when that one is late. */
async function recordPage(env: Env, id: string, session: Record<string, unknown>, now: number): Promise<void> {
  await env.DB.prepare(`UPDATE charges SET state = 'paid', payment_intent = ?, at = ? WHERE bounty_id = ? AND state = 'owner-paying' AND provider IS NULL`).bind(typeof session['payment_intent'] === 'string' ? session['payment_intent'] : null, now, id).run();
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
  const winner = await env.DB.prepare(`SELECT at, provider, amount FROM charges WHERE bounty_id = ? AND state = 'owner-paying'`).bind(id).first<{ at: number; provider: string | null; amount: number | null }>();
  return winner !== null && winner.provider === provider && winner.amount === amount ? { at: winner.at } : null;
}

/** Before PayPal's page opens: a Stripe page still open could be paid as well, so it must go first. */
export async function retireStripePage(env: Env, id: string, now: number): Promise<'paid' | 'gone' | 'failed'> {
  const row = await env.DB.prepare(`SELECT account_id, payment_intent FROM charges WHERE bounty_id = ? AND state = 'owner-paying' AND provider IS NULL`).bind(id).first<{ account_id: string; payment_intent: string | null }>();
  if (row === null || row.payment_intent?.startsWith('cs_') !== true) return 'gone';
  const on = { account: row.account_id };
  const read = await stripe(env, 'GET', `/v1/checkout/sessions/${row.payment_intent}`, undefined, on);
  if (read.status === 200 && isPaid(read.json)) { await recordPage(env, id, read.json, now); return 'paid'; }
  if (read.status === 200 && read.json['status'] === 'expired') return 'gone';
  const expired = await stripe(env, 'POST', `/v1/checkout/sessions/${row.payment_intent}/expire`, {}, on);
  return expired.status === 200 ? 'gone' : 'failed';
}

/**
 * The poster's click. One bounty has one live page: a page still open is opened again, and clicks at once share
 * one key, so they share one page. The claim stops the machine charging while a person is on Stripe's page.
 */
export async function openPayPage(env: Env, id: string, origin: string, now: number, chosen?: string, reward?: unknown): Promise<{ url: string } | { paid: true } | { error: string }> {
  const found = await payFacts(env, id, chosen, reward);
  if (found === null) return { error: 'This bounty is not on the board. Nothing was charged.' };
  const decision = decidePay(found.facts);
  if (decision.act === 'refuse') return { error: decision.words };
  const { pull, account, amount } = decision;
  const { row } = found;
  const held = row?.state === 'owner-paying' && row.payment_intent?.startsWith('cs_') === true ? row.payment_intent : null;
  if (held !== null && row!.account_id === account) {
    const read = await stripe(env, 'GET', `/v1/checkout/sessions/${held}`, undefined, { account });
    if (read.status === 200 && isPaid(read.json)) { await recordPage(env, id, read.json, now); return { paid: true }; }
    if (read.status === 200 && read.json['status'] === 'open') {
      if (read.json['amount_total'] === amount * 100 && typeof read.json['url'] === 'string') return { url: read.json['url'] };
      await stripe(env, 'POST', `/v1/checkout/sessions/${held}/expire`, {}, { account }); // The reward changed: the old page must not stay payable.
    }
  }
  const first = await lookFirst(env, id, account);
  if (first?.state === 'paid') {
    await saveCharge(env, id, 'paid', pull, account, null, first.payment_intent, amount, now);
    return { paid: true };
  }
  if (first !== null) return { error: CHARGE_WORDS[first.state as 'solver-disconnected' | 'solver-not-ready'] };
  const now_held = await claimPage(env, id, row, pull, account, amount, null, held, now);
  if (now_held === null) return { error: 'A charge has been started and has not finished. Nothing more was charged. Next: reload this page in a few minutes.' };
  const session = await stripe(env, 'POST', '/v1/checkout/sessions', { ...checkoutForm(id, amount, pull.number, origin), expires_at: String(Math.floor(now_held.at / 1000) + PAGE_MINUTES * 60) }, { account, idempotency: `pf13/${id}/pay/${held ?? 'first'}` });
  if (session.status !== 200 || typeof session.json['url'] !== 'string' || typeof session.json['id'] !== 'string') return { error: `${errorWords(session)} Nothing was charged.` };
  await env.DB.prepare(`UPDATE charges SET payment_intent = ? WHERE bounty_id = ? AND state = 'owner-paying' AND provider IS NULL`).bind(session.json['id'], id).run();
  return { url: session.json['url'] };
}

/** The poster back from Stripe's page, ahead of the webhook. Nothing to do for anyone else. */
export async function readPayPage(env: Env, id: string, githubId: number, now: number): Promise<void> {
  if (!stripeOn(env)) return;
  const row = await env.DB.prepare(`SELECT c.account_id, c.payment_intent FROM charges c JOIN bounties b ON b.id = c.bounty_id WHERE c.bounty_id = ? AND c.state = 'owner-paying' AND c.provider IS NULL AND b.poster_id = ?`).bind(id, githubId).first<{ account_id: string; payment_intent: string | null }>();
  if (row === null || row.payment_intent === null) return;
  const read = await stripe(env, 'GET', `/v1/checkout/sessions/${row.payment_intent}`, undefined, { account: row.account_id });
  if (read.status === 200 && isPaid(read.json)) await recordPage(env, id, read.json, now);
}

/** Which of these bounties pay on merge right now: the poster's own switch, a saved card, and the reward approved for its repository. */
export async function payingIds(env: Env, ids: readonly string[]): Promise<ReadonlySet<string>> {
  if ((!stripeOn(env) && !paypalOn(env)) || ids.length === 0) return new Set();
  const { results } = await env.DB.prepare(`SELECT b.id, b.amount, b.merge_rail, r.limit_per_bounty AS repository_reward, ${COMMENTED} AS commented, p.rail, COALESCE(p.fallback, 0) AS fallback,
      s.payment_method IS NOT NULL AS stripe_saved, v.payment_token IS NOT NULL AS paypal_saved, ${STRIPE_LIMIT} AS stripe_limit, ${PAYPAL_LIMIT} AS paypal_limit FROM bounties b
    LEFT JOIN pay_repositories r ON r.github_id = b.poster_id AND r.repository = b.repository
    LEFT JOIN pay_settings s ON s.github_id = b.poster_id
    LEFT JOIN paypal_vault v ON v.github_id = b.poster_id
    LEFT JOIN payment_preferences p ON p.github_id = b.poster_id
    WHERE b.id IN (SELECT value FROM json_each(?)) AND b.amount > 0 AND ${CONSENT_AT} IS NOT NULL AND ${APPROVED} AND ${REWARD_AGREES}
      AND NOT EXISTS (SELECT 1 FROM meta WHERE key = 'merge_payment_off/' || b.id)
      AND NOT EXISTS (SELECT 1 FROM charges WHERE bounty_id = b.id AND state = 'solver-not-ready')
      AND ((? AND s.payment_method IS NOT NULL AND b.amount <= ${STRIPE_LIMIT} AND (${COMMENTED} OR b.amount = COALESCE(r.limit_per_bounty, s.limit_per_bounty)))
        OR (? AND v.payment_token IS NOT NULL AND b.amount <= ${PAYPAL_LIMIT} AND (${COMMENTED} OR b.amount = COALESCE(r.limit_per_bounty, v.limit_per_bounty))))`).bind(JSON.stringify(ids), stripeOn(env) ? 1 : 0, paypalOn(env) ? 1 : 0).all<{
          id: string; amount: number; repository_reward: number | null; commented: number; merge_rail: Rail | null; rail: Rail | null; fallback: number; stripe_saved: number; paypal_saved: number; stripe_limit: number | null; paypal_limit: number | null;
        }>();
  return new Set(results.filter(row => {
    const choice = chooseRail({ stripe: row.stripe_saved === 1, paypal: row.paypal_saved === 1, rail: row.rail, fallback: row.fallback === 1, override: row.merge_rail });
    const fits = (rail: Rail) => {
      const limit = rail === 'stripe' ? row.stripe_limit : row.paypal_limit;
      return choice.saved_rails.includes(rail) && (rail === 'stripe' ? stripeOn(env) : paypalOn(env)) && limit !== null && row.amount <= limit && (row.commented === 1 || row.amount === (row.repository_reward ?? limit));
    };
    return choice.selected_rail !== null && (fits(choice.selected_rail) || (choice.fallback && fits(choice.selected_rail === 'stripe' ? 'paypal' : 'stripe')));
  }).map(row => row.id));
}

export async function mergePaymentFact(env: Env, id: string, origin: string) {
  const row = await env.DB.prepare(`SELECT b.source, b.approval, b.amount, ${REWARD_CHANGED} AS changed, r.limit_per_bounty AS repository_reward, ${COMMENTED} AS commented, ${APPROVED_AT} AS approval_at, ${APPROVED_AMOUNT} AS approved_amount,
    ${CONSENT_AT} AS consent_at, ${DEPLOYED_AT} AS deployed_at, ${STRIPE_LIMIT} AS stripe_limit, ${PAYPAL_LIMIT} AS paypal_limit, s.payment_method, v.payment_token, ${paymentCommentsCurrent} AS comments_current, (SELECT provider FROM charges WHERE bounty_id = b.id) AS charge_provider
    FROM bounties b LEFT JOIN pay_settings s ON s.github_id = b.poster_id LEFT JOIN paypal_vault v ON v.github_id = b.poster_id
    LEFT JOIN pay_repositories r ON r.github_id = b.poster_id AND r.repository = b.repository WHERE b.id = ?`).bind(id).first<{
      source: string; approval: string | null; amount: number; changed: number | null; repository_reward: number | null; commented: number; approval_at: string | null; approved_amount: number | null; consent_at: string | null; deployed_at: string | null; stripe_limit: number | null; paypal_limit: number | null; payment_method: string | null; payment_token: string | null; comments_current: number; charge_provider: string | null;
    }>();
  if (row === null) return null;
  const links = setupLinks(origin, id);
  const commented = row.commented === 1;
  const reasons: string[] = [];
  const stripeSaved = stripeOn(env) && row.payment_method !== null;
  const paypalSaved = paypalOn(env) && row.payment_token !== null;
  if (row.changed !== null) reasons.push(`${rewardWords(row.amount, row.changed)} Nothing is charged on merge while they differ: the poster pays the amount they choose from the bounty page, or edits the issue back to $${row.amount}.`);
  if (row.approval === 'pending') reasons.push('The import is pending approval.');
  if (!stripeSaved && !paypalSaved) reasons.push('The poster has no saved payment method available on this board. A human can save Stripe or PayPal using the setup links.');
  if (row.consent_at === null) reasons.push(commented ? 'No pay-on-merge consent: the poster can opt in with the exact on merge approval comment, including an already-approved direct listing. A repository switch does not authorize imported bounties or agent-prepared branch posts.' : 'No pay-on-merge consent: enable the repository before the merge.');
  if (commented && (row.approval_at === null || row.amount !== row.approved_amount)) reasons.push('The approval time or approved reward is not verified.');
  if (commented && row.comments_current !== 1) reasons.push('Payment comments have not been read after the verified landing.');
  const { landed, recorded } = await payeeFacts(env, id, undefined, true);
  const owner = await env.DB.prepare('SELECT poster_id, merge_rail FROM bounties WHERE id = ?').bind(id).first<{ poster_id: number | null; merge_rail: Rail | null }>();
  const baseChoice = await paymentRail(env, owner!.poster_id, owner!.merge_rail);
  const pulls = await env.DB.prepare(`SELECT p.author, MAX(COALESCE(s.ready, 0)) AS stripe, MAX(a.payer_id IS NOT NULL) AS paypal
    FROM pull_requests p LEFT JOIN stripe_accounts s ON s.github_id = p.author_id LEFT JOIN paypal_accounts a ON a.github_id = p.author_id
    WHERE p.bounty_id = ? AND p.state IN ('open', 'merged') GROUP BY p.author ORDER BY p.author LIMIT 50`).bind(id).all<{ author: string; stripe: number; paypal: number }>();
  const solvers = pulls.results.map(p => {
    const choice = chooseRail({ stripe: baseChoice.saved_rails.includes('stripe'), paypal: baseChoice.saved_rails.includes('paypal'), rail: baseChoice.account_rail, fallback: baseChoice.fallback, override: baseChoice.override }, { stripe: p.stripe === 1, paypal: p.paypal === 1 });
    const can_receive = choice.selected_rail === 'stripe' ? stripeSaved && p.stripe === 1 : choice.selected_rail === 'paypal' && paypalSaved && p.paypal === 1;
    const missingPayout = (p.stripe !== 1 && p.paypal !== 1) || (choice.selected_rail === 'stripe' && p.stripe !== 1) || (choice.selected_rail === 'paypal' && p.paypal !== 1);
    return { login: p.author, stripe_ready: p.stripe === 1, paypal_connected: p.paypal === 1, can_receive,
      ...(missingPayout ? { reason: p.stripe !== 1 && p.paypal !== 1 ? 'No ready Stripe payout account or connected PayPal account.' : 'No usable payout account on the selected payment rail.', setup_urls: { stripe: links.stripe_payouts, paypal: links.paypal_payouts } } : {}) };
  });
  const solver = landed.length === 1 ? solvers.find(p => p.login.toLowerCase() === landed[0]!.author.toLowerCase()) : undefined;
  const rails = await paymentRail(env, owner!.poster_id, owner!.merge_rail, { stripe: solver?.stripe_ready === true, paypal: solver?.paypal_connected === true });
  if (rails.needs_choice) reasons.push(`${CHARGE_WORDS['choose-rail']} ${links.payment_rail}`);
  const provider = rails.selected_rail === 'stripe' && solver?.stripe_ready && stripeSaved ? 'Stripe' : rails.selected_rail === 'paypal' && solver?.paypal_connected && paypalSaved ? 'PayPal' : null;
  if (rails.selected_rail !== null && !rails.saved_rails.includes(rails.selected_rail)) reasons.push('The selected payment rail has no saved method. Use its setup link.');
  const selectedAvailable = rails.selected_rail !== null && rails.saved_rails.includes(rails.selected_rail) && (rails.selected_rail === 'stripe' ? stripeOn(env) : paypalOn(env));
  if (rails.selected_rail !== null && !(rails.selected_rail === 'stripe' ? stripeOn(env) : paypalOn(env))) reasons.push('The selected payment provider is not set up on this board.');
  const limit = rails.selected_rail === 'paypal' ? row.paypal_limit : rails.selected_rail === 'stripe' ? row.stripe_limit : 0;
  if (limit === null || row.amount > limit || (!commented && row.amount !== (row.repository_reward ?? limit))) reasons.push('The reward is outside the authorized limit.');
  if (recorded) reasons.push('A payment is already recorded.');
  if (landed.length === 0) reasons.push('No eligible merged pull request with a verified default-branch landing after approval.');
  if (landed.length > 1) reasons.push('More than one eligible solution landed; the owner decides.');
  if (landed.length === 1 && row.consent_at !== null && (commented ? Date.parse(landed[0]!.merged_at) <= Date.parse(row.consent_at) : Date.parse(landed[0]!.merged_at) < Date.parse(row.consent_at))) reasons.push('The merge predates pay-on-merge consent.');
  const poster = await env.DB.prepare('SELECT poster, poster_id FROM bounties WHERE id = ?').bind(id).first<{ poster: string; poster_id: number | null }>();
  if (landed.length === 1 && notCounted(landed[0]!, poster!.poster, poster!.poster_id) !== null) reasons.push('The author is the poster or has repository access, or GitHub did not state their association.');
  if (landed.length === 1 && selectedAvailable && provider === null) reasons.push('The solver is not ready to receive on an available pay-on-merge rail.');
  const edited = await getMetas(env.DB, [`edited_comment/approve/${id}`, `edited_comment/pay/${id}`]);
  const charge = await chargeOf(env, id);
  const terminal = charge?.state === 'solver-not-ready' || await env.DB.prepare('SELECT 1 FROM meta WHERE key = ?').bind(`merge_payment_off/${id}`).first() !== null;
  const preDeployment = landed.length > 0 && landed.every(pull => row.deployed_at === null || !(Date.parse(pull.merged_at) >= Date.parse(row.deployed_at)));
  const automaticChargeOff = terminal || preDeployment;
  if (charge?.state !== 'solver-not-ready' && terminal) reasons.push(CHARGE_WORDS['solver-not-ready']);
  if (preDeployment) reasons.push('Automatic charge on merge is off for pre-deployment merges. The poster can pay by one-click or record an outside payment.');
  if (charge !== null && charge.state !== 'owner-decides' && charge.state !== 'refused-over-limit') {
    const words = chargeWords(charge.state, row.charge_provider); if (words !== null) reasons.push(words);
  }
  return { configured: (await payingIds(env, [id])).has(id), will_pay: reasons.length === 0, automatic_charge_off: automaticChargeOff, provider, reasons,
    ...(edited.size > 0 ? { edited_comments_ignored: { comments: [...edited.values()].map(Number), note: 'The board ignores an edited comment, because others with write access can edit it. If it is still needed, its author posts a new comment.' } } : {}), rail_choice: { ...rails, choice_url: links.payment_rail },
    setup_urls: { stripe: links.stripe_card, paypal: links.paypal_vault }, solvers,
    pay_now: { comment: payComment(id, row.amount), note: 'The poster can post this exact case-insensitive comment on the bounty issue to pay a linked PR author without a merge, repository switch or board session. The approved reward must fit the saved method’s default limit, with no self/repository-access payee or prior payment/record/in-flight charge. The poster chooses a default rail when both are saved. Fallback is off unless explicitly enabled; a via stripe or via paypal override never falls back. A refused comment is not retried; after fixing setup, post a new comment. An in-flight charge must be resolved first.' },
    fallback: 'The owner may choose a linked author and pay through Checkout or by hand.' };
}

/**
 * Whose bounties on one repository pay on merge (PF20): the owner's tool reads it to name the one step only the
 * signed-in page takes. Logins only, as each bounty's pays_on_merge already shows: no card, no amount, no account.
 */
export async function payOnMergeOf(env: Env, repository: string): Promise<{ repository: string; set_up: boolean; on_for: string[] }> {
  if (!stripeOn(env)) return { repository, set_up: false, on_for: [] };
  const { results } = await env.DB.prepare(`SELECT COALESCE(
      (SELECT login FROM sessions WHERE github_id = r.github_id ORDER BY expires_at DESC LIMIT 1),
      (SELECT poster FROM bounties WHERE poster_id = r.github_id ORDER BY created_at DESC LIMIT 1)) AS login
    FROM pay_repositories r JOIN pay_settings s ON s.github_id = r.github_id
    WHERE r.repository = ? AND s.payment_method IS NOT NULL ORDER BY r.on_at LIMIT 10`).bind(repository).all<{ login: string | null }>();
  return { repository, set_up: true, on_for: results.map(row => row.login).filter((login): login is string => login !== null) };
}

/** One bounty's charge, for its facts. `looked` is the board's own bookkeeping and says nothing. */
export const chargeOf = async (env: Env, id: string): Promise<{ state: Exclude<ChargeState, 'looked'>; at: number; amount: number | null; solver: string | null } | null> =>
  env.DB.prepare(`SELECT state, at, amount, solver FROM charges WHERE bounty_id = ? AND state != 'looked'`).bind(id).first();
