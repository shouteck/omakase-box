// The payment line: it states who pays what. The tool never pays and never holds money.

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
 */
export function paymentLine(id: string, amount: number, solver: string | null, paying: Paying | undefined): string {
  const to = solverPayee(solver);
  if (paying === undefined) return `Payment: $${amount} to ${to}, not known whether paid.`;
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
