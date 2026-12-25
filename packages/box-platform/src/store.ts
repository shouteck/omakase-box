// The part of D1 the board uses. The local shim (local-db.ts) implements the same
// shape on node:sqlite, so the same SQL runs in both places.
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

/** The stored approval was read from a comment nobody had edited (refresh.ts). Without this mark it never charges on merge. */
export const APPROVAL_UNEDITED = `EXISTS (SELECT 1 FROM meta WHERE key = 'approval_unedited/' || b.id AND value = b.approval_at)`;

const LOG_KEEP = 500;
/** The platform's own log. Never served. A private drop passes no issue: it names nothing. */
export const logStatements = (db: Db, at: number, reason: string, issue: string | null): Statement[] => [
  db.prepare('INSERT INTO log (at, reason, issue) VALUES (?, ?, ?)').bind(at, reason, issue),
  db.prepare('DELETE FROM log WHERE rowid <= (SELECT MAX(rowid) FROM log) - ?').bind(LOG_KEEP)
];
export async function log(db: Db, at: number, reason: string, issue: string | null): Promise<void> {
  await db.batch(logStatements(db, at, reason, issue));
}

/**
 * Taking bounties off the board. Records of money outlive them: charges, paid_clicks, receipts and the project's own paid
 * events, kept by bounty id and naming no repository, so a bounty that returns finds them and is never charged again. The
 * approval is kept too, as a record only: a bounty listed again needs a new one. An acceptance is kept the same way (PF71):
 * it holds only a pull request number and a commit, and its comments are never read again, so a returning bounty is still
 * owed the solution the owner accepted.
 */
const removal = (db: Db, where: string, value: string): Statement[] => [
  db.prepare(`INSERT INTO meta (key, value) SELECT 'removed_approval/' || id, json_object('comment', SUBSTR(approval_proof, INSTR(approval_proof, '#') + 1), 'poster_id', poster_id, 'at', approval_at, 'amount', approved_amount, 'on_merge', merge_consent, 'rail', merge_rail)
    FROM bounties WHERE ${where} AND approval = 'comment' ON CONFLICT (key) DO UPDATE SET value = excluded.value`).bind(value),
  db.prepare(`DELETE FROM pull_requests WHERE bounty_id IN (SELECT id FROM bounties WHERE ${where})`).bind(value),
  db.prepare(`DELETE FROM events WHERE type IS NOT 'paid' AND bounty_id IN (SELECT id FROM bounties WHERE ${where})`).bind(value),
  db.prepare(`DELETE FROM bounties WHERE ${where}`).bind(value)
];

/**
 * PF63: `bounties.amount` is the reward the board first read, and no later read of the issue changes it. While the issue says
 * another figure, that figure is kept under this key, and nothing is charged on merge. The key's absence is agreement, so a
 * bounty stored before PF63 needs no migration.
 */
export const REWARD_CHANGED = `(SELECT CAST(value AS INTEGER) FROM meta WHERE key = 'reward_changed/' || b.id)`;
export const rewardChanged = async (db: Db, id: string): Promise<number | null> =>
  (await db.prepare(`SELECT ${REWARD_CHANGED} AS changed FROM bounties b WHERE b.id = ?`).bind(id).first<{ changed: number | null }>())?.changed ?? null;
/** The mismatch as the pages state it, or null while the two agree. */
export const rewardFact = async (db: Db, id: string, promised: number): Promise<{ promised: number; issue: number } | null> => {
  const issue = await rewardChanged(db, id);
  return issue === null ? null : { promised, issue };
};
/** What the issue says now, against what is stored. Run after the row is written; it does nothing for an id not held. */
export const rewardSeen = (db: Db, id: string, amount: number): Statement[] => [
  db.prepare(`DELETE FROM meta WHERE key = 'reward_changed/' || ? AND EXISTS (SELECT 1 FROM bounties WHERE id = ? AND amount = ?)`).bind(id, id, amount),
  db.prepare(`INSERT INTO meta (key, value) SELECT 'reward_changed/' || id, CAST(? AS TEXT) FROM bounties WHERE id = ? AND amount != ?
    ON CONFLICT (key) DO UPDATE SET value = excluded.value`).bind(String(amount), id, amount)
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
const digestOf = async (text: string): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map(byte => byte.toString(16).padStart(2, '0')).join('');
/** Kept when bounties leave the board, as a digest: the row names no repository. */
async function claimStatements(db: Db, where: string, value: string): Promise<Statement[]> {
  const { results } = await db.prepare(`SELECT id, repository, issue_number FROM bounties WHERE ${where}`).bind(value).all<{ id: string; repository: string; issue_number: number }>();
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

/** A repository that is no longer public: all of it but the records of money. */
export async function purgeRepository(db: Db, name: string): Promise<void> {
  const [from, to] = [promiseKey(name), promiseKey(name, '~')];
  const [aboveFrom, aboveTo] = [aboveMaximumKey(name), aboveMaximumKey(name, '~')];
  await db.batch([
    db.prepare('DELETE FROM meta WHERE key > ? AND key < ?').bind(from, to),
    db.prepare('DELETE FROM meta WHERE key > ? AND key < ?').bind(aboveFrom, aboveTo),
    db.prepare(`DELETE FROM meta WHERE key IN (SELECT 'reward_changed/' || id FROM bounties WHERE repository = ?)`).bind(name),
    ...await claimStatements(db, 'repository = ?', name),
    ...removal(db, 'repository = ?', name),
    db.prepare('DELETE FROM repositories WHERE name = ?').bind(name)
  ]);
}

/**
 * A bounty that leaves the board can come back from the same issue, so these facts outlive it: the reward first promised (PF63),
 * any payment made, and which issue it was. Without them, an edit to $0 and back would set a new reward or pay a second time,
 * and an issue elsewhere could take the id with its payments.
 */
export async function removeBounty(db: Db, id: string): Promise<void> {
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO meta (key, value) SELECT 'reward_promise/' || LOWER(repository) || '/' || id, CAST(amount AS TEXT) FROM bounties WHERE id = ?`).bind(id),
    db.prepare(`DELETE FROM meta WHERE key = 'reward_changed/' || ?`).bind(id),
    ...await claimStatements(db, 'id = ?', id),
    ...removal(db, 'id = ?', id)
  ]);
}
