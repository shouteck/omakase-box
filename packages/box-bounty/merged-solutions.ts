// BT116: "merged" is GitHub's own answer for a pull request. A solution counts as merged when GitHub marks its pull request
// merged, its base branch is this bounty's branch, and the base repository is this bounty's repository. Its merge commit is
// merge_commit_sha, which squash and rebase merges set too. Nothing else decides it: not the default branch, not when this
// computer first saw the pull request, and not a comment. Every reader uses these functions.
import { BountyRefused } from './errors.js';
import { api, isObject, login, pages } from './gh.js';

export interface MergedSolution {
  readonly n: number;
  /** The pull request's head commit (the solution), lower case. */
  readonly head: string;
  /** The commit GitHub merged the pull request as, lower case. */
  readonly mergeCommit: string;
  /** The pull request's author as GitHub names them. */
  readonly author: string;
  /** Whether the author is the poster: the poster's own change, which nobody is owed for. */
  readonly own: boolean;
}

const SHA = /^[a-f\d]{40}$/i;

/** Every pull request GitHub marks merged into `branch` in `repository`, lowest number first. Throws when GitHub cannot be read. */
export function mergedSolutions(root: string, repository: string, branch: string, poster: string): MergedSolution[] {
  const found: MergedSolution[] = [];
  for (const entry of pages(root, `repos/${repository}/pulls?state=closed&base=${encodeURIComponent(branch)}`)) {
    if (!isObject(entry) || !isObject(entry['base']) || !isObject(entry['head']) || !isObject(entry['user'])) continue;
    const base = entry['base'];
    if (typeof entry['merged_at'] !== 'string' || base['ref'] !== branch || !isObject(base['repo']) || base['repo']['full_name'] !== repository) continue;
    const head = entry['head']['sha'];
    const mergeCommit = entry['merge_commit_sha'];
    if (typeof entry['number'] !== 'number' || typeof head !== 'string' || !SHA.test(head) || typeof mergeCommit !== 'string' || !SHA.test(mergeCommit)) continue;
    const author = login(entry['user']['login']);
    found.push({ n: entry['number'], head: head.toLowerCase(), mergeCommit: mergeCommit.toLowerCase(), author, own: author.toLowerCase() === poster.toLowerCase() });
  }
  return found.sort((a, b) => a.n - b.n);
}

/**
 * Whether the bounty branch's tip is explained by a merge GitHub recorded: the tip is the merge commit of a pull request
 * merged into this branch, and the posted commit is an ancestor of it (GitHub's compare says the tip is ahead of it).
 */
export function branchChangeExplained(root: string, repository: string, branch: string, poster: string, postedCommit: string, tip: string | null): boolean {
  if (tip === null || !SHA.test(tip)) return false;
  const merged = mergedSolutions(root, repository, branch, poster);
  if (!merged.some(solution => solution.mergeCommit === tip.toLowerCase())) return false;
  const compared = api(root, `repos/${repository}/compare/${postedCommit}...${tip}`);
  return isObject(compared) && compared['status'] === 'ahead';
}

/** The merged solutions whose work the default branch does not contain: the solution's head, which a merge into the default branch also carries. */
export function unlandedMerges(root: string, repository: string, merged: readonly MergedSolution[]): MergedSolution[] {
  if (merged.length === 0) return [];
  const info = api(root, `repos/${repository}`);
  const defaultBranch = isObject(info) && typeof info['default_branch'] === 'string' ? info['default_branch'] : null;
  if (defaultBranch === null) throw new BountyRefused('github-response-invalid', 'GitHub returned an unreadable repository; nothing was written; next: check gh and run the same command again');
  return merged.filter(solution => {
    const compared = api(root, `repos/${repository}/compare/${defaultBranch}...${solution.head}`);
    const status = isObject(compared) ? compared['status'] : undefined;
    return status !== 'behind' && status !== 'identical';
  });
}

/** The words for merged solutions: "#1 is merged; its solver is owed", or "#1, #2 are merged; …". */
export function mergedWords(merged: readonly MergedSolution[]): string {
  const numbers = merged.map(solution => `#${solution.n}`).join(', ');
  const owed = merged.some(solution => !solution.own);
  return `${numbers} ${merged.length === 1 ? 'is' : 'are'} merged; ${owed ? 'its solver is owed' : 'nobody is owed'}`;
}
