// PF5 — the tool and the board. No command and no credential: `status` and the pay
// message read the board's public answers, and nothing is sent to it. An empty address
// starts nothing, and nothing here can stop or fail a command: the board is never the record.
// A stranger can run a board, so every answer is checked before it is kept.

import type { Recorded } from './decisions.js';
import { BountyRefused } from './errors.js';
import { apiOnce, remoteBranchSha } from './gh.js';
import { readOnce } from './git.js';
import { spawnSync } from 'node:child_process';
import { CHARGE_WORDS } from '../box-platform/src/charge-words.js';
import { checkedPaying, paymentLine, type Paying } from './pay.js';
import { boundAmount } from './format.js';
import { isOpenStage, listRecords, type BountyRecord } from './record.js';
import { repositoryAddress } from './repository.js';
import { quoteForeign } from './notice.js';

// What the website answered, for this process only: nothing read is written.
const answered = new Map<string, string>();
export const metaGet = (root: string, key: string): string | null => answered.get(`${root}\0${key}`) ?? null;
export function metaSet(root: string, key: string, value: string | null): void {
  if (value === null) answered.delete(`${root}\0${key}`); else answered.set(`${root}\0${key}`, value);
}

/** The public deployment's address. BOX_BOARD_DEFAULT chooses another or none; the shared test setup always sets it. */
export const BOARD_DEFAULT = 'https://omakasebox.dev';

const DEADLINE_MS = 2500;
const ANSWER_BYTES_MAX = 65536;
/**
 * One bounty's answer, the whole task included. The website stores at most 65,536 UTF-16 units of task (refresh.ts TASK_MAX),
 * and writes them as JSON, where the longest escape is six bytes (\uXXXX) per unit: 6 × 65,536 = 393,216 bytes. The rest of
 * the answer is under 32 KiB: a title of at most 300 units escapes to 1,800 bytes, each of at most 50 solutions is about 400
 * bytes (20,000), and the links, the payment and the fixed fields make up the rest. 393,216 + 32,768 = 425,984 bytes.
 */
export const BOUNTY_ANSWER_BYTES_MAX = 6 * 65536 + 32 * 1024;
const READS_PER_COMMAND = 5;
const READ_FRESH_MS = 300000; // A kept read is not asked again for five minutes.

const readKey = (id: string): string => `board_read:${id}`;

/** The address in one spelling, or null: https anywhere, http only on this machine; nothing but the host. */
export function boardAddressOf(value: string): string | null {
  if (value === '') return '';
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
  if (url.username !== '' || url.password !== '' || url.pathname !== '/' || url.search !== '' || url.hash !== '') return null;
  return url.origin;
}

/** The website's address; '' (also for a value that is not an address) turns every call to it off. */
export function boardAddress(): string {
  return boardAddressOf(process.env['BOX_BOARD_DEFAULT'] ?? BOARD_DEFAULT) ?? '';
}
const boardOn = (): boolean => boardAddress() !== '';

// ---- the one way out -------------------------------------------------------

/** A call with no method is a read. The others are the tellings of a post, a change and an accept. */
type Call = { readonly path: string; readonly method?: 'PUT' | 'POST'; readonly body?: string };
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
  // All at once: one deadline covers the whole batch, however many there are.
  const replies = await Promise.all(calls.map(async call => {
    const left = end - Date.now();
    if (left <= 0) return { failed: 'it took too long' };
    try {
      const response = await fetch(call.url, {
        redirect: 'error', signal: AbortSignal.timeout(left),
        headers: { accept: 'application/json', 'cache-control': 'no-cache', 'user-agent': 'box-bounty', ...(call.body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(call.method === undefined ? {} : { method: call.method }),
        ...(call.body === undefined ? {} : { body: call.body })
      });
      const bytes = new Uint8Array(await response.arrayBuffer());
      return bytes.length > max ? { failed: 'its answer was too large' } : { status: response.status, text: new TextDecoder().decode(bytes) };
    } catch (error) {
      return { failed: error && error.name === 'TimeoutError' ? 'it took too long' : 'it could not be reached' };
    }
  }));
  process.stdout.write(JSON.stringify(replies));
});
`;

function boardCalls(calls: readonly Call[], max = ANSWER_BYTES_MAX, deadline = DEADLINE_MS): readonly Reply[] {
  const origin = boardAddress();
  const unreachable = (): Reply[] => calls.map(() => ({ failed: 'it could not be reached' }));
  try {
    const run = spawnSync(process.execPath, ['-e', CHILD], {
      input: JSON.stringify({ calls: calls.map(call => ({ url: `${origin}${call.path}`, method: call.method, body: call.body })), deadline, max }),
      encoding: 'utf8', timeout: deadline + 1500, windowsHide: true, maxBuffer: max * (calls.length + 1) * 7,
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

/** Several bounties in one child, each answer kept as the command's one read of that bounty. */
function readDetails(ids: readonly string[]): readonly Reply[] {
  return boardCalls(ids.map(id => ({ path: `/bounties/${id}.json` })), BOUNTY_ANSWER_BYTES_MAX).map((reply, index) => readOnce(`board\n${ids[index]}`, () => reply));
}

export const BOUNTY_FEED_PATH = '/bounties.json';
const FEED_PAGE_BYTES_MAX = 100_000;
/** The website did not answer, or answered with a server error: nothing is said about the bounty or its id. */
export const boardUnreachable = (): BountyRefused => new BountyRefused('board-unread', 'Omakase Box could not be reached; nothing changed');
const isDown = (reply: Reply): boolean => 'failed' in reply || reply.status >= 500;

/** One page of the board's feed (PF24's discover): its answer, or why it was not read. A page is at most 100 KB, the board's own stated bound. */
export function readFeedPage(query: string): { readonly page: Record<string, unknown> } | { readonly failed: string; readonly down?: true } {
  if (boardAddress() === '') return { failed: 'Omakase Box is off' };
  const reply = boardCalls([{ path: `${BOUNTY_FEED_PATH}?${query}` }], FEED_PAGE_BYTES_MAX)[0]!;
  if (isDown(reply) || 'failed' in reply) return { failed: 'it could not be reached', down: true };
  const page = jsonOf(reply);
  if (page !== null) return { page };
  if (reply.status === 400) {
    try { const detail = (JSON.parse(reply.text) as { detail?: unknown }).detail; if (typeof detail === 'string') return { failed: `Omakase Box refused: ${quoteForeign(detail.slice(0, 200))}` }; } catch { /* unreadable: said below */ }
  }
  return { failed: reply.status !== 200 ? `Omakase Box answered ${reply.status}` : 'its answer was unreadable' };
}

/** One bounty's public detail (PF25's take): its answer, or why it was not read. */
export function readBountyDetail(id: string): { readonly detail: Record<string, unknown> } | { readonly failed: string; readonly notListed?: true; readonly down?: true } {
  if (boardAddress() === '') return { failed: 'Omakase Box is off' };
  // Asked once per command: no retry, and every part of the command sees one answer.
  const reply = readOnce(`board\n${id}`, () => boardCalls([{ path: `/bounties/${id}.json` }], BOUNTY_ANSWER_BYTES_MAX)[0]!);
  if ('failed' in reply) return { failed: reply.failed, down: true };
  if (isDown(reply)) return { failed: `Omakase Box answered ${reply.status}`, down: true };
  if (reply.status === 404) return { failed: 'Omakase Box does not list it', notListed: true };
  const detail = jsonOf(reply);
  return detail === null ? { failed: reply.status !== 200 ? `Omakase Box answered ${reply.status}` : 'its answer was unreadable' } : { detail };
}

/** The website's record of the acceptance of one bounty, and whether its payment was refunded. */
export type WebsiteRecord = Recorded & { readonly author: string; readonly refunded: boolean };

/** The bounty of an answer when it is of this very issue (repository and number), or null. One the website keeps only for its
    payment names no repository and no issue, so its id alone says it. */
function bountyOf(id: string, detail: Record<string, unknown>, repository: string, number: number): Record<string, unknown> | null {
  const bounty = isObject(detail['bounty']) ? detail['bounty'] : {};
  if (bounty['gone'] === true) return bounty['id'] === id ? bounty : null;
  const where = isObject(bounty['repository']) ? bounty['repository']['name'] : null;
  const issue = isObject(bounty['links']) ? bounty['links']['issue'] : null;
  return bounty['id'] === id && typeof where === 'string' && where.toLowerCase() === repository.toLowerCase() && typeof issue === 'string' && issue.endsWith(`/issues/${number}`) ? bounty : null;
}

/** Whether the website's answer is the bounty of this very issue. */
export function listedHere(id: string, repository: string, number: number): boolean {
  const read = readBountyDetail(id);
  return !('failed' in read) && bountyOf(id, read.detail, repository, number) !== null;
}

/** The reward the website lists for this issue, or null: not listed, no answer, or no website. */
export function listedReward(id: string, repository: string, number: number): number | null {
  const read = readBountyDetail(id);
  const bounty = 'failed' in read ? null : bountyOf(id, read.detail, repository, number);
  return bounty !== null && isObject(bounty['reward']) ? countOr(bounty['reward']['amount']) : null;
}

/** The amount a bounty is for, everywhere the tool prints or compares it: the website's where it lists this bounty, else the
    issue's. Null when neither states one. */
export function rewardOf(record: BountyRecord): number | null {
  const { repository, issue } = record.github;
  return (issue === null ? null : listedReward(record.id, repository, issue.number)) ?? boundAmount(record) ?? null;
}

/** The payment fact of one record: what an accepted bounty with a reward owes, and whom. Null when nothing is owed. */
export function paymentOf(record: BountyRecord): { readonly amount: number; readonly solver: string } | null {
  if (record.accepted === undefined) return null;
  const amount = rewardOf(record);
  return amount !== null && amount > 0 ? { amount, solver: record.accepted.solver } : null;
}

/** The record an answer holds for this very issue, or null. */
function recordOf(id: string, detail: Record<string, unknown>, repository: string, number: number): WebsiteRecord | null {
  const bounty = bountyOf(id, detail, repository, number);
  if (bounty === null) return null;
  const accepted = isObject(bounty['accepted']) ? bounty['accepted'] : {};
  const n = countOr(accepted['pull_request']);
  const commit = typeof accepted['commit'] === 'string' && /^[a-f\d]{40}$/i.test(accepted['commit']) ? accepted['commit'].toLowerCase() : null;
  const author = loginOr(accepted['author']);
  const at = dayOr(accepted['at']);
  if (n === null || n < 1 || commit === null || author === null || at === null) return null;
  return { number: n, commit, author, at, refunded: isObject(bounty['payment']) && bounty['payment']['refunded'] === true };
}

const TELL_DEADLINE_MS = 10_000;

export const ABOVE_MAXIMUM_LINE = 'Not listed: above your maximum per bounty. Change it: omakasebox.dev/me';
export const NOT_LISTED_YET_LINE = 'Omakase Box: not listed yet';
export const PROJECT_PRIVATE_LINE = 'Omakase Box: not listed, because the project is private. Anything owed is still on omakasebox.dev/me.';
/** KA1: the website keeps the page of a bounty once a solution is accepted, without anything of its project. */
export const PAYMENT_ONLY_LINE = 'Omakase Box: its page shows only the payment';
export const BRANCH_DELETED_LINE = 'Omakase Box: not listed, its branch was deleted on GitHub. Close it, then post it again.';
/** Said once by a command that got no usable answer: it then states nothing of the reward, the accepted solution or payment. */
export const UNREACHABLE_LINE = 'Omakase Box could not be reached.';

/**
 * Tells the website of a posted bounty, naming the repository and the issue and nothing else; the website reads GitHub for
 * itself. It lists this bounty now; or another open bounty has the same task, which is returned; or it refuses it for the
 * owner's maximum; or none of these yet, which is also what no answer and "ask again" are.
 */
export function tellPosted(id: string, repository: string, number: number, deadline: number): 'listed' | 'above-maximum' | 'not-yet' | SameTask {
  const reply = boardCalls([{ path: `/api/bounties/${id}`, method: 'PUT', body: JSON.stringify({ repository, issue_number: number }) }], ANSWER_BYTES_MAX, Math.min(deadline, TELL_DEADLINE_MS))[0]!;
  if ('failed' in reply) return 'not-yet';
  if (reply.status === 409) {
    const problem = problemOf(reply.text);
    if (problem?.['type'] === ABOVE_MAXIMUM_TYPE && aboveMaximumOf(reply.text, repository, number)) return 'above-maximum';
    const open = problem !== null && problem['type'] === ALREADY_OPEN_TYPE && keysOf(problem) === 'bounty,detail,status,title,type' ? sameTaskOf(problem['bounty']) : null;
    return open ?? 'not-yet';
  }
  // 201: listed by this call; 200: listed already.
  const detail = jsonOf(reply.status === 201 ? { ...reply, status: 200 } : reply);
  return detail !== null && bountyOf(id, detail, repository, number) !== null ? 'listed' : 'not-yet';
}

/** The website's types of error: a program goes by these and never by a sentence. */
const ALREADY_OPEN_TYPE = 'https://omakasebox.dev/problems/already-open';
const ABOVE_MAXIMUM_TYPE = 'https://omakasebox.dev/problems/above-maximum';
function problemOf(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch { return null; }
}

/**
 * Tells the website that something of this bounty changed on GitHub, naming the bounty and nothing else; the website reads
 * GitHub for itself. Asked once, and what it answers changes nothing here.
 */
export function tellChanged(id: string): void {
  if (boardAddress() === '') return;
  boardCalls([{ path: `/api/bounties/${id}/refresh`, method: 'POST' }], ANSWER_BYTES_MAX, TELL_DEADLINE_MS);
}

/** An open bounty of the same task, as the website holds it. `solutions`: open ones by others than the poster. */
export interface SameTask { readonly id: string; readonly issue: number; readonly reward: number; readonly commit: string; readonly accepted: boolean; readonly solutions: number }

/** What `post` asks about: its reward, project and task's fingerprint. */
export interface PostingAsk { readonly reward: number; readonly repository: string; readonly task: string }

const BOUNTY_ID = /^bt-[a-f\d]{12}$/;
const keysOf = (value: Record<string, unknown>): string => Object.keys(value).sort().join();

function sameTaskOf(value: unknown): SameTask | null {
  if (!isObject(value) || keysOf(value) !== 'accepted,commit,id,issue,reward,solutions') return null;
  const { id, commit, accepted } = value;
  const issue = countOr(value['issue']);
  const reward = countOr(value['reward']);
  const solutions = countOr(value['solutions']);
  if (typeof id !== 'string' || !BOUNTY_ID.test(id) || typeof commit !== 'string' || !/^[a-f\d]{40}$/.test(commit)
    || typeof accepted !== 'boolean' || issue === null || issue < 1 || reward === null || solutions === null) return null;
  return { id, issue, reward, commit, accepted, solutions };
}

/**
 * Before `post` creates anything: asks whether this task is open already, and refuses on anything but a yes or that open
 * bounty, which is returned; null is the yes. Only with a website set.
 */
export function refuseUnlessAllowed(posterId: () => number, ask: PostingAsk): SameTask | null {
  const query = new URLSearchParams({ poster: String(posterId()), reward: String(ask.reward), repository: ask.repository, task: ask.task });
  const answer = jsonOf(boardCalls([{ path: `/api/posting-allowed?${query}` }], ANSWER_BYTES_MAX, TELL_DEADLINE_MS)[0]!);
  if (answer !== null && answer['allowed'] === true && keysOf(answer) === 'allowed') return null;
  if (answer !== null && answer['allowed'] === false) {
    if (keysOf(answer) === 'allowed,reason' && answer['reason'] === 'above-maximum') throw new BountyRefused('above-maximum', 'Not posted: above your maximum per bounty (omakasebox.dev/me)');
    const open = keysOf(answer) === 'allowed,bounty,reason' && answer['reason'] === 'already-open' ? sameTaskOf(answer['bounty']) : null;
    if (open !== null) return open;
  }
  throw new BountyRefused('board-unread', 'Not posted: Omakase Box could not be reached');
}

/** Whether the website is set and gives no usable answer about this id: no answer, an error, or one that is not this
    bounty's. "It does not list the bounty" is an answer. One read a command. */
export function websiteDown(id: string): boolean {
  if (boardAddress() === '') return false;
  const read = readBountyDetail(id);
  if ('failed' in read) return read.notListed !== true;
  return !(isObject(read.detail['bounty']) && read.detail['bounty']['id'] === id);
}

/** Whether the website answers that it does not list this id: not listed yet, never, or taken off. What is owed on one taken off is kept. */
export function websiteLacks(id: string): boolean {
  const read = readBountyDetail(id);
  return 'failed' in read && read.notListed === true;
}

/** What the website answers to being told of an accept: its record for this issue, or that it does not list the bounty. */
export type Told = { readonly listed: false } | { readonly listed: true; readonly record: WebsiteRecord | null; readonly detail: Record<string, unknown> | null };

/**
 * Tells the website that the poster has accepted, naming the bounty and the comment and nothing else; the website reads
 * GitHub for itself. Asked once, never again by this command. No answer is a record of nothing.
 */
export function tellAccepted(id: string, comment: number, repository: string, number: number): Told {
  let reply = boardCalls([{ path: `/api/bounties/${id}/acceptance`, method: 'PUT', body: JSON.stringify({ comment_id: comment }) }], ANSWER_BYTES_MAX, TELL_DEADLINE_MS)[0]!;
  if ('failed' in reply) return { listed: true, record: null, detail: null };
  if (reply.status === 404) return { listed: false };
  // Too many calls, or it could not finish: this call recorded nothing, and the website may hold a record already. Read now,
  // not from the read this command kept from before the accept.
  if (reply.status === 429 || reply.status === 503) reply = boardCalls([{ path: `/bounties/${id}.json` }], BOUNTY_ANSWER_BYTES_MAX)[0]!;
  const detail = jsonOf('failed' in reply || reply.status !== 201 ? reply : { ...reply, status: 200 });
  return { listed: true, record: detail === null ? null : recordOf(id, detail, repository, number), detail };
}

/** The website's record for this issue, or null: not listed, nothing recorded, or no answer. */
export function websiteRecord(id: string, repository: string, number: number): WebsiteRecord | null {
  const read = readBountyDetail(id);
  return 'failed' in read ? null : recordOf(id, read.detail, repository, number);
}

// ---- what the board says about a person ------------------------------------

const LOGIN = /^[a-z\d][a-z\d-]{0,38}(?:\[bot\])?$/i;
const pagePath = (id: string): string => `/b/${id}/`;

// ---- what the board says about a bounty -------------------------------------

const PAYMENT_STATES = ['no-reward', 'nothing-owed', 'owed', 'recorded', 'confirmed', 'disputed'] as const;
type PaymentState = typeof PAYMENT_STATES[number];

export type BoardFact =
  | { readonly kind: 'unreachable'; readonly at: string; readonly reason: string }
  /** `projectPrivate`: its project is private, and the website never shows one. `branchDeleted`: it is open and its branch is gone from GitHub, so the website took it off. `aboveMaximum`: this bounty's own issue is one the website does not list because of the owner's maximum. */
  | { readonly kind: 'not-listed'; readonly at: string; readonly aboveMaximum?: true; readonly projectPrivate?: true; readonly branchDeleted?: true }
  | {
    /** `gone`: the website can no longer read its issue or project, and keeps the page for the payment. */
    readonly kind: 'listed'; readonly gone?: true; readonly projectPrivate?: true; readonly at: string; readonly page: string; readonly solutions: number; readonly payment: PaymentState;
    readonly amount: number | null; readonly to: string | null; readonly since: string | null; readonly pullRequest: number | null;
    readonly recordedBy: string | null; readonly recordedAt: string | null; readonly solverBy: string | null; readonly solverSays: string | null; readonly solverAt: string | null;
    readonly charge?: string | null; readonly stripe?: boolean; readonly paypal?: boolean; readonly paypalCharge?: boolean;
    /** Who pays the record's payee, or the one the board names (PF64). */
    readonly paying: Paying;
  };

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const loginOr = (value: unknown): string | null => typeof value === 'string' && LOGIN.test(value) ? value : null;
const dayOr = (value: unknown): string | null => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
export const countOr = (value: unknown): number | null => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : null;

// Only named fields, each checked; the address is built here, never taken from the answer.
function factFrom(id: string, detail: Record<string, unknown>, at: string, payee: string | null = null): BoardFact | null {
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
  const accepted = isObject(bounty['accepted']) ? countOr(bounty['accepted']['pull_request']) : null;
  return {
    kind: 'listed', ...(bounty['gone'] === true ? { gone: true as const } : {}), at, page: `${boardAddress()}${pagePath(id)}`, solutions, payment: state,
    amount: countOr(owed['amount']), to,
    since: dayOr(owed['since']), pullRequest: to === null ? null : accepted,
    recordedBy: loginOr(recorded['by']), recordedAt: dayOr(recorded['at']),
    solverBy: loginOr(says['by']), solverSays: says['word'] === 'received' || says['word'] === 'not-received' ? says['word'] : null, solverAt: dayOr(says['at']),
    paying: checkedPaying(detail, id, payee ?? to, boardAddress()),
    // The tool's own words for a state it knows; anything else a board sends is left out.
    charge: isObject(payment['charge']) && typeof payment['charge']['state'] === 'string' && Object.hasOwn(CHARGE_WORDS, payment['charge']['state']) ? payment['charge']['state'] : null,
    stripe: recorded['source'] === 'stripe',
    paypal: recorded['source'] === 'paypal',
    paypalCharge: isObject(payment['charge']) && payment['charge']['provider'] === 'paypal'
  };
}

/** BT109: one public read of a bounty for a solver's one-line status: the payment fact, the poster, the bounty's state, and the
    solution number the owner accepted (null when none, or when the board does not say). Never kept; never signed in. */
export function readBountyView(id: string): { readonly fact: BoardFact; readonly poster: string | null; readonly state: string | null; readonly accepted: number | null; readonly repository: string | null; readonly issue: number | null; readonly gone: boolean } | null {
  if (boardAddress() === '') return null;
  const at = new Date().toISOString();
  const read = readBountyDetail(id);
  if ('failed' in read) return { fact: read.notListed === true ? { kind: 'not-listed', at } : { kind: 'unreachable', at, reason: read.failed }, poster: null, state: null, accepted: null, repository: null, issue: null, gone: false };
  const bounty = isObject(read.detail['bounty']) ? read.detail['bounty'] : {};
  const accepted = isObject(bounty['accepted']) ? countOr(bounty['accepted']['pull_request']) : null;
  const link = isObject(bounty['links']) && typeof bounty['links']['issue'] === 'string' ? /\/issues\/([1-9]\d{0,8})$/.exec(bounty['links']['issue']) : null;
  return {
    gone: bounty['gone'] === true,
    issue: link === null ? null : Number(link[1]),
    fact: factFrom(id, read.detail, at) ?? { kind: 'unreachable', at, reason: 'its answer could not be read' },
    poster: loginOr(bounty['poster']),
    state: typeof bounty['state'] === 'string' ? bounty['state'] : null,
    repository: isObject(bounty['repository']) && typeof bounty['repository']['name'] === 'string' ? repositoryAddress(bounty['repository']['name']) : null,
    accepted: accepted !== null && accepted > 0 ? accepted : null
  };
}

/** One bounty's public detail read now, as the facts a solver's status states (PF26): never kept, never signed in. */
export function readBountyFact(id: string): { readonly fact: BoardFact; readonly poster: string | null } | null {
  if (boardAddress() === '') return null;
  const at = new Date().toISOString();
  const read = readBountyDetail(id);
  if ('failed' in read) return { fact: read.notListed === true ? { kind: 'not-listed', at } : { kind: 'unreachable', at, reason: read.failed }, poster: null };
  const bounty = isObject(read.detail['bounty']) ? read.detail['bounty'] : {};
  return {
    fact: factFrom(id, read.detail, at) ?? { kind: 'unreachable', at, reason: 'its answer could not be read' },
    poster: loginOr(bounty['poster'])
  };
}

function storedFact(root: string, id: string): BoardFact | null {
  return JSON.parse(metaGet(root, readKey(id)) ?? 'null') as BoardFact | null;
}

const postedOnGitHub = (record: BountyRecord): boolean => record.github.issue !== null;

// The website's 404 answer names the issues it does not list for the owner's maximum, as `owner/repo#number`. Another
// issue of the same bounty id is not this one.
function aboveMaximumOf(text: string, repository: string, number: number | undefined): boolean {
  try {
    const answer: unknown = JSON.parse(text);
    const notListed = isObject(answer) && isObject(answer['not_listed']) ? answer['not_listed'] : {};
    const own = `${repository}#${number}`.toLowerCase();
    return notListed['reason'] === 'above-maximum' && Array.isArray(notListed['issues'])
      && notListed['issues'].some(issue => typeof issue === 'string' && issue.toLowerCase() === own);
  } catch { return false; }
}

// Which bounties `status` speaks about: every posted one it holds.
export const boardScope = (root: string): readonly BountyRecord[] =>
  listRecords(root).flatMap(entry => entry.record !== null && postedOnGitHub(entry.record) ? [entry.record] : []);

/** The listed bounties whose amount the website may state: those with an issue. */
export const onTheWebsite = (listed: readonly { readonly record: BountyRecord | null }[]): readonly string[] =>
  listed.flatMap(({ record }) => record !== null && record.github.issue !== null ? [record.id] : []);

/** The payment line of closed bounties `status` names without reading them: the website's word, and nothing unless it says money is owed,
    or, with `andPaid`, paid. `down`: the website gave no usable answer about one of them. */
export function closedPayLines(ids: readonly string[], andPaid = false): { readonly lines: ReadonlyMap<string, string>; readonly down: boolean } {
  const lines = new Map<string, string>();
  let down = false;
  if (boardAddress() === '' || ids.length === 0) return { lines, down };
  const at = new Date().toISOString();
  const replies = readDetails(ids);
  ids.forEach((id, index) => {
    const reply = replies[index]!;
    const detail = jsonOf(reply);
    const fact = detail === null ? null : factFrom(id, detail, at);
    if (fact === null && ('failed' in reply || reply.status !== 404)) down = true;
    if (fact?.kind !== 'listed' || fact.amount === null) return;
    if (fact.paying.way === 'paid' ? !andPaid || fact.to === null : fact.payment !== 'owed') return;
    lines.set(id, paymentLine(id, fact.amount, fact.to, fact.paying));
  });
  return { lines, down };
}

/** Whether GitHub says the project is private. A read that fails is no. */
function projectPrivate(root: string, github: BountyRecord['github']): boolean {
  try {
    const project = apiOnce(root, `repos/${github.repository}`);
    return isObject(project) && project['private'] === true;
  } catch (error) { if (error instanceof BountyRefused) return false; throw error; }
}

/** Whether GitHub says the branch is gone. A read that fails is no. */
function branchDeleted(root: string, github: BountyRecord['github']): boolean {
  try { return remoteBranchSha(root, github.repository, github.branch) === null; }
  catch (error) { if (error instanceof BountyRefused) return false; throw error; }
}

// Before `status` prints: reads what is not fresh, stalest first, and keeps
// checked facts for the renderer, which reads only what is kept. Every bounty asked in the call keeps its fact,
// unless one is kept and still fresh. The website is
// read before GitHub, so what it returns keeps the same answers again, with the
// accepted solver the GitHub read found. The bounties in `amountsFor` are asked in the same one child: their amounts are
// the command's, so they are asked whether or not their payment facts are fresh, and nothing of them is kept past it.
export function readBoardFacts(root: string, onlyId?: string, amountsFor: readonly string[] = []): () => void {
  const nothing = (): void => {};
  if (!boardOn()) return nothing;
  try {
    const now = Date.now();
    const fresh = (fact: BoardFact | null): boolean => fact?.kind === 'listed' && now - Date.parse(fact.at) < READ_FRESH_MS;
    const stale = boardScope(root)
      .filter(record => onlyId === undefined || record.id === onlyId)
      .map(record => ({ id: record.id, github: record.github, fact: storedFact(root, record.id) }))
      .filter(({ fact }) => !fresh(fact))
      .sort((a, b) => (a.fact?.at ?? '').localeCompare(b.fact?.at ?? ''))
      .slice(0, READS_PER_COMMAND);
    const ids = [...new Set([...stale.map(({ id }) => id), ...amountsFor])];
    if (ids.length === 0) return nothing;
    const at = new Date(now).toISOString();
    const answers = readDetails(ids);
    const asked = boardScope(root).filter(record => ids.includes(record.id) && !fresh(storedFact(root, record.id)));
    // Why one is not listed, read from GitHub once and not again when the facts are kept a second time.
    type Why = { readonly aboveMaximum?: true; readonly projectPrivate?: true; readonly branchDeleted?: true };
    const why = new Map(asked.flatMap(({ id, github }): (readonly [string, Why])[] => {
      const reply = answers[ids.indexOf(id)]!;
      if ('failed' in reply) return [];
      if (reply.status !== 404) {
        const bounty = jsonOf(reply)?.['bounty'];
        return isObject(bounty) && bounty['gone'] === true && projectPrivate(root, github) ? [[id, { projectPrivate: true }]] : [];
      }
      return [[id, aboveMaximumOf(reply.text, github.repository, github.issue?.number) ? { aboveMaximum: true }
        : projectPrivate(root, github) ? { projectPrivate: true }
          : github.issueState === 'open' && branchDeleted(root, github) ? { branchDeleted: true } : {}]];
    }));
    const factsFor = (payee: (id: string) => string | null) => asked.map(({ id }): { id: string; fact: BoardFact } => {
      const reply = answers[ids.indexOf(id)]!;
      if ('failed' in reply) return { id, fact: { kind: 'unreachable', at, reason: reply.failed } };
      if (reply.status === 404) return { id, fact: { kind: 'not-listed', at, ...why.get(id) } };
      const detail = jsonOf(reply);
      const fact = detail === null ? null : factFrom(id, detail, at, payee(id));
      if (fact?.kind === 'listed' && fact.gone === true) return { id, fact: { ...fact, ...why.get(id) } };
      return { id, fact: fact ?? { kind: 'unreachable', at, reason: reply.status === 200 ? 'its answer could not be read' : `it answered ${reply.status}` } };
    });
    const keep = (): void => {
      try {
        const payees = new Map(boardScope(root).map(record => [record.id, record.accepted?.solver ?? null]));
        for (const { id, fact } of factsFor(id => payees.get(id) ?? null)) metaSet(root, readKey(id), JSON.stringify(fact));
      } catch { /* the board is never a reason a command fails */ }
    };
    keep();
    return keep;
  } catch { return nothing; /* the board is never a reason a command fails */ }
}

export function boardFact(root: string, record: BountyRecord): BoardFact | null {
  if (boardAddress() === '' || !postedOnGitHub(record)) return null;
  try { return storedFact(root, record.id); } catch { return null; }
}

/** Whether nothing of this posted bounty's deal is known: the website is set and this command holds no usable answer about
    it, whether it gave none or was not asked. */
export function dealUnknown(root: string, record: BountyRecord): boolean {
  if (boardAddress() === '' || !postedOnGitHub(record)) return false;
  const fact = boardFact(root, record);
  // An answer about this bounty whose payment facts alone do not read is still an answer.
  return fact === null || fact.kind === 'unreachable' && websiteDown(record.id);
}

/** Whether the website does not list this bounty for being above the poster's maximum: no solver finds it there. */
export function aboveMaximum(root: string, record: BountyRecord): boolean {
  const fact = boardFact(root, record);
  return fact?.kind === 'not-listed' && fact.aboveMaximum === true;
}

// One line per open bounty: where it stands on the board. What is owed is payLine's, below.
export function boardLine(root: string, record: BountyRecord): string | null {
  const fact = boardFact(root, record);
  if (boardAddress() === '' || !postedOnGitHub(record)) return null;
  // That the website could not be reached is said once for the whole view, not once a bounty.
  if (fact === null) return null;
  if (fact.kind === 'unreachable') return websiteDown(record.id) ? null : 'Omakase Box: its answer could not be read';
  if (fact.kind === 'not-listed') return fact.aboveMaximum === true ? ABOVE_MAXIMUM_LINE : fact.projectPrivate === true ? PROJECT_PRIVATE_LINE : fact.branchDeleted === true ? BRANCH_DELETED_LINE : NOT_LISTED_YET_LINE;
  if (fact.gone === true) return `${PAYMENT_ONLY_LINE}${fact.projectPrivate === true ? ', because the project is private' : ''} · ${fact.page}`;
  return `Omakase Box: listed (${record.github.repository}) · ${fact.page}`;
}

/** Which way of paying applies: the board's answer, else not known. Undefined: no board. */
export function payingOf(root: string, record: BountyRecord): Paying | undefined {
  const board = boardAddress();
  if (board === '') return undefined;
  const fact = boardFact(root, record);
  return (fact?.kind === 'listed' ? fact.paying : undefined) ?? { way: 'unknown', board };
}

/** The one payment line of `status`: while money is owed or in dispute, and once it is paid; null when nothing is owed (PF64). */
export function payLine(root: string, record: BountyRecord): string | null {
  const payment = paymentOf(record);
  const read = boardFact(root, record);
  const fact = read?.kind === 'listed' ? read : null;
  if (payment !== null) {
    return paymentLine(record.id, payment.amount, payment.solver, payingOf(root, record));
  }
  // Nothing accepted was read here, though the website says money is owed.
  if (fact === null || !isOpenStage(record.stage) || fact.payment !== 'owed') return null;
  const amount = fact.amount ?? rewardOf(record);
  return amount === null ? null : paymentLine(record.id, amount, fact.to, fact.paying);
}
