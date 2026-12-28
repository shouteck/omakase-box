// BT11b — the solver's payment link and the payment line. The tool never pays, never opens the link and never holds
// money. This file is the only parser for a pull request's `pay-to:` line, and states who pays what.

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
    if (payment['state'] === 'owner-decides' && (solver === null || !paysOnMerge)) return 'choose';
    // The board pays nobody for work it does not count, such as the poster's own.
    if (same(fieldsOf(bounty['owner'])['login']) || charge === 'not-counted') return 'unknown';
    const facts = fieldsOf(bounty['pay_on_merge']);
    const solvers = Array.isArray(facts['solvers']) ? facts['solvers'].map(fieldsOf) : [];
    const canReceive = solvers.find(entry => same(entry['login']))?.['can_receive'];
    // Tried or ruled out for this merge: the owner pays, though pay on merge is still turned on.
    if (facts['automatic_charge_off'] === true || CHARGE_STOPPED.includes(charge)) return 'owner';
    if (paysOnMerge && canReceive === true) return 'automatic';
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

/**
 * The one payment line, after a merge and in `status`: a result, never a reminder (PF64). `paying` absent: no website
 * is set in the tool, so the owner pays elsewhere. The page's link only where the reader has something to do there.
 * `unsure`: this copy cannot say it is owed (`unsureOf`), and with no website those words end the line.
 */
export function paymentLine(id: string, amount: number, solver: string | null, paying: Paying | undefined, unsure: string | null = null): string {
  const to = solverPayee(solver);
  if (paying === undefined) return `Payment: $${amount} to ${to}${unsure ?? ', not known whether paid.'}`;
  const page = `${paying.board}/b/${id}/`;
  switch (paying.way) {
    case 'automatic': return `Payment: $${amount} to ${to}, automatic.`;
    case 'owner': return `Payment: you owe ${to} $${amount}. Pay: ${page}`;
    case 'paid': return `Payment: $${amount} to ${to}, paid.`;
    case 'choose': return `Payment: $${amount}, you choose whom to pay: ${page}`;
    case 'unknown': return `Payment: $${amount} to ${to}. See ${page}`;
  }
}
// Why a reward edited by another account is in doubt, in words for the owner; empty when nothing is.
// A bounty's reward is its own (BT103), so only an edit by another account is in doubt.
export function rewardDoubts(record: BountyRecord): string[] {
  return record.editedByOther === true ? [`The bounty on GitHub promises $${boundAmount(record) ?? 0}, and an account other than yours may have changed its task, commit or reward.`] : [];
}

/** Why the reward's figure cannot be taken as the owner's promise, as the payment line ends; null when it can (BT102). */
export function unsureOf(record: BountyRecord): string | null {
  const doubts = rewardDoubts(record);
  return doubts.length === 0 ? null : `. ${doubts.join(' ')}`;
}

/** The payment fact of one record: what an accepted bounty with a reward owes, and whom. Null when nothing is owed. */
export function paymentOf(record: BountyRecord): { readonly amount: number; readonly solver: string } | null {
  const amount = boundAmount(record);
  return record.accepted === undefined || amount === undefined || amount <= 0 ? null : { amount, solver: record.accepted.solver };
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
