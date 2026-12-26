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
/** A bounty kept only for what is owed (PF74): its issue or repository can no longer be read. Every public read has this. */
export const ON_GITHUB = 'b.gone_at IS NULL';
export const isGone = async (db: Db, id: string): Promise<boolean> =>
  await db.prepare('SELECT 1 AS yes FROM bounties WHERE id = ? AND gone_at IS NOT NULL').bind(id).first() !== null;
/** The title such a bounty has on the two people's own pages: nothing copied from GitHub is left to show. */
export const GONE_TITLE = 'Bounty no longer on GitHub';

/**
 * PF74: owed, or being paid. A payment is on its way, or a solution is accepted or merged and no payment is recorded
 * (a listed bounty owes nobody for a merge alone: its owner accepts one).
 * `b` is a row of bounties. While this is true nothing read from GitHub removes the bounty.
 */
export const OWED = `(EXISTS (SELECT 1 FROM charges c WHERE c.bounty_id = b.id AND c.state IN ('charging', 'owner-paying', 'owner-must-authenticate'))
  OR (b.amount > 0 AND b.approval IS NOT 'pending'
    AND (EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = b.id)
      OR (b.source <> 'listed' AND EXISTS (SELECT 1 FROM pull_requests p WHERE p.bounty_id = b.id AND p.state = 'merged' AND NOT (COALESCE(p.author_id = b.poster_id, 0) OR p.author = b.poster COLLATE NOCASE))))
    AND NOT EXISTS (SELECT 1 FROM events e WHERE e.bounty_id = b.id AND e.type = 'paid' AND e.withdrawn = 0)
    AND NOT EXISTS (SELECT 1 FROM paid_clicks k WHERE k.bounty_id = b.id AND k.withdrawn = 0)
    AND NOT EXISTS (SELECT 1 FROM charges c WHERE c.bounty_id = b.id AND c.state IN ('paid', 'refunded', 'disputed'))))`;

export const isOwed = async (db: Db, id: string): Promise<boolean> => await db.prepare(`SELECT 1 AS yes FROM bounties b WHERE b.id = ? AND ${OWED}`).bind(id).first() !== null;

/** A list read over several runs holds what GitHub said until its last page (refresh.ts). */
const heldPages = (db: Db, where: string, value: string): Statement =>
  db.prepare(`DELETE FROM meta WHERE key IN (SELECT 'pulls_pages/' || id FROM bounties WHERE ${where} UNION ALL SELECT 'timeline_pages/' || id FROM bounties WHERE ${where})`).bind(value, value);

/** The approval is kept as a record of a removed or hidden bounty. */
const keptApproval = (db: Db, where: string, value: string): Statement =>
  db.prepare(`INSERT INTO meta (key, value) SELECT 'removed_approval/' || id, json_object('comment', SUBSTR(approval_proof, INSTR(approval_proof, '#') + 1), 'poster_id', poster_id, 'at', approval_at, 'amount', approved_amount, 'on_merge', merge_consent, 'rail', merge_rail)
    FROM bounties WHERE ${where} AND approval = 'comment' AND gone_at IS NULL ON CONFLICT (key) DO UPDATE SET value = excluded.value`).bind(value);

/**
 * PF74: the owed ones among `where` stay, with every text copied from GitHub emptied in the same statement that marks
 * them: what paying needs is left (the id, the poster's and solvers' accounts, the reward, the pull request numbers, the
 * acceptance and the payment rows). `where` is SQL over `b`.
 */
const hidden = (db: Db, where: string, value: string, now: number): Statement[] => [
  keptApproval(db, `id IN (SELECT b.id FROM bounties b WHERE ${where} AND ${OWED})`, value),
  heldPages(db, `id IN (SELECT b.id FROM bounties b WHERE ${where} AND ${OWED})`, value),
  db.prepare(`UPDATE bounties AS b SET gone_at = ?, title = '', task = '', issue_author = NULL, repository = '', issue_number = 0, work_commit = '', approval_proof = NULL,
    approved_by = NULL, listed_by = NULL, issue_state = 'closed', closed_at = NULL WHERE ${where} AND b.gone_at IS NULL AND ${OWED}`).bind(new Date(now).toISOString(), value),
  db.prepare(`DELETE FROM pull_requests WHERE bounty_id IN (SELECT id FROM bounties WHERE gone_at IS NOT NULL) AND state != 'merged'
    AND NOT EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = pull_requests.bounty_id AND a.pull_number = pull_requests.number)`),
  db.prepare(`UPDATE pull_requests SET head_sha = NULL, checks_sha = NULL, checks_state = NULL, landing_sha = CASE WHEN landing_sha IS NULL THEN NULL ELSE '' END
    WHERE bounty_id IN (SELECT id FROM bounties WHERE gone_at IS NOT NULL)`),
  db.prepare(`DELETE FROM events WHERE type IS NOT 'paid' AND bounty_id IN (SELECT id FROM bounties WHERE gone_at IS NOT NULL)`)
];

const removal = (db: Db, where: string, value: string): Statement[] => [
  keptApproval(db, where, value),
  heldPages(db, where, value),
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

/** A repository that is no longer public: all of it but the records of money and what is still owed. */
export async function purgeRepository(db: Db, name: string, now = Date.now()): Promise<void> {
  const [from, to] = [promiseKey(name), promiseKey(name, '~')];
  const [aboveFrom, aboveTo] = [aboveMaximumKey(name), aboveMaximumKey(name, '~')];
  await db.batch([
    db.prepare('DELETE FROM meta WHERE key > ? AND key < ?').bind(from, to),
    db.prepare('DELETE FROM meta WHERE key > ? AND key < ?').bind(aboveFrom, aboveTo),
    db.prepare(`DELETE FROM meta WHERE key IN (SELECT 'reward_changed/' || id FROM bounties WHERE repository = ?)`).bind(name),
    ...await claimStatements(db, 'repository = ?', name),
    ...hidden(db, 'b.repository = ?', name, now),
    ...removal(db, 'repository = ?', name),
    db.prepare('DELETE FROM repositories WHERE name = ?').bind(name)
  ]);
}

/**
 * PF74, the one rule for taking a bounty off the board; every removal goes through it. What is owed stays. `seen` says
 * what GitHub showed: an issue still 'readable' leaves an owed bounty as it was, with its locked reward; a 'gone' one is
 * kept hidden. Answers true when the bounty was removed.
 *
 * A bounty that leaves the board can come back from the same issue, so these facts outlive it: the reward first promised (PF63),
 * any payment made, and which issue it was. Without them, an edit to $0 and back would set a new reward or pay a second time,
 * and an issue elsewhere could take the id with its payments.
 */
export async function removeBounty(db: Db, id: string, seen: 'readable' | 'gone' = 'readable', now = Date.now()): Promise<boolean> {
  if (await isOwed(db, id)) {
    if (seen === 'gone') await db.batch([...await claimStatements(db, 'id = ?', id), ...hidden(db, 'b.id = ?', id, now)]);
    return false;
  }
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO meta (key, value) SELECT 'reward_promise/' || LOWER(repository) || '/' || id, CAST(amount AS TEXT) FROM bounties WHERE id = ? AND gone_at IS NULL`).bind(id),
    db.prepare(`DELETE FROM meta WHERE key = 'reward_changed/' || ?`).bind(id),
    ...await claimStatements(db, 'id = ?', id),
    ...removal(db, 'id = ?', id)
  ]);
  return true;
}
