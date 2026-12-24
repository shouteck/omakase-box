// BT11b — the solver's payment link. The tool never pays, never opens the
// link and never holds money: a solver who wants to be paid puts one
// `pay-to:` line in their pull request description, the merge decides, and
// the owner pays by hand. This file is the boundary everything reads: the
// only parser for the line, the four facts `look`/`status` show, and the
// message the tool builds for the owner when a bounty with a reward closes
// on a merge.

import { KINDS, isLink } from '../box-platform/src/methods.js';
import type { Provider } from '../box-platform/src/pay-ways.js';
import { boundAmount } from './format.js';
import { quoteForeign, showPath } from './notice.js';
import type { BountyRecord } from './record.js';
import { solverAccount, solverAccountOr } from './untrusted.js';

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
 * PF64: what the board said at close about paying this bounty from the owner's saved card or PayPal. `on`: it may charge
 * by itself; `started`: a payment is under way or made; `unknown`: not read, or the board waits on the owner's choice.
 */
export interface Automatic {
  readonly state: 'on' | 'off' | 'started' | 'unknown';
  /** A method is saved and this solver can receive it, so an `omakase pay` comment is a real option. */
  readonly payNow: boolean;
  readonly board: string;
}
/** Every line that says what a merge does about payment, for the owner and the solver, so a change to that is made here. */
export const AUTOMATIC_WORDS = {
  on: 'Do not pay by hand yet: automatic payment (pay on merge) is on for this bounty and may charge your saved card or PayPal. Check the bounty\'s page first',
  unknown: 'Do not pay by hand yet: this tool cannot tell whether automatic payment (pay on merge) will charge your saved card or PayPal. Check the bounty\'s page first',
  started: 'Do not pay by hand: a payment for this bounty was already started on the website. See the bounty\'s page',
  off: 'Automatic payment will not run for this bounty, so you pay it yourself. Pay it or record it on the bounty\'s page',
  waits: 'Automatic payment waits until this merge is on the main branch on GitHub. If it is not pushed yet, push it.',
  otherwise: 'Only if that page says no automatic payment is coming, pay it yourself:',
  noBoard: 'If you turned on automatic payment on a website, check the bounty\'s page there first, so you do not pay twice.',
  statusOwed: 'do not pay by hand yet: automatic payment is on and may charge your saved card or PayPal; check first',
  statusWaits: 'automatic payment waits until it is pushed there',
  statusChooses: 'automatic payment is on and may charge your saved card or PayPal, so check the page before you pay',
  toSolver: 'this bounty pays on merge: if your Stripe or PayPal account was connected before the merge, the board may charge the owner\'s saved card or PayPal',
  toSolverWay: 'or on merge if the owner turned that on and you connected before the merge'
} as const;
const AUTOMATIC_STATES: readonly unknown[] = ['on', 'off', 'started', 'unknown'];
const STARTED: readonly unknown[] = ['charging', 'owner-paying', 'owner-must-authenticate', 'paid', 'refunded', 'disputed'];
const fieldsOf = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};

export function checkedAutomatic(detail: unknown, id: string, solver: string, board: string): Automatic {
  const bounty = fieldsOf(fieldsOf(detail)['bounty']);
  const paysOnMerge = bounty['pays_on_merge'];
  if (bounty['id'] !== id || typeof paysOnMerge !== 'boolean') return { state: 'unknown', payNow: false, board };
  if (STARTED.includes(fieldsOf(fieldsOf(bounty['payment'])['charge'])['state'])) return { state: 'started', payNow: false, board };
  const facts = fieldsOf(bounty['pay_on_merge']);
  const solvers = Array.isArray(facts['solvers']) ? facts['solvers'].map(fieldsOf) : [];
  const canReceive = solvers.find(entry => typeof entry['login'] === 'string' && entry['login'].toLowerCase() === solver.toLowerCase())?.['can_receive'];
  if (paysOnMerge) return { state: canReceive === false ? 'off' : 'on', payNow: canReceive === true, board };
  // Two saved methods and no default: the board says "not on", and charges this merge once the owner picks one.
  const needsChoice = fieldsOf(facts['rail_choice'])['needs_choice'] === true;
  return { state: needsChoice ? 'unknown' : 'off', payNow: canReceive === true, board };
}

function automaticShape(value: unknown): value is Automatic {
  const { state, payNow, board } = fieldsOf(value);
  return AUTOMATIC_STATES.includes(state) && typeof payNow === 'boolean' && typeof board === 'string' && BOARD_ADDRESS.test(board);
}

// The website takes these comments whole, from the account that posted the bounty (payment-comment.ts).
const COMMENT_LOGIN = /^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?(?:\[bot\])?$/i;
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

// The one print of a list: each `shown` was rendered when the answer was read
// (checkedAccepts), and a kept copy passes acceptsShape again before it prints.
export const methodWords = (accepts: PayAccepts): string[] => accepts.methods.map(method => `${method.label} ${method.shown}`);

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
  /** What the board said about automatic payment, in the same read (PF64). Absent: the board was off, or an older record. */
  readonly automatic?: Automatic;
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
    && (pay['automatic'] === undefined || automaticShape(pay['automatic']))
    && (pay['unattributed'] === undefined || Object.hasOwn(UNATTRIBUTED, pay['unattributed'] as string) && pay['solver'] === null && pay['link'] === null);
}

export function payToFactShape(value: unknown): value is PayToFact {
  if (value === null || typeof value !== 'object') return false;
  const fact = value as Record<string, unknown>;
  if (fact['state'] === 'none' || fact['state'] === 'unrecognised') return true;
  return (fact['state'] === 'recognised' || fact['state'] === 'test-mode')
    && typeof fact['link'] === 'string' && LINK.test(fact['link']);
}

// The message the closing output carries for the agent to give the owner —
// a statement, not a question: whom to pay, how much, where. The owner block
// opens it, in plain words the agent passes on unchanged; the agent's part
// after it carries the facts (BT13). Everything in it is tool-built or
// allow-listed; the closing output also tells the agent to repeat it at the
// end of its work, and that is all the tool does.
export function payMessageLines(record: { id: string; title: string }, pay: PayOutcome, opts: { repository: string; issueUrl: string | null; merge: string | undefined; amount: number; account?: string; onGitHub?: boolean; unasked?: boolean; partial?: readonly string[]; firstMerge?: boolean }): string[] {
  const prUrl = pay.pr !== null ? `https://github.com/${opts.repository}/pull/${pay.pr}` : null;
  // BT67: no payee — the fact, and nothing that reads as owed.
  if (pay.unattributed !== undefined) return [
    'for the owner — pass this on in these words:',
    `  The bounty "${record.title}" ended with a merge${prUrl !== null ? ` of ${prUrl}` : ''}, and the tool names no one to pay: ${UNATTRIBUTED[pay.unattributed]}.`,
    '  Nothing is recorded as owed. Whether to reward anyone is your decision.',
    ...(opts.firstMerge === true ? ['  It was the first solution written by someone outside your project to be merged into your code.'] : []),
    ...(opts.unasked === true ? ['  You were not asked before this merge.'] : []),
    ...(opts.partial !== undefined && opts.partial.length > 0 ? [`  Of the files the solution changed, the merge left these as they were: ${opts.partial.map(showPath).join(', ')}.`] : []),
    'for you — the tool does not pay and does not send this; repeat it when your work ends:',
    `  bounty: "${record.title}" — ${record.id}${opts.issueUrl !== null ? `; issue ${opts.issueUrl}` : ''}`,
    `  merged: ${prUrl !== null ? `pull request ${prUrl}` : 'the recorded solution'}`,
    `  merged in: ${opts.merge ?? 'the recorded merge'}`,
    `  payee: none named — ${UNATTRIBUTED[pay.unattributed]}`,
    ...(opts.firstMerge === true ? ['  first outside solution merged in this repository — this notice is recorded once'] : [])
  ];
  // The names are read back from the record, which another machine's chain
  // or the local store may have filled: printed through the renderer (BT43).
  const solver = solverAccountOr(pay.solver, 'an account whose name could not be read');
  const accepts = pay.accepts;
  const ways = accepts?.ways;
  // PF64: a solver with nothing connected is never paid by the merge, whatever the owner turned on.
  const automatic = pay.automatic?.state !== 'started' && ways !== undefined && !ways.onMerge && !ways.unknown ? 'off' : pay.automatic?.state ?? 'unknown';
  const board = pay.automatic?.board ?? ways?.board;
  const page = board === undefined ? 'the website\'s page for it' : `${board}/b/${record.id}/`;
  const payNow = automatic === 'off' && pay.automatic?.payNow === true && solver.toLowerCase() !== opts.account?.toLowerCase();
  // By hand unless the board says another way works for this solver, or might.
  const handOnly = accepts === undefined || (automatic === 'off' && !payNow && (ways?.oneClick.length ?? 0) === 0);
  const owner = [
    `The bounty "${record.title}" ended with a solution merged into your code — it was written by ${solver}.`,
    handOnly ? `The bounty stated $${opts.amount}, which you pay by hand — the tool never moves money.` : `The bounty stated $${opts.amount} — the tool never moves money.`
  ];
  // A recorded first merge rides in this same block (BT14): one fact for
  // the owner, one line for the agent — never two unrelated messages.
  if (opts.firstMerge === true) owner.push('It was the first solution written by someone outside your project to be merged into your code.');
  if (accepts === undefined) owner.push(`This tool reads no other way here, so by hand is the only one it can name. ${AUTOMATIC_WORDS.noBoard}`);
  else owner.push(`${AUTOMATIC_WORDS[automatic]}: ${page}`);
  if (accepts !== undefined && (automatic === 'on' || automatic === 'unknown')) {
    if (opts.onGitHub !== true) owner.push(AUTOMATIC_WORDS.waits);
    owner.push(AUTOMATIC_WORDS.otherwise);
  }
  const paying = automatic !== 'started';
  if (paying && ways !== undefined && ways.oneClick.length > 0) owner.push(`One click: ${solver} has connected ${ways.oneClick.join(' and ')} on the board. You pay on the provider's page.`);
  if (paying && ways?.unknown === true) owner.push(`The board has not read a pull request from ${solver} yet, so it cannot say whether they connected an account. The bounty's page will.`);
  // The two comments the website reads, whole and last on their line: one pays, one only records.
  const comments = paying && accepts !== undefined && pay.pr !== null && COMMENT_LOGIN.test(solver);
  const poster = opts.account !== undefined && COMMENT_LOGIN.test(opts.account) ? opts.account : 'the GitHub account that posted the bounty';
  if (comments && payNow) owner.push(`To pay now from your saved card or PayPal, comment this on the issue as ${poster}. It makes a payment, if $${opts.amount} is within the maximum you saved: omakase pay ${record.id} $${opts.amount} to @${solver}`);
  const listed = accepts !== undefined && accepts.methods.length + accepts.more > 0;
  if (!paying) { /* nothing to pay by hand */ }
  else if (listed) {
    // The solver's own list on the board: their word, shape-checked, never followed.
    if (accepts.methods.length > 0) owner.push(`${solver} lists these ways to be paid on the board: ${methodWords(accepts).join(', ')}.`);
    if (accepts.more > 0) owner.push(`${accepts.more} more ${accepts.more === 1 ? 'is' : 'are'} shown only to you, signed in, on the bounty's page on the board.`);
    owner.push(`Before you pay, check the amount is $${opts.amount} and that the account there belongs to ${solver}.`);
  } else if (pay.link !== null) {
    owner.push(`Pay ${solver} at ${pay.link}${pay.testMode ? ' (a test link — no real money moves through it)' : ''}.`);
    owner.push(`Before you pay, check the page asks for $${opts.amount} and that the account name there belongs to ${solver}.`);
  } else {
    owner.push(`The merged solution gave no usable payment link${prUrl !== null ? ` — the change is at ${prUrl}` : ''}.`);
    owner.push('Ask the solver on the issue how they want to be paid.');
  }
  if (comments) owner.push(`After you pay by hand, comment this on the issue as ${poster}. It only records the payment and moves no money: omakase paid ${record.id} $${opts.amount} to @${solver}`);
  if (paying && accepts?.unreadAt !== undefined) owner.push(`The board could not be read for other ways they accept; their page is ${accepts.unreadAt}`);
  if (pay.editedBy !== null) owner.push(`The text the payment link was read from was last edited by ${solverAccount(pay.editedBy)}, not the solver.`);
  if (pay.readFailed === true) owner.push('The solver\'s text could not be read again at close — this is what was recorded when it came in.');
  if (opts.unasked === true) owner.push('You were not asked before this merge.');
  // The solver chose these names; each is quoted, as merged.ts states the same list (BT43).
  if (opts.partial !== undefined && opts.partial.length > 0) owner.push(`Of the files the solution changed, the merge left these as they were: ${opts.partial.map(showPath).join(', ')}.`);
  const lines = [
    'for the owner — pass this on in these words:',
    ...owner.map(line => `  ${line}`),
    'for you — the tool does not pay and does not send this; repeat it when your work ends:',
    `  bounty: "${record.title}" — ${record.id}${opts.issueUrl !== null ? `; issue ${opts.issueUrl}` : ''}`,
    `  merged solution: ${prUrl !== null ? `pull request ${prUrl} from` : 'a returned folder collected from'} GitHub account ${solver}`,
    `  merged in: ${opts.merge ?? 'the recorded merge'}`,
    `  reward: $${opts.amount} — the amount from the owner's setting${handOnly ? ', to be paid by hand' : ''}; the tool cannot know the amount a link asks for`,
    ...(comments ? ['  an omakase pay or omakase paid comment speaks for the owner: post one only when they tell you to'] : []),
    ...(opts.firstMerge === true ? ['  first outside solution merged in this repository — this notice is recorded once'] : [])
  ];
  return lines;
}

// The lines above, assembled from the record alone: present only when a
// GitHub-posted bounty closed on a merged solution with a pay outcome
// recorded — the recorded merge the message names is the closing event's.
// The closing event also carries the facts the message states: whether the
// owner was asked before that merge, and which of the solution's files the
// merge left as they were (BT13).
export function payNotice(record: { id: string; title: string; events: readonly { stage?: string; merge?: string; landing?: string; command?: string; unasked?: boolean; partial?: readonly string[] }[]; github?: { repository: string; account?: string; issue: { url: string } | null; pay?: PayOutcome } }, amount: number | undefined, opts?: { readonly firstMerge?: boolean }): string[] | null {
  const pay = record.github?.pay;
  if (pay === undefined || amount === undefined || amount <= 0) return null;
  const merged = [...record.events].reverse().find(event => event.merge !== undefined && ['apply', 'merged'].includes(event.command ?? ''));
  return payMessageLines(record, pay, { repository: record.github!.repository, issueUrl: record.github!.issue?.url ?? null, merge: merged?.merge, amount, ...(record.github!.account === undefined ? {} : { account: record.github!.account }), ...(merged?.landing === undefined ? {} : { onGitHub: true }), ...(merged?.unasked === true ? { unasked: true } : {}), ...(merged?.partial !== undefined ? { partial: merged.partial } : {}), ...(opts?.firstMerge === true ? { firstMerge: true } : {}) });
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
  const paid = record.events.filter(event => event.stage === 'paid').at(-1);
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
    paidAt: paid === undefined || paid.withdrawn === true ? null : paid.at
  };
}
