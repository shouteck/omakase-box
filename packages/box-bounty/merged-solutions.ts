// The one rule for a pull request into this bounty's own branch, in this bounty's repository, not by the poster.
// GitHub says merged and the merge commit is not the head: a solution, accepted on its own when it is the only one.
// GitHub says merged and the merge commit is the head: `unconfirmed` — nobody merged it (its commits were pushed by hand),
// so only the poster's accept chooses it. A head the posted commit already contains is never a solution. The poster's own merged pull request is
// never a solution to accept. Every reader uses these functions, and they read the one list status reads.
import { gitOutcome } from './git.js';
import { apiOnce, invalid, isObject, login, pagesOnce, remoteBranchSha, type GitHubPublication, type GitHubReadOptions } from './gh.js';

export interface MergedPull {
  readonly n: number;
  /** The pull request's head commit, lower case. */
  readonly head: string;
  /** The commit GitHub names as the merge, lower case. */
  readonly mergeCommit: string;
  readonly author: string;
  /** Whether the author is the poster. */
  readonly own: boolean;
  /** GitHub names the head itself as the merge commit: it may be merged. */
  readonly unconfirmed: boolean;
}

export type MergedSolution = MergedPull;

const SHA = /^[a-f\d]{40}$/i;

/** The one listing of a bounty's pull requests (all states, the bounty branch as base): status, look, apply and accept all read it. */
export const bountyPullsEndpoint = (repository: string, branch: string): string => `repos/${repository}/pulls?state=all&base=${encodeURIComponent(branch)}`;

/** The shared listing, read once per command. */
export const bountyPulls = (root: string, repository: string, branch: string, options: GitHubReadOptions = {}): unknown[] =>
  pagesOnce(root, bountyPullsEndpoint(repository, branch), options);

/** The pull requests GitHub marks merged into the branch. The posted commit is what a head must not already contain. */
function readMerged(root: string, repository: string, branch: string, poster: string, posted: string | undefined): MergedPull[] {
  const found: MergedPull[] = [];
  for (const entry of bountyPulls(root, repository, branch)) {
    if (!isObject(entry) || !isObject(entry['base']) || !isObject(entry['head']) || !isObject(entry['user'])) continue;
    const base = entry['base'];
    if (typeof entry['merged_at'] !== 'string' || base['ref'] !== branch || !isObject(base['repo']) || base['repo']['full_name'] !== repository) continue;
    const head = entry['head']['sha'];
    const mergeCommit = entry['merge_commit_sha'];
    if (typeof entry['number'] !== 'number' || typeof head !== 'string' || !SHA.test(head) || typeof mergeCommit !== 'string' || !SHA.test(mergeCommit)) continue;
    const headLower = head.toLowerCase();
    // A head the posted commit already contains is the bounty's own history, never a solution.
    if (posted !== undefined && (headLower === posted.toLowerCase() || gitOutcome(root, ['merge-base', '--is-ancestor', headLower, posted]).status === 0)) continue;
    const author = login(entry['user']['login']);
    found.push({ n: entry['number'], head: headLower, mergeCommit: mergeCommit.toLowerCase(), author, own: author.toLowerCase() === poster.toLowerCase(), unconfirmed: headLower === mergeCommit.toLowerCase() });
  }
  return found.sort((a, b) => a.n - b.n);
}

/** The merged solutions: merged pull requests, none of them the poster's own. Throws when GitHub cannot be read. */
export function mergedSolutions(root: string, repository: string, branch: string, poster: string, posted?: string): MergedPull[] {
  return readMerged(root, repository, branch, poster, posted).filter(pull => !pull.own);
}

/** The one solution merging alone accepts: a single merge. A pushed-by-hand one was merged by nobody and is not counted. */
export const soleMerged = (merged: readonly MergedPull[]): MergedPull | undefined => {
  const real = merged.filter(pull => !pull.unconfirmed);
  return real.length === 1 ? real[0] : undefined;
};

/**
 * Whether the bounty branch's tip is explained by a merge GitHub recorded: the tip is the merge commit of a merged solution,
 * and the posted commit is an ancestor of it (GitHub's compare says the tip is ahead of it). `anyMerge` also counts the
 * poster's own merged pull request: it is no solution, but removing the branch after it loses nothing the default branch has.
 */
export function branchChangeExplained(root: string, repository: string, branch: string, poster: string, postedCommit: string, tip: string | null, anyMerge = false): boolean {
  if (tip === null || !SHA.test(tip)) return false;
  const merged = readMerged(root, repository, branch, poster, postedCommit).filter(pull => anyMerge || !pull.own);
  if (!merged.some(solution => solution.mergeCommit === tip.toLowerCase())) return false;
  const compared = apiOnce(root, `repos/${repository}/compare/${postedCommit}...${tip}`);
  return isObject(compared) && compared['status'] === 'ahead';
}

/** The words for merged solutions: "#1 is merged; its solver is owed", "#1 may be merged; …", or "#1, #2 are merged". */
export function mergedWords(merged: readonly MergedPull[]): string {
  const numbers = merged.map(solution => `#${solution.n}`).join(', ');
  if (merged.length > 1) return `${numbers} are merged`;
  return merged[0]?.unconfirmed === true ? `${numbers} may be merged; accept it if it is the solution` : `${numbers} is merged; its solver is owed`;
}

/**
 * The bounty branch still points at the posted commit, asked from the remote now. BT116: a tip that is the merge commit
 * of a pull request GitHub merged into this branch explains the change. With the head accepted, a tip that is that head
 * (this tool pushed it) or a removed branch is explained; a closed bounty's branch is removed.
 */
export function requireBranchUnchanged(root: string, publication: GitHubPublication, allowed: { readonly accepted?: string | undefined; readonly closed: boolean }, consequence: string): void {
  const tip = remoteBranchSha(root, publication.repository, publication.branch);
  if (tip === publication.commit || (tip === null && (allowed.accepted !== undefined || allowed.closed)) || (tip !== null && tip === allowed.accepted)) return;
  if (branchChangeExplained(root, publication.repository, publication.branch, publication.account, publication.commit, tip)) return;
  invalid('github-branch-changed', `${publication.branch} on the remote is ${tip ?? 'gone'}, not the ${publication.commit} this tool posted — it was changed outside the tool; ${consequence}; next: ask the owner — the remote branch was changed outside the tool`);
}
