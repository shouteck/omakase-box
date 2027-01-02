// The part of D1 the board uses. The local shim (local-db.ts) implements the same
// shape on node:sqlite, so the same SQL runs in both places.

import { ON_GITHUB, SOLVER_SAID } from './conditions.js';
import { pictureLine } from './to-do.js';

export { ON_GITHUB, SOLVER_SAID, UNSETTLED_WHERE } from './conditions.js';

export interface Statement {
  bind(...values: readonly (string | number | null)[]): Statement;
  all<T>(): Promise<{ readonly results: readonly T[] }>;
  first<T>(): Promise<T | null>;
  run(): Promise<unknown>;
}
export interface Db {
  prepare(sql: string): Statement;
  /** Several statements in one call. On Workers Free each call costs CPU, whatever it carries. */
  batch(statements: readonly Statement[]): Promise<unknown>;
}

/** A batch of nothing is refused by D1. */
export const runAll = async (db: Db, statements: readonly Statement[]): Promise<void> => {
  if (statements.length > 0) await db.batch(statements);
};

export async function getMeta(db: Db, key: string): Promise<string | null> {
  return (await db.prepare('SELECT value FROM meta WHERE key = ?').bind(key).first<{ value: string }>())?.value ?? null;
}
export const metaStatement = (db: Db, key: string, value: string): Statement =>
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').bind(key, value);
export async function setMeta(db: Db, key: string, value: string): Promise<void> {
  await metaStatement(db, key, value).run();
}
/** Several keys in one call; a missing key is absent from the map. */
export async function getMetas(db: Db, keys: readonly string[]): Promise<Map<string, string>> {
  const { results } = await db.prepare(`SELECT key, value FROM meta WHERE key IN (${keys.map(() => '?').join()})`).bind(...keys).all<{ key: string; value: string }>();
  return new Map(results.map(row => [row.key, row.value]));
}

const LOG_KEEP = 500;
/** The platform's own log. Never served. A private drop passes no issue: it names nothing. */
export const logStatements = (db: Db, at: number, reason: string, issue: string | null): Statement[] => [
  db.prepare('INSERT INTO log (at, reason, issue) VALUES (?, ?, ?)').bind(at, reason, issue),
  db.prepare('DELETE FROM log WHERE rowid <= (SELECT MAX(rowid) FROM log) - ?').bind(LOG_KEEP)
];
export async function log(db: Db, at: number, reason: string, issue: string | null): Promise<void> {
  await db.batch(logStatements(db, at, reason, issue));
}

/** A pull request row, as `p`, is a solution: not a draft, unless the owner already accepted it. */
export const SOLUTION = `(p.state != 'draft' OR EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = p.bounty_id AND a.pull_number = p.number))`;
/** A pull request row, as `p`, is open. A row holding 'merged' is open too: lb1.sql rewrites those, after the deploy. */
export const IS_OPEN = `p.state IN ('open', 'merged')`;
/** The state of a pull request row, as `p`, as it is shown: open or closed. */
export const SHOWN_STATE = `CASE p.state WHEN 'closed' THEN 'closed' ELSE 'open' END`;

/**
 * Taking bounties off the board. Records of money outlive them: charges, paid_clicks and receipts, kept by bounty id and
 * naming no repository, so a bounty that returns finds them and is never charged again. An acceptance is kept the same way
 * (PF71): it holds only a pull request number and a commit, and it is final, so a returning bounty is
 * still owed the solution the owner accepted.
 */
export const isGone = async (db: Db, id: string): Promise<boolean> =>
  await db.prepare('SELECT 1 AS yes FROM bounties WHERE id = ? AND gone_at IS NOT NULL').bind(id).first() !== null;
/** The title such a bounty has: nothing copied from GitHub is left to show. */
export const GONE_TITLE = 'Bounty no longer on GitHub';

/**
 * PF74: owed, or being paid. A payment is on its way, or a solution is accepted and no payment is recorded.
 * `b` is a row of bounties.
 */
export const OWED = `(EXISTS (SELECT 1 FROM charges c WHERE c.bounty_id = b.id AND c.state IN ('charging', 'owner-paying', 'owner-must-authenticate', 'disputed'))
  OR (b.amount > 0
    AND EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = b.id)
    AND NOT EXISTS (SELECT 1 FROM paid_clicks k WHERE k.bounty_id = b.id AND ${SOLVER_SAID('k')})
    AND NOT EXISTS (SELECT 1 FROM charges c WHERE c.bounty_id = b.id AND c.state = 'paid')))`;

/**
 * KA1: what stays on the website whatever happens on GitHub: a solution was accepted, or a payment was made or is being
 * made. `b` is a row of bounties.
 */
export const KEPT = `(EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = b.id)
  OR EXISTS (SELECT 1 FROM charges c WHERE c.bounty_id = b.id AND c.state IN ('charging', 'owner-paying', 'owner-must-authenticate', 'paid', 'disputed'))
  OR EXISTS (SELECT 1 FROM paid_clicks k WHERE k.bounty_id = b.id AND ${SOLVER_SAID('k')}))`;

export const isKept = async (db: Db, id: string): Promise<boolean> => await db.prepare(`SELECT 1 AS yes FROM bounties b WHERE b.id = ? AND ${KEPT}`).bind(id).first() !== null;
export const isOwed = async (db: Db, id: string): Promise<boolean> => await db.prepare(`SELECT 1 AS yes FROM bounties b WHERE b.id = ? AND ${OWED}`).bind(id).first() !== null;
export const isAccepted = async (db: Db, id: string): Promise<boolean> => await db.prepare('SELECT 1 AS yes FROM acceptances WHERE bounty_id = ?').bind(id).first() !== null;

/** A list read over several runs holds what GitHub said until its last page (refresh.ts). */
const heldPages = (db: Db, where: string, value: string): Statement =>
  db.prepare(`DELETE FROM meta WHERE key IN (SELECT 'pulls_pages/' || id FROM bounties WHERE ${where})`).bind(value);

/**
 * PF74, KA1: the kept ones among `where` stay, with every text copied from GitHub emptied in the same statement that marks
 * them: what paying needs is left (the id, the poster's and solvers' accounts, the reward, the pull request numbers, the
 * acceptance and the payment rows). `where` is SQL over `b`.
 */
const hidden = (db: Db, where: string, value: string, now: number): Statement[] => [
  heldPages(db, `id IN (SELECT b.id FROM bounties b WHERE ${where} AND ${KEPT})`, value),
  // Its other lines stay: it is no longer read, and is still paid automatically.
  pictureLine(db, now, `${where} AND ${KEPT}`, [value]),
  db.prepare(`UPDATE bounties AS b SET gone_at = ?, title = '', task = '', task_key = NULL, repository = '', issue_number = 0, work_commit = '', issue_state = 'closed', closed_at = NULL WHERE ${where} AND b.gone_at IS NULL AND ${KEPT}`).bind(new Date(now).toISOString(), value),
  // Of its pull requests, what paying needs: the accepted one and any a payment record points to.
  db.prepare(`DELETE FROM pull_requests WHERE bounty_id IN (SELECT id FROM bounties WHERE gone_at IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = pull_requests.bounty_id AND a.pull_number = pull_requests.number)
    AND NOT EXISTS (SELECT 1 FROM charges c WHERE c.bounty_id = pull_requests.bounty_id AND c.pull_number = pull_requests.number)
    AND NOT EXISTS (SELECT 1 FROM paid_clicks k WHERE k.bounty_id = pull_requests.bounty_id AND k.to_login = pull_requests.author COLLATE NOCASE AND ${SOLVER_SAID('k')})`),
  db.prepare(`UPDATE pull_requests SET head_sha = NULL WHERE bounty_id IN (SELECT id FROM bounties WHERE gone_at IS NOT NULL)`)
];

const removal = (db: Db, where: string, value: string, now: number): Statement[] => [
  heldPages(db, where, value),
  pictureLine(db, now, where, [value]),
  db.prepare(`DELETE FROM pull_requests WHERE bounty_id IN (SELECT id FROM bounties WHERE ${where})`).bind(value),
  db.prepare(`DELETE FROM to_do WHERE what NOT IN ('picture', 'refund') AND bounty_id IN (SELECT id FROM bounties WHERE ${where})`).bind(value),
  db.prepare(`DELETE FROM bounties WHERE ${where}`).bind(value)
];

/** Where a bounty that left the board keeps its promise: under its repository's name, so the private rule can delete it too. */
export const promiseKey = (repository: string, id = ''): string => `reward_promise/${repository.toLowerCase()}/${id}`;

/** PF68: an issue the board does not list for being above its author's maximum, under its repository's name, as purgeRepository needs. */
export const aboveMaximumKey = (repository: string, id = ''): string => `above_maximum/${repository.toLowerCase()}/${id}`;

/** PF68: the issues a bounty address is not listed at for being above a maximum: at most five, as `owner/repo#n`, and nothing else. */
export async function notListedIssues(db: Db, id: string): Promise<string[]> {
  const suffix = `/${id}`;
  const { results } = await db.prepare(`SELECT value FROM meta WHERE key >= 'above_maximum/' AND key < 'above_maximum0' AND SUBSTR(key, -LENGTH(?)) = ? ORDER BY key LIMIT 5`)
    .bind(suffix, suffix).all<{ value: string }>();
  return results.map(row => row.value);
}

/** One issue's claim to a bounty id. */
export const claimText = (id: string, repository: string, issue: number): string => `${id} ${repository.toLowerCase()}#${issue}`;
export const digestOf = async (text: string): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map(byte => byte.toString(16).padStart(2, '0')).join('');
/** Kept when bounties leave the board, as a digest: the row names no repository. */
async function claimStatements(db: Db, where: string, value: string): Promise<Statement[]> {
  const { results } = await db.prepare(`SELECT id, repository, issue_number FROM bounties WHERE ${where} AND gone_at IS NULL`).bind(value).all<{ id: string; repository: string; issue_number: number }>();
  return Promise.all(results.map(async row => metaStatement(db, `removed_claim/${row.id}`, await digestOf(claimText(row.id, row.repository, row.issue_number)))));
}
/** The claims to refuse: the id left the board from another issue, and only that issue may bring it back. */
export async function claimedBefore(db: Db, claims: readonly string[]): Promise<ReadonlySet<string>> {
  if (claims.length === 0) return new Set();
  const keyOf = (claim: string): string => `removed_claim/${claim.split(' ')[0]}`;
  const kept = await getMetas(db, [...new Set(claims.map(keyOf))]);
  const refused = new Set<string>();
  for (const claim of claims) {
    const digest = kept.get(keyOf(claim));
    if (digest !== undefined && digest !== await digestOf(claim)) refused.add(claim);
  }
  return refused;
}

/**
 * A repository that is no longer public: all of it but the records of money and its kept bounties (KEPT). Nothing of its other
 * bounties' rewards is kept, so if it turns public again each is a new listing.
 */
export async function purgeRepository(db: Db, name: string, now = Date.now()): Promise<void> {
  const [from, to] = [promiseKey(name), promiseKey(name, '~')];
  const [aboveFrom, aboveTo] = [aboveMaximumKey(name), aboveMaximumKey(name, '~')];
  await db.batch([
    db.prepare('DELETE FROM meta WHERE key > ? AND key < ?').bind(from, to),
    db.prepare('DELETE FROM meta WHERE key > ? AND key < ?').bind(aboveFrom, aboveTo),
    ...await claimStatements(db, 'repository = ?', name),
    ...hidden(db, 'b.repository = ?', name, now),
    ...removal(db, 'repository = ?', name, now),
    db.prepare('DELETE FROM repositories WHERE name = ?').bind(name)
  ]);
}

/**
 * PF74, the one rule for taking a bounty off the board; every removal goes through it. A kept one (KEPT) stays. `seen` says
 * what GitHub showed: an issue still 'readable' leaves a kept bounty as it was, with its locked reward; a 'gone' one
 * keeps its page without any text. Answers true when the bounty was removed.
 *
 * A bounty that leaves the board can come back from the same issue, so these facts outlive it: its reward (the amount the board first
 * read, which `bounties.amount` holds for life), any payment made, and which issue it was. With them a returning bounty
 * keeps its amount, is paid once, and only its own issue can bring it back. A repository that stops being public is the
 * one exception for the amount (purgeRepository).
 */
export async function removeBounty(db: Db, id: string, seen: 'readable' | 'gone' = 'readable', now = Date.now()): Promise<boolean> {
  if (await isKept(db, id)) {
    if (seen === 'gone') await db.batch([...await claimStatements(db, 'id = ?', id), ...hidden(db, 'b.id = ?', id, now)]);
    return false;
  }
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO meta (key, value) SELECT 'reward_promise/' || LOWER(repository) || '/' || id, CAST(amount AS TEXT) FROM bounties WHERE id = ? AND gone_at IS NULL`).bind(id),
    ...await claimStatements(db, 'id = ?', id),
    ...removal(db, 'id = ?', id, now)
  ]);
  return true;
}
