// PF5 — the tool and the board. No command and no credential: after a change
// the tool says "look now" with identifiers only, and `status` and the pay
// message read the board's public answers. An empty address starts nothing,
// and nothing here can stop or fail a command: the board is never the record.
// A stranger can run a board, so every answer is checked before it is kept.

import { spawnSync } from 'node:child_process';
import { CHARGE_WORDS, PAYPAL_WORDS } from '../box-platform/src/charge-words.js';
import { acceptsShape, AUTOMATIC_WORDS, checkedAccepts, checkedAutomatic, checkedWays, methodWords, paymentOf, type Automatic, type PayAccepts } from './pay.js';
import { isOpenStage, listRecords, type BountyRecord } from './record.js';
import { loadSettings } from './settings.js';
import { metaGet, metaKeys, metaSet, outboxRows, owe, owedBehind, pendingOutbox, readStored, settleOwed, sharedEnded, sharedOpen } from './store.js';
import { solverAccount } from './untrusted.js';
import { inRead, quoteForeign } from './notice.js';

/** The public deployment's address. Settings choose another or none; no test run may reach it (boardAddress). */
export const BOARD_DEFAULT = 'https://omakasebox.dev';

const DEADLINE_MS = 2500;
const ANSWER_BYTES_MAX = 65536;
const HINTS_PER_COMMAND = 10;
const READS_PER_COMMAND = 5;
const ENDED_SHOWN = 5;
const READ_FRESH_MS = 300000; // The board itself says polling faster gains nothing.

const HINT_ERROR = 'board_hint_error';
const readKey = (id: string): string => `board_read:${id}`;

// Calls are off inside a hook: its time budget is stated (HOOK_GITHUB_BUDGET_MS).
let held = false;
export function holdBoardCalls(): void { held = true; }

export function boardAddress(): string {
  // Settings kept elsewhere mean a test or a trial: the live board is only ever named, not assumed.
  const fallback = process.env['BOX_BOARD_DEFAULT'] ?? (process.env['BOX_BOUNTY_SETTINGS_DIR'] === undefined ? BOARD_DEFAULT : '');
  try { return loadSettings().board ?? fallback; } catch { return ''; }
}
const boardOn = (): boolean => !held && boardAddress() !== '';

// ---- the one way out -------------------------------------------------------

type Call = { readonly path: string; readonly body?: string };
type Reply = { readonly status: number; readonly text: string } | { readonly failed: string };

// One child for a batch, like every other outside call here (gh, git): the
// library is synchronous. It gets no environment beyond what Windows needs for
// a socket, follows no redirect, and its answers are cut at a stated size.
const CHILD = `
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', async () => {
  const { calls, deadline, max } = JSON.parse(input);
  const end = Date.now() + deadline;
  const replies = [];
  for (const call of calls) {
    const left = end - Date.now();
    if (left <= 0) { replies.push({ failed: 'it took too long' }); continue; }
    try {
      const response = await fetch(call.url, {
        method: call.body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(left),
        headers: { accept: 'application/json', 'user-agent': 'box-bounty', ...(call.body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(call.body === undefined ? {} : { body: call.body })
      });
      const bytes = new Uint8Array(await response.arrayBuffer());
      replies.push(bytes.length > max ? { failed: 'its answer was too large' } : { status: response.status, text: new TextDecoder().decode(bytes) });
    } catch (error) {
      replies.push({ failed: error && error.name === 'TimeoutError' ? 'it took too long' : 'it could not be reached' });
    }
  }
  process.stdout.write(JSON.stringify(replies));
});
`;

function boardCalls(calls: readonly Call[], max = ANSWER_BYTES_MAX): readonly Reply[] {
  const origin = boardAddress();
  const unreachable = (): Reply[] => calls.map(() => ({ failed: 'it could not be reached' }));
  try {
    const run = spawnSync(process.execPath, ['-e', CHILD], {
      input: JSON.stringify({ calls: calls.map(call => ({ url: `${origin}${call.path}`, body: call.body })), deadline: DEADLINE_MS, max }),
      encoding: 'utf8', timeout: DEADLINE_MS + 1500, windowsHide: true, maxBuffer: max * (calls.length + 1) * 7,
      env: process.platform === 'win32' && process.env['SYSTEMROOT'] !== undefined ? { SYSTEMROOT: process.env['SYSTEMROOT'] } : {}
    });
    if (run.status !== 0) return unreachable();
    const replies: unknown = JSON.parse(run.stdout);
    return Array.isArray(replies) && replies.length === calls.length ? replies as Reply[] : unreachable();
  } catch { return unreachable(); }
}

const jsonOf = (reply: Reply): Record<string, unknown> | null => {
  if ('failed' in reply || reply.status !== 200) return null;
  try {
    const value: unknown = JSON.parse(reply.text);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
};

export const BOUNTY_FEED_PATH = '/bounties.json';
const FEED_PAGE_BYTES_MAX = 100_000;
/** One page of the board's feed (PF24's discover): its answer, or why it was not read. A page is at most 100 KB, the board's own stated bound. */
export function readFeedPage(query: string): { readonly page: Record<string, unknown> } | { readonly failed: string } {
  if (boardAddress() === '') return { failed: 'the board is off' };
  const reply = boardCalls([{ path: `${BOUNTY_FEED_PATH}?${query}` }], FEED_PAGE_BYTES_MAX)[0]!;
  if ('failed' in reply) return { failed: reply.failed };
  const page = jsonOf(reply);
  if (page !== null) return { page };
  if (reply.status === 400) {
    try { const error = (JSON.parse(reply.text) as { error?: unknown }).error; if (typeof error === 'string') return { failed: `the board refused: ${quoteForeign(error.slice(0, 200))}` }; } catch { /* unreadable: said below */ }
  }
  return { failed: reply.status !== 200 ? `the board answered ${reply.status}` : 'its answer was unreadable' };
}

/**
 * The board as a whole in one line (PF29), from its public /numbers.json: what an earning agent decides by. A number
 * the answer does not carry is left out, never shown as zero; an answer that does not read says so and where to look.
 */
export function readBoardNumbers(): string | null {
  if (boardAddress() === '') return null;
  const page = `${boardAddress()}/numbers/`;
  const reply = boardCalls([{ path: '/numbers.json' }])[0]!;
  const n = jsonOf(reply);
  const count = (value: unknown): number | null => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : null;
  const pay = isObject(n?.['payments']) ? n['payments'] : {};
  const owed = isObject(pay['owed_now']) ? pay['owed_now'] : {};
  const rewards = isObject(n?.['rewards']) ? n['rewards'] : {};
  const onMerge = isObject(rewards['pays_on_merge']) ? rewards['pays_on_merge'] : {};
  const open = isObject(rewards['no_attempt_yet']) ? rewards['no_attempt_yet'] : {};
  const recent = isObject(n?.['last_30_days']) ? n['last_30_days'] : {};
  const bounties = isObject(n?.['bounties']) ? n['bounties'] : {};
  const facts = [
    count(pay['merged_with_reward']) !== null && count(pay['recorded_paid']) !== null ? `${count(pay['recorded_paid'])} of ${count(pay['merged_with_reward'])} merged rewarded bounties recorded paid` : null,
    count(owed['bounties']) !== null && count(owed['usd']) !== null ? `${count(owed['bounties'])} owed now ($${count(owed['usd'])})` : null,
    count(bounties['open_with_reward']) !== null && count(onMerge['bounties']) !== null && count(open['bounties']) !== null ? `${count(bounties['open_with_reward'])} open with a reward, ${count(onMerge['bounties'])} paying on merge, ${count(open['bounties'])} with no attempt yet` : null,
    count(recent['posted']) !== null && count(recent['merged']) !== null ? `${count(recent['posted'])} posted and ${count(recent['merged'])} merged in the last 30 days` : null
  ].filter((fact): fact is string => fact !== null);
  if (facts.length === 0) return `board numbers: not read (${'failed' in reply ? reply.failed : reply.status !== 200 ? `the board answered ${reply.status}` : 'its answer could not be read'}) · ${page}`;
  return `board numbers: ${facts.join('; ')} · ${page}`;
}

/** One bounty's public detail (PF25's take): its answer, or why it was not read. */
export function readBountyDetail(id: string): { readonly detail: Record<string, unknown> } | { readonly failed: string } {
  if (boardAddress() === '') return { failed: 'the board is off' };
  const reply = boardCalls([{ path: `/bounties/${id}.json` }])[0]!;
  if ('failed' in reply) return { failed: reply.failed };
  if (reply.status === 404) return { failed: 'the board does not list it' };
  const detail = jsonOf(reply);
  return detail === null ? { failed: reply.status !== 200 ? `the board answered ${reply.status}` : 'its answer was unreadable' } : { detail };
}

// ---- hints -----------------------------------------------------------------

export type HintEvent = 'posted' | 'merged' | 'closed' | 'paid';
export interface Hint { readonly repository: string; readonly issue: number; readonly bounty: string; readonly event: HintEvent }

const ID = /^bt-[a-f\d]{12}$/;
const REPOSITORY = /^[A-Za-z\d-]{1,39}\/[A-Za-z\d._-]{1,100}$/;
const EVENTS: readonly unknown[] = ['posted', 'merged', 'closed', 'paid'];

// The whole of what a hint may say, field by field: this is the allow-list,
// and everything sent or kept passes through it.
export function hintOf(repository: unknown, issue: unknown, bounty: unknown, event: unknown): Hint | null {
  if (typeof repository !== 'string' || !REPOSITORY.test(repository)) return null;
  if (typeof issue !== 'number' || !Number.isSafeInteger(issue) || issue < 1) return null;
  if (typeof bounty !== 'string' || !ID.test(bounty) || !EVENTS.includes(event)) return null;
  return { repository, issue, bounty, event: event as HintEvent };
}

// Called where a change becomes shared (chain.ts). BT101 stage 4 (D-2026-11-25-board-hint-behind-the-door): the hint is
// an outbox row, `board:<id>`, owed with the event it tells; a repeat re-arms the one row, so one look per bounty stays
// enough. Only a command that changes things sends it, at its end: a read sends nothing.
export function queueBoardHint(root: string, record: BountyRecord, event: HintEvent): void {
  if (boardAddress() === '') return;
  try {
    const hint = hintOf(record.github?.repository, record.github?.issue?.number, record.id, event);
    if (hint === null) return;
    owe(root, hint.bounty, 'board', { event: hint.event });
    metaSet(root, readKey(hint.bounty), null); // what was read before this change is out of date
  } catch { /* the board is never a reason a command fails */ }
}

export interface BoardTold { readonly pending: number; readonly reason: string | null }

const pendingHints = (root: string) => pendingOutbox(root, { kind: 'board' });

export function boardTold(root: string): BoardTold {
  try {
    const pending = boardAddress() === '' ? 0 : pendingHints(root).length;
    return { pending, reason: pending === 0 ? null : metaGet(root, HINT_ERROR) ?? 'it has not been tried yet' };
  } catch { return { pending: 0, reason: null }; }
}

// Sends what is owed, from a command that changes things; inside a read it sends nothing. Each hint is rebuilt at send
// time from the record as folded now and the event its owed event names, through hintOf's allow-list, never from text on
// the row. What the board took, or refused as unreadable, is settled; everything else stays for the next command.
export function flushBoardHints(root: string): BoardTold {
  if (!boardOn() || inRead()) return boardTold(root);
  try {
    const rows = pendingHints(root).slice(0, HINTS_PER_COMMAND);
    if (rows.length === 0) return boardTold(root);
    const sendable = rows.flatMap(row => {
      const owed = owedBehind(root, row);
      const record = owed === null ? null : readStored(root, row.bountyId).record;
      const hint = record === null ? null : hintOf(record.github?.repository, record.github?.issue?.number, row.bountyId, owed?.event);
      if (hint === null) { settleOwed(root, row, 'refused', { reason: 'not-a-hint', detail: `${row.key}: no hint can be made from what stands behind it; nothing was sent` }); return []; }
      return [{ row, hint }];
    });
    if (sendable.length === 0) return boardTold(root);
    const replies = boardCalls(sendable.map(({ hint }) => ({ path: '/api/hint', body: JSON.stringify(hint) })));
    let reason: string | null = null;
    sendable.forEach(({ row }, index) => {
      const reply = replies[index]!;
      if ('failed' in reply) reason = reason ?? reply.failed;
      else if (reply.status === 429) reason = reason ?? 'it asked the tool to wait';
      else if (reply.status >= 500) reason = reason ?? `it answered ${reply.status}`;
      else settleOwed(root, row, reply.status < 300 ? 'sent' : 'refused', { ...(reply.status < 300 ? {} : { reason: 'board-refused' }), detail: `the board answered ${reply.status}` });
    });
    metaSet(root, HINT_ERROR, reason);
  } catch { /* the board is never a reason a command fails */ }
  return boardTold(root);
}

export const boardNotToldLine = (told: BoardTold): string | null =>
  told.pending === 0 ? null : `the board has not been told yet: ${told.reason}; next: any later command sends it again`;

// ---- what the board says about a person ------------------------------------

const LOGIN = /^[a-z\d][a-z\d-]{0,38}(?:\[bot\])?$/i;
const pagePath = (id: string): string => `/b/${id}/`;

function acceptsFrom(reply: Reply): PayAccepts | null {
  const profile = jsonOf(reply);
  if (profile === null) return null;
  const accepts = checkedAccepts(profile['methods'], profile['methods_more']);
  const ways = checkedWays(profile['ways_set_up'], profile['takes'], boardAddress());
  return accepts === null || ways === undefined ? accepts : { ...accepts, ways };
}

const unread = (solver: string): PayAccepts => ({ methods: [], more: 0, unreadAt: `${boardAddress()}/solver/${solverAccount(solver)}/` });

// How one person can be paid. Undefined: the board is off. `unreadAt` says it was not read, and where to look.
export function readPayAccepts(solver: string | null): PayAccepts | undefined {
  if (solver === null || !LOGIN.test(solver) || boardAddress() === '') return undefined;
  if (held) return unread(solver);
  return acceptsFrom(boardCalls([{ path: `/api/solver/${encodeURIComponent(solver)}` }])[0]!) ?? unread(solver);
}

// The pay message's read, once, at close: the solver's ways and whether the board may charge by itself (PF64).
export function readPayFacts(id: string, solver: string | null): { readonly accepts?: PayAccepts; readonly automatic?: Automatic } {
  if (solver === null || !LOGIN.test(solver) || boardAddress() === '') return {};
  const [profile, detail] = held ? [] : boardCalls([{ path: `/api/solver/${encodeURIComponent(solver)}` }, { path: `/bounties/${id}.json` }]);
  return {
    accepts: profile === undefined ? unread(solver) : acceptsFrom(profile) ?? unread(solver),
    automatic: checkedAutomatic(detail === undefined ? null : jsonOf(detail), id, solver, boardAddress())
  };
}

// ---- pay on merge, as the board reports it (PF20) ----------------------------

const PAY_ON_MERGE_SHOWN = 10;

// The one step only the owner's signed-in page takes: its state, as the board
// says it, and the page. This tool reads it and never changes it.
export function payOnMergeLines(repositories: readonly string[]): string[] {
  const board = boardAddress();
  if (board === '' || repositories.length === 0) return [];
  const page = `${board}/me/#pay`;
  const shown = repositories.slice(0, PAY_ON_MERGE_SHOWN);
  const cannot = 'this tool cannot change it';
  // The board's answer here reads saved Stripe cards alone (payOnMergeOf), so "no" is never the whole answer.
  const paypal = 'the board does not say here whether a saved PayPal is on';
  const replies = held ? shown.map((): Reply => ({ failed: 'not read in this command' })) : boardCalls(shown.map(repository => ({ path: `/api/pay-on-merge?repository=${encodeURIComponent(repository)}` })));
  return shown.map((repository, index) => {
    const reply = replies[index]!;
    const answer = jsonOf(reply);
    if (answer === null || answer['repository'] !== repository || typeof answer['set_up'] !== 'boolean' || !Array.isArray(answer['on_for'])) {
      return `pay on merge on ${repository}: not read (${'failed' in reply ? reply.failed : reply.status !== 200 ? `the board answered ${reply.status}` : 'its answer was unreadable'}); see or turn it on at ${page}; ${cannot}`;
    }
    if (answer['set_up'] === false) return `pay on merge on ${repository}: no saved card can be charged on this board; ${paypal}: see ${page}; ${cannot}`;
    const on = (answer['on_for'] as unknown[]).filter((login): login is string => typeof login === 'string' && LOGIN.test(login));
    return on.length === 0
      ? `pay on merge on ${repository}: off for a saved card; ${paypal} — only your signed-in page turns it on, with a saved card or PayPal and the reward each bounty is paid: ${page}; ${cannot}`
      : `pay on merge on ${repository}: on for ${on.join(', ')} — when one solution lands, the board may charge the saved card or PayPal, if the reward is the one approved there and within the saved maximum; change it at ${page}; ${cannot}`;
  });
}

// ---- what the board says about a bounty -------------------------------------

const PAYMENT_STATES = ['no-reward', 'nothing-owed', 'merged-not-on-default', 'owed', 'owner-decides', 'owner-chooses', 'recorded', 'confirmed', 'says-not-received'] as const;
type PaymentState = typeof PAYMENT_STATES[number];

export type BoardFact =
  | { readonly kind: 'unreachable'; readonly at: string; readonly reason: string }
  | { readonly kind: 'not-listed'; readonly at: string }
  | {
    readonly kind: 'listed'; readonly at: string; readonly page: string; readonly solutions: number; readonly payment: PaymentState;
    readonly amount: number | null; readonly to: string | null; readonly toOneOf: readonly string[]; readonly since: string | null; readonly pullRequest: number | null;
    readonly recordedBy: string | null; readonly recordedAt: string | null; readonly solverBy: string | null; readonly solverSays: string | null; readonly solverAt: string | null;
    readonly accepts: PayAccepts | null; readonly charge?: string | null; readonly stripe?: boolean; readonly paypal?: boolean; readonly paypalCharge?: boolean;
    readonly paysOnMerge?: boolean;
  };

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const loginOr = (value: unknown): string | null => typeof value === 'string' && LOGIN.test(value) ? value : null;
const dayOr = (value: unknown): string | null => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const countOr = (value: unknown): number | null => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : null;

// Only named fields, each checked; the address is built here, never taken from the answer.
function factFrom(id: string, detail: Record<string, unknown>, at: string): BoardFact | null {
  const bounty = detail['bounty'];
  if (!isObject(bounty) || bounty['id'] !== id || !isObject(bounty['solutions']) || !isObject(bounty['payment'])) return null;
  const solutions = countOr(bounty['solutions']['total']);
  const payment = bounty['payment'];
  const state = PAYMENT_STATES.find(entry => entry === payment['state']);
  if (solutions === null || state === undefined) return null;
  const owed = isObject(payment['owed']) ? payment['owed'] : {};
  const recorded = isObject(payment['recorded_paid']) ? payment['recorded_paid'] : {};
  const says = isObject(payment['solver_says']) ? payment['solver_says'] : {};
  const to = loginOr(owed['to']);
  const list = Array.isArray(bounty['solution_list']) ? bounty['solution_list'] as unknown[] : [];
  const pull = list.find(entry => isObject(entry) && to !== null && typeof entry['author'] === 'string' && entry['author'].toLowerCase() === to.toLowerCase() && typeof entry['merged_at'] === 'string');
  return {
    kind: 'listed', at, page: `${boardAddress()}${pagePath(id)}`, solutions, payment: state,
    amount: countOr(owed['amount']), to,
    toOneOf: Array.isArray(owed['to_one_of']) ? owed['to_one_of'].flatMap(name => loginOr(name) ?? []).slice(0, 10) : [],
    since: dayOr(owed['since']), pullRequest: isObject(pull) ? countOr(pull['number']) : null,
    recordedBy: loginOr(recorded['by']), recordedAt: dayOr(recorded['at']),
    solverBy: loginOr(says['by']), solverSays: says['word'] === 'received' || says['word'] === 'not-received' ? says['word'] : null, solverAt: dayOr(says['at']),
    accepts: null,
    // The tool's own words for a state it knows; anything else a board sends is left out.
    charge: isObject(payment['charge']) && typeof payment['charge']['state'] === 'string' && Object.hasOwn(CHARGE_WORDS, payment['charge']['state']) ? payment['charge']['state'] : null,
    stripe: recorded['source'] === 'stripe',
    paypal: recorded['source'] === 'paypal',
    paypalCharge: isObject(payment['charge']) && payment['charge']['whose_word'] === 'the board\'s, from PayPal\'s answer',
    paysOnMerge: bounty['pays_on_merge'] === true
  };
}

/** One bounty's public detail read now, as the facts a solver's status states (PF26): never kept, never signed in. */
export function readBountyFact(id: string): { readonly fact: BoardFact; readonly poster: string | null; readonly paysOnMerge: boolean | null; readonly reward: number | null } | null {
  if (boardAddress() === '') return null;
  const at = new Date().toISOString();
  const read = readBountyDetail(id);
  if ('failed' in read) return { fact: read.failed === 'the board does not list it' ? { kind: 'not-listed', at } : { kind: 'unreachable', at, reason: read.failed }, poster: null, paysOnMerge: null, reward: null };
  const bounty = isObject(read.detail['bounty']) ? read.detail['bounty'] : {};
  return {
    fact: factFrom(id, read.detail, at) ?? { kind: 'unreachable', at, reason: 'its answer could not be read' },
    poster: isObject(bounty['owner']) ? loginOr(bounty['owner']['login']) : null,
    paysOnMerge: typeof bounty['pays_on_merge'] === 'boolean' ? bounty['pays_on_merge'] : null,
    reward: isObject(bounty['reward']) ? countOr(bounty['reward']['amount']) : null
  };
}

function storedFact(root: string, id: string): BoardFact | null {
  try {
    const value: unknown = JSON.parse(metaGet(root, readKey(id)) ?? 'null');
    // A kept copy is read like an answer: a list of methods that fails its shape reads as not read.
    if (!isObject(value) || typeof value['kind'] !== 'string') return null;
    return value['accepts'] === undefined || value['accepts'] === null || acceptsShape(value['accepts']) ? value as unknown as BoardFact : null;
  } catch { return null; }
}

const postedOnGitHub = (record: BountyRecord): boolean => record.github !== undefined && record.github.issue !== null;

// Which bounties `status` speaks about: every open posted one, and the most
// recently merged rewarded ones. A stated bound on unasked text.
export function boardScope(root: string): readonly BountyRecord[] {
  const local = listRecords(root).flatMap(entry => entry.record === null ? [] : [entry.record]);
  const known = new Set(local.map(record => record.id));
  const all = [...local, ...sharedOpen(root), ...sharedEnded(root)].filter((record, index, list) => (record.shared !== true || !known.has(record.id)) && list.findIndex(other => other.id === record.id) === index);
  const open = all.filter(record => isOpenStage(record.stage) && postedOnGitHub(record));
  const merged = all.filter(record => paymentOf(record) !== null)
    .sort((a, b) => (b.events.at(-1)?.at ?? '').localeCompare(a.events.at(-1)?.at ?? ''))
    .slice(0, ENDED_SHOWN);
  return [...open, ...merged];
}

// Before `status` prints: reads what is not fresh, stalest first, and keeps
// checked facts for the renderer, which reads only what is kept.
export function readBoardFacts(root: string, onlyId?: string): void {
  if (!boardOn()) return;
  try {
    const now = Date.now();
    const stale = boardScope(root)
      .filter(record => onlyId === undefined || record.id === onlyId)
      .map(record => ({ id: record.id, fact: storedFact(root, record.id) }))
      .filter(({ fact }) => fact === null || fact.kind !== 'listed' || now - Date.parse(fact.at) >= READ_FRESH_MS)
      .sort((a, b) => (a.fact?.at ?? '').localeCompare(b.fact?.at ?? ''))
      .slice(0, READS_PER_COMMAND);
    if (stale.length === 0) return;
    const at = new Date(now).toISOString();
    const replies = boardCalls(stale.map(({ id }) => ({ path: `/bounties/${id}.json` })));
    const facts = stale.map(({ id }, index): { id: string; fact: BoardFact } => {
      const reply = replies[index]!;
      if ('failed' in reply) return { id, fact: { kind: 'unreachable', at, reason: reply.failed } };
      if (reply.status === 404) return { id, fact: { kind: 'not-listed', at } };
      const detail = jsonOf(reply);
      const fact = detail === null ? null : factFrom(id, detail, at);
      return { id, fact: fact ?? { kind: 'unreachable', at, reason: reply.status === 200 ? 'its answer could not be read' : `it answered ${reply.status}` } };
    });
    // Whom to pay and how, read once per person this command.
    const owedTo = [...new Set(facts.flatMap(({ fact }) => fact.kind === 'listed' && fact.payment === 'owed' && fact.to !== null ? [fact.to] : []))];
    const profiles = owedTo.length === 0 ? [] : boardCalls(owedTo.map(login => ({ path: `/api/solver/${encodeURIComponent(login)}` })));
    const accepts = new Map(owedTo.map((login, index) => [login, acceptsFrom(profiles[index]!)]));
    for (const { id, fact } of facts) {
      const whole = fact.kind === 'listed' && fact.to !== null ? { ...fact, accepts: accepts.get(fact.to) ?? null } : fact;
      metaSet(root, readKey(id), JSON.stringify(whole));
    }
  } catch { /* the board is never a reason a command fails */ }
}

export function boardFact(root: string, record: BountyRecord): BoardFact | null {
  if (boardAddress() === '') return null;
  try { return boardScope(root).some(entry => entry.id === record.id) ? storedFact(root, record.id) : null; } catch { return null; }
}

const day = (at: string | null): string => at?.slice(0, 10) ?? 'an unstated date';

// One line per bounty, K43's words. The board's facts are attributed; the
// tool says nothing of its own about them.
export function boardLine(root: string, record: BountyRecord): string | null {
  if (boardAddress() === '' || !boardScope(root).some(entry => entry.id === record.id)) return null;
  const fact = storedFact(root, record.id);
  if (fact === null) return `board: not read yet; next: omakase-box status ${record.id}`;
  if (fact.kind === 'unreachable') return `board: not reachable (${fact.reason}); next: any command when online`;
  if (fact.kind === 'not-listed') return `board: not listed yet — it reads GitHub every 15 minutes; next: omakase-box status ${record.id} later`;
  const name = (login: string | null): string => login === null ? 'an account whose name could not be read' : solverAccount(login);
  const record_it = record.shared === true ? '' : `; record it: omakase-box config set paid ${record.id}`;
  const state = fact.charge as keyof typeof CHARGE_WORDS | null | undefined;
  const words = (state ?? null) === null ? undefined : (fact.paypalCharge === true ? PAYPAL_WORDS[state!] : undefined) ?? CHARGE_WORDS[state!];
  const chargeLine = words === undefined ? '' : `; payment: ${words}`;
  const provider = fact.stripe === true ? 'Stripe' : fact.paypal === true ? 'PayPal' : null;
  if (provider !== null) return `board: paid $${fact.amount ?? '?'} to ${name(fact.to)} through ${provider} on ${day(fact.recordedAt)}, ${provider}'s word${chargeLine} · ${fact.page}`;
  if (chargeLine !== '' && fact.payment !== 'confirmed') return `${boardCase(fact, name, record, record_it)}${chargeLine}`;
  return boardCase(fact, name, record, record_it);
}

function boardCase(fact: Extract<BoardFact, { kind: 'listed' }>, name: (login: string | null) => string, record: BountyRecord, record_it: string): string {
  switch (fact.payment) {
    case 'owed': {
      const accepts = fact.accepts;
      const methods = accepts === null ? 'accepts: not read' : accepts.methods.length === 0 && accepts.more === 0 ? 'accepts: none listed; ask them on the issue' : [
        ...(accepts.methods.length > 0 ? [`accepts: ${methodWords(accepts).join(', ')}`] : []),
        ...(accepts.more > 0 ? [`${accepts.more} more shown to you on the bounty page`] : [])
      ].join('; ');
      const automatic = fact.paysOnMerge === true ? `; ${AUTOMATIC_WORDS.statusOwed}: ${fact.page}` : '';
      return `board: owed $${fact.amount ?? '?'} to ${name(fact.to)} since ${day(fact.since)}${fact.pullRequest === null ? '' : ` (merged PR #${fact.pullRequest})`}; ${methods}${automatic}${record_it}`;
    }
    case 'owner-decides': return `board: owed $${fact.amount ?? '?'} to one of ${fact.toOneOf.map(name).join(', ')} since ${day(fact.since)}; the owner decides which${record_it}`;
    case 'owner-chooses': return `board: no payment is recorded; you choose whom to pay, from the pull requests linked to the issue${fact.paysOnMerge === true ? `; ${AUTOMATIC_WORDS.statusChooses}` : ''} · ${fact.page}`;
    case 'merged-not-on-default': return `board: merged; not yet confirmed on the default branch, so not shown as owed${fact.paysOnMerge === true ? `; ${AUTOMATIC_WORDS.statusWaits}` : ''} · ${fact.page}`;
    case 'recorded': return `board: recorded paid $${fact.amount ?? '?'} by ${name(fact.recordedBy)} on ${day(fact.recordedAt)}, the owner's word; not confirmed by ${name(fact.to)} · ${fact.page}`;
    case 'confirmed': return `board: recorded paid $${fact.amount ?? '?'} on ${day(fact.recordedAt)}; confirmed received by ${name(fact.solverBy)} on ${day(fact.solverAt)}, the solver's word · ${fact.page}`;
    case 'says-not-received': return `board: recorded paid $${fact.amount ?? '?'} on ${day(fact.recordedAt)}; ${name(fact.solverBy)} says not received, on ${day(fact.solverAt)}; the board does not decide · ${fact.page}`;
    default: return `board: listed (${record.github?.repository ?? 'this repository'}, ${fact.solutions} solution(s)) · ${fact.page}`;
  }
}
