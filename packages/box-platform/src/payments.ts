// What a bounty's payment facts are, and what they add up to.
// Every rule is here, computed on read, so no count outlives a click, a refresh or a
// purge. Each fact says whose word it is; none of this says who is right.
import { chargeWords } from './charge-words.js';
import { samePerson } from '../../box-bounty/decisions.js';
import { type Db, SOLVER_SAID } from './store.js';
import { currentReceipt, type PaidEvent, payeeOf, type PaymentFacts, type Receipt, same } from './visibility.js';

export type Pull = { number: number; author: string; author_id?: number | null; state?: string };
/** The accepted pull request, with the time of its acceptance. */
export type AcceptedPull = Pull & { accepted_at: string };
export type Paid = PaidEvent & { by: string; source: 'board' | 'stripe' | 'paypal' };
/** What a provider did (charge.ts, paypal-pay.ts). Its own fact: the provider's word, not the owner's. */
export type ChargeFact = { state: string; at: string; solver: string | null; provider?: string | null; origin?: string | null;
  /** PF63: what was charged, which the owner may have chosen over the promised reward. */
  amount?: number | null; pull_number?: number | null };
export type BountyPayment = {
  id: string; title: string; repository: string; amount: number; poster: string; poster_id?: number | null;
  pulls: readonly Pull[];
  click: (PaidEvent & { by: string }) | null;
  receipt: (Receipt & { payee: string }) | null;
  charge?: ChargeFact | null;
  /** PF71: the solution the owner accepted, and when. Null: none. */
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

/** Who is owed: the author of the accepted solution, and nobody else. At most one. */
export const landedOf = (input: Pick<BountyPayment, 'pulls' | 'accepted'>): AcceptedPull[] => {
  if (input.accepted == null) return [];
  const { number, at } = input.accepted;
  return input.pulls.filter(pull => pull.number === number).map(pull => ({ ...pull, accepted_at: at }));
};
export function factsOf(input: BountyPayment): PaymentFacts {
  const solvers: Pull[] = landedOf(input);
  const record = standing(input);
  const paid = record === null ? undefined : input.pulls.find(pull => same(pull.author, record.to ?? null));
  // A recorded payment names its solver, with or without an acceptance.
  if (paid !== undefined && !solvers.some(pull => pull.number === paid.number)) solvers.push(paid);
  return { amount: input.amount, poster: input.poster, poster_id: input.poster_id ?? null, solvers: solvers.map(({ number, author, author_id }) => ({ number, author, author_id: author_id ?? null })), record, receipt: currentReceipt(record, input.receipt) };
}

export type NotCounted = { solver: string; because: string };

/** The one case never paid: the solver is the poster, because nobody pays themselves. Matched by GitHub id first, then by name. Any association, or none, is paid like anyone else (owner, 26 December 2026). */
export function notCounted(pull: Pick<Pull, 'author' | 'author_id'>, poster: string, posterId?: number | null): NotCounted | null {
  return samePerson({ login: pull.author, id: pull.author_id }, { login: poster, id: posterId }) ? { solver: pull.author, because: 'the solver is the poster' } : null;
}

export type PaymentState ='no-reward' | 'nothing-owed' | 'owed' | 'recorded' | 'confirmed' | 'disputed';
/** A disputed bounty keeps what was owed, and is neither owed nor paid while the dispute is open. */
export const endedOf = (state: PaymentState): 'disputed' | null => state === 'disputed' ? state : null;

export function paymentOf(input: BountyPayment) {
  const facts = factsOf(input);
  const accepted = landedOf(input)[0];
  const chargedPull = facts.record === null ? undefined : input.pulls.find(pull => same(pull.author, facts.record!.to ?? null));
  const viaPayPal = input.charge?.provider === 'paypal';
  const providerAnswer = input.charge != null && ['paid', 'refunded', 'disputed', 'declined', 'stripe-refused', 'provider-refused', 'owner-must-authenticate', 'owner-paying', 'solver-disconnected'].includes(input.charge.state);
  // A row settled as not counted under the former association rule is owed, not a charge: it is never charged by itself.
  // `owner-decides` is a state nothing writes now: a row holding it says nothing.
  const charge = input.charge == null || input.charge.state === 'not-counted' || input.charge.state === 'owner-decides' ? null : { state: input.charge.state, at: input.charge.at, origin: input.charge.origin ?? null, provider: input.charge.provider ?? null, words: chargeWords(input.charge.state, input.charge.provider ?? null), whose_word: !providerAnswer ? 'the board\'s' as const : viaPayPal ? 'the board\'s, from PayPal\'s answer' as const : 'the board\'s, from Stripe\'s answer' as const };
  const none = { owed: null, recorded_paid: null, solver_says: null };
  if (input.amount === 0) return { state: 'no-reward' as PaymentState, ...none, charge, note: 'No reward is stated, so nothing is owed.' };
  // With nothing owed there is no charge to tell of.
  if (accepted === undefined && chargedPull === undefined) return { state: 'nothing-owed' as PaymentState, ...none, charge: null, note: `Nothing is owed. When a solution is accepted, its author is owed $${input.amount} by the owner, paid directly.` };
  const payee = payeeOf(facts)!;
  const owed = {
    to: payee, amount: input.amount,
    ...(accepted !== undefined && same(accepted.author, payee) ? { since: accepted.accepted_at, fact: `pull request #${accepted.number} accepted` } : { since: facts.record!.at, fact: `payment recorded for pull request #${chargedPull!.number}` }),
    source: 'github' as const
  };
  const record = facts.record as Paid | null;
  const receipt = facts.receipt as (Receipt & { payee: string }) | null;
  const ended = input.charge?.state === 'disputed' ? input.charge.state : null;
  const state: PaymentState = ended ?? (record === null ? 'owed' : receipt === null ? 'recorded' : 'confirmed');
  return {
    state, owed, charge,
    // Owed again because the earlier payment was returned.
    ...(input.refunded === true && ended === null && record === null ? { refunded: true as const } : {}),
    recorded_paid: record === null || ended !== null ? null : {
      by: record.by, at: record.at, amount: record.amount, whose_word: record.source === 'stripe' ? 'Stripe\'s' as const : record.source === 'paypal' ? 'PayPal\'s' as const : 'the solver\'s' as const, source: record.source,
      ...((record.source === 'stripe' || record.source === 'paypal') ? { origin: input.charge?.origin ?? null } : {})
    },
    solver_says: receipt === null || ended !== null ? null : { by: receipt.payee, at: receipt.at, word: receipt.says, whose_word: 'the solver\'s' as const, source: 'board' as const }
  };
}
export type Payment = ReturnType<typeof paymentOf>;
/** Every bounty matching `where` with an acceptance or a payment fact. `where` is SQL over `b`. */
export async function loadPayments(db: Db, where: string, ...values: readonly (string | number)[]): Promise<BountyPayment[]> {
  const scope = `FROM bounties b WHERE ${where} AND (EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = b.id) OR EXISTS (SELECT 1 FROM charges c WHERE c.bounty_id = b.id AND c.state != 'looked') OR EXISTS (SELECT 1 FROM paid_clicks c WHERE c.bounty_id = b.id))`;
  const rows = (await db.prepare(`SELECT b.id, b.title, b.repository, b.amount, b.poster, b.poster_id ${scope}`).bind(...values).all<Pick<BountyPayment, 'id' | 'title' | 'repository' | 'amount' | 'poster' | 'poster_id'>>()).results;
  if (rows.length === 0) return [];
  const within = `bounty_id IN (SELECT b.id ${scope})`;
  const pulls = (await db.prepare(`SELECT bounty_id, number, author, author_id, state FROM pull_requests WHERE (EXISTS (SELECT 1 FROM charges c WHERE c.bounty_id = pull_requests.bounty_id AND c.pull_number = pull_requests.number AND c.state IN ('paid', 'disputed')) OR EXISTS (SELECT 1 FROM paid_clicks c WHERE c.bounty_id = pull_requests.bounty_id AND c.to_login = pull_requests.author COLLATE NOCASE AND ${SOLVER_SAID('c')}) OR EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = pull_requests.bounty_id AND a.pull_number = pull_requests.number)) AND ${within} ORDER BY number`).bind(...values).all<Pull & { bounty_id: string }>()).results;
  const clicks = (await db.prepare(`SELECT bounty_id, by_login AS by, to_login AS "to", at, amount, withdrawn FROM paid_clicks WHERE ${SOLVER_SAID()} AND ${within}`).bind(...values).all<PaidEvent & { bounty_id: string; by: string }>()).results;
  const receipts = (await db.prepare(`SELECT bounty_id, payee, says, record_at, at FROM receipts WHERE ${within}`).bind(...values).all<Receipt & { bounty_id: string; payee: string }>()).results;
  const accepted = (await db.prepare(`SELECT bounty_id, pull_number AS number, accepted_at AS at FROM acceptances WHERE ${within}`).bind(...values).all<{ bounty_id: string; number: number; at: string }>()).results;
  const charges = (await db.prepare(`SELECT bounty_id, state, at, solver, provider, origin, amount, pull_number FROM charges WHERE state != 'looked' AND ${within}`).bind(...values).all<{ bounty_id: string; state: string; at: number; solver: string | null; provider: string | null; origin: string | null; amount: number | null; pull_number: number | null }>()).results;
  const refunded = new Set((await db.prepare(`SELECT key FROM meta WHERE value LIKE 'refunded/%' AND key IN (SELECT 'merge_payment_off/' || b.id ${scope})`).bind(...values).all<{ key: string }>()).results.map(entry => entry.key));
  // A row that ended automatic payment for want of a payout account says so only while the accepted solver still cannot be
  // paid. The row stays, so no run charges it.
  const payable = new Set((await db.prepare(`SELECT a.bounty_id FROM acceptances a JOIN pull_requests p ON p.bounty_id = a.bounty_id AND p.number = a.pull_number
    WHERE a.${within} AND (EXISTS (SELECT 1 FROM stripe_accounts s WHERE s.github_id = p.author_id AND s.ready = 1) OR EXISTS (SELECT 1 FROM paypal_accounts y WHERE y.github_id = p.author_id))`).bind(...values).all<{ bounty_id: string }>()).results.map(entry => entry.bounty_id));
  const said = (entry: { bounty_id: string; state: string }): boolean => !((entry.state === 'solver-not-ready' || entry.state === 'solver-disconnected') && payable.has(entry.bounty_id));
  return rows.map(row => ({
    refunded: refunded.has(`merge_payment_off/${row.id}`),
    charge: ((found = charges.find(entry => entry.bounty_id === row.id && said(entry))) => found === undefined ? null : { state: found.state, at: new Date(found.at).toISOString(), solver: found.solver, provider: found.provider, origin: found.origin, amount: found.amount, pull_number: found.pull_number })(),
    ...row,
    pulls: pulls.filter(pull => pull.bounty_id === row.id),
    click: clicks.find(click => click.bounty_id === row.id) ?? null,
    receipt: receipts.find(receipt => receipt.bounty_id === row.id) ?? null,
    accepted: ((found = accepted.find(entry => entry.bounty_id === row.id)) => found === undefined ? null : { number: found.number, at: found.at })()
  }));
}

/** A bounty with no acceptance and no payment has nothing to load, and still has a payment answer. */
export const emptyPayment = (row: Pick<BountyPayment, 'id' | 'title' | 'repository' | 'amount' | 'poster'> & { poster_id?: number | null }): BountyPayment => ({ id: row.id, title: row.title, repository: row.repository, amount: row.amount, poster: row.poster, poster_id: row.poster_id ?? null, pulls: [], click: null, receipt: null });
