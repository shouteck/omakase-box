// The pull requests of a bounty's own branch as GitHub lists them, turned into the facts decisions.ts decides from.
// Which of them is a solution, which counts as merged and which one stands are decided there and nowhere else. A merged one
// whose merge commit is its head is `unconfirmed`: nobody merged it (its commits were pushed by hand), so it "may be
// merged" and only the poster's accept chooses it; one whose head the posted commit already contains is not named so.
import { gitOutcome } from './git.js';
import { apiOnce, invalid, isObject, login, pagesOnce, remoteBranchSha, type GitHubPublication, type GitHubReadOptions } from './gh.js';
import { choiceOf, mergedByGitHub, samePerson, type Account, type PullFacts } from './decisions.js';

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

/** The poster of a bounty: the login, and GitHub's id where this run read the issue. */
export const posterOf = (publication: Pick<GitHubPublication, 'account' | 'accountId'>): Account => ({ login: publication.account, id: publication.accountId });

const SHA = /^[a-f\d]{40}$/i;

/** The one listing of a bounty's pull requests (all states, the bounty branch as base): status, look, apply and accept all read it. */
export const bountyPullsEndpoint = (repository: string, branch: string): string => `repos/${repository}/pulls?state=all&base=${encodeURIComponent(branch)}`;

/** The shared listing, read once per command. */
export const bountyPulls = (root: string, repository: string, branch: string, options: GitHubReadOptions = {}): unknown[] =>
  pagesOnce(root, bountyPullsEndpoint(repository, branch), options);

const accountOf = (user: Record<string, unknown>): { readonly login: string; readonly id: number | null } =>
  ({ login: typeof user['login'] === 'string' ? user['login'] : '', id: typeof user['id'] === 'number' ? user['id'] : null });
const sha = (value: unknown): string | null => typeof value === 'string' && SHA.test(value) ? value.toLowerCase() : null;

/** One listed pull request as facts, with its head and merge commit; null when it names no number or no account. */
function factsOf(entry: unknown, repository: string, branch: string): (PullFacts & { readonly head: string | null; readonly mergeCommit: string | null }) | null {
  if (!isObject(entry) || !isObject(entry['user']) || typeof entry['number'] !== 'number' || typeof entry['user']['login'] !== 'string') return null;
  const base = isObject(entry['base']) ? entry['base'] : {};
  const head = isObject(entry['head']) ? sha(entry['head']['sha']) : null;
  const mergeCommit = sha(entry['merge_commit_sha']);
  const mergedAt = typeof entry['merged_at'] === 'string' ? entry['merged_at'] : null;
  return {
    number: entry['number'], author: accountOf(entry['user']),
    intoBranch: base['ref'] === branch && isObject(base['repo']) && base['repo']['full_name'] === repository,
    mergedAt, byGitHub: mergedByGitHub(mergedAt, mergeCommit, head), head, mergeCommit
  };
}

/** Every pull request of the listing as facts. */
export const pullFacts = (root: string, repository: string, branch: string): PullFacts[] =>
  bountyPulls(root, repository, branch).flatMap(entry => factsOf(entry, repository, branch) ?? []);

/** The pull requests GitHub marks merged into the branch. The posted commit is what a head pushed by hand must not already be in. */
function readMerged(root: string, repository: string, branch: string, poster: Account, posted: string | undefined): MergedPull[] {
  const found: MergedPull[] = [];
  for (const entry of bountyPulls(root, repository, branch)) {
    const pull = factsOf(entry, repository, branch);
    if (pull === null || !pull.intoBranch || pull.mergedAt === null || pull.head === null || pull.mergeCommit === null) continue;
    // Such a head is the bounty's own history: nothing to say it may be merged.
    if (!pull.byGitHub && posted !== undefined && (pull.head === posted.toLowerCase() || gitOutcome(root, ['merge-base', '--is-ancestor', pull.head, posted]).status === 0)) continue;
    found.push({ n: pull.number, head: pull.head, mergeCommit: pull.mergeCommit, author: login(pull.author.login), own: samePerson(pull.author, poster), unconfirmed: !pull.byGitHub });
  }
  return found.sort((a, b) => a.n - b.n);
}

/** The merged solutions: merged pull requests, none of them the poster's own. Throws when GitHub cannot be read. */
export function mergedSolutions(root: string, repository: string, branch: string, poster: Account, posted?: string): MergedPull[] {
  return readMerged(root, repository, branch, poster, posted).filter(pull => !pull.own);
}

/** The one solution merging alone accepts, as decisions.ts chooses it. */
export const soleMerged = (root: string, repository: string, branch: string, poster: Account, merged: readonly MergedPull[]): MergedPull | undefined => {
  const choice = choiceOf(pullFacts(root, repository, branch), poster);
  return choice.kind === 'merged' ? merged.find(pull => pull.n === choice.number) : undefined;
};

/**
 * Whether the bounty branch's tip is explained by a merge GitHub recorded: the tip is the merge commit of a merged solution,
 * and the posted commit is an ancestor of it (GitHub's compare says the tip is ahead of it). `anyMerge` also counts the
 * poster's own merged pull request: it is no solution, but removing the branch after it loses nothing the default branch has.
 */
export function branchChangeExplained(root: string, repository: string, branch: string, poster: Account, postedCommit: string, tip: string | null, anyMerge = false): boolean {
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
  if (branchChangeExplained(root, publication.repository, publication.branch, posterOf(publication), publication.commit, tip)) return;
  invalid('github-branch-changed', `${publication.branch} on the remote is ${tip ?? 'gone'}, not the ${publication.commit} this tool posted — it was changed outside the tool; ${consequence}; next: ask the owner — the remote branch was changed outside the tool`);
}
