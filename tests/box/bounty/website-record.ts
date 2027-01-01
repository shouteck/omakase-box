// What the stand-in website answers for one bounty: the bounty it lists, and its record once it is told of an accept.
import { loadRecord } from '../../../packages/box-bounty/index.js';

/** How the website names this bounty: its id, and this very issue by repository and number. */
export function websiteNames(repo: string, id: string) {
  const { repository, issue } = loadRecord(repo, id).github!;
  return { id, repository: { name: repository }, links: { issue: `https://github.com/${repository}/issues/${issue!.number}` } };
}

/** The website's record that solution `n` by `author` is accepted at `commit`. */
export const websiteHolds = (n: number, commit: string, author: string) =>
  ({ accepted: { pull_request: n, commit, author, at: '2026-11-05T01:00:00.000Z' } });

/** The stand-in's routes before an accept: the bounty listed, and the telling of the accept answered with the record. */
export const acceptRoutes = (id: string, bounty: Record<string, unknown>, record: Record<string, unknown>) => ({
  [`/bounties/${id}.json`]: { status: 200, body: { bounty } },
  [`/api/bounties/${id}/acceptance`]: { status: 200, body: { bounty: { ...bounty, ...record } } }
});
