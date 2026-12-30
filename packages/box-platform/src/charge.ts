// Automatic payment (PF11): whether an accept starts a charge, and what happened. decide()
// is the whole rule and calls nothing. The board never holds money: a direct charge
// goes from the owner's saved card to the solver's own Stripe account. The payee is
// enforced here and nowhere else; Stripe would accept any (K46). What an owner allows,
// and up to how much, is automatic.ts's.
import { DEPLOYED_AT, notAllowed, OWNER_SETUP } from './automatic.js';
import { CHARGE_WORDS, endedWords, type ChargeState } from './charge-words.js';
import { BudgetSpent, type Env, GitHub, GitHubUnavailable } from './github.js';
import { notCounted, type AcceptedPull } from './payments.js';
import { accountGone, errorCode, errorWords, isCardError, stripe, StripeUnavailable, stripeOn } from './stripe.js';
import { getMeta, isGone, log, runAll, setMeta, SOLVER_SAID, type Statement } from './store.js';
import { acceptedOf } from './accept.js';
import { DUE_CONDITIONS, DUE_STATES, LOOK_AGAIN_MS, payLine, pictureLine } from './to-do.js';

export { DUE_CONDITIONS, LOOK_AGAIN_MS };

/** Nothing can change these by trying again. Everything else is looked at again when its facts change. */
export const SETTLED: readonly ChargeState[] = ['paid', 'disputed'];
/** A solver who cannot be paid now (not ready, or disconnected): automatic payment for the bounty ends, as the owner decided. */
export const TERMINAL_SOLVER: readonly ChargeState[] = ['solver-not-ready', 'solver-disconnected'];
export const STALE_CLAIM_MS = 120000;

export type Owed = AcceptedPull & { author_id: number | null };
/** The recorded acceptance still names this pull request. Takes the bounty and the number. A claim holds only under it. */
const STILL_ACCEPTED = 'EXISTS (SELECT 1 FROM acceptances WHERE bounty_id = ? AND pull_number = ?)';
export type ChargeRow = { state: ChargeState; payment_method: string | null; at: number; provider?: string | null };
/** The per-bounty off marker (meta `merge_payment_off/<id>`) for what was already owed when a payment rule began: paid by a person only. */
export const FORMER_RULE = 'former-rule';
export const REWARD_REMOVED = 'reward-removed';
export type ChargeFacts = {
  amount: number;
  poster: string;
  poster_id?: number | null;
  /** The accepted solution: at most one. */
  landed: readonly Owed[];
  /** Since when the poster allows automatic payment here, with the poster's GitHub id matched. Null: not allowed. */
  on_at: string | null;
  /** `limit`: the poster's maximum for one bounty. Null: never set. */
  card: { payment_method: string; customer: string; limit: number | null } | null;
  /** The account tied to the accepted author's GitHub id. Never read from anything a solver wrote. */
  solver: { account_id: string; ready: boolean } | null;
  /** The owner has already said they paid, by hand. */
  recorded: boolean;
  row: ChargeRow | null;
};

export type Decision =
  | { act: 'nothing' }
  | { act: 'settle'; state: ChargeState; pull: Owed }
  | { act: 'charge'; pull: Owed; account: string; card: NonNullable<ChargeFacts['card']> };

/** The order is the rule: the first that applies decides. */
export function decide(facts: ChargeFacts, now: number): Decision {
  const { row, card } = facts;
  if (row !== null && (SETTLED.includes(row.state) || row.state === 'refunded')) return { act: 'nothing' }; // After a refund a person pays, never the run.
  if (row?.state === 'owner-must-authenticate' || row?.state === 'owner-paying') return { act: 'nothing' }; // Never again off-session: the owner finishes it or it stands.
  if (row?.state === 'charging' && now - row.at < STALE_CLAIM_MS) return { act: 'nothing' };
  // A choice between card and PayPal that was never made, or a payment taken to PayPal: never charged by itself.
  if (row !== null && ((row.state as string) === 'choose-rail' || row.provider === 'paypal')) return { act: 'nothing' };
  if (facts.amount <= 0 || facts.landed.length === 0 || facts.on_at === null || card === null || facts.recorded) return { act: 'nothing' };
  const pull = facts.landed[0]!;
  if (Date.parse(pull.accepted_at) < Date.parse(facts.on_at)) return { act: 'nothing' }; // Turning it on never charges an old accept.
  if (row?.state === 'not-counted') return { act: 'nothing' }; // Settled under the former association rule: owed, never charged by itself (owner, 26 December 2026).
  if (notCounted(pull, facts.poster, facts.poster_id) !== null) return { act: 'settle', state: 'not-counted', pull };
  const refused = notAllowed(facts.amount, card.limit);
  if (refused !== null) return { act: 'settle', state: refused, pull };
  if (facts.solver === null || !facts.solver.ready) return { act: 'settle', state: 'solver-not-ready', pull };
  if ((row?.state === 'declined' || row?.state === 'stripe-refused' || row?.state === 'provider-refused') && row.payment_method === card.payment_method) return { act: 'nothing' }; // The same card gives the same answer: a new card is a new attempt.
  return { act: 'charge', pull, account: facts.solver.account_id, card };
}

const keyOf = (bounty: string, pull: number, card: string, after: string): string => `pf11/${bounty}/${pull}/${card}${after}`;

/** The off marker after a refund: `refunded/<the refunded payment's id>/<the refund's ISO time>`. It is never removed. */
export const REFUNDED = 'refunded/';
/** What a key that makes a new payment or page ends with after a refund, so the provider cannot answer with the old payment. */
export async function afterRefund(env: Env, id: string): Promise<string> {
  const off = await getMeta(env.DB, `merge_payment_off/${id}`);
  return off?.startsWith(REFUNDED) === true ? `/${off.split('/')[1]}` : '';
}

export type Stands = 'paid' | 'refunded' | 'disputed' | 'none';
/** A dispute in one of these states is over. Only a lost one has taken money back. */
const CLOSED_DISPUTES = ['won', 'lost', 'warning_closed', 'prevented'];

/**
 * What a Stripe payment is worth now, read by its id with its latest charge, never from the search index. Stripe keeps
 * calling a refunded payment succeeded, so this and not its status says whether it pays anything.
 */
export async function paymentStands(env: Env, intent: string, account: string): Promise<Stands> {
  return standsOf(env, intent, account, await readPayment(env, intent, account));
}

const readPayment = (env: Env, intent: string, account: string) => stripe(env, 'GET', `/v1/payment_intents/${encodeURIComponent(intent)}?expand[]=latest_charge`, undefined, { account });

/** paymentStands for a payment already read by readPayment. */
async function standsOf(env: Env, intent: string, account: string, read: Awaited<ReturnType<typeof stripe>>): Promise<Stands> {
  if (read.status === 404) return 'none';
  if (read.status !== 200) throw new StripeUnavailable(`Stripe answered ${read.status}`);
  const charge = read.json['latest_charge'] as { amount?: number; amount_refunded?: number; disputed?: boolean } | null | undefined;
  let returned = charge?.amount_refunded ?? 0;
  let open = false;
  if (charge?.disputed === true) {
    const listed = await stripe(env, 'GET', `/v1/disputes?payment_intent=${encodeURIComponent(intent)}&limit=100`, undefined, { account });
    const disputes = listed.json['data'];
    if (listed.status !== 200 || !Array.isArray(disputes)) throw new StripeUnavailable(`Stripe answered ${listed.status}`);
    for (const dispute of disputes as { status?: string; amount?: number }[]) {
      if (dispute.status === 'lost') returned += dispute.amount ?? 0;
      else if (!CLOSED_DISPUTES.includes(dispute.status ?? '')) open = true;
    }
  }
  if ((charge?.amount ?? 0) > 0 && returned >= charge!.amount!) return 'refunded';
  if (open) return 'disputed';
  return read.json['status'] === 'succeeded' ? 'paid' : 'none';
}

/**
 * A payment was returned in full: the bounty is owed again and the website never charges for it by itself again. One
 * batch, for both providers. Only the row holding that payment moves, so a repeated message changes nothing.
 */
export async function recordRefund(env: Env, payment: string, provider: 'paypal' | null, now: number): Promise<void> {
  const held = `payment_intent = ?1 AND provider IS ?2 AND state IN ('paid', 'disputed')`;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO meta (key, value) SELECT 'merge_payment_off/' || bounty_id, '${REFUNDED}' || payment_intent || '/' || ?3 FROM charges WHERE ${held}
      ON CONFLICT (key) DO UPDATE SET value = excluded.value`).bind(payment, provider, new Date(now).toISOString()),
    env.DB.prepare(`DELETE FROM receipts WHERE bounty_id IN (SELECT bounty_id FROM charges WHERE ${held})`).bind(payment, provider),
    env.DB.prepare(`INSERT INTO to_do (bounty_id, what, due_at) SELECT bounty_id, 'read', ?3 FROM charges WHERE ${held} AND EXISTS (SELECT 1 FROM bounties b WHERE b.id = charges.bounty_id AND b.gone_at IS NULL)
      ON CONFLICT (bounty_id, what) DO UPDATE SET due_at = excluded.due_at`).bind(payment, provider, now),
    pictureLine(env.DB, now, `b.id IN (SELECT bounty_id FROM charges WHERE payment_intent = ? AND provider IS ? AND state IN ('paid', 'disputed'))`, [payment, provider]),
    env.DB.prepare(`UPDATE charges SET state = 'refunded', payment_intent = NULL, account_id = NULL, payment_method = NULL, at = ?3 WHERE ${held}`).bind(payment, provider, now)
  ]);
}

/** A search passed over a refunded payment the row never held: it ends automatic payment too. A recorded refund's marker stays. */
const passedRefund = (env: Env, bounty: string, payment: string): Promise<unknown> => // The time is when the refund was first seen.
  env.DB.prepare(`INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE meta.value NOT LIKE '${REFUNDED}%'`)
    .bind(`merge_payment_off/${bounty}`, `${REFUNDED}${payment}/${new Date(env.now?.() ?? Date.now()).toISOString()}`).run();

/** The row holding this Stripe payment is brought to what the payment is worth now, so the order of messages does not matter. */
async function settleStanding(env: Env, intent: string, account: string, now: number): Promise<void> {
  if (!stripeOn(env)) return;
  const where = `payment_intent = ? AND account_id = ? AND provider IS NULL AND state IN ('paid', 'disputed')`;
  if (await env.DB.prepare(`SELECT 1 AS yes FROM charges WHERE ${where}`).bind(intent, account).first() === null) return;
  const stands = await paymentStands(env, intent, account);
  if (stands === 'refunded') await recordRefund(env, intent, null, now);
  else if (stands !== 'none') await env.DB.batch([
    pictureLine(env.DB, now, `b.id IN (SELECT bounty_id FROM charges WHERE ${where} AND state != ?)`, [intent, account, stands]),
    env.DB.prepare(`UPDATE charges SET state = ?, at = ? WHERE ${where} AND state != ?`).bind(stands, now, intent, account, stands)
  ]);
}

type Attempt = { state: ChargeState; payment_intent: string | null };
/**
 * What an attempt knows of its claim. `at`: the claim's own time. `sentBefore`: an earlier attempt of this claim asked for
 * the payment. `listed`: the payment list was read and shows nothing. `sent`: this attempt has asked.
 */
type Claim = { at: number; sentBefore: boolean; listed: boolean; sent: boolean };

/** Whether this account can be charged now, and a payment already on it answers first, so a lost key cannot charge twice. Null: nothing stands in the way. */
async function lookFirst(env: Env, bounty: string, account: string): Promise<Attempt | null> {
  const about = await stripe(env, 'GET', `/v1/accounts/${account}`);
  if (about.status === 404 || accountGone(about)) return { state: 'solver-disconnected', payment_intent: null }; // account_invalid (403) or 404; any other refusal of ours is StripeUnavailable, thrown by stripe().
  if (about.json['charges_enabled'] !== true) return { state: 'solver-not-ready', payment_intent: null };
  for (let page = '';;) {
    const found = await stripe(env, 'GET', `/v1/payment_intents/search?query=${encodeURIComponent(`metadata['bounty']:'${bounty}' AND status:'succeeded'`)}&limit=20${page}`, undefined, { account });
    if (accountGone(found)) return { state: 'solver-disconnected', payment_intent: null };
    for (const entry of (Array.isArray(found.json['data']) ? found.json['data'] : []) as { id?: string; application?: unknown }[]) {
      // Only a payment this platform made counts: a solver can put any metadata on a payment of their own.
      if (typeof entry.application !== 'string' || entry.id === undefined) continue;
      const stands = await paymentStands(env, entry.id, account);
      if (stands === 'paid' || stands === 'disputed') return { state: stands, payment_intent: entry.id };
      if (stands === 'refunded') await passedRefund(env, bounty, entry.id);
    }
    if (found.json['has_more'] !== true || typeof found.json['next_page'] !== 'string') return null;
    page = `&page=${encodeURIComponent(found.json['next_page'])}`;
  }
}

/**
 * The calls, once decide() said to charge. 'keep': the claim stays as it is and nothing is saved. null: the claim is no
 * longer this attempt's, so no payment was asked for.
 */
async function attempt(env: Env, bounty: string, amount: number, decision: Extract<Decision, { act: 'charge' }>, allowCharge: boolean, origin: 'merge' | 'owner', claim: Claim): Promise<Attempt | 'keep' | null> {
  const { account, card, pull } = decision;
  const on = { account };
  const first = await lookFirst(env, bounty, account);
  if (!allowCharge) return first?.state === 'paid' || first?.state === 'disputed' ? first : { state: 'charging', payment_intent: null };
  if (first !== null) return first;
  const after = await afterRefund(env, bounty);
  if (after !== '' && origin === 'merge') return { state: 'looked', payment_intent: null };
  if (card.customer === '') return claim.sentBefore ? 'keep' : { state: 'looked', payment_intent: null };
  const key = keyOf(bounty, pull.number, card.payment_method, after);
  const clone = await stripe(env, 'POST', '/v1/payment_methods', { customer: card.customer, payment_method: card.payment_method }, { ...on, idempotency: `${key}/clone` });
  if (accountGone(clone)) return { state: 'solver-disconnected', payment_intent: null };
  if (clone.status !== 200 || typeof clone.json['id'] !== 'string') {
    // The search above can lag behind a payment already asked for: only the payment list lets a refusal here end such a claim.
    if (claim.sentBefore && !claim.listed) return 'keep';
    return { state: isCardError(clone) ? 'declined' : 'stripe-refused', payment_intent: null };
  }
  // Written right before the payment is asked for, and only by the claim as it is: from here a lost answer keeps the bounty held.
  if (await env.DB.prepare(`UPDATE charges SET unsent = NULL WHERE bounty_id = ? AND state = 'charging' AND at = ? AND provider IS NULL RETURNING 1 AS yes`).bind(bounty, claim.at).first() === null) return null;
  claim.sent = true;
  const paid = await stripe(env, 'POST', '/v1/payment_intents', {
    amount: String(amount * 100), currency: 'usd', payment_method: clone.json['id'], confirm: 'true', off_session: 'true',
    'metadata[bounty]': bounty, 'metadata[pull_request]': String(pull.number)
  }, { ...on, idempotency: key });
  if (paid.status === 200) return { state: paid.json['status'] === 'succeeded' ? 'paid' : 'charging', payment_intent: typeof paid.json['id'] === 'string' ? paid.json['id'] : null };
  if (accountGone(paid)) return { state: 'solver-disconnected', payment_intent: null };
  const error = paid.json['error'] as { payment_intent?: { id?: unknown } } | undefined;
  const intent = typeof error?.payment_intent?.id === 'string' ? error.payment_intent.id : null;
  return { state: !isCardError(paid) ? 'stripe-refused' : errorCode(paid) === 'authentication_required' ? 'owner-must-authenticate' : 'declined', payment_intent: intent };
}

/** The solver's word that they were paid by hand. `id` is SQL. */
export const RECORDED = (id: string): string => `EXISTS (SELECT 1 FROM paid_clicks WHERE bounty_id = ${id} AND ${SOLVER_SAID()})`;
const isRecorded = async (env: Env, id: string): Promise<boolean> => await env.DB.prepare(`SELECT 1 FROM bounties b WHERE b.id = ? AND ${RECORDED('b.id')}`).bind(id).first() !== null;

const SOLVERS_MAX = 50;

export type DueRow = { id: string; amount: number; poster: string; poster_id: number; on_at: string; customer_id: string | null; payment_method: string | null; maximum: number };
/** A due `pay` line beside what the run needs of its bounty. `due`: whether the bounty can be charged at all. */
type PayLine = DueRow & { due_at: number; charged_at: number | null; due: number | null };

/** The `pay` lines whose time has come, never looked at first, then the longest since looked. `one`: those of one bounty. */
const payLinesDue = (one: boolean): string => `SELECT t.bounty_id AS id, t.due_at, c.at AS charged_at, (${DUE_CONDITIONS} AND ${DUE_STATES}) AS due,
    b.amount, b.poster, b.poster_id, auto.maximum, auto.on_at AS on_at, s.customer_id, s.payment_method
  FROM to_do t LEFT JOIN bounties b ON b.id = t.bounty_id
  ${OWNER_SETUP}
  LEFT JOIN charges c ON c.bounty_id = t.bounty_id
  WHERE t.what = 'pay' AND t.due_at <= ?${one ? ' AND t.bounty_id = ?' : ''}
  ORDER BY c.at IS NOT NULL, c.at, t.bounty_id`;

async function retryAllowed(env: Env, id: string, number: number, account: string): Promise<boolean> {
  const row = await env.DB.prepare(`SELECT auto.on_at AS consent_at, ${DEPLOYED_AT} AS deployed_at, a.accepted_at,
    t.account_id, t.ready, t.ready_at FROM bounties b
    JOIN pull_requests p ON p.bounty_id = b.id AND p.number = ?
    JOIN acceptances a ON a.bounty_id = b.id AND a.pull_number = p.number
    ${OWNER_SETUP}
    LEFT JOIN stripe_accounts t ON t.github_id = p.author_id WHERE b.id = ?`).bind(number, id).first<{
      consent_at: string | null; deployed_at: string | null; accepted_at: string;
      account_id: string | null; ready: number | null; ready_at: string | null;
    }>();
  if (row === null || row.consent_at === null || row.deployed_at === null) return false;
  const accepted = Date.parse(row.accepted_at);
  if (!(accepted >= Date.parse(row.deployed_at)) || !(accepted >= Date.parse(row.consent_at))) return false;
  return row.account_id === account && row.ready === 1 && row.ready_at !== null && Date.parse(row.ready_at) <= accepted;
}


/** A claim this old with no payment at Stripe is given back. */
export const RELEASE_AFTER_MS = 900000;
const UNFINISHED = ['processing', 'requires_action', 'requires_confirmation', 'requires_capture'];
/** Allowance for the difference between the board's clock and Stripe's. */
const CLOCK_MARGIN_MS = 3600000;

/**
 * What the payee's account holds for this bounty since the claim, from the payment list and not the search, which can lag.
 * Every page is read. Only a payment this platform made counts. Null: no answer.
 */
async function paymentsSince(env: Env, bounty: string, account: string, since: number | null): Promise<{ paid: string | null; disputed?: string; unfinished: boolean } | null> {
  const created = since === null ? '' : `&created[gte]=${Math.floor((since - CLOCK_MARGIN_MS) / 1000)}`;
  let after = '';
  let unfinished = false;
  for (;;) {
    const answer = await stripe(env, 'GET', `/v1/payment_intents?limit=100${created}${after}`, undefined, { account });
    const data = answer.json['data'];
    if (answer.status !== 200 || !Array.isArray(data)) return null;
    for (const entry of data as { id?: unknown; status?: unknown; application?: unknown; metadata?: { bounty?: unknown } }[]) {
      if (typeof entry.application !== 'string' || entry.metadata?.bounty !== bounty || typeof entry.id !== 'string') continue;
      if (entry.status === 'succeeded') {
        const stands = await paymentStands(env, entry.id, account);
        if (stands === 'paid') return { paid: entry.id, unfinished: false };
        if (stands === 'disputed') return { paid: null, disputed: entry.id, unfinished: false };
        if (stands === 'refunded') await passedRefund(env, bounty, entry.id);
      }
      if (UNFINISHED.includes(entry.status as string)) unfinished = true;
    }
    if (answer.json['has_more'] !== true) return { paid: null, unfinished };
    const last = (data as { id?: unknown }[]).at(-1)?.id;
    if (typeof last !== 'string') return null;
    after = `&starting_after=${last}`;
  }
}

/**
 * The payment a claim names, on the payee's account. 'nothing': it took no money. 'missing': Stripe does not find a
 * payment this board made, which proves nothing (another key or mode answers the same). 'unknown': no answer.
 */
async function namedPayment(env: Env, bounty: string, intent: string, account: string): Promise<'succeeded' | 'disputed' | 'unfinished' | 'nothing' | 'missing' | 'unknown'> {
  let answer: Awaited<ReturnType<typeof stripe>>;
  try { answer = await readPayment(env, intent, account); }
  catch (error) { if (error instanceof StripeUnavailable) return 'unknown'; throw error; }
  if (answer.status === 404) return 'missing';
  const status = answer.status === 200 ? answer.json['status'] : null;
  if (status === 'succeeded') {
    let stands: Stands;
    try { stands = await standsOf(env, intent, account, answer); }
    catch (error) { if (error instanceof StripeUnavailable) return 'unknown'; throw error; }
    if (stands === 'paid') return 'succeeded';
    if (stands === 'disputed') return 'disputed';
    if (stands === 'none') return 'unknown';
    await passedRefund(env, bounty, intent);
    return 'nothing';
  }
  if (status === 'canceled' || status === 'requires_payment_method') return 'nothing';
  return UNFINISHED.includes(status as string) ? 'unfinished' : 'unknown';
}

/** A line in the board's log, once for one value. */
async function logOnce(env: Env, key: string, value: string, reason: string, now: number): Promise<void> {
  if (await getMeta(env.DB, key) === value) return;
  await setMeta(env.DB, key, value);
  await log(env.DB, now, reason, null);
}

type Claimed = { payment_intent: string | null; bounty_id: string; pull_number: number; solver: string; account_id: string; amount: number; payment_method: string; origin: string | null; at: number; customer_id: string | null; recorded: number; since: string | null };

/**
 * One Stripe claim that was never finished, the one looked at longest ago. What the claim holds says what was asked; the
 * owner's card and switch now decide only whether it may be asked again. Returns whether it moved. PayPal rows are not
 * here: they are followed by their order, never retried.
 */
async function reconcileCharge(env: Env, now: number): Promise<boolean> {
  if (!stripeOn(env)) return false;
  const db = env.DB;
  // A claim left by a run that stopped before it asked for a payment has nothing to look up: it ends as soon as it is stale.
  await db.batch([
    db.prepare(`UPDATE charges SET ${NOT_SENT}, at = ?1 WHERE state = 'charging' AND at <= ?2 AND unsent = at AND provider IS NULL`).bind(now, now - STALE_CLAIM_MS),
    payLine(db, now + LOOK_AGAIN_MS, `c.state = 'not-sent' AND c.at = ?`, [now])
  ]);
  const held = await db.prepare(`SELECT c.bounty_id, c.pull_number, c.solver, c.account_id, c.amount, c.payment_method, c.payment_intent, c.origin, c.at, s.customer_id,
      ${RECORDED('c.bounty_id')} AS recorded, first.value AS since
    FROM charges c LEFT JOIN pay_settings s ON s.github_id = (SELECT poster_id FROM bounties WHERE id = c.bounty_id) AND s.payment_method = c.payment_method
    LEFT JOIN meta first ON first.key = 'claim_since/' || c.bounty_id
    LEFT JOIN meta looked ON looked.key = 'claim_looked/' || c.bounty_id
    WHERE c.state = 'charging' AND c.at <= ?1 AND c.pull_number IS NOT NULL AND c.solver IS NOT NULL AND c.account_id IS NOT NULL
      AND c.amount > 0 AND c.payment_method IS NOT NULL AND c.provider IS NULL
      AND COALESCE(CAST(looked.value AS INTEGER), 0) <= ?1
    ORDER BY MAX(c.at, COALESCE(CAST(looked.value AS INTEGER), 0)), c.bounty_id LIMIT 1`).bind(now - STALE_CLAIM_MS).first<Claimed>();
  if (held === null) return false;
  await setMeta(db, `claim_looked/${held.bounty_id}`, String(now));
  const paid = async (intent: string, state: 'paid' | 'disputed' = 'paid'): Promise<true> => {
    await saveCharge(env, held.bounty_id, state, { number: held.pull_number, author: held.solver } as Owed, held.account_id, held.payment_method, intent, held.amount, now);
    return true;
  };
  // A payment the claim names is asked about first, by its id: only one that took nothing lets the list decide.
  if (held.payment_intent !== null) {
    const named = await namedPayment(env, held.bounty_id, held.payment_intent, held.account_id);
    if (named === 'succeeded') return paid(held.payment_intent);
    if (named === 'disputed') return paid(held.payment_intent, 'disputed');
    if (named === 'missing') await logOnce(env, `intent_missing/${held.bounty_id}`, held.payment_intent, 'claimed-payment-not-found', now);
    if (named !== 'nothing') return false;
  }
  let found: Awaited<ReturnType<typeof paymentsSince>>;
  try {
    found = await paymentsSince(env, held.bounty_id, held.account_id, held.since === null ? null : Number(held.since));
  } catch (error) {
    if (!(error instanceof StripeUnavailable)) throw error;
    return false;
  }
  if (found?.paid != null) return paid(found.paid);
  if (found?.disputed !== undefined) return paid(found.disputed, 'disputed');
  if (found?.unfinished === true) return false;
  // A bounty off the board keeps its charge row: what was started is still looked up, and nothing new is taken.
  const onBoard = await db.prepare('SELECT 1 AS yes FROM bounties WHERE id = ? AND gone_at IS NULL').bind(held.bounty_id).first() !== null;
  const asked = held.origin === 'owner';
  // Only the accepted pull request can be claimed again. The attempt asks Stripe for an earlier payment before it charges.
  const retry = onBoard && held.recorded !== 1 && held.customer_id !== null && (await acceptedOf(env, held.bounty_id))?.pull_number === held.pull_number
    && (asked || await retryAllowed(env, held.bounty_id, held.pull_number, held.account_id));
  if (retry) {
    const outcome = await chargeStripe(env, held.bounty_id, held.amount, { act: 'charge', pull: { number: held.pull_number, author: held.solver, author_id: null, accepted_at: '' }, account: held.account_id,
      card: { payment_method: held.payment_method, customer: held.customer_id!, limit: held.amount } }, held.at, now, 'merge', true, null, found !== null);
    return outcome !== 'charging' && outcome !== 'busy';
  }
  // A disconnected account gives no list: it keeps the state it has. One already recorded as paid has nothing to give back.
  if (found === null || held.recorded === 1 || now - held.at < RELEASE_AFTER_MS) return false;
  await db.batch([
    db.prepare(`UPDATE charges SET state = 'looked', payment_method = NULL, payment_intent = NULL, at = ? WHERE bounty_id = ? AND state = 'charging' AND at = ? AND provider IS NULL`).bind(now, held.bounty_id, held.at),
    payLine(db, now, 'b.id = ?', [held.bounty_id])
  ]);
  // Giving one back takes no payment's turn: the run goes on to the due bounties.
  return false;
}

export type Payee = { account_id: string; ready: boolean } | null;
type BountyFacts = { poster: string; poster_id: number | null };

/** The solution owed, from what payeeFacts reads: the accepted one, whatever its state on GitHub, dated by its acceptance. Pure. */
export function landedOf(p: { accepted: { accepted_at: string } | null; acceptedPull: Omit<Owed, 'accepted_at'> | null }): readonly Owed[] {
  const { accepted, acceptedPull } = p;
  return accepted === null || acceptedPull === null ? [] : [{ ...acceptedPull, author_id: acceptedPull.author_id ?? null, accepted_at: accepted.accepted_at }];
}

/** The account a landed solution's author can be paid into, and whether it is ready for this charge. Pure. */
export function payeeOf(row: { account_id: string; ready: number; ready_at: string | null } | null, landed: readonly Owed[], forMerge: boolean): Payee {
  return row === null ? null : { account_id: row.account_id, ready: row.ready === 1 && (!forMerge || (row.ready_at !== null && Date.parse(row.ready_at) <= Date.parse(landed[0]!.accepted_at))) };
}

/**
 * Who a payment on this bounty goes to: the author of the accepted pull request. Connected, ready and not self-dealt is
 * checked by the caller. Shared by the machine and the owner's click.
 */
export async function payeeFacts(env: Env, id: string, forMerge = false): Promise<Pick<ChargeFacts, 'landed' | 'solver' | 'recorded' | 'poster_id'>> {
  const db = env.DB;
  const bounty = await db.prepare('SELECT poster_id FROM bounties WHERE id = ?').bind(id).first<{ poster_id: number | null }>();
  const accepted = await acceptedOf(env, id);
  const acceptedPull = accepted === null ? null : await db.prepare(`SELECT number, author, author_id FROM pull_requests
    WHERE bounty_id = ? AND number = ?`).bind(id, accepted.pull_number).first<Omit<Owed, 'accepted_at'>>();
  const landed = landedOf({ accepted, acceptedPull });
  const authorId = landed.length === 1 ? landed[0]!.author_id : null;
  const solver = authorId === null ? null : payeeOf(await db.prepare('SELECT account_id, ready, ready_at FROM stripe_accounts WHERE github_id = ?').bind(authorId).first<{ account_id: string; ready: number; ready_at: string | null }>(), landed, forMerge);
  return { landed, solver, recorded: await isRecorded(env, id), poster_id: bounty?.poster_id ?? null };
}

/** The saved card a due charge pays from, and whether the solver can receive it on Stripe. Automatic payment is Stripe only: PayPal never pays by itself. null: no card, or Stripe is off. Pure. */
export type Route = { method: string; useStripe: boolean };
export function routeOf(p: { row: Pick<DueRow, 'payment_method'>; solver: Payee; stripeOn: boolean }): Route | null {
  if (p.row.payment_method === null || !p.stripeOn) return null;
  return { method: p.row.payment_method, useStripe: p.solver?.ready === true };
}

/** The charge decision for a routed due bounty, or 'held' while a Stripe charge with another card is running. Pure. */
export function decisionOf(p: { row: DueRow; route: Route; landed: readonly Owed[]; solver: Payee; recorded: boolean; held: ChargeRow | null; now: number }): Decision | 'held' {
  const { row, route, held } = p;
  if (held?.state === 'charging' && held.payment_method !== route.method) return 'held';
  return decide({
    amount: row.amount, poster: row.poster, poster_id: row.poster_id, landed: p.landed, on_at: row.on_at,
    card: { payment_method: route.method, customer: row.customer_id ?? '', limit: row.maximum },
    solver: route.useStripe ? p.solver : null,
    recorded: p.recorded, row: held
  }, p.now);
}

/** Automatic payment is allowed and a solution is accepted: start what is due. Returns how many were looked at. */
export async function settleCharges(env: Env): Promise<number> {
  if (!stripeOn(env)) return 0;
  const now = env.now?.() ?? Date.now();
  await closeRecordedPages(env, now);
  if (await reconcileCharge(env, now)) return 1;
  return payFromList(env, now);
}

/** A payment due on this bounty, started without waiting for the minute run: the same look, at the same line. */
export async function startPayment(env: Env, id: string): Promise<void> {
  if (stripeOn(env)) await payFromList(env, env.now?.() ?? Date.now(), id);
}

/**
 * The due `pay` lines: one that can no longer lead to a charge is removed, one looked at lately waits, and the first of the
 * rest is taken and looked at. A change to a line holds only while its time is as it was read, so a line written meanwhile
 * stays.
 */
async function payFromList(env: Env, now: number, only?: string): Promise<number> {
  const db = env.DB;
  const lines = (await db.prepare(payLinesDue(only !== undefined)).bind(...(only === undefined ? [now] : [now, only])).all<PayLine>()).results;
  const remove = (id: string, was: number): Statement => db.prepare(`DELETE FROM to_do WHERE bounty_id = ? AND what = 'pay' AND due_at = ?`).bind(id, was);
  const move = (id: string, was: number, to: number): Statement => db.prepare(`UPDATE to_do SET due_at = ? WHERE bounty_id = ? AND what = 'pay' AND due_at = ?`).bind(to, id, was);
  const tidy: Statement[] = [];
  let row: PayLine | undefined;
  for (const line of lines) {
    if (line.due !== 1) tidy.push(remove(line.id, line.due_at));
    else if (line.charged_at !== null && line.charged_at > now - LOOK_AGAIN_MS) tidy.push(move(line.id, line.due_at, line.charged_at + LOOK_AGAIN_MS));
    else row ??= line;
  }
  await runAll(db, tidy);
  if (row === undefined) return 0;
  // Taking the line: of two runs that read it, one moves it and looks. The claim on the charge row is still what guards money.
  const taken = now + STALE_CLAIM_MS;
  if (await db.prepare(`UPDATE to_do SET due_at = ? WHERE bounty_id = ? AND what = 'pay' AND due_at = ? RETURNING 1 AS yes`).bind(taken, row.id, row.due_at).first() === null) return 0;
  const next = await lookAt(env, row, now);
  // An unfinished claim keeps its line: the run takes a stale one over, as reconcileCharge does from the charge rows.
  await db.batch([
    ...(next === null ? [db.prepare(`DELETE FROM to_do WHERE bounty_id = ?1 AND what = 'pay' AND due_at = ?2 AND NOT EXISTS (SELECT 1 FROM charges WHERE bounty_id = ?1 AND state = 'charging')`).bind(row.id, taken)] : []),
    move(row.id, taken, next ?? now + LOOK_AGAIN_MS)
  ]);
  return 1;
}

/** One due bounty. Answers when to look again, or null when only another write could make a difference. */
async function lookAt(env: Env, row: DueRow, now: number): Promise<number | null> {
  const db = env.DB;
  const later = now + LOOK_AGAIN_MS;
  const facts = await payeeFacts(env, row.id, true);
  const { landed, solver, recorded } = facts;
  const route = routeOf({ row, solver, stripeOn: stripeOn(env) });
  if (route === null) { await saveCharge(env, row.id, 'looked', null, null, null, null, row.amount, now); return later; }
  const held = await db.prepare('SELECT state, payment_method, provider, at FROM charges WHERE bounty_id = ?').bind(row.id).first<ChargeRow>();
  const decision = decisionOf({ row, route, landed, solver, recorded, held, now });
  if (decision === 'held') return later;
  // Looked at, and its turn passes: one bounty that cannot move must not hold up the others.
  if (decision.act === 'nothing') { await db.prepare(`INSERT INTO charges (bounty_id, state, at) VALUES (?, 'looked', ?) ON CONFLICT (bounty_id) DO UPDATE SET at = excluded.at`).bind(row.id, now).run(); return null; }
  if (decision.act === 'settle') { await saveCharge(env, row.id, decision.state, decision.pull, null, null, null, row.amount, now); return null; }
  const outcome = await chargeStripe(env, row.id, row.amount, decision, held?.at ?? null, now);
  return outcome === 'charging' || outcome === 'busy' || outcome === 'not-sent' ? later : null;
}

/** A page a person opened and left: its own provider and intent, the time it was written. Only the saved-card click takes such a row over. */
export type Replacing = { intent: string | null; provider: 'paypal' | null } | null;

/**
 * The claim. `unsent` holds the claim's own time while no payment has been asked for: any other value, or none, counts as
 * asked for. A takeover keeps that, and `taken` is told of it.
 */
export async function claimCharge(env: Env, id: string, amount: number, pull: Owed, account: string, method: string, heldAt: number | null, now: number, origin: 'merge' | 'owner' = 'merge', replacing: Replacing = null, taken?: { sentBefore: boolean }): Promise<boolean> {
  // Written before the claim, and only while no claim is running: the payment list is read from the first claim on.
  await env.DB.prepare(`INSERT INTO meta (key, value) SELECT 'claim_since/' || ?1, ?2 WHERE NOT EXISTS (SELECT 1 FROM charges WHERE bounty_id = ?1 AND state = 'charging')
    ON CONFLICT (key) DO UPDATE SET value = excluded.value`).bind(id, String(now)).run();
  const claim = await env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, provider, at, origin, unsent)
    SELECT ?, 'charging', ?, ?, ?, ?, ?, NULL, ?, ?, ? WHERE NOT ${RECORDED('?')} AND ${STILL_ACCEPTED}
    ON CONFLICT (bounty_id) DO UPDATE SET state = 'charging', provider = NULL, pull_number = excluded.pull_number, solver = excluded.solver,
      account_id = excluded.account_id, amount = excluded.amount, payment_method = excluded.payment_method, at = excluded.at,
      payment_intent = CASE WHEN charges.state = 'owner-paying' THEN NULL ELSE charges.payment_intent END,
      origin = CASE WHEN charges.state = 'charging' THEN charges.origin ELSE excluded.origin END,
      unsent = CASE WHEN charges.state != 'charging' OR charges.unsent = charges.at THEN excluded.at END
    WHERE charges.at = ? AND charges.state NOT IN ('paid', 'disputed', 'owner-must-authenticate')
      AND (charges.state != 'owner-paying' OR (? = 1 AND charges.payment_intent IS ? AND charges.provider IS ?))
      AND (charges.state != 'charging' OR (charges.at <= ? AND charges.payment_method IS excluded.payment_method AND charges.provider IS NULL))
    RETURNING unsent`).bind(id, pull.number, pull.author, account, amount, method, now, origin, now, id, id, pull.number, heldAt ?? -1, replacing === null ? 0 : 1, replacing?.intent ?? null, replacing?.provider ?? null, now - STALE_CLAIM_MS).first<{ unsent: number | null }>();
  // A claim from a click has a line too, so a run takes it over if it is never finished.
  if (claim !== null) await payLine(env.DB, now + LOOK_AGAIN_MS, 'b.id = ?', [id], true).run();
  if (taken !== undefined) taken.sentBefore = claim !== null && claim.unsent === null;
  return claim !== null;
}

/** What an ended claim holds: no payment was asked for, so no way to pay is closed, and the run looks again later. */
const NOT_SENT = `state = 'not-sent', payment_method = NULL, payment_intent = NULL, unsent = NULL`;

/**
 * One Stripe charge through one claim. 'busy': another run or click holds the claim, and nothing is charged here.
 * `listed`: the payment list was read for this claim and shows nothing.
 */
export async function chargeStripe(env: Env, id: string, amount: number, decision: Extract<Decision, { act: 'charge' }>, heldAt: number | null, now: number, origin: 'merge' | 'owner' = 'merge', allowCharge = true, replacing: Replacing = null, listed = false): Promise<ChargeState | 'busy'> {
  const claim: Claim = { at: now, sentBefore: false, listed, sent: false };
  if (!await claimCharge(env, id, amount, decision.pull, decision.account, decision.card.payment_method, heldAt, now, origin, replacing, claim)) return 'busy';
  try {
    const result = await attempt(env, id, amount, decision, allowCharge, origin, claim);
    if (result === null) return 'busy';
    if (result === 'keep') return 'charging';
    const stands = result.state === 'paid' || result.state === 'disputed';
    // A payment is recorded whoever found it. Anything else is saved only while the claim is still this attempt's.
    if ((allowCharge || stands) && !await saveCharge(env, id, result.state, decision.pull, decision.account, decision.card.payment_method, result.payment_intent, amount, now, stands ? null : now)) return 'busy';
    if (result.state !== 'paid' || result.payment_intent === null) return result.state;
    // A key asked again answers with its first payment, which may have been returned since: the row says what it is worth.
    try { await settleStanding(env, result.payment_intent, decision.account, now); } catch (error) { if (!(error instanceof StripeUnavailable)) throw error; }
    return (await env.DB.prepare('SELECT state FROM charges WHERE bounty_id = ?').bind(id).first<{ state: ChargeState }>())?.state ?? result.state;
  } catch (error) {
    if (!(error instanceof StripeUnavailable)) throw error;
    // No money can be moving when this claim never asked for a payment, or its only request was refused before Stripe ran it.
    if (claim.sentBefore || (claim.sent && !error.refused)) return 'charging';
    await env.DB.batch([
      env.DB.prepare(`UPDATE charges SET ${NOT_SENT}, at = ?1 WHERE bounty_id = ?2 AND state = 'charging' AND at = ?1 AND provider IS NULL`).bind(now, id),
      payLine(env.DB, now + LOOK_AGAIN_MS, 'b.id = ?', [id])
    ]);
    const ended = await env.DB.prepare(`SELECT 1 AS yes FROM charges WHERE bounty_id = ? AND state = 'not-sent' AND at = ?`).bind(id, now).first();
    return ended === null ? 'busy' : 'not-sent';
  }
}

/** `claimAt`: the write holds only while the row is still the claim of that time. Returns whether the row was written. */
async function saveCharge(env: Env, id: string, state: ChargeState, pull: Owed | null, account: string | null, card: string | null, intent: string | null, amount: number, now: number, claimAt: number | null = null): Promise<boolean> {
  const off = () => env.DB.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)`).bind(`merge_payment_off/${id}`, state).run();
  if (claimAt === null && TERMINAL_SOLVER.includes(state)) await off();
  const write = env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, payment_intent, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (bounty_id) DO UPDATE SET state = excluded.state, pull_number = excluded.pull_number, solver = excluded.solver, account_id = excluded.account_id, amount = excluded.amount, payment_method = excluded.payment_method, payment_intent = excluded.payment_intent, at = excluded.at, provider = NULL
    WHERE charges.state NOT IN ('paid', 'disputed') AND (? IS NOT NULL OR charges.state NOT IN ('charging', 'owner-paying', 'owner-must-authenticate'))
      AND (?11 IS NULL OR (charges.state = 'charging' AND charges.at = ?11))`)
    .bind(id, state, pull?.number ?? null, pull?.author ?? null, account, amount, card, intent, now, account, claimAt);
  // Of the states this writes, these two change the picture; no row leaves them here.
  if (state === 'paid' || state === 'disputed') await env.DB.batch([write, pictureLine(env.DB, now, 'b.id = ?', [id])]);
  else await write.run();
  // Under a claim the write moves the row to this state at this time; a newer claim has a time of its own and keeps the row.
  const written = claimAt === null || await env.DB.prepare('SELECT 1 AS yes FROM charges WHERE bounty_id = ? AND state = ? AND at = ?').bind(id, state, now).first() !== null;
  if (written && claimAt !== null && TERMINAL_SOLVER.includes(state)) await off();
  return written;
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

/**
 * A signed event. Only the row whose account and payment both match changes, so a stray event moves nothing. A refund or
 * a dispute message only says which payment to look at. Stripe not answering throws, and Stripe sends the event again.
 */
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
    await db.batch([
      pictureLine(db, now, 'b.id IN (SELECT bounty_id FROM charges WHERE payment_intent = ? AND account_id = ?)', [object['id'], account]),
      db.prepare('UPDATE charges SET state = ?, payment_intent = ?, at = ? WHERE payment_intent = ? AND account_id = ?').bind('paid', object['payment_intent'], now, object['id'], account)
    ]);
    await settleStanding(env, object['payment_intent'], account, now); // A refund may have come before the row knew this payment.
    return;
  }
  if (event.type === 'payment_intent.succeeded') {
    if (typeof object['id'] !== 'string') return;
    // An event can come twice: a repeat must not undo a refund or a dispute.
    await db.batch([
      pictureLine(db, now, `b.id IN (SELECT bounty_id FROM charges WHERE payment_intent = ? AND account_id = ? AND state NOT IN ('paid', 'refunded', 'disputed'))`, [object['id'], account]),
      db.prepare(`UPDATE charges SET state = 'paid', at = ? WHERE payment_intent = ? AND account_id = ? AND state NOT IN ('refunded', 'disputed')`).bind(now, object['id'], account)
    ]);
    await settleStanding(env, object['id'], account, now);
    return;
  }
  if (!['charge.refunded', 'charge.dispute.created', 'charge.dispute.closed'].includes(event.type as string)) return;
  if (typeof object['payment_intent'] === 'string') await settleStanding(env, object['payment_intent'], account, now);
}

/**
 * What every page on Stripe for this bounty carries. Cards only: a method that settles later would complete unpaid.
 * The stated reward's currency: left on, Stripe's page offered S$59.82 under a button saying $45 (PF13).
 */
const checkoutForm = (id: string, amount: number, pull: number, back: string): Record<string, string> => ({
  mode: 'payment', success_url: back, cancel_url: back, 'allowed_payment_method_types[0]': 'card', 'adaptive_pricing[enabled]': 'false',
  'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': 'usd', 'line_items[0][price_data][unit_amount]': String(amount * 100), 'line_items[0][price_data][product_data][name]': `Bounty ${id}`,
  'payment_intent_data[metadata][bounty]': id, 'payment_intent_data[metadata][pull_request]': String(pull)
});

type Opened = { url: string } | { paid: true } | { error: string };
const RECORDED_ALREADY = 'This is already paid by hand. Nothing was charged.';
export const STILL_OPEN = 'Stripe\'s page for this bounty is still open and could not be closed. Nothing was charged. Next: try again.';

/**
 * The owner finishing a card that asked to authenticate. The stopped payment is cancelled, then Stripe's own page takes the
 * same amount to the same account. A bounty has one such page: one still open is opened again, and a finished one is read.
 */
export async function authenticationPage(env: Env, id: string, origin: string, now: number): Promise<Opened> {
  const ended = endedWords((await env.DB.prepare('SELECT state FROM charges WHERE bounty_id = ?').bind(id).first<{ state: string }>())?.state);
  if (ended !== null) return { error: `${ended} Nothing was charged.` };
  const row = await env.DB.prepare('SELECT account_id, amount, payment_intent, pull_number, at FROM charges WHERE bounty_id = ? AND state = ?').bind(id, 'owner-must-authenticate').first<{ account_id: string; amount: number; payment_intent: string | null; pull_number: number; at: number }>();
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
  } else if (held?.startsWith('pi_') === true) {
    const stopped = await stopIntent(env, id, held, row.account_id, now);
    if (stopped === 'paid') return { paid: true };
    if (stopped === 'failed') return { error: 'The stopped payment could not be cancelled at Stripe. Nothing was charged. Next: try again.' };
  }
  const first = await lookFirst(env, id, row.account_id);
  if (first?.state === 'paid') { await recordPage(env, id, { payment_intent: first.payment_intent }, now); return { paid: true }; }
  if (first?.state === 'solver-disconnected') await saveCharge(env, id, 'solver-disconnected', null, row.account_id, null, null, row.amount, now); // The same end as the run's: automatic payment for this bounty stops.
  if (first?.state === 'disputed') await saveCharge(env, id, 'disputed', { number: row.pull_number } as Owed, row.account_id, null, first.payment_intent, row.amount, now);
  if (first !== null) return { error: first.state === 'disputed' ? `${endedWords('disputed')} Nothing was charged.` : CHARGE_WORDS[first.state as 'solver-disconnected' | 'solver-not-ready'] };
  // The key names what this page replaces, so clicks at once share one page.
  const session = await stripe(env, 'POST', '/v1/checkout/sessions', checkoutForm(id, row.amount, row.pull_number, await backTo(env, id, origin)), { ...on, idempotency: `pf11/${id}/authenticate/${held ?? 'first'}${await afterRefund(env, id)}` });
  if (session.status !== 200 || typeof session.json['url'] !== 'string' || typeof session.json['id'] !== 'string') return { error: `${errorWords(session)} Nothing was charged.` };
  return holdPage(env, id, 'owner-must-authenticate', row.at, { id: session.json['id'], url: session.json['url'], account: row.account_id }, now);
}

/** A stopped payment is cancelled so it can never go through. 'paid': it already had, and is recorded. */
export async function stopIntent(env: Env, id: string, intent: string, account: string, now: number): Promise<'paid' | 'gone' | 'failed'> {
  const on = { account };
  if ((await stripe(env, 'POST', `/v1/payment_intents/${intent}/cancel`, {}, on)).status === 200) return 'gone';
  // Stripe cancels a payment once, and never one that went through.
  const stopped = await stripe(env, 'GET', `/v1/payment_intents/${intent}`, undefined, on);
  if (stopped.json['status'] === 'succeeded') { await recordPage(env, id, { payment_intent: intent }, now); return 'paid'; }
  return stopped.json['status'] === 'canceled' ? 'gone' : 'failed';
}

type Asked = { base: string; key: string; what: string; expires: number };

/**
 * The key and expiry of the page about to be asked for, written first. A stop before the page is saved leaves them, so the
 * next click sends Stripe the same request and gets the same page. A request that differs, or whose page has expired, takes
 * a key of its own: Stripe refuses one key with two requests.
 */
async function pageAsked(env: Env, id: string, base: string, what: string, expires: number, now: number): Promise<Asked> {
  const stored = await getMeta(env.DB, `page_asked/${id}`);
  const last = stored === null ? null : JSON.parse(stored) as Asked;
  if (last !== null && last.base === base && last.what === what && last.expires * 1000 > now) return last;
  const asked = { base, key: last?.base === base ? `${base}/${expires}` : base, what, expires };
  await setMeta(env.DB, `page_asked/${id}`, JSON.stringify(asked));
  return asked;
}

/**
 * The new page is written down before anyone is sent to it, and only on the row it was asked for: the same state and time,
 * or one that already holds this page. Otherwise the page is closed, unless another click now holds the row for this
 * account: Stripe may have answered that click with the same page.
 */
async function holdPage(env: Env, id: string, state: 'owner-paying' | 'owner-must-authenticate', at: number, page: { id: string; url: string; account: string }, now: number): Promise<Opened> {
  const kept = await env.DB.prepare('UPDATE charges SET payment_intent = ?1, at = CASE WHEN state = \'owner-paying\' THEN at ELSE ?2 END WHERE bounty_id = ?3 AND state = ?4 AND provider IS NULL AND account_id = ?5 AND (at = ?6 OR payment_intent = ?1) RETURNING bounty_id').bind(page.id, now, id, state, page.account, at).first();
  const recorded = await isRecorded(env, id);
  if (kept !== null && !recorded) return { url: page.url };
  const taken = !recorded && await env.DB.prepare('SELECT 1 AS yes FROM charges WHERE bounty_id = ? AND state = ? AND provider IS NULL AND account_id = ?').bind(id, state, page.account).first() !== null;
  if (!taken) await stripe(env, 'POST', `/v1/checkout/sessions/${page.id}/expire`, {}, { account: page.account });
  return { error: recorded ? RECORDED_ALREADY : 'This bounty changed while the page was opening. Nothing was charged. Next: reload this page.' };
}

// ---- the owner's own click (PF13) ---------------------------------------------

const backTo = async (env: Env, id: string, origin: string): Promise<string> => `${origin}${await isGone(env.DB, id) ? '/me/' : `/b/${id}/`}`;

export type PayFacts = Pick<ChargeFacts, 'amount' | 'poster' | 'poster_id' | 'landed' | 'solver' | 'recorded'> & { state: ChargeState | null; provider?: 'Stripe' | 'PayPal';
  /** The amount a request names, when it names one. It is only compared: what is charged is `amount`. */
  reward?: unknown };
export type PayDecision =
  | { act: 'open'; pull: Owed; account: string; amount: number }
  /** `shown`: a fact the owner's page states without being asked. */
  | { act: 'refuse'; words: string; shown: boolean };

/**
 * Whether the poster's click opens the provider's page. The payee rule is automatic payment's. The limit is not here:
 * it guards a charge nobody is watching, and here a person sees the amount on that page. The order is the rule.
 */
export function decidePay(facts: PayFacts): PayDecision {
  const refuse = (words: string, shown = false): PayDecision => ({ act: 'refuse', words, shown });
  const provider = facts.provider ?? 'Stripe';
  const ended = endedWords(facts.state);
  if (ended !== null) return refuse(`${ended} Nothing was charged.`);
  if (facts.state === 'paid') return refuse('A provider already records a payment on this bounty. Nothing was charged.');
  if (facts.recorded) return refuse('This is already paid by hand. Nothing was charged.');
  if (facts.state === 'owner-must-authenticate') return refuse('This payment is waiting for the card to authenticate. Nothing was charged. Next: finish it on Stripe\'s page from this page.');
  if (facts.state === 'charging') return refuse('A charge has been started and has not finished. Nothing more was charged. Next: reload this page in a few minutes.');
  if (facts.amount <= 0 || facts.landed.length === 0) return refuse('Nothing is owed on this bounty. Nothing was charged.');
  const pull = facts.landed[0]!;
  const excluded = notCounted(pull, facts.poster, facts.poster_id);
  if (excluded !== null) return refuse(`Not paid from here: ${excluded.because}. Nothing was charged.`);
  if (facts.solver === null) return refuse(`${pull.author} has not connected ${provider}. Nothing was charged. Next: pay by a method they listed.`, true);
  if (!facts.solver.ready) return refuse(`${pull.author} has not finished connecting ${provider}. Nothing was charged. Next: pay by a method they listed.`, true);
  if (facts.reward !== undefined && facts.reward !== facts.amount) return refuse(`The reward is $${facts.amount}, not the amount sent. Nothing was charged. Next: reload this page.`);
  return { act: 'open', pull, account: facts.solver.account_id, amount: facts.amount };
}

const PAGE_MINUTES = 31; // Stripe's shortest life for a page is 30 minutes.
type PayRow = { state: ChargeState; provider: string | null; account_id: string | null; amount: number | null; payment_intent: string | null; at: number };

export const payFacts = async (env: Env, id: string, reward?: unknown): Promise<{ facts: PayFacts; row: PayRow | null; poster_id: number | null } | null> => {
  const bounty = await env.DB.prepare(`SELECT amount, poster, poster_id FROM bounties WHERE id = ?`).bind(id).first<{ amount: number; poster: string; poster_id: number | null }>();
  if (bounty === null) return null;
  const row = await env.DB.prepare('SELECT state, provider, account_id, amount, payment_intent, at FROM charges WHERE bounty_id = ?').bind(id).first<PayRow>();
  return { facts: { amount: bounty.amount, reward, poster: bounty.poster, ...await payeeFacts(env, id), state: row?.state ?? null }, row, poster_id: bounty.poster_id };
};

/** What a request for a new page is keyed on when the row holds none: after a page was freed, the provider is asked under a key of its own. */
export async function afterFreed(env: Env, id: string): Promise<string> {
  const freed = await getMeta(env.DB, `page_freed/${id}`);
  return freed === null ? 'first' : `after-${freed}`;
}

/** What the poster's page offers. Calls no one: the click checks with Stripe. */
export async function payOffer(env: Env, id: string, githubId: number): Promise<{ can_pay: boolean; pay_note: string | null }> {
  const found = await payFacts(env, id);
  if (found === null || found.poster_id !== githubId || found.facts.recorded || found.facts.landed.length === 0 || found.facts.amount <= 0) return { can_pay: false, pay_note: null };
  if (!stripeOn(env)) return { can_pay: false, pay_note: 'Paying through Stripe is not available yet. The ways to pay on this page still work.' };
  const decision = decidePay(found.facts);
  return { can_pay: decision.act === 'open', pay_note: decision.act === 'refuse' && decision.shown ? decision.words : null };
}

const isPaid = (session: Record<string, unknown>): boolean => session['status'] === 'complete' && session['payment_status'] === 'paid';

/** Stripe says it was paid, so the board's row does. The same words as the webhook, for when that one is late. */
async function recordPage(env: Env, id: string, session: Record<string, unknown>, now: number): Promise<void> {
  const intent = typeof session['payment_intent'] === 'string' ? session['payment_intent'] : null;
  const open = `state IN ('owner-paying', 'owner-must-authenticate') AND provider IS NULL`;
  const row = await env.DB.prepare(`SELECT account_id FROM charges WHERE bounty_id = ? AND ${open}`).bind(id).first<{ account_id: string }>();
  if (row !== null) await env.DB.batch([
    env.DB.prepare(`UPDATE charges SET state = 'paid', payment_intent = ?, at = ? WHERE bounty_id = ? AND ${open}`).bind(intent, now, id),
    pictureLine(env.DB, now, 'b.id = ?', [id])
  ]);
  // It may have been refunded already. No answer: the payment's own event brings it here again.
  if (row === null || intent === null) return;
  try { await settleStanding(env, intent, row.account_id, now); } catch (error) { if (!(error instanceof StripeUnavailable)) throw error; }
}

/**
 * The claim on a bounty's one live page. Whoever loses it uses the winner's time, so every click at once asks the provider
 * for the same thing under the same key. Null: something else holds it, a charge or the other provider's page.
 */
export async function claimPage(env: Env, id: string, row: { at: number; state: string } | null, pull: Owed, account: string, amount: number, provider: 'paypal' | null, held: string | null, now: number): Promise<{ at: number } | null> {
  const claimed = await env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_intent, at, provider, origin) SELECT ?, 'owner-paying', ?, ?, ?, ?, ?, ?, ?, 'owner' WHERE ${STILL_ACCEPTED}
    ON CONFLICT (bounty_id) DO UPDATE SET state = 'owner-paying', origin = 'owner', pull_number = excluded.pull_number, solver = excluded.solver, account_id = excluded.account_id, amount = excluded.amount,
      payment_method = CASE WHEN charges.state IN ('declined', 'stripe-refused', 'owner-paying') THEN charges.payment_method END, payment_intent = excluded.payment_intent, at = excluded.at, provider = excluded.provider
    WHERE charges.at = ? AND charges.state = ? RETURNING at`).bind(id, pull.number, pull.author, account, amount, held, now, provider, id, pull.number, row?.at ?? -1, row?.state ?? '').first<{ at: number }>();
  if (claimed !== null) return claimed;
  const winner = await env.DB.prepare(`SELECT at, provider, amount, account_id FROM charges WHERE bounty_id = ? AND state = 'owner-paying' AND pull_number = ? AND ${STILL_ACCEPTED}`).bind(id, pull.number, id, pull.number).first<{ at: number; provider: string | null; amount: number | null; account_id: string | null }>();
  return winner !== null && winner.provider === provider && winner.amount === amount && winner.account_id === account ? { at: winner.at } : null;
}

export const PAGE_LIFE_MS = { 'owner-paying': PAGE_MINUTES * 60000, 'owner-must-authenticate': 24 * 3600000 }; // Ours, and Stripe's own when none is asked for.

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
  await setMeta(env.DB, `page_freed/${id}`, row.payment_intent); // The next page is asked for under a new key, never answered with this one.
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
export async function openPayPage(env: Env, id: string, origin: string, now: number, reward?: unknown): Promise<Opened> {
  const found = await payFacts(env, id, reward);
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
  if (first?.state === 'disputed') await saveCharge(env, id, 'disputed', pull, account, null, first.payment_intent, amount, now);
  if (first !== null) return { error: first.state === 'disputed' ? `${endedWords('disputed')} Nothing was charged.` : CHARGE_WORDS[first.state as 'solver-disconnected' | 'solver-not-ready'] };
  const now_held = await claimPage(env, id, row, pull, account, amount, null, held, now);
  if (now_held === null) return { error: 'A charge has been started and has not finished. Nothing more was charged. Next: reload this page in a few minutes.' };
  const asked = await pageAsked(env, id, `pf13/${id}/pay/${held ?? await afterFreed(env, id)}${await afterRefund(env, id)}`, `${account} ${amount} ${pull.number} ${origin}`, Math.floor(now_held.at / 1000) + PAGE_MINUTES * 60, now);
  const session = await stripe(env, 'POST', '/v1/checkout/sessions', { ...checkoutForm(id, amount, pull.number, await backTo(env, id, origin)), expires_at: String(asked.expires) }, { account, idempotency: asked.key });
  if (session.status !== 200 || typeof session.json['url'] !== 'string' || typeof session.json['id'] !== 'string') {
    await setMeta(env.DB, `page_asked/${id}`, JSON.stringify({ ...asked, expires: 0 })); // No page came of it: the next click asks under another key.
    return { error: `${errorWords(session)} Nothing was charged.` };
  }
  return holdPage(env, id, 'owner-paying', now_held.at, { id: session.json['id'], url: session.json['url'], account }, now);
}

/** The poster back from Stripe's page, ahead of the webhook. Nothing to do for anyone else. */
export async function readPayPage(env: Env, id: string, githubId: number, now: number): Promise<void> {
  if (!stripeOn(env)) return;
  const row = await env.DB.prepare(`SELECT c.account_id, c.payment_intent FROM charges c JOIN bounties b ON b.id = c.bounty_id WHERE c.bounty_id = ? AND c.state IN ('owner-paying', 'owner-must-authenticate') AND c.provider IS NULL AND b.poster_id = ?`).bind(id, githubId).first<{ account_id: string; payment_intent: string | null }>();
  if (row === null || row.payment_intent?.startsWith('cs_') !== true) return;
  const read = await stripe(env, 'GET', `/v1/checkout/sessions/${row.payment_intent}`, undefined, { account: row.account_id });
  if (read.status === 200 && isPaid(read.json)) await recordPage(env, id, read.json, now);
}

/** Which of these bounties are paid automatically as things stand: allowed by the poster, a saved card, and a reward the maximum covers. Stripe only. */
export async function payingIds(env: Env, ids: readonly string[]): Promise<ReadonlySet<string>> {
  if (!stripeOn(env) || ids.length === 0) return new Set();
  const { results } = await env.DB.prepare(`SELECT b.id FROM bounties b
    ${OWNER_SETUP}
    WHERE b.id IN (SELECT value FROM json_each(?)) AND b.amount > 0 AND b.amount <= auto.maximum AND s.payment_method IS NOT NULL AND auto.on_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM meta WHERE key = 'merge_payment_off/' || b.id)
      AND NOT EXISTS (SELECT 1 FROM charges WHERE bounty_id = b.id AND state IN ('solver-not-ready', 'solver-disconnected'))`).bind(JSON.stringify(ids)).all<{ id: string }>();
  return new Set(results.map(row => row.id));
}

/**
 * Whose solution would be paid automatically if it were accepted now, or is owed and will be: decide(), the run's own
 * rule, asked for each author. Once one is owed (landed), only the landed ones can still be paid, each with its date.
 * Before that, every solution is taken as accepted now.
 */
export async function automaticTo(env: Env, id: string, now: number): Promise<string[]> {
  // The card, the switch, the maximum, the reward still stated, no off marker and no ended solver.
  if (!(await payingIds(env, [id])).has(id)) return [];
  const row = await env.DB.prepare(`SELECT b.amount, b.poster, b.poster_id, auto.maximum, auto.on_at, ${DEPLOYED_AT} AS deployed_at, s.customer_id, s.payment_method
    FROM bounties b ${OWNER_SETUP} WHERE b.id = ?`).bind(id).first<DueRow & { deployed_at: string | null }>();
  if (row === null || row.deployed_at === null) return [];
  const { landed, recorded } = await payeeFacts(env, id);
  const since = (pull: Owed, from: string) => Date.parse(pull.accepted_at) >= Date.parse(from);
  if (landed.length > 0 && (!landed.some(pull => since(pull, row.deployed_at!)) || !landed.some(pull => since(pull, row.on_at)))) return [];
  const held = await env.DB.prepare('SELECT state, payment_method, provider, at, solver FROM charges WHERE bounty_id = ?').bind(id).first<ChargeRow & { solver: string | null }>();
  const solutions = (await env.DB.prepare(`SELECT p.author, p.author_id, p.number, t.account_id, t.ready, t.ready_at FROM pull_requests p
    JOIN stripe_accounts t ON t.github_id = p.author_id
    WHERE p.bounty_id = ? AND (p.state IN ('open', 'merged') OR EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = p.bounty_id AND a.pull_number = p.number))
    ORDER BY p.author, p.number`).bind(id).all<{ author: string; author_id: number; number: number; account_id: string; ready: number; ready_at: string | null }>()).results;
  const to = new Set<string>();
  for (const one of solutions) {
    const owed = landed.find(pull => pull.number === one.number);
    if (landed.length > 0 && owed === undefined) continue;
    const pull = owed ?? { number: one.number, author: one.author, author_id: one.author_id, accepted_at: new Date(now).toISOString() };
    // A charge under way is this solver's payment on its way.
    if (held?.state === 'charging' && held.provider === null && held.solver?.toLowerCase() === one.author.toLowerCase()) { to.add(one.author); continue; }
    const decision = decide({ amount: row.amount, poster: row.poster, poster_id: row.poster_id, landed: [pull], on_at: row.on_at,
      card: { payment_method: row.payment_method!, customer: row.customer_id ?? '', limit: row.maximum },
      solver: payeeOf(one, [pull], true), recorded, row: held }, now);
    if (decision.act === 'charge') to.add(one.author);
  }
  return [...to].slice(0, SOLVERS_MAX);
}
