// Which merged pull requests of a bounty are its solutions is decided by the module the tool uses too
// (box-bounty/decisions.ts). Here the board's rows are turned into its facts; countsSql() is the same rule for queries
// (tests/platform/s10-merge.test.ts reads both from the same rows).
//
// Real GitHub, 29 December 2026: a rebase, a merge commit and a squash each give a merge commit other than the head; a push
// by hand gives the head itself; the list endpoint and the single pull request agree.
import { countsAsMerged, samePerson, type PullFacts } from '../../box-bounty/decisions.js';

/** `pushed`, the one stored fact: 0 merged by GitHub, 1 anything else marked merged (an unreadable merge commit or head
 *  included), null not merged or not read yet, which counts for nothing. */
export type MergeRow = { author: string; author_id?: number | null; pushed?: number | null };

/** A stored row as facts. The board reads only the pull requests into the bounty's own branch. */
export const pullFacts = (row: MergeRow & { number: number; merged_at: string | null }): PullFacts =>
  ({ number: row.number, author: { login: row.author, id: row.author_id }, intoBranch: true, mergedAt: row.merged_at, byGitHub: row.pushed === 0 });

export const isOwn = (pull: Pick<MergeRow, 'author' | 'author_id'>, poster: string, posterId?: number | null): boolean =>
  samePerson({ login: pull.author, id: pull.author_id }, { login: poster, id: posterId });

export const counts = (pull: MergeRow, poster: string, posterId?: number | null): boolean =>
  countsAsMerged({ author: { login: pull.author, id: pull.author_id }, intoBranch: true, byGitHub: pull.pushed === 0 }, { login: poster, id: posterId });

/** counts() as a condition on a pull_requests row. */
export function countsSql(alias = ''): string {
  const p = alias === '' ? 'pull_requests' : alias;
  return `${p}.state = 'merged' AND ${p}.pushed IS 0 AND NOT EXISTS (SELECT 1 FROM bounties own WHERE own.id = ${p}.bounty_id
    AND CASE WHEN own.poster_id IS NOT NULL AND ${p}.author_id IS NOT NULL THEN own.poster_id = ${p}.author_id ELSE own.poster = ${p}.author COLLATE NOCASE END)`;
}
