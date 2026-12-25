// BT11b — the solver's payment link. The tool never pays, never opens the
// link and never holds money: a solver who wants to be paid puts one
// `pay-to:` line in their pull request description, the merge decides, and
// the owner pays by hand. This file is the boundary everything reads: the
// only parser for the line, the four facts `look`/`status` show, and the
// one line the tool prints when a bounty with a reward closes on a merge.

import { boundAmount } from './format.js';
import { wholeDollars } from './money.js';
import type { BountyRecord } from './record.js';
import { BountyRefused } from './errors.js';
import { solverPayee } from './untrusted.js';

// What a recognised payment link looks like today, per Stripe's own
// documentation (payment links are `https://buy.stripe.com/<id>`; test-mode
// links prefix the id with `test_` — ids are alphanumeric):
//   https://buy.stripe.com/28E7sLbHrbu70eC5C5afS00
//   https://buy.stripe.com/test_28E7sLbHrbu70eC5C5afS00
// Docs: https://docs.stripe.com/payment-links/url-parameters
// Anything not matching this shape is not recognised: another scheme, a
// lookalike host, user-info, a path with more or fewer segments, a query or
// fragment, or anything after the address — the line is an allow-list.
const LINK = /^https:\/\/buy\.stripe\.com\/(test_)?[0-9A-Za-z]{4,64}$/;

// The whole line is bounded: `pay-to:` plus the longest recognised address
// sits far under this, and a longer line is refused before anything in it is
// looked at twice.
const MAX_LINE = 200;

// Control and bidirectional characters never appear in an honest line.
const FORBIDDEN = /[\x00-\x1f\x7f-\x9f\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u;

export type PayToFact =
  | { readonly state: 'none' | 'unrecognised' }
  | { readonly state: 'recognised' | 'test-mode'; readonly link: string };

const BOARD_ADDRESS = /^https?:\/\/[^\s"]+$/;

/**
 * PF64: who pays this bounty, as the board's public answer says. `automatic`: it charges the owner's saved card or
 * PayPal; `owner`: the owner pays; `choose`: the owner picks whom to pay first; `paid`: paid already; `unknown`: not
 * read, or not settled.
 */
export interface Paying {
  readonly way: 'automatic' | 'owner' | 'choose' | 'paid' | 'unknown';
  readonly board: string;
}
const WAYS: readonly unknown[] = ['automatic', 'owner', 'choose', 'paid', 'unknown'];
const CHARGE_STOPPED: readonly unknown[] = ['declined', 'stripe-refused', 'provider-refused', 'no-maximum', 'refused-over-limit', 'solver-not-ready', 'solver-disconnected'];
const fieldsOf = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};

export function checkedPaying(detail: unknown, id: string, solver: string | null, board: string): Paying {
  const bounty = fieldsOf(fieldsOf(detail)['bounty']);
  const same = (login: unknown): boolean => typeof login === 'string' && login.toLowerCase() === solver?.toLowerCase();
  const way = ((): Paying['way'] => {
    if (bounty['id'] !== id) return 'unknown';
    const payment = fieldsOf(bounty['payment']);
    const charge = fieldsOf(payment['charge'])['state'];
    if (charge === 'charging') return 'automatic';
    // Waiting on the owner, given back or in dispute: neither automatic nor settled.
    if (['owner-paying', 'owner-must-authenticate', 'refunded', 'disputed'].includes(charge as string) || payment['state'] === 'says-not-received') return 'unknown';
    if (charge === 'paid' || payment['state'] === 'recorded' || payment['state'] === 'confirmed') {
      const to = fieldsOf(payment['owed'])['to'] ?? null;
      return to === null || same(to) ? 'paid' : 'unknown';
    }
    const paysOnMerge = bounty['pays_on_merge'];
    if (typeof paysOnMerge !== 'boolean') return 'unknown';
    if ((payment['state'] === 'owner-chooses' || payment['state'] === 'owner-decides') && (solver === null || !paysOnMerge)) return 'choose';
    // The board pays nobody for work it does not count, such as the poster's own.
    if (same(fieldsOf(bounty['owner'])['login']) || (payment['excluded_from_counts'] ?? null) !== null || charge === 'not-counted') return 'unknown';
    const facts = fieldsOf(bounty['pay_on_merge']);
    const solvers = Array.isArray(facts['solvers']) ? facts['solvers'].map(fieldsOf) : [];
    const canReceive = solvers.find(entry => same(entry['login']))?.['can_receive'];
    // Tried or ruled out for this merge: the owner pays, though pay on merge is still turned on.
    if (facts['automatic_charge_off'] === true || CHARGE_STOPPED.includes(charge)) return 'owner';
    if (paysOnMerge && canReceive === true) return 'automatic';
    // Two saved methods and no default: the board says "not on", and charges this merge once the owner picks one.
    if (fieldsOf(facts['rail_choice'])['needs_choice'] === true) return 'unknown';
    return paysOnMerge && canReceive !== false ? 'unknown' : 'owner';
  })();
  return { way, board };
}

export function payingShape(value: unknown): value is Paying {
  const { way, board } = fieldsOf(value);
  return WAYS.includes(way) && typeof board === 'string' && BOARD_ADDRESS.test(board);
}

// Reads only the pull request description text handed to it — never a
// comment, never a file. The first line that starts with `pay-to:` is the
// only line read; everything after is left alone.
export function parsePayTo(body: string): PayToFact {
  for (const raw of body.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (!line.startsWith('pay-to:')) continue;
    if (line.length > MAX_LINE || FORBIDDEN.test(line)) return { state: 'unrecognised' };
    const value = line.slice('pay-to:'.length);
    // Exactly one space, then one address, then the end of the line.
    if (!value.startsWith(' ') || value === ' ') return { state: 'unrecognised' };
    const address = value.slice(1);
    if (address === '' || /\s/.test(address)) return { state: 'unrecognised' };
    const match = LINK.exec(address);
    if (match === null) return { state: 'unrecognised' };
    return match[1] === 'test_' ? { state: 'test-mode', link: address } : { state: 'recognised', link: address };
  }
  return { state: 'none' };
}

// The four facts `look` and `status` may show next to a solution — the tool's
// own words; unrecognised text is never echoed.
export function payToLine(fact: PayToFact | undefined): string {
  switch (fact?.state ?? 'none') {
    case 'recognised': return 'pay-to: a recognised payment link was given';
    case 'test-mode': return 'pay-to: a test-mode payment link was given — no real money moves through it';
    case 'unrecognised': return 'pay-to: a line was given that is not a recognised payment link';
    default: return 'pay-to: none given';
  }
}

// What the close records about paying the solver — every field is a fact the
// tool itself made, not copied text: the link passed the allow-list shape.
// BT67: what this machine saw when it first recorded a pull request's head. `local`: was the commit already on the
// branch the bounty was created on; `remote`: was it already on GitHub's default branch. `unknown` is a read that
// failed, or a record that names no branch: it is kept as it was and never read as new.
export type Containment = 'contained' | 'new' | 'unknown';
export interface FirstSight { readonly local: Containment; readonly remote: Containment }
export const firstSightShape = (value: unknown): value is FirstSight => value !== null && typeof value === 'object'
  && ['contained', 'new', 'unknown'].includes((value as Record<string, unknown>)['local'] as string)
  && ['contained', 'new', 'unknown'].includes((value as Record<string, unknown>)['remote'] as string)
  && Object.keys(value).length === 2;

// Why a merged pull request names no payee. Only a head both facts say was new names one: missing evidence names
// nobody, and absent evidence is never read as eligible.
export type Unattributed = 'local-contained' | 'remote-contained' | 'local-unknown' | 'remote-unknown' | 'missing';
export const UNATTRIBUTED: Readonly<Record<Unattributed, string>> = {
  'local-contained': 'the head was already on the branch the bounty was created on when first seen here',
  'remote-contained': 'the head was already on the default branch on GitHub when first seen here',
  'local-unknown': 'whether the head was already on the branch the bounty was created on could not be read when first seen here',
  'remote-unknown': 'whether the head was already on the default branch on GitHub could not be read when first seen here',
  missing: 'this record keeps no first-sight fact for that head'
};
export function unattributedOf(sight: FirstSight | undefined): Unattributed | null {
  if (sight === undefined) return 'missing';
  if (sight.local === 'contained') return 'local-contained';
  if (sight.remote === 'contained') return 'remote-contained';
  if (sight.local === 'unknown') return 'local-unknown';
  if (sight.remote === 'unknown') return 'remote-unknown';
  return null;
}

export interface PayOutcome {
  /** The pull request the merged solution came back through; null when it
      came back as a returned folder — no description was ever read. */
  readonly pr: number | null;
  readonly solver: string | null;
  readonly link: string | null;
  readonly testMode: boolean;
  /** The account that last edited the description the link was read from,
      when it was not the solver — stated, never hidden. */
  readonly editedBy: string | null;
  /** The description could not be read again at close; the fact recorded at
      collection stands and the message says so. */
  readonly readFailed?: boolean;
  /** Who pays, as the board said at close (PF64). Absent: the board was off, or an older record. */
  readonly paying?: Paying;
  /** BT67: the merged pull request names no payee, and why. Set, solver and link are null. */
  readonly unattributed?: Unattributed;
}

export function payOutcomeShape(value: unknown): value is PayOutcome {
  if (value === null || typeof value !== 'object') return false;
  const pay = value as Record<string, unknown>;
  return (Number.isSafeInteger(pay['pr']) && (pay['pr'] as number) >= 1 || pay['pr'] === null)
    && (typeof pay['solver'] === 'string' || pay['solver'] === null)
    && (typeof pay['link'] === 'string' && LINK.test(pay['link']) || pay['link'] === null)
    && typeof pay['testMode'] === 'boolean'
    && (typeof pay['editedBy'] === 'string' || pay['editedBy'] === null)
    && (pay['paying'] === undefined || payingShape(pay['paying']))
    && (pay['unattributed'] === undefined || Object.hasOwn(UNATTRIBUTED, pay['unattributed'] as string) && pay['solver'] === null && pay['link'] === null);
}

export function payToFactShape(value: unknown): value is PayToFact {
  if (value === null || typeof value !== 'object') return false;
  const fact = value as Record<string, unknown>;
  if (fact['state'] === 'none' || fact['state'] === 'unrecognised') return true;
  return (fact['state'] === 'recognised' || fact['state'] === 'test-mode')
    && typeof fact['link'] === 'string' && LINK.test(fact['link']);
}

/**
 * The one payment line, after a merge and in `status`: a result, never a reminder (PF64). `paying` absent: no website
 * is set in the tool, so the owner pays elsewhere. The page's link only where the reader has something to do there.
 * `unsure`: this copy cannot say it is owed (`unsureOf`), and with no website those words end the line.
 */
export function paymentLine(id: string, amount: number, solver: string | null, paying: Paying | undefined, unsure: string | null = null): string {
  const to = solverPayee(solver);
  if (paying === undefined) return unsure === null ? `Payment: you owe ${to} $${amount}.` : `Payment: $${amount} to ${to}${unsure}`;
  const page = `${paying.board}/b/${id}/`;
  switch (paying.way) {
    case 'automatic': return `Payment: $${amount} to ${to}, automatic.`;
    case 'owner': return `Payment: you owe ${to} $${amount}. Pay: ${page}`;
    case 'paid': return `Payment: $${amount} to ${to}, paid.`;
    case 'choose': return `Payment: $${amount}, you choose whom to pay: ${page}`;
    case 'unknown': return `Payment: $${amount} to ${to}. See ${page}`;
  }
}
/** BT67: a merge that names no payee owes nobody. The reason stays in the record. */
export const NO_PAYEE = 'Payment: no payee named.';

const paidAtOf = (events: readonly { readonly stage?: string; readonly at?: string; readonly withdrawn?: boolean }[]): string | null => {
  const paid = events.filter(event => event.stage === 'paid').at(-1);
  return paid === undefined || paid.withdrawn === true ? null : paid.at ?? null;
};

// The line above from the record alone: present only when a GitHub-posted bounty closed on a merged solution with a
// pay outcome recorded, and gone once the owner recorded the payment.
export function payNotice(record: { id: string; events: readonly { stage?: string; at?: string; withdrawn?: boolean }[]; github?: { pay?: PayOutcome } }, amount: number | undefined): string[] | null {
  const pay = record.github?.pay;
  if (pay === undefined || amount === undefined || amount <= 0 || paidAtOf(record.events) !== null) return null;
  if (pay.unattributed !== undefined) return [NO_PAYEE];
  const doubted = rewardDoubts(record as BountyRecord).length > 0;
  return [paymentLine(record.id, amount, pay.solver, doubted && pay.paying !== undefined ? { ...pay.paying, way: 'unknown' } : pay.paying, unsureOf(record as BountyRecord))];
}

// Why a reward edited by another account is in doubt, in words for the owner; empty when nothing is.
// A bounty's reward is its own (BT103), so only an edit by another account is in doubt.
export function rewardDoubts(record: BountyRecord): string[] {
  const read = record.adopted?.reward;
  if (read === undefined) return [];
  const amount = boundAmount(record) ?? 0;
  return read.editedByOther ? [`The bounty on GitHub promises $${amount}, and an account other than yours may have changed its task, commit or reward.`] : [];
}

// ---- BT36: whether a merged bounty's reward stands owed or is recorded paid
//
// The fact is a `paid` event on the record — the owner's word, written by
// `omakase-box config set paid <id>` (removed by BT110; old records still read); a second `paid` event marked
// `withdrawn` takes a mistaken record back. The amount is always the bound
// reward read fresh — never a number typed anywhere — and the tool never
// checks, moves or enforces the money.

export interface PaymentState {
  /** The bound reward the merge earned — what stands (or stood) owed. */
  readonly amount: number;
  /** Whom the record says to pay: the pay outcome's account, else the
      merged attempt's author; null when the record names neither. */
  readonly solver: string | null;
  /** The payment-link fact the record carries: 'recorded' a recognised
      link was given, 'none' it was not, 'unknown' when this record keeps
      no pay outcome (a shared record's link lives on the posting machine). */
  readonly link: 'recorded' | 'none' | 'unknown';
  /** When the owner recorded the payment, or null while it stands owed. */
  readonly paidAt: string | null;
}

// A merge another copy finished on GitHub (BT102): this copy knows it from there, whether or not it merged one itself.
export const endedElsewhere = (record: BountyRecord): boolean => {
  const [applied, earlier] = record.events.filter(event => ['applied', 'rejected', 'withdrawn'].includes(event.stage)).reverse();
  return applied?.stage === 'applied' && applied.command === 'shared' && applied.attempt === undefined && (record.adopted?.reward !== undefined || earlier !== undefined);
};

/** Why this copy's record alone cannot say the reward is owed, as the payment line ends; null when it can (BT102). */
export function unsureOf(record: BountyRecord): string | null {
  if (endedElsewhere(record)) return ', not known whether paid.';
  const doubts = rewardDoubts(record);
  return doubts.length === 0 ? null : `. ${doubts.join(' ')}`;
}

// The payment fact of one record, or null when nothing is owed: only a
// merged (`applied`) bounty whose bound reward is above $0 owes anything.
// The newest `paid` event wins — a withdrawn one leaves the bounty owed.
export function paymentOf(record: BountyRecord): PaymentState | null {
  const amount = boundAmount(record);
  if (amount === undefined || amount <= 0 || record.stage !== 'applied') return null;
  // BT67: a merge that names no payee owes nobody.
  if (record.github?.pay?.unattributed !== undefined) return null;
  const applied = record.events.filter(event => event.stage === 'applied').at(-1);
  // BT102: the ending read from GitHub names the pull request; whom it is from, only if this copy listed or collected it.
  if (endedElsewhere(record)) {
    const n = Number(/^pull request #(\d+)$/.exec(applied?.reason ?? '')?.[1]);
    const from = record.attempts?.find(entry => entry.pullRequest === n) ?? record.github?.seenPullRequests?.find(entry => entry.n === n);
    return { amount, solver: from?.author ?? null, link: 'unknown', paidAt: null };
  }
  const attempt = applied?.attempt === undefined ? undefined : (record.attempts ?? []).find(entry => entry.n === applied.attempt);
  // BT67: a merged pull request with no pay outcome (a close that stopped before it, a shared record) owes nothing
  // unless its head's first-sight facts say new work; absent evidence names nobody.
  if (record.github?.pay === undefined && attempt?.pullRequest !== undefined
    && unattributedOf(record.github?.seenPullRequests?.find(entry => entry.n === attempt.pullRequest && entry.commit === attempt.commit)?.firstSight) !== null) return null;
  return {
    amount,
    solver: record.github?.pay?.solver ?? attempt?.author ?? null,
    link: record.github?.pay === undefined ? 'unknown' : record.github.pay.link !== null ? 'recorded' : 'none',
    paidAt: paidAtOf(record.events)
  };
}

/**
 * The reward rule `accept` and `apply` share (BT106, BT107). A reward another account may have edited is not the owner's
 * promise until the amount is stated again: `--reward` must equal the amount read now. Without it a doubted reward refuses;
 * with it a different amount refuses. A stated amount that differs from the reward refuses even when nothing is in doubt.
 * `retry` is the command the refusal names, without the amount. Refusals are raised before anything is written.
 */
export function requireStatedReward(record: BountyRecord, reward: string | undefined, retry: string): void {
  const doubted = rewardDoubts(record).length > 0;
  const amount = boundAmount(record) ?? 0;
  const stated = reward === undefined ? undefined : wholeDollars('--reward', reward);
  if (stated !== undefined ? stated !== amount : doubted) {
    throw new BountyRefused('reward-edited', `another account edited this bounty; it now promises $${amount}; next: ${retry} --reward ${amount}`);
  }
}
