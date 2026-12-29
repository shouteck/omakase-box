// What a bounty's payment facts are, and what they add up to.
// Every rule is here, computed on read, so no count outlives a click, a refresh or a
// purge. Each fact says whose word it is; none of this says who is right.
import { chargeWords } from './charge-words.js';
import { counts, isOwn } from './merge-counts.js';
import { type Db, SOLVER_SAID } from './store.js';
import { currentReceipt, type PaidEvent, payeeOf, type PaymentFacts, type Receipt, same } from './visibility.js';

export type MergedPull = { number: number; author: string; author_id?: number | null; merged_at: string; state?: string; pushed?: number | null };
export type Paid = PaidEvent & { by: string; source: 'board' | 'stripe' | 'paypal' };
/** What a provider did (charge.ts, paypal-pay.ts). Its own fact: the provider's word, not the owner's. */
export type ChargeFact = { state: string; at: string; solver: string | null; provider?: string | null; origin?: string | null;
  /** PF63: what was charged, which the owner may have chosen over the promised reward. */
  amount?: number | null; pull_number?: number | null };
export type BountyPayment = {
  id: string; title: string; repository: string; amount: number; poster: string; poster_id?: number | null;
  pulls: readonly MergedPull[];
  click: (PaidEvent & { by: string }) | null;
  receipt: (Receipt & { payee: string }) | null;
  charge?: ChargeFact | null;
  /** PF71: the solution the owner accepted, and when. Null: none. Its author is owed whether or not it has merged. */
  accepted?: { number: number; at: string } | null;
  /** The payment made for it was returned in full (the off marker says so). */
  refunded?: boolean;
};

/** A provider's row in these states is settled: the bounty is paid, or its payment is in dispute. */
const PROVIDER_SETTLED = ['paid', 'disputed'];

/** The standing word, or null. A charge a provider made outranks the solver's word, which counts only about a pull request of their own. */
function standing(input: BountyPayment): Paid | null {
  const charged = input.charge;
  if (charged != null && PROVIDER_SETTLED.includes(charged.state) && input.pulls.some(pull => same(pull.author, charged.solver))) return { at: charged.at, amount: charged.amount ?? input.amount, withdrawn: 0, to: charged.solver, ...(charged.provider === 'paypal' ? { by: 'PayPal', source: 'paypal' as const } : { by: 'Stripe', source: 'stripe' as const }) };
  const click = input.click;
  return click !== null && !click.withdrawn && input.pulls.some(pull => same(pull.author, click.to ?? null)) ? { ...click, source: 'board' } : null;
}

/** Who is owed: the accepted solution, or with none, those GitHub merged (merge-counts.ts). */
type LandedInput = Pick<BountyPayment, 'pulls' | 'accepted' | 'poster' | 'poster_id'>;
export const landedOf = (input: LandedInput): MergedPull[] => {
  if (input.accepted != null) {
    const { number, at } = input.accepted;
    return input.pulls.filter(pull => pull.number === number).map(pull => ({ ...pull, merged_at: at }));
  }
  return input.pulls.filter(pull => counts(pull, input.poster, input.poster_id));
};
export const paymentLandingVersion = `SELECT json_group_array(json_array(number, head_sha, merged_at, pushed))
  FROM (SELECT number, head_sha, merged_at, pushed FROM pull_requests WHERE bounty_id = b.id AND state = 'merged' ORDER BY number)`;
export function factsOf(input: BountyPayment): PaymentFacts {
  const landed = landedOf(input);
  const record = standing(input);
  const paid = record === null ? undefined : input.pulls.find(pull => same(pull.author, record.to ?? null));
  if (paid !== undefined && !landed.some(pull => pull.number === paid.number)) landed.push(paid);
  return { amount: input.amount, poster: input.poster, poster_id: input.poster_id ?? null, merged: landed.map(({ number, author, author_id }) => ({ number, author, author_id: author_id ?? null })), record, receipt: currentReceipt(record, input.receipt) };
}

export type NotCounted = { solver: string; because: string };

/** The one case never paid: the solver is the poster, because nobody pays themselves. Matched by GitHub id first, then by name. Any association, or none, is paid like anyone else (owner, 26 December 2026). */
export function notCounted(pull: Pick<MergedPull, 'author' | 'author_id'>, poster: string, posterId?: number | null): NotCounted | null {
  return isOwn(pull, poster, posterId) ? { solver: pull.author, because: 'the solver is the poster' } : null;
}
const AUTHORS_SHOWN = 10; // A detail has a stated size; solution_list and the issue have the rest.
const shownOf = <T>(list: readonly T[]): readonly T[] => list.slice(0, AUTHORS_SHOWN);

export type PaymentState ='no-reward' | 'nothing-owed' | 'owed' | 'owner-decides' | 'recorded' | 'confirmed' | 'disputed';
/** A disputed bounty keeps what was owed, and is neither owed nor paid while the dispute is open. */
export const endedOf = (state: PaymentState): 'disputed' | null => state === 'disputed' ? state : null;

export function paymentOf(input: BountyPayment) {
  const facts = factsOf(input);
  const landed = landedOf(input);
  const chargedPull = facts.record === null ? undefined : input.pulls.find(pull => same(pull.author, facts.record!.to ?? null));
  if (chargedPull !== undefined && !landed.some(pull => pull.number === chargedPull.number)) landed.push(chargedPull);
  const viaPayPal = input.charge?.provider === 'paypal';
  const providerAnswer = input.charge != null && ['paid', 'refunded', 'disputed', 'declined', 'stripe-refused', 'provider-refused', 'owner-must-authenticate', 'owner-paying', 'solver-disconnected'].includes(input.charge.state);
  // A row settled as not counted under the former association rule is owed, not a charge: it is never charged by itself.
  // `owner-decides` says several are owed: a row left saying so where they are not says nothing.
  const charge = input.charge == null || input.charge.state === 'not-counted' || (input.charge.state === 'owner-decides' && landed.length < 2) ? null : { state: input.charge.state, at: input.charge.at, origin: input.charge.origin ?? null, provider: input.charge.provider ?? null, words: chargeWords(input.charge.state, input.charge.provider ?? null), whose_word: !providerAnswer ? 'the board\'s' as const : viaPayPal ? 'the board\'s, from PayPal\'s answer' as const : 'the board\'s, from Stripe\'s answer' as const };
  const none = { owed: null, recorded_paid: null, solver_says: null, charge };
  if (input.amount === 0) return { state: 'no-reward' as PaymentState, ...none, note: 'No reward is stated, so nothing is owed.' };
  if (landed.length === 0) {
    // Marked merged but merged by nobody, and not the poster's own: the lowest number is named.
    const byHand = input.pulls.filter(pull => pull.pushed === 1 && !isOwn(pull, input.poster, input.poster_id)).sort((a, b) => a.number - b.number)[0];
    if (byHand !== undefined) return { state: 'nothing-owed' as PaymentState, ...none, by_hand: { number: byHand.number, author: byHand.author }, note: `#${byHand.number} was pushed to the bounty's branch by hand, not merged on GitHub. Nothing is owed until the poster accepts it.` };
    return { state: 'nothing-owed' as PaymentState, ...none, note: `Nothing is owed. When a solution is merged, its author is owed $${input.amount} by the owner, paid directly.` };
  }
  const payee = payeeOf(facts);
  const paidPull = payee === null ? undefined : landed.find(pull => same(pull.author, payee));
  const since = chargedPull !== undefined && chargedPull.state !== 'merged' ? (facts.record?.at ?? input.accepted?.at ?? new Date(0).toISOString()) : (paidPull ?? landed.reduce((first, pull) => pull.merged_at < first.merged_at ? pull : first)).merged_at;
  const fact = input.accepted != null && paidPull !== undefined ? `pull request #${paidPull.number} accepted`
    : chargedPull !== undefined && paidPull !== undefined ? `pull request #${paidPull.number} ${paidPull.state === 'merged' ? 'merged' : 'linked to the issue'}` : paidPull === undefined ? `pull requests ${shownOf(landed).map(pull => `#${pull.number}`).join(' and ')}${landed.length > AUTHORS_SHOWN ? ` and ${landed.length - AUTHORS_SHOWN} more` : ''} merged` : `pull request #${paidPull.number} merged`;
  const owed = { to: payee, ...(payee === null ? { to_one_of: shownOf(landed).map(pull => pull.author) } : {}), amount: input.amount, since, fact, source: 'github' as const };
  const record = facts.record as Paid | null;
  const receipt = facts.receipt as (Receipt & { payee: string }) | null;
  const ended = input.charge?.state === 'disputed' ? input.charge.state : null;
  const state: PaymentState = ended ?? (record === null ? (payee === null ? 'owner-decides' : 'owed') : receipt === null ? 'recorded' : 'confirmed');
  return {
    state, owed, charge,
    // Owed again because the earlier payment was returned.
    ...(input.refunded === true && ended === null && record === null ? { refunded: true as const } : {}),
    recorded_paid: record === null || ended !== null ? null : {
      by: record.by, at: record.at, amount: record.amount, whose_word: record.source === 'stripe' ? 'Stripe\'s' as const : record.source === 'paypal' ? 'PayPal\'s' as const : 'the solver\'s' as const, source: record.source,
      ...((record.source === 'stripe' || record.source === 'paypal') ? { origin: input.charge?.origin ?? null } : {}),
      ...(landed.length > 1 ? { chosen_by_owner_from: shownOf(landed).map(pull => pull.author) } : {})
    },
    solver_says: receipt === null || ended !== null ? null : { by: receipt.payee, at: receipt.at, word: receipt.says, whose_word: 'the solver\'s' as const, source: 'board' as const }
  };
}
export type Payment = ReturnType<typeof paymentOf>;
/** Every bounty matching `where` with a merge or provider attempt. `where` is SQL over `b`. */
export async function loadPayments(db: Db, where: string, ...values: readonly (string | number)[]): Promise<BountyPayment[]> {
  const scope = `FROM bounties b WHERE ${where} AND (EXISTS (SELECT 1 FROM pull_requests m WHERE m.bounty_id = b.id AND m.state = 'merged') OR EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = b.id) OR EXISTS (SELECT 1 FROM charges c WHERE c.bounty_id = b.id AND c.state != 'looked') OR EXISTS (SELECT 1 FROM paid_clicks c WHERE c.bounty_id = b.id))`;
  const rows = (await db.prepare(`SELECT b.id, b.title, b.repository, b.amount, b.poster, b.poster_id ${scope}`).bind(...values).all<Pick<BountyPayment, 'id' | 'title' | 'repository' | 'amount' | 'poster' | 'poster_id'>>()).results;
  if (rows.length === 0) return [];
  const within = `bounty_id IN (SELECT b.id ${scope})`;
  const pulls = (await db.prepare(`SELECT bounty_id, number, author, author_id, merged_at, pushed, state FROM pull_requests WHERE (state = 'merged' OR EXISTS (SELECT 1 FROM charges c WHERE c.bounty_id = pull_requests.bounty_id AND c.pull_number = pull_requests.number AND c.state IN ('paid', 'disputed')) OR EXISTS (SELECT 1 FROM paid_clicks c WHERE c.bounty_id = pull_requests.bounty_id AND c.to_login = pull_requests.author COLLATE NOCASE AND ${SOLVER_SAID('c')}) OR EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = pull_requests.bounty_id AND a.pull_number = pull_requests.number)) AND ${within} ORDER BY number`).bind(...values).all<MergedPull & { bounty_id: string }>()).results;
  const clicks = (await db.prepare(`SELECT bounty_id, by_login AS by, to_login AS "to", at, amount, withdrawn FROM paid_clicks WHERE ${SOLVER_SAID()} AND ${within}`).bind(...values).all<PaidEvent & { bounty_id: string; by: string }>()).results;
  const receipts = (await db.prepare(`SELECT bounty_id, payee, says, record_at, at FROM receipts WHERE ${within}`).bind(...values).all<Receipt & { bounty_id: string; payee: string }>()).results;
  const accepted = (await db.prepare(`SELECT bounty_id, pull_number AS number, accepted_at AS at FROM acceptances WHERE ${within}`).bind(...values).all<{ bounty_id: string; number: number; at: string }>()).results;
  const charges = (await db.prepare(`SELECT bounty_id, state, at, solver, provider, origin, amount, pull_number FROM charges WHERE state != 'looked' AND ${within}`).bind(...values).all<{ bounty_id: string; state: string; at: number; solver: string | null; provider: string | null; origin: string | null; amount: number | null; pull_number: number | null }>()).results;
  const refunded = new Set((await db.prepare(`SELECT key FROM meta WHERE value LIKE 'refunded/%' AND key IN (SELECT 'merge_payment_off/' || b.id ${scope})`).bind(...values).all<{ key: string }>()).results.map(entry => entry.key));
  return rows.map(row => ({
    refunded: refunded.has(`merge_payment_off/${row.id}`),
    charge: ((found = charges.find(entry => entry.bounty_id === row.id)) => found === undefined ? null : { state: found.state, at: new Date(found.at).toISOString(), solver: found.solver, provider: found.provider, origin: found.origin, amount: found.amount, pull_number: found.pull_number })(),
    ...row,
    pulls: pulls.filter(pull => pull.bounty_id === row.id),
    click: clicks.find(click => click.bounty_id === row.id) ?? null,
    receipt: receipts.find(receipt => receipt.bounty_id === row.id) ?? null,
    accepted: ((found = accepted.find(entry => entry.bounty_id === row.id)) => found === undefined ? null : { number: found.number, at: found.at })()
  }));
}

/** A bounty with no merge has nothing to load, and still has a payment answer. */
export const emptyPayment = (row: Pick<BountyPayment, 'id' | 'title' | 'repository' | 'amount' | 'poster'> & { poster_id?: number | null }): BountyPayment => ({ id: row.id, title: row.title, repository: row.repository, amount: row.amount, poster: row.poster, poster_id: row.poster_id ?? null, pulls: [], click: null, receipt: null });
