// The payment line: it states who pays what. The tool never pays and never holds money.

import { boundAmount } from './format.js';
import { wholeDollars } from './money.js';
import type { BountyRecord } from './record.js';
import { BountyRefused } from './errors.js';
import { solverPayee } from './untrusted.js';

const BOARD_ADDRESS = /^https?:\/\/[^\s"]+$/;

/**
 * PF64: who pays this bounty, as the board's public answer says. `automatic`: it charges the owner's saved card or
 * PayPal; `owner`: the owner pays; `choose`: the owner picks whom to pay first; `paid`: paid already; `disputed`: the
 * payment is in dispute; `unknown`: not read, or not settled.
 */
export interface Paying {
  readonly way: 'automatic' | 'owner' | 'choose' | 'paid' | 'disputed' | 'unknown';
  readonly board: string;
}
const WAYS: readonly unknown[] = ['automatic', 'owner', 'choose', 'paid', 'disputed', 'unknown'];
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
    // Waiting on the owner: neither automatic nor settled.
    if (['owner-paying', 'owner-must-authenticate'].includes(charge as string)) return 'unknown';
    const ended = charge === 'disputed' || payment['state'] === 'disputed' ? 'disputed' as const : undefined;
    if (ended !== undefined || charge === 'paid' || payment['state'] === 'recorded' || payment['state'] === 'confirmed') {
      const to = fieldsOf(payment['owed'])['to'] ?? null;
      return to === null || same(to) ? ended ?? 'paid' : 'unknown';
    }
    const automatic = bounty['automatic_payment'];
    if (typeof automatic !== 'boolean') return 'unknown';
    if (payment['state'] === 'owner-decides' && (solver === null || !automatic)) return 'choose';
    // The board pays nobody for work it does not count, such as the poster's own.
    if (same(bounty['poster']) || charge === 'not-counted') return 'unknown';
    // Tried for this merge: the owner pays, though automatic payment is still turned on.
    if (CHARGE_STOPPED.includes(charge)) return 'owner';
    const listed = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
    if (listed(bounty['automatic_payment_to']).some(same)) return 'automatic';
    // Read and not among them, or not set up at all: the owner pays. A pull request not read yet says neither.
    return !automatic || listed(bounty['solution_list']).some(entry => same(fieldsOf(entry)['author'])) ? 'owner' : 'unknown';
  })();
  return { way, board };
}

export function payingShape(value: unknown): value is Paying {
  const { way, board } = fieldsOf(value);
  return WAYS.includes(way) && typeof board === 'string' && BOARD_ADDRESS.test(board);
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
    case 'disputed': return `Payment: $${amount} to ${to}, disputed.`;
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
 * The reward rule of `accept` (BT106, BT107). A reward another account may have edited is not the owner's
 * promise until the amount is stated again: `--reward` must equal the amount read now. Without it a doubted reward refuses;
 * with it a different amount refuses. A stated amount that differs from the reward refuses even when nothing is in doubt.
 * `retry` is the command the refusal names, without the amount. Refusals are raised before anything is written.
 */
export function requireStatedReward(record: BountyRecord, reward: string | undefined, retry: string): void {
  const doubted = rewardDoubts(record).length > 0;
  const amount = boundAmount(record) ?? 0;
  const stated = reward === undefined ? undefined : wholeDollars('--reward', reward);
  if (stated !== undefined ? stated !== amount : doubted) {
    throw new BountyRefused('reward-edited', doubted
      ? `another account edited this bounty; it now promises $${amount}; next: ${retry} --reward ${amount}`
      : `the reward is $${amount}, not $${stated}; nothing was sent`);
  }
}
