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

const LOG_KEEP = 500;
/** The platform's own log. Never served. A private drop passes no issue: it names nothing. */
export const logStatements = (db: Db, at: number, reason: string, issue: string | null): Statement[] => [
  db.prepare('INSERT INTO log (at, reason, issue) VALUES (?, ?, ?)').bind(at, reason, issue),
  db.prepare('DELETE FROM log WHERE rowid <= (SELECT MAX(rowid) FROM log) - ?').bind(LOG_KEEP)
];
export async function log(db: Db, at: number, reason: string, issue: string | null): Promise<void> {
  await db.batch(logStatements(db, at, reason, issue));
}

const BOUNTY_TABLES = ['pull_requests', 'events', 'receipts', 'paid_clicks', 'charges'];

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

/** Everything held about a repository that is no longer public. */
export async function purgeRepository(db: Db, name: string): Promise<void> {
  const [from, to] = [promiseKey(name), promiseKey(name, '~')];
  await db.batch([
    ...['paid_clicks', 'charges'].map(table => db.prepare(`DELETE FROM ${table} WHERE bounty_id IN (SELECT SUBSTR(key, LENGTH(?) + 1) FROM meta WHERE key > ? AND key < ?)`).bind(from, from, to)),
    db.prepare('DELETE FROM meta WHERE key > ? AND key < ?').bind(from, to),
    db.prepare(`DELETE FROM meta WHERE key IN (SELECT 'reward_changed/' || id FROM bounties WHERE repository = ?)`).bind(name),
    ...BOUNTY_TABLES.map(table => db.prepare(`DELETE FROM ${table} WHERE bounty_id IN (SELECT id FROM bounties WHERE repository = ?)`).bind(name)),
    db.prepare('DELETE FROM bounties WHERE repository = ?').bind(name),
    db.prepare('DELETE FROM repositories WHERE name = ?').bind(name)
  ]);
}

/**
 * A bounty that leaves the board can come back from the same issue, so two facts outlive it (PF63): the reward first promised,
 * and any payment made. Without them, an edit to $0 and back would set a new reward or pay a second time.
 */
export async function removeBounty(db: Db, id: string): Promise<void> {
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO meta (key, value) SELECT 'reward_promise/' || LOWER(repository) || '/' || id, CAST(amount AS TEXT) FROM bounties WHERE id = ?`).bind(id),
    db.prepare(`DELETE FROM meta WHERE key = 'reward_changed/' || ?`).bind(id),
    ...BOUNTY_TABLES.map(table => db.prepare(`DELETE FROM ${table} WHERE bounty_id = ?${table === 'charges' ? ` AND state NOT IN ('paid', 'refunded', 'disputed')` : table === 'paid_clicks' ? ' AND withdrawn = 1' : ''}`).bind(id)),
    db.prepare('DELETE FROM bounties WHERE id = ?').bind(id)
  ]);
}
