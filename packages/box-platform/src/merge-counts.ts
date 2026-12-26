// A merge into the bounty branch counts. Which merged pull requests of a bounty are its solutions is decided here and
// nowhere else: countMerges() for the page and the charge, landedSql() the same rule for queries (tests/platform/s10.test.ts
// reads both from the same rows). Listed bounties keep their own rule: merged, and confirmed on the default branch.

/** The stored facts of a merged pull request. In pushed_new, 2 means GitHub cannot compare. */
export type MergeRow = {
  author: string; author_id?: number | null; merged_at: string; on_default: number | null; landing_sha?: string | null;
  head_on_default_at_sight?: number | null; pushed?: number | null; pushed_new?: number | null;
};

export type Verdict = 'counts' | 'decides' | 'unknown' | 'never';

export function verdictOf(pull: Pick<MergeRow, 'pushed' | 'pushed_new' | 'head_on_default_at_sight'>): Verdict {
  if (pull.head_on_default_at_sight === 1) return 'never';
  if (pull.pushed === 0) return 'counts';
  if (pull.pushed !== 1) return 'unknown';
  if (pull.pushed_new === 0) return 'never';
  if (pull.pushed_new === 2) return 'decides';
  if (pull.pushed_new !== 1) return 'unknown';
  return pull.head_on_default_at_sight === 0 ? 'counts' : 'decides';
}

/** The rule before this one, kept for what was merged before `merge_counts_since`, and for listed bounties. */
const onDefault = (pull: MergeRow): boolean => (pull.on_default === 1 || pull.landing_sha != null) && pull.head_on_default_at_sight !== 1;

export const isOwn = (pull: Pick<MergeRow, 'author' | 'author_id'>, poster: string, posterId?: number | null): boolean =>
  (posterId != null && pull.author_id === posterId) || pull.author.toLowerCase() === poster.toLowerCase();

export type MergeContext = {
  listed: boolean; poster: string; posterId?: number | null | undefined;
  /** When this rule arrived on this board. Null: everything counts as merged before it. */
  since: string | null;
  /** A payment is recorded, taken or under way: what it was paid on does not move. */
  kept: boolean;
  /** The older rule could not tell yet (a commented bounty with a landing unread), so it picks nothing to charge. */
  oldBlocked?: boolean;
};

/** `confirm`: one solution, and only the poster can say it is one. `auto` false: merged before this rule and the older one did not pick it. */
export type Counted<T> = T & { confirm?: boolean; auto?: boolean };

const isNew = (pull: MergeRow, since: string | null): boolean => since !== null && Date.parse(pull.merged_at) >= Date.parse(since);

/** The solutions among a bounty's merged pull requests. */
export function countMerges<T extends MergeRow>(merged: readonly T[], context: MergeContext): Counted<T>[] {
  const old = merged.filter(onDefault);
  if (context.listed) return old;
  const mayCharge = (pull: T): boolean => isNew(pull, context.since) || (context.oldBlocked !== true && old.length === 1 && old[0] === pull);
  if (context.kept && old.some(pull => !isNew(pull, context.since))) return old.map(pull => ({ ...pull, auto: mayCharge(pull) }));
  const others = merged.filter(pull => !isOwn(pull, context.poster, context.posterId)).map(pull => ({ pull, verdict: verdictOf(pull) }));
  // One that is not read yet may be a solution: nothing is said to be owed, and nothing is charged, until it is.
  if (others.some(entry => entry.verdict === 'unknown')) return [];
  const solutions = others.filter(entry => entry.verdict !== 'never');
  return solutions.map(({ pull, verdict }) => ({ ...pull, confirm: solutions.length === 1 && verdict === 'decides', auto: mayCharge(pull) }));
}

export const SINCE = `(SELECT value FROM meta WHERE key = 'merge_counts_since')`;
/** A payment record, or a charge that took money or may be taking it. `id` is SQL. */
export const KEPT = (id: string): string => `(EXISTS (SELECT 1 FROM events WHERE bounty_id = ${id} AND type = 'paid' AND withdrawn = 0) OR EXISTS (SELECT 1 FROM paid_clicks WHERE bounty_id = ${id} AND withdrawn = 0) OR EXISTS (SELECT 1 FROM charges WHERE bounty_id = ${id} AND state IN ('paid', 'refunded', 'disputed', 'charging', 'owner-paying', 'owner-must-authenticate')))`;

const oldSql = (p: string): string => `(${p}.on_default = 1 OR ${p}.landing_sha IS NOT NULL) AND COALESCE(${p}.head_on_default_at_sight, 0) != 1`;
const verdictSql = (p: string): string => `CASE WHEN ${p}.head_on_default_at_sight = 1 THEN 'never' WHEN ${p}.pushed = 0 THEN 'counts' WHEN ${p}.pushed IS NOT 1 THEN 'unknown'
  WHEN ${p}.pushed_new = 0 THEN 'never' WHEN ${p}.pushed_new = 2 THEN 'decides' WHEN ${p}.pushed_new IS NOT 1 THEN 'unknown' WHEN ${p}.head_on_default_at_sight = 0 THEN 'counts' ELSE 'decides' END`;
const ownSql = (p: string): string => `EXISTS (SELECT 1 FROM bounties own WHERE own.id = ${p}.bounty_id AND (COALESCE(own.poster_id = ${p}.author_id, 0) OR own.poster = ${p}.author COLLATE NOCASE))`;

/**
 * countMerges as a condition on a pull_requests row. `set`: every solution, those only the poster can confirm included.
 * `counts`: only those that are solutions without anyone's word.
 */
export function landedSql(alias = '', which: 'set' | 'counts' = 'set'): string {
  const p = alias === '' ? 'pull_requests' : alias;
  const frozen = `(${KEPT(`${p}.bounty_id`)} AND EXISTS (SELECT 1 FROM pull_requests f WHERE f.bounty_id = ${p}.bounty_id AND f.state = 'merged' AND ${oldSql('f')} AND NOT COALESCE(julianday(f.merged_at) >= julianday(${SINCE}), 0)))`;
  return `${p}.state = 'merged' AND CASE WHEN EXISTS (SELECT 1 FROM bounties l WHERE l.id = ${p}.bounty_id AND l.source = 'listed') OR ${frozen} THEN ${oldSql(p)}
    ELSE NOT ${ownSql(p)} AND (${verdictSql(p)}) IN (${which === 'set' ? `'counts', 'decides'` : `'counts'`})
      AND NOT EXISTS (SELECT 1 FROM pull_requests u WHERE u.bounty_id = ${p}.bounty_id AND u.state = 'merged' AND NOT ${ownSql('u')} AND (${verdictSql('u')}) = 'unknown') END`;
}
