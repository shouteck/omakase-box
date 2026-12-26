// What a bounty's payment facts are, and what they add up to (PLATFORM-UX section 5).
// Every rule is here, computed on read, so no count outlives a click, a refresh or a
// purge. Each fact says whose word it is; none of this says who is right.
import { chargeWords } from './charge-words.js';
import { type Counted, countMerges, landedSql, SINCE, verdictOf } from './merge-counts.js';
import type { Db } from './store.js';
import { currentReceipt, type PaidEvent, payeeOf, type PaymentFacts, type Receipt, same, standingRecord } from './visibility.js';

const DAY = 86400000;
const LATE_DAYS = 14; // What is shown first, and one filter value. Never a deadline.
export const LISTED_WITH_ACCESS: readonly string[] = ['OWNER', 'MEMBER', 'COLLABORATOR'];

export type MergedPull = { number: number; author: string; author_id?: number | null; merged_at: string; association: string | null; on_default: number | null; landing_sha?: string | null; state?: string;
  /** BT67: 1 when the head was already on the default branch when the board first read it open. */
  head_on_default_at_sight?: number | null; pushed?: number | null; pushed_new?: number | null };
export type Paid = PaidEvent & { by: string; source: 'project-record' | 'board' | 'stripe' | 'paypal' };
/** What a provider did (charge.ts, paypal-pay.ts). Its own fact: the provider's word, not the owner's. */
export type ChargeFact = { state: string; at: string; solver: string | null; provider?: string | null; origin?: string | null;
  /** PF63: what was charged, which the owner may have chosen over the promised reward. */
  amount?: number | null; pull_number?: number | null };
export type BountyPayment = {
  id: string; title: string; repository: string; amount: number; poster: string; poster_id?: number | null;
  /** Listed bounties preserve owner choice until a provider payment or owner record names the payee. */
  source?: string;
  pulls: readonly MergedPull[];
  chain: readonly PaidEvent[];
  click: (PaidEvent & { by: string }) | null;
  receipt: (Receipt & { payee: string }) | null;
  charge?: ChargeFact | null;
  /** PF71: the solution the owner accepted, and when. Null: none. Its author is owed whether or not it has merged. */
  accepted?: { number: number; at: string } | null;
  /** When 'a merge into the bounty branch counts' arrived on this board (merge-counts.ts). */
  since?: string | null;
};

/** The standing word, or null. A charge a provider made outranks anyone's word; a record that names no merged author, or none where several merged, settles nothing. */
function standing(input: BountyPayment, landed: readonly MergedPull[]): Paid | null {
  const charged = input.charge;
  if (charged?.state === 'paid' && input.pulls.some(pull => same(pull.author, charged.solver))) return { at: charged.at, amount: charged.amount ?? input.amount, withdrawn: 0, to: charged.solver, ...(charged.provider === 'paypal' ? { by: 'PayPal', source: 'paypal' as const } : { by: 'Stripe', source: 'stripe' as const }) };
  const clicked = input.click === null ? [] : [input.click];
  const latest = standingRecord([...input.chain, ...clicked]);
  if (latest !== null && input.click !== null && latest.at === input.click.at && latest.to === input.click.to && input.pulls.some(pull => same(pull.author, latest.to ?? null))) return { ...latest, by: input.click.by, source: 'board' };
  if (latest === null || landed.length === 0) return null;
  if (latest.to != null ? !landed.some(pull => same(pull.author, latest.to!)) : landed.length !== 1 || input.source === 'listed') return null;
  const fromClick = input.click !== null && latest.at === input.click.at && latest.to === input.click.to;
  return { ...latest, by: fromClick ? input.click!.by : input.poster, source: fromClick ? 'board' : 'project-record' };
}

/**
 * Who can be paid. A posted bounty: merged, with its head or verified landing on default. A listed bounty (PF32):
 * every linked pull request, merged or not, since its owner chooses.
 */
type LandedInput = Pick<BountyPayment, 'pulls' | 'source' | 'accepted' | 'poster' | 'poster_id' | 'since' | 'chain' | 'click' | 'charge'>;
const KEPT_CHARGES: readonly string[] = ['paid', 'refunded', 'disputed', 'charging', 'owner-paying', 'owner-must-authenticate'];
export const landedOf = (input: LandedInput): Counted<MergedPull>[] => {
  if (input.accepted != null) {
    const { number, at } = input.accepted;
    return input.pulls.filter(pull => pull.number === number).map(pull => ({ ...pull, merged_at: at }));
  }
  if (input.source === 'listed') return [...input.pulls];
  const kept = input.chain.some(event => !event.withdrawn) || (input.click !== null && !input.click.withdrawn) || KEPT_CHARGES.includes(input.charge?.state ?? '');
  return countMerges(input.pulls.filter(pull => pull.state === undefined || pull.state === 'merged'), { listed: false, poster: input.poster, posterId: input.poster_id, since: input.since ?? null, kept });
};
export const landedWhere = landedSql;
export const paymentLandingVersion = `SELECT json_group_array(json_array(number, head_sha, merged_at, on_default, landing_sha, landing_check, pushed, pushed_new))
  FROM (SELECT number, head_sha, merged_at, on_default, landing_sha, landing_check, pushed, pushed_new FROM pull_requests WHERE bounty_id = b.id AND state = 'merged' ORDER BY number)`;
export const paymentCommentsCurrent = `EXISTS (SELECT 1 FROM meta WHERE key = 'payment_comments/' || b.id AND value = (${paymentLandingVersion}))`;
export function factsOf(input: BountyPayment): PaymentFacts {
  const landed = landedOf(input);
  const record = standing(input, landed);
  const paid = record === null ? undefined : input.pulls.find(pull => same(pull.author, record.to ?? null));
  if (paid !== undefined && !landed.some(pull => pull.number === paid.number)) landed.push(paid);
  // `listed` also keeps a solution only the poster can confirm from being named before they pay it.
  return { amount: input.amount, poster: input.poster, poster_id: input.poster_id ?? null, merged: landed.map(({ number, author, author_id }) => ({ number, author, author_id: author_id ?? null })), record, receipt: currentReceipt(record, input.receipt), listed: (input.source === 'listed' && input.accepted == null) || landed.some(pull => pull.confirm === true) };
}

export type NotCounted = { solver: string; because: string };

/** The one case never paid: the solver is the poster, because nobody pays themselves. Matched by GitHub id first, then by name. Any association, or none, is paid like anyone else (owner, 26 December 2026). */
export function notCounted(pull: Pick<MergedPull, 'author' | 'author_id'>, poster: string, posterId?: number | null): NotCounted | null {
  if ((posterId != null && pull.author_id === posterId) || same(pull.author, poster)) return { solver: pull.author, because: 'the solver is the poster' };
  return null;
}
/** The owner's record rule, unchanged: a merge by the poster, or by someone GitHub lists as owner, member or collaborator, or whose relation is not stated, is counted nowhere. Not a payment rule. */
export function notCountedOnRecord(pull: Pick<MergedPull, 'author' | 'author_id' | 'association'>, poster: string, posterId?: number | null): NotCounted | null {
  const own = notCounted(pull, poster, posterId);
  if (own !== null) return own;
  if (pull.association === null) return { solver: pull.author, because: 'GitHub did not say how they relate to the repository' };
  return LISTED_WITH_ACCESS.includes(pull.association) ? { solver: pull.author, because: `GitHub lists them as ${pull.association.toLowerCase()} of the repository` } : null;
}

const AUTHORS_SHOWN = 10; // A detail has a stated size; solution_list and the issue have the rest.
const shownOf = <T>(list: readonly T[]): readonly T[] => list.slice(0, AUTHORS_SHOWN);

export type PaymentState ='no-reward' | 'nothing-owed' | 'merged-not-on-default' | 'owed' | 'owner-decides' | 'owner-chooses' | 'recorded' | 'confirmed';

export const confirmFact = (number: number): string => `Pull request #${number} is marked merged, but nobody merged it on GitHub. The poster decides whether it is the solution.`;

export function paymentOf(input: BountyPayment) {
  const facts = factsOf(input);
  const landed = landedOf(input);
  const chargedPull = facts.record === null ? undefined : input.pulls.find(pull => same(pull.author, facts.record!.to ?? null));
  if (chargedPull !== undefined && !landed.some(pull => pull.number === chargedPull.number)) landed.push(chargedPull);
  const viaPayPal = input.charge?.provider === 'paypal';
  const providerAnswer = input.charge != null && ['paid', 'refunded', 'disputed', 'declined', 'stripe-refused', 'provider-refused', 'owner-must-authenticate', 'owner-paying', 'solver-disconnected'].includes(input.charge.state);
  // A row settled as not counted under the former association rule is owed, not a charge: it is never charged by itself.
  const charge = input.charge == null || input.charge.state === 'not-counted' ? null : { state: input.charge.state, at: input.charge.at, origin: input.charge.origin ?? null, provider: input.charge.provider ?? null, words: chargeWords(input.charge.state, input.charge.provider ?? null, input.charge.pull_number), whose_word: !providerAnswer ? 'the board\'s' as const : viaPayPal ? 'the board\'s, from PayPal\'s answer' as const : 'the board\'s, from Stripe\'s answer' as const };
  const none = { owed: null, recorded_paid: null, solver_says: null, excluded_from_counts: null, charge };
  if (input.amount === 0) return { state: 'no-reward' as PaymentState, ...none, note: 'No reward is stated, so nothing is owed.' };
  if (input.source === 'listed' && facts.record === null && input.accepted == null) return { state: 'owner-chooses' as PaymentState, ...none, note: landed.length === 0 ? 'No linked pull request yet. The owner may choose whom to pay. Automatic payment requires one accepted or merged solution.' : 'Automatic payment can pay one accepted or merged solution. Otherwise the owner chooses from every linked pull request, merged or not.' };
  if (landed.length === 0) {
    const waiting = input.pulls[0];
    const owners = input.pulls.find(pull => pull.head_on_default_at_sight === 1);
    if (owners !== undefined && input.pulls.every(pull => pull.head_on_default_at_sight === 1)) return { state: 'nothing-owed' as PaymentState, ...none, note: `GitHub records pull request #${owners.number} as merged; its head was already on the default branch when the board first read it, so it brought no new work. Nothing is owed.` };
    const others = input.pulls.filter(pull => notCounted(pull, input.poster, input.poster_id) === null);
    if (others.length === 0) return { state: 'nothing-owed' as PaymentState, ...none, note: `Nothing is owed. When a solution is merged, its author is owed $${input.amount} by the owner, paid directly.` };
    const unread = others.find(pull => verdictOf(pull) === 'unknown');
    if (unread !== undefined) return { state: 'merged-not-on-default' as PaymentState, ...none, note: `GitHub shows #${unread.number} as merged. Omakase Box is still checking it.` };
    return { state: 'nothing-owed' as PaymentState, ...none, note: `#${waiting!.number} was merged without new work. Nothing is owed.` };
  }
  const only = landed.length === 1 ? landed[0]! : undefined;
  // One merged solution that only the poster can confirm: not owed yet, so it is in no sum and no list of debts.
  if (only?.confirm === true && facts.record === null) return { state: 'owner-decides' as PaymentState, ...none, confirm: { number: only.number, author: only.author }, note: confirmFact(only.number) };
  const payee = payeeOf(facts);
  const paidPull = payee === null ? undefined : landed.find(pull => same(pull.author, payee));
  const since = input.source === 'listed' || (chargedPull !== undefined && chargedPull.state !== 'merged') ? (facts.record?.at ?? input.accepted?.at ?? new Date(0).toISOString()) : (paidPull ?? landed.reduce((first, pull) => pull.merged_at < first.merged_at ? pull : first)).merged_at;
  const fact = input.accepted != null && paidPull !== undefined ? `pull request #${paidPull.number} accepted`
    : (input.source === 'listed' || chargedPull !== undefined) && paidPull !== undefined ? `pull request #${paidPull.number} ${paidPull.state === 'merged' ? 'merged' : 'linked to the issue'}` : paidPull === undefined ? `pull requests ${shownOf(landed).map(pull => `#${pull.number}`).join(' and ')}${landed.length > AUTHORS_SHOWN ? ` and ${landed.length - AUTHORS_SHOWN} more` : ''} merged` : `pull request #${paidPull.number} merged`;
  const owed = { to: payee, ...(payee === null ? { to_one_of: shownOf(landed).map(pull => pull.author) } : {}), amount: input.amount, since, fact, source: 'github' as const };
  const reasons = (paidPull === undefined ? landed : [paidPull]).map(pull => notCountedOnRecord(pull, input.poster, input.poster_id));
  const excluded = reasons.every(reason => reason !== null) ? reasons[0]! : null;
  const record = facts.record as Paid | null;
  const receipt = facts.receipt as (Receipt & { payee: string }) | null;
  const state: PaymentState = record === null ? (payee === null ? 'owner-decides' : 'owed') : receipt === null ? 'recorded' : 'confirmed';
  return {
    state, owed, charge,
    recorded_paid: record === null ? null : {
      by: record.by, at: record.at, amount: record.amount, whose_word: record.source === 'stripe' ? 'Stripe\'s' as const : record.source === 'paypal' ? 'PayPal\'s' as const : 'the owner\'s' as const, source: record.source,
      ...((record.source === 'stripe' || record.source === 'paypal') ? { origin: input.charge?.origin ?? null } : {}),
      ...(landed.length > 1 ? { chosen_by_owner_from: shownOf(landed).map(pull => pull.author) } : {})
    },
    solver_says: receipt === null ? null : { by: receipt.payee, at: receipt.at, word: receipt.says, whose_word: 'the solver\'s' as const, source: 'board' as const },
    excluded_from_counts: excluded
  };
}
export type Payment = ReturnType<typeof paymentOf>;
/** The pull request only the poster can confirm, or null. */
export const confirmOf = (payment: Payment): number | null => 'confirm' in payment ? (payment.confirm as { number: number }).number : null;

const median = (values: readonly number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return Math.round(sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2);
};
const daysBetween = (from: string, to: number): number => Math.max(0, Math.floor((to - Date.parse(from)) / DAY));

export type OwnerRecord = { has_history: boolean; merged: number; recorded_paid: number; confirmed_received: number; from_solvers: number; owed_now: number; oldest_owed_days: number; median_days_to_record_paid: number | null };

/** One owner's counts, from their bounties. Always this shape; a merge not counted is in none of them. */
export function ownerRecord(inputs: readonly BountyPayment[], now: number): OwnerRecord {
  const counted = inputs.map(paymentOf).filter(payment => payment.owed !== null && payment.excluded_from_counts === null);
  const inState = (...states: PaymentState[]) => counted.filter(payment => states.includes(payment.state));
  const recorded = inState('recorded', 'confirmed');
  const owing = inState('owed', 'owner-decides');
  const confirmed = inState('confirmed');
  return {
    has_history: counted.length > 0,
    merged: counted.length,
    recorded_paid: recorded.length,
    confirmed_received: confirmed.length,
    from_solvers: new Set(confirmed.map(payment => payment.solver_says!.by.toLowerCase())).size,
    owed_now: owing.length,
    oldest_owed_days: owing.reduce((oldest, payment) => Math.max(oldest, daysBetween(payment.owed!.since, now)), 0),
    median_days_to_record_paid: median(recorded.map(payment => daysBetween(payment.owed!.since, Date.parse(payment.recorded_paid!.at))))
  };
}

export const OWNER_RECORD_FILTERS: Record<string, (record: OwnerRecord) => boolean> = {
  'confirmed-payments': record => record.confirmed_received > 0,
  'confirmed-none-late': record => record.confirmed_received > 0 && record.oldest_owed_days <= LATE_DAYS,
  'no-history': record => !record.has_history
};

/** Every bounty matching `where` with a merge, listed choice or provider attempt. `where` is SQL over `b`. */
export async function loadPayments(db: Db, where: string, ...values: readonly (string | number)[]): Promise<BountyPayment[]> {
  const scope = `FROM bounties b WHERE ${where} AND (EXISTS (SELECT 1 FROM pull_requests m WHERE m.bounty_id = b.id AND (m.state = 'merged' OR b.source = 'listed')) OR EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = b.id) OR EXISTS (SELECT 1 FROM charges c WHERE c.bounty_id = b.id AND c.state != 'looked') OR EXISTS (SELECT 1 FROM paid_clicks c WHERE c.bounty_id = b.id))`;
  const rows = (await db.prepare(`SELECT b.id, b.title, b.repository, b.amount, b.poster, b.poster_id, b.source, ${SINCE} AS since ${scope}`).bind(...values).all<Pick<BountyPayment, 'id' | 'title' | 'repository' | 'amount' | 'poster' | 'poster_id' | 'source' | 'since'>>()).results;
  if (rows.length === 0) return [];
  const within = `bounty_id IN (SELECT b.id ${scope})`;
  const pulls = (await db.prepare(`SELECT bounty_id, number, author, author_id, merged_at, association, on_default, landing_sha, head_on_default_at_sight, pushed, pushed_new, state FROM pull_requests WHERE (state = 'merged' OR bounty_id IN (SELECT id FROM bounties WHERE source = 'listed') OR EXISTS (SELECT 1 FROM charges c WHERE c.bounty_id = pull_requests.bounty_id AND c.pull_number = pull_requests.number AND c.state = 'paid') OR EXISTS (SELECT 1 FROM paid_clicks c WHERE c.bounty_id = pull_requests.bounty_id AND c.to_login = pull_requests.author COLLATE NOCASE AND c.withdrawn = 0) OR EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = pull_requests.bounty_id AND a.pull_number = pull_requests.number)) AND ${within} ORDER BY number`).bind(...values).all<MergedPull & { bounty_id: string }>()).results;
  const chain = (await db.prepare(`SELECT bounty_id, at, amount, withdrawn FROM events WHERE type = 'paid' AND ${within}`).bind(...values).all<PaidEvent & { bounty_id: string }>()).results;
  const clicks = (await db.prepare(`SELECT bounty_id, by_login AS by, to_login AS "to", at, amount, withdrawn FROM paid_clicks WHERE ${within}`).bind(...values).all<PaidEvent & { bounty_id: string; by: string }>()).results;
  const receipts = (await db.prepare(`SELECT bounty_id, payee, says, record_at, at FROM receipts WHERE ${within}`).bind(...values).all<Receipt & { bounty_id: string; payee: string }>()).results;
  const accepted = (await db.prepare(`SELECT bounty_id, pull_number AS number, accepted_at AS at FROM acceptances WHERE ${within}`).bind(...values).all<{ bounty_id: string; number: number; at: string }>()).results;
  const charges = (await db.prepare(`SELECT bounty_id, state, at, solver, provider, origin, amount, pull_number FROM charges WHERE state != 'looked' AND ${within}`).bind(...values).all<{ bounty_id: string; state: string; at: number; solver: string | null; provider: string | null; origin: string | null; amount: number | null; pull_number: number | null }>()).results;
  return rows.map(row => ({
    charge: ((found = charges.find(entry => entry.bounty_id === row.id)) => found === undefined ? null : { state: found.state, at: new Date(found.at).toISOString(), solver: found.solver, provider: found.provider, origin: found.origin, amount: found.amount, pull_number: found.pull_number })(),
    ...row,
    pulls: pulls.filter(pull => pull.bounty_id === row.id),
    chain: chain.filter(event => event.bounty_id === row.id),
    click: clicks.find(click => click.bounty_id === row.id) ?? null,
    receipt: receipts.find(receipt => receipt.bounty_id === row.id) ?? null,
    accepted: ((found = accepted.find(entry => entry.bounty_id === row.id)) => found === undefined ? null : { number: found.number, at: found.at })()
  }));
}

/** A bounty with no merge has nothing to load, and still has a payment answer. */
export const emptyPayment = (row: Pick<BountyPayment, 'id' | 'title' | 'repository' | 'amount' | 'poster'> & { poster_id?: number | null; source?: string }): BountyPayment => ({ id: row.id, title: row.title, repository: row.repository, amount: row.amount, poster: row.poster, poster_id: row.poster_id ?? null, ...(row.source === undefined ? {} : { source: row.source }), pulls: [], chain: [], click: null, receipt: null });

/** Each named owner's counts, keyed in lower case. An owner with no merges has the same shape, zeros and no history. */
export async function ownerRecords(db: Db, logins: readonly string[], now: number): Promise<Map<string, OwnerRecord>> {
  const lower = [...new Set(logins.map(login => login.toLowerCase()))];
  const all = await loadPayments(db, 'LOWER(b.poster) IN (SELECT value FROM json_each(?))', JSON.stringify(lower));
  return new Map(lower.map(login => [login, ownerRecord(all.filter(input => input.poster.toLowerCase() === login), now)]));
}

/** The lower-case logins of owners with a counted merge meeting this filter; `no-history` is everyone but those with history. */
export async function ownersMatching(db: Db, filter: string, now: number): Promise<{ logins: string[]; negate: boolean }> {
  const all = await loadPayments(db, '1 = 1');
  const posters = [...new Set(all.map(input => input.poster.toLowerCase()))];
  const records = posters.map(login => [login, ownerRecord(all.filter(input => input.poster.toLowerCase() === login), now)] as const);
  if (filter === 'no-history') return { logins: records.filter(([, record]) => record.has_history).map(([login]) => login), negate: true };
  const test = OWNER_RECORD_FILTERS[filter]!;
  return { logins: records.filter(([, record]) => test(record)).map(([login]) => login), negate: false };
}
