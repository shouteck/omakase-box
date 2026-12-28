// Which merged pull requests of a bounty are its solutions is decided here and nowhere else: counts() for the page and the
// charge, countsSql() the same rule for queries (tests/platform/s10-merge.test.ts reads both from the same rows).
//
// Real GitHub, 29 December 2026: a rebase, a merge commit and a squash each give a merge commit other than the head; a push
// by hand gives the head itself; the list endpoint and the single pull request agree. So a pull request counts when GitHub
// marks it merged, its merge commit is readable and is not its own head, and its author is not the poster.

/** `pushed`, the one stored fact: 0 merged by GitHub, 1 anything else marked merged (an unreadable merge commit or head
 *  included), null not merged or not read yet, which counts for nothing. */
export type MergeRow = { author: string; author_id?: number | null; pushed?: number | null };

export const isOwn = (pull: Pick<MergeRow, 'author' | 'author_id'>, poster: string, posterId?: number | null): boolean =>
  (posterId != null && pull.author_id === posterId) || pull.author.toLowerCase() === poster.toLowerCase();

export const counts = (pull: MergeRow, poster: string, posterId?: number | null): boolean =>
  pull.pushed === 0 && !isOwn(pull, poster, posterId);

/** counts() as a condition on a pull_requests row. */
export function countsSql(alias = ''): string {
  const p = alias === '' ? 'pull_requests' : alias;
  return `${p}.state = 'merged' AND ${p}.pushed IS 0 AND NOT EXISTS (SELECT 1 FROM bounties own WHERE own.id = ${p}.bounty_id AND (COALESCE(own.poster_id = ${p}.author_id, 0) OR own.poster = ${p}.author COLLATE NOCASE))`;
}
