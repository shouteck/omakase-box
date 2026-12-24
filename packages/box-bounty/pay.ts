// BT11b — the solver's payment link. The tool never pays, never opens the
// link and never holds money: a solver who wants to be paid puts one
// `pay-to:` line in their pull request description, the merge decides, and
// the owner pays by hand. This file is the boundary everything reads: the
// only parser for the line, the four facts `look`/`status` show, and the
// one line the tool prints when a bounty with a reward closes on a merge.

import { KINDS, isLink } from '../box-platform/src/methods.js';
import type { Provider } from '../box-platform/src/pay-ways.js';
import { boundAmount } from './format.js';
import { quoteForeign } from './notice.js';
import type { BountyRecord } from './record.js';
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

// PF5 — what the board's public profile says a solver accepts. `shown` is what
// prints: a link in its checked shape, anything else quoted. `more` counts what
// only the owner sees on the bounty page. `unreadAt` says the board was not
// read, and where to look.
export interface PayAccepts {
  readonly methods: readonly { readonly kind: string; readonly label: string; readonly shown: string }[];
  readonly more: number;
  readonly unreadAt?: string;
  /** Which other ways the board says work for this solver (PF15). Absent: a board or a kept copy from before it. */
  readonly ways?: PayWays;
}
export interface PayWays {
  readonly oneClick: readonly Provider[];
  readonly onMerge: boolean;
  /** The board knows no pull request of theirs yet, so it could not say. */
  readonly unknown: boolean;
  readonly board: string;
}
const METHODS_SHOWN = 10;
const BOARD_ADDRESS = /^https?:\/\/[^\s"]+$/;
const isProvider = (value: unknown): value is Provider => value === 'Stripe' || value === 'PayPal';

// The board's answer on the other ways: only named facts, turned into the tool's own words later.
export function checkedWays(setUp: unknown, takes: unknown, board: string): PayWays | undefined {
  if (setUp === null || typeof setUp !== 'object') return undefined;
  const { one_click: oneClick, on_merge: onMerge } = setUp as Record<string, unknown>;
  if (!Array.isArray(oneClick) || typeof onMerge !== 'boolean') return undefined;
  const here = oneClick.filter(isProvider);
  const said = takes !== null && typeof takes === 'object' ? takes as Record<string, unknown> : null;
  const connected = here.filter(provider => said?.[provider === 'Stripe' ? 'stripe' : 'paypal'] === true);
  return {
    oneClick: connected,
    onMerge: onMerge && connected.length > 0, // PF64: a saved PayPal is charged on merge like a saved card.
    unknown: said === null && (here.length > 0 || onMerge),
    board
  };
}

function waysShape(value: unknown): value is PayWays {
  if (value === null || typeof value !== 'object') return false;
  const { oneClick, onMerge, unknown, board } = value as Record<string, unknown>;
  return Array.isArray(oneClick) && oneClick.every(isProvider) && typeof onMerge === 'boolean' && typeof unknown === 'boolean' && typeof board === 'string' && BOARD_ADDRESS.test(board);
}

/**
 * PF64: which way of paying applies to this bounty, as the board's answer says. `automatic`: it charges the owner's saved
 * card or PayPal; `one-click`: the owner pays, on the board; `by-hand`: the owner pays, elsewhere; `choose`: the owner
 * picks whom to pay first; `paid`: paid already; `unknown`: not read, or not settled.
 */
export interface Paying {
  readonly way: 'automatic' | 'one-click' | 'by-hand' | 'choose' | 'paid' | 'unknown';
  readonly board: string;
}
const WAYS: readonly unknown[] = ['automatic', 'one-click', 'by-hand', 'choose', 'paid', 'unknown'];
const CHARGE_STOPPED: readonly unknown[] = ['declined', 'stripe-refused', 'provider-refused', 'refused-over-limit', 'solver-not-ready', 'solver-disconnected'];
const fieldsOf = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};

export function checkedPaying(detail: unknown, id: string, solver: string | null, board: string, ways?: PayWays): Paying {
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
    const over = facts['automatic_charge_off'] === true || CHARGE_STOPPED.includes(charge);
    const mayCharge = paysOnMerge && !over;
    if (mayCharge && canReceive === true) return 'automatic';
    if (ways === undefined || ways.unknown) return 'unknown';
    // A solver with nothing connected is never paid through the board, whatever the owner turned on.
    if (ways.oneClick.length === 0) return 'by-hand';
    if (mayCharge && canReceive !== false) return 'automatic';
    // Two saved methods and no default: the board says "not on", and charges this merge once the owner picks one.
    return !over && fieldsOf(facts['rail_choice'])['needs_choice'] === true ? 'unknown' : 'one-click';
  })();
  return { way, board };
}

export function payingShape(value: unknown): value is Paying {
  const { way, board } = fieldsOf(value);
  return WAYS.includes(way) && typeof board === 'string' && BOARD_ADDRESS.test(board);
}

const OWN_KIND = (kind: unknown): kind is string => typeof kind === 'string' && Object.hasOwn(KINDS, kind);

// The board's answer, or a stored copy of it: only a known kind, in that
// kind's own shape. Anything else is left out, never shown.
export function checkedAccepts(methods: unknown, more: unknown): PayAccepts | null {
  if (!Array.isArray(methods)) return null;
  const count = Number.isSafeInteger(more) && (more as number) >= 0 ? more as number : 0;
  const kept = methods.slice(0, METHODS_SHOWN).flatMap(entry => {
    if (entry === null || typeof entry !== 'object') return [];
    const { kind, value } = entry as Record<string, unknown>;
    if (!OWN_KIND(kind) || typeof value !== 'string' || value.length > 254 || !KINDS[kind]!.shape.test(value)) return [];
    return [{ kind, label: KINDS[kind]!.label, shown: isLink({ kind }) ? value : quoteForeign(value) }];
  });
  return { methods: kept, more: count };
}

export function acceptsShape(value: unknown): value is PayAccepts {
  if (value === null || typeof value !== 'object') return false;
  const { methods, more, unreadAt, ways } = value as Record<string, unknown>;
  if (!Array.isArray(methods) || !Number.isSafeInteger(more) || (more as number) < 0 || !(unreadAt === undefined || typeof unreadAt === 'string' && BOARD_ADDRESS.test(unreadAt)) || !(ways === undefined || waysShape(ways))) return false;
  return methods.every(entry => {
    if (entry === null || typeof entry !== 'object') return false;
    const { kind, label, shown } = entry as Record<string, unknown>;
    if (!OWN_KIND(kind) || label !== KINDS[kind]!.label || typeof shown !== 'string') return false;
    const value = isLink({ kind }) ? shown : (() => { try { return JSON.parse(shown) as unknown; } catch { return null; } })();
    return typeof value === 'string' && KINDS[kind]!.shape.test(value);
  });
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
  /** What the board said the solver accepts, read once at close (PF5).
      Absent: the board was off. */
  readonly accepts?: PayAccepts;
  /** Which way of paying the board said applies, in the same read (PF64). Absent: the board was off, or an older record. */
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
    && (pay['accepts'] === undefined || acceptsShape(pay['accepts']))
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

type Asked = Pick<PayOutcome, 'link' | 'testMode' | 'editedBy'> & { readonly accepts?: PayAccepts | null | undefined };
/** How the solver asked to be paid: their list on the board, else the link they gave. Null: only the board's page shows it. */
function askedWords({ link, testMode, editedBy, accepts }: Asked): string | null {
  if (accepts != null && accepts.methods.length > 0) return accepts.methods.map(method => `${method.label} ${method.shown}`).join(' or ');
  if (link !== null) return `${testMode ? 'test link ' : ''}${link}${editedBy === null ? '' : ` (last edited by ${solverPayee(editedBy)})`}`;
  return (accepts?.more ?? 0) > 0 ? null : 'no way given';
}

/**
 * The one payment line, after a merge and in `status`: a result, never a reminder (PF64). `paying` absent: no website
 * is set in the tool, so the owner pays by hand.
 */
export function paymentLine(id: string, amount: number, solver: string | null, paying: Paying | undefined, asked?: Asked): string {
  const to = solverPayee(solver);
  const how = asked === undefined ? null : askedWords(asked);
  if (paying === undefined) return `Payment: you owe ${to} $${amount}. Pay by hand${how === null ? '' : `: ${how}`}`;
  const page = `${paying.board}/b/${id}/`;
  switch (paying.way) {
    case 'automatic': return `Payment: $${amount} to ${to}, automatic. ${page}`;
    case 'one-click': return `Payment: you owe ${to} $${amount}. Pay with one click: ${page}`;
    case 'by-hand': return `Payment: you owe ${to} $${amount}. Pay by hand${how === null ? ', then' : `: ${how}. Then`} mark it paid: ${page}`;
    case 'paid': return `Payment: $${amount} to ${to}, paid. ${page}`;
    case 'choose': return `Payment: $${amount}, you choose whom to pay. ${page}`;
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
  // A record from before PF64 kept the board's address with the solver's ways, and not which one applies.
  const board = pay.accepts?.ways?.board;
  return [paymentLine(record.id, amount, pay.solver, pay.paying ?? (board === undefined ? undefined : { way: 'unknown', board }), pay)];
}

// ---- BT36: whether a merged bounty's reward stands owed or is recorded paid
//
// The fact is a `paid` event on the record — the owner's word, written by
// `omakase-box config set paid <id>`; a second `paid` event marked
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

// The payment fact of one record, or null when nothing is owed: only a
// merged (`applied`) bounty whose bound reward is above $0 owes anything.
// The newest `paid` event wins — a withdrawn one leaves the bounty owed.
export function paymentOf(record: BountyRecord): PaymentState | null {
  const amount = boundAmount(record);
  if (amount === undefined || amount <= 0 || record.stage !== 'applied') return null;
  // BT67: a merge that names no payee owes nobody.
  if (record.github?.pay?.unattributed !== undefined) return null;
  const applied = record.events.filter(event => event.stage === 'applied').at(-1);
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
