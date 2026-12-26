// BT116: "merged" is GitHub's answer for a pull request into this bounty's branch, in this bounty's repository. A merge
// makes merge_commit_sha a commit other than the head (a merge, squash or rebase). A push that reaches the branch makes it
// the head itself: that is not a merge here, and BT56/BT67 decide that work as before. A head the posted commit already
// contains is never a solution. The poster's own merged pull request is never a solution to accept; it ends the bounty
// with nobody owed, as a close with nothing merged does. Every reader uses these functions, and they read the one list status reads.
import { gitOutcome } from './git.js';
import { apiOnce, isObject, login, pagesOnce, type GitHubReadOptions } from './gh.js';

export interface MergedPull {
  readonly n: number;
  /** The pull request's head commit, lower case. */
  readonly head: string;
  /** The commit GitHub merged it as (a commit other than the head), lower case. */
  readonly mergeCommit: string;
  readonly author: string;
  /** Whether the author is the poster. */
  readonly own: boolean;
}

export type MergedSolution = MergedPull;

const SHA = /^[a-f\d]{40}$/i;

/** The one listing of a bounty's pull requests (all states, the bounty branch as base): status, look, apply and accept all read it. */
export const bountyPullsEndpoint = (repository: string, branch: string): string => `repos/${repository}/pulls?state=all&base=${encodeURIComponent(branch)}`;

/** Whether a head GitHub reports as pushed (its merge commit is the head) is new work for the bounty; see first-sight.ts. */
export type PushedSight = (n: number, commit: string) => boolean;

/** The shared listing, read once per command. */
export const bountyPulls = (root: string, repository: string, branch: string, options: GitHubReadOptions = {}): unknown[] =>
  pagesOnce(root, bountyPullsEndpoint(repository, branch), options);

/** Whether a listed pull request is marked merged with its own head as the merge commit: the branch reached the head by a push. */
export function reachedByPush(entry: Record<string, unknown>): boolean {
  const head = isObject(entry['head']) ? entry['head']['sha'] : undefined;
  const mergeCommit = entry['merge_commit_sha'];
  return typeof entry['merged_at'] === 'string' && typeof head === 'string' && typeof mergeCommit === 'string' && head.toLowerCase() === mergeCommit.toLowerCase();
}

/** The pull requests GitHub marks merged into the branch. The posted commit is what a head must not already contain. */

function readMerged(root: string, repository: string, branch: string, poster: string, posted: string | undefined, sight?: PushedSight): MergedPull[] {
  const found: MergedPull[] = [];
  for (const entry of bountyPulls(root, repository, branch)) {
    if (!isObject(entry) || !isObject(entry['base']) || !isObject(entry['head']) || !isObject(entry['user'])) continue;
    const base = entry['base'];
    if (typeof entry['merged_at'] !== 'string' || base['ref'] !== branch || !isObject(base['repo']) || base['repo']['full_name'] !== repository) continue;
    const head = entry['head']['sha'];
    const mergeCommit = entry['merge_commit_sha'];
    if (typeof entry['number'] !== 'number' || typeof head !== 'string' || !SHA.test(head) || typeof mergeCommit !== 'string' || !SHA.test(mergeCommit)) continue;
    const headLower = head.toLowerCase();
    // A push that reached the branch: GitHub names the head itself. It is a solution only when it is new work (BT116/C).
    if (reachedByPush(entry) && !(sight !== undefined && sight(entry['number'], headLower))) continue;
    // A head the posted commit already contains is the bounty's own history, never a solution.
    if (posted !== undefined && (headLower === posted.toLowerCase() || gitOutcome(root, ['merge-base', '--is-ancestor', headLower, posted]).status === 0)) continue;
    const author = login(entry['user']['login']);
    found.push({ n: entry['number'], head: headLower, mergeCommit: mergeCommit.toLowerCase(), author, own: author.toLowerCase() === poster.toLowerCase() });
  }
  return found.sort((a, b) => a.n - b.n);
}

/** The merged solutions: merged pull requests, none of them the poster's own. Throws when GitHub cannot be read. */
export function mergedSolutions(root: string, repository: string, branch: string, poster: string, posted?: string, sight?: PushedSight): MergedPull[] {
  return readMerged(root, repository, branch, poster, posted, sight).filter(pull => !pull.own);
}

/**
 * Whether the bounty branch's tip is explained by a merge GitHub recorded: the tip is the merge commit of a merged solution,
 * and the posted commit is an ancestor of it (GitHub's compare says the tip is ahead of it). `anyMerge` also counts the
 * poster's own merged pull request: it is no solution, but removing the branch after it loses nothing the default branch has.
 */
export function branchChangeExplained(root: string, repository: string, branch: string, poster: string, postedCommit: string, tip: string | null, sight?: PushedSight, anyMerge = false): boolean {
  if (tip === null || !SHA.test(tip)) return false;
  const merged = readMerged(root, repository, branch, poster, postedCommit, sight).filter(pull => anyMerge || !pull.own);
  if (!merged.some(solution => solution.mergeCommit === tip.toLowerCase())) return false;
  const compared = apiOnce(root, `repos/${repository}/compare/${postedCommit}...${tip}`);
  return isObject(compared) && compared['status'] === 'ahead';
}

/** The words for merged solutions: "#1 is merged; its solver is owed", or "#1, #2 are merged; …". */
export function mergedWords(merged: readonly MergedPull[]): string {
  const numbers = merged.map(solution => `#${solution.n}`).join(', ');
  return merged.length === 1 ? `${numbers} is merged; its solver is owed` : `${numbers} are merged`;
}
