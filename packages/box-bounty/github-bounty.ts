// BT102: reads one bounty from GitHub and checks it. Nothing here writes: no record, no Git ref, nothing on GitHub. What it
// returns stands on its own; `rebuild.ts` is the thin part that saves it as a private record.
//
// Anyone can open an issue and copy the marker and the format block into it, so a bounty is refused unless its issue was
// opened by the account now signed in and the live bounty branch is at the commit the issue names. What GitHub is never
// trusted for: the owner's permission (this machine's settings decide), a solution (each pull request is collected through
// `answerGitHub`, with every check), and a reward another account may have touched (`editedByOther`: the owner confirms).

import { acceptanceOf } from './accept.js';
import { BountyRefused } from './errors.js';
import { readFormat } from './format.js';
import { api,invalid,isObject,pages,remoteBranchSha,signedAccount,apiOnce } from './gh.js';
import { atCommandStart, gitOutcome } from './git.js';
import { bountyIssueTitle } from './issue.js';
import { githubRemotes } from './repository.js';
import { requireRepository } from './settings.js';
import { branchChangeExplained } from './merged-solutions.js';

export type Issue = Record<string, unknown>;

/** One bounty as GitHub states it, every check passed. `ending` is null while it is open. */
export interface GitHubBounty {
  readonly id: string;
  readonly title: string;
  readonly repository: string;
  readonly account: string;
  readonly branch: string;
  readonly commit: string;
  readonly withChanges: boolean;
  /** The issue's format block cannot be read: closing and unaccepting work from the issue's marker and branch; nothing is merged. */
  readonly noBlock?: true;
  readonly createdAt: string;
  readonly postedAt: string;
  /** Null when no block states it. */
  readonly reward: number | null;
  /** An account other than the poster's edited the issue, or may have. */
  readonly editedByOther: boolean;
  readonly issue: { readonly number: number; readonly url: string; readonly title: string; readonly body: string };
  /** Null while it is open, or closed with nothing that counts as an ending (`unknown`). */
  readonly ending: Ending & { readonly at: string; readonly notHere?: true } | null;
  readonly unknown?: true;
}

const isAncestor = (root: string, older: string, newer: string): boolean =>
  gitOutcome(root, ['merge-base', '--is-ancestor', older, newer]).status === 0;

// This copy's main branch: the default branch its remote named when it was cloned, the local one before the tracked one.
export function mainBranch(root: string, repository: string): { readonly name: string; readonly refs: readonly string[] } | null {
  const remote = githubRemotes(root)?.find(candidate => candidate.address === repository.toLowerCase())?.remotes[0] ?? 'origin';
  const head = gitOutcome(root, ['symbolic-ref', '-q', '--short', `refs/remotes/${remote}/HEAD`]).stdout.trim();
  for (const name of head === '' ? ['main', 'master'] : [head.slice(remote.length + 1)]) {
    const refs = [`refs/heads/${name}`, `refs/remotes/${remote}/${name}`].filter(ref => gitOutcome(root, ['show-ref', '--verify', '--quiet', ref]).status === 0);
    if (refs.length > 0) return { name, refs };
  }
  return null;
}

/** What `rev-list` leaves out to walk only what main lacks; a copy with no main branch compares with its current one. */
export const mainHolds = (root: string, repository: string): readonly string[] => ['--not', ...mainBranch(root, repository)?.refs ?? ['HEAD']];

const EDITS = 'userContentEdits(first:100){nodes{editor{login}} pageInfo{hasNextPage}}';
const unreadHistory = (): BountyRefused => new BountyRefused('github-response-invalid', 'GitHub returned an unreadable issue history; nothing was recorded; next: check gh and rerun the same command');

/** Issues `status` asked about in one query. A query GitHub did not answer, or an issue it left out, is a failed read. */
const asked = new Map<string, unknown>();
atCommandStart(() => asked.clear());
const issueKey = (root: string, repository: string, number: number): string => `${root}\n${repository}\n${number}`;

export const forgetEdits = (root: string, repository: string, number: number): void => { asked.delete(issueKey(root, repository, number)); };

export function askEdits(root: string, repository: string, numbers: readonly number[]): void {
  const [owner, name] = repository.split('/');
  for (let from = 0; from < numbers.length; from += 100) {
    const chunk = numbers.slice(from, from + 100);
    let found: unknown = null;
    let failure = unreadHistory();
    try {
      const data = api(root, 'graphql', { query: `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${chunk.map(number => `i${number}:issue(number:${number}){${EDITS}}`).join(' ')}}}`, variables: { owner, name } });
      found = isObject(data) && isObject(data['data']) ? data['data']['repository'] : null;
    } catch (error) {
      if (!(error instanceof BountyRefused)) throw error;
      failure = error;
    }
    for (const number of chunk) asked.set(issueKey(root, repository, number), isObject(found) && isObject(found[`i${number}`]) ? found[`i${number}`] : failure);
  }
}

// An editor GitHub does not name, or more edits than one read returns, counts as another account.
export function editedByOther(root: string, repository: string, number: number, account: string): boolean {
  const [owner, name] = repository.split('/');
  let issue = asked.get(issueKey(root, repository, number));
  if (issue instanceof BountyRefused) throw issue;
  if (issue === undefined) {
    const data = api(root, 'graphql', { query: `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){issue(number:$number){${EDITS}}}}`, variables: { owner, name, number } });
    const repo = isObject(data) && isObject(data['data']) ? data['data']['repository'] : null;
    issue = isObject(repo) ? repo['issue'] : null;
  }
  if (!isObject(issue)) throw unreadHistory();
  const edits = issue['userContentEdits'];
  return !isObject(edits) || !Array.isArray(edits['nodes']) || !isObject(edits['pageInfo']) || edits['pageInfo']['hasNextPage'] !== false
    || edits['nodes'].some(edit => !isObject(edit) || !isObject(edit['editor']) || edit['editor']['login'] !== account);
}

export type Ending = { readonly stage: 'withdrawn' } | { readonly stage: 'applied'; readonly merge: string; readonly pullRequest: number | null };

export const endingUnknown = (id: string, url: string): never =>
  invalid('github-ending-unconfirmed', `the issue of ${id} is closed on GitHub, and nothing there this tool can count says how it ended; nothing was merged; next: ask the owner, ${url}`);

// How a closed issue says its bounty ended: the state in its format block, counted only while no other account edited it.
export function readEnding(body: string, edited: boolean): Ending | null {
  const block = edited ? null : readFormat(body);
  const state = block?.kind === 'present' ? block.value.state : null;
  return state?.kind === 'closed-merged' ? { stage: 'applied', merge: state.commit, pullRequest: state.pullRequest } : state?.kind === 'closed-none' ? { stage: 'withdrawn' } : null;
}

// A merge an ending names counts when it is on a local branch here or on main, above the posted commit, or when GitHub
// itself says the named pull request into the bounty's branch was merged as that commit.
function confirmMerge(root: string, id: string, repository: string, posted: string, ending: Ending): void {
  if (ending.stage !== 'applied') return;
  const { merge, pullRequest } = ending;
  const held = (): boolean => gitOutcome(root, ['for-each-ref', '--count=1', '--contains', merge, 'refs/heads/']).stdout.trim() !== ''
    || ['HEAD', ...mainBranch(root, repository)?.refs ?? []].some(ref => isAncestor(root, merge, ref));
  if (merge !== posted && (isAncestor(root, posted, merge) && held() || mergedOnGitHub(root, id, repository, pullRequest, merge))) return;
  invalid('github-ending-unconfirmed', `${id} was merged on another copy as ${merge}, which is not on any branch of this copy: not pulled here, or squashed; nothing was merged; next: git pull if it was not pulled`);
}

function mergedOnGitHub(root: string, id: string, repository: string, pullRequest: number | null, merge: string): boolean {
  if (pullRequest === null) return false;
  const pull = apiOnce(root, `repos/${repository}/pulls/${pullRequest}`);
  if (!isObject(pull) || typeof pull['merged_at'] !== 'string' || !isObject(pull['base']) || !isObject(pull['base']['repo'])) return false;
  return pull['base']['ref'] === `box-bounty/${id}` && pull['base']['repo']['full_name'] === repository
    && typeof pull['merge_commit_sha'] === 'string' && pull['merge_commit_sha'].toLowerCase() === merge.toLowerCase();
}

/** The ending a closed issue states, its merge confirmed in Git here; null when no closing word counts. */
export function endingOf(root: string, id: string, repository: string, account: string, posted: string, issue: Issue, edited?: boolean): Ending & { readonly at: string } | null {
  const ending = readEnding(String(issue['body']), edited ?? editedByOther(root, repository, Number(issue['number']), account));
  if (ending === null) return null;
  confirmMerge(root, id, repository, posted, ending);
  return { ...ending, at: closedAt(issue) };
}
// GitHub always gives a closed issue its time; without one the ending is dated as the issue, never as this read.
const closedAt = (issue: Issue): string => time(issue['closed_at']) ?? time(issue['created_at']) ?? new Date(0).toISOString();
const time = (value: unknown): string | undefined => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : undefined;

/** Every check on one issue that says it is this bounty's; refuses by name, and never records. */
export function checkBounty(root: string, id: string, issue: Issue): GitHubBounty {
  const refuse = (what: string): never => invalid('github-bounty-mismatch', `${id} was not picked up from GitHub: ${what}; nothing was recorded; next: read the issue on GitHub and ask the owner`);
  const number = issue['number'];
  const body = issue['body'];
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1 || typeof body !== 'string' || !isObject(issue['user'])) return refuse('its issue is unreadable');
  const account = signedAccount(root);
  if (issue['user']['login'] !== account) return notYours(id, number, account);
  const format = readFormat(body);
  if (format.kind !== 'present' && !body.includes(`<!-- box-bounty:${id} -->`)) return refuse(`issue ${number} carries no readable format block`);
  if (format.kind === 'present' && format.value.id !== id) return refuse(`issue ${number} names another bounty`);
  if (format.kind === 'present' && format.value.branch !== `box-bounty/${id}`) return refuse(`issue ${number} names another branch`);
  const repository = format.kind === 'present' ? format.value.repository : requireRepository(root);
  const branch = `box-bounty/${id}`;
  const commit = format.kind === 'present' ? format.value.workCommit : remoteBranchSha(root, repository, branch) ?? refuse(`issue ${number} carries no readable format block and ${branch} is gone`);
  const url = `https://github.com/${repository}/issues/${number}`;
  if (repository.toLowerCase() !== requireRepository(root).toLowerCase() || issue['html_url'] !== url) return refuse(`issue ${number} names another repository than this copy's remote`);
  const edited = editedByOther(root, repository, number, account);
  // BT105: a closed issue whose block names no ending is open bounty when the poster accepted a solution.
  // A read never refuses for how a closed bounty ended: a command about to write reads it again and confirms.
  const issueOpen = issue['state'] === 'open';
  let ending: GitHubBounty['ending'] = null;
  if (!issueOpen) {
    try { ending = endingOf(root, id, repository, account, commit, issue, edited); }
    catch (error) {
      if (!(error instanceof BountyRefused) || error.reason !== 'github-ending-unconfirmed') throw error;
      ending = { ...readEnding(body, edited)!, at: closedAt(issue), notHere: true };
    }
  }
  const accepted = !issueOpen && ending === null && acceptanceOf(root, id, repository, number, account, branch, commit) !== null;
  const unknown = !issueOpen && ending === null && !accepted;
  if (issueOpen || accepted) {
    const tip = remoteBranchSha(root, repository, branch);
    // BT116: a tip GitHub explains by a merge of a solution into this branch is not a change. An accepted bounty's branch
    // may be gone once merged; a merge then runs every check against the accepted commit.
    if (tip !== commit && !(accepted && tip === null) && !branchChangeExplained(root, repository, branch, account, commit, tip)) return invalid('github-branch-changed', `${branch} on GitHub is ${tip ?? 'gone'}, not the ${commit} its issue names; nothing was recorded; next: ask the owner`);
  }
  const prefix = bountyIssueTitle(id, '');
  const issueTitle = typeof issue['title'] === 'string' ? issue['title'] : id;
  return {
    id,
    title: (issueTitle.startsWith(prefix) ? issueTitle.slice(prefix.length) : issueTitle).replaceAll('&lt;', '<'),
    repository, account, branch, commit,
    ...(format.kind === 'present' ? { withChanges: format.value.withChanges, createdAt: format.value.createdAt, reward: format.value.reward.amount }
      : { withChanges: false, createdAt: time(issue['created_at']) ?? new Date(0).toISOString(), reward: null, noBlock: true as const }),
    postedAt: time(issue['created_at']) ?? (format.kind === 'present' ? format.value.createdAt : new Date(0).toISOString()),
    editedByOther: edited,
    issue: { number, url, title: issueTitle, body },
    ending,
    ...(unknown ? { unknown: true as const } : {})
  };
}

export const notYours = (id: string, number: number, account: string): never =>
  invalid('github-bounty-not-yours', `${account} did not post ${id} (issue ${number}); only the account that posted a bounty can finish it; next: gh auth login as that account`);

const carries = (id: string) => (entry: unknown): entry is Issue =>
  isObject(entry) && entry['pull_request'] === undefined && typeof entry['body'] === 'string' && entry['body'].includes(`<!-- box-bounty:${id} -->`);
export const openedBy = (account: string) => (entry: Issue): boolean => isObject(entry['user']) && entry['user']['login'] === account;

/** The bounty with this id among the issues the signed-in account opened, or null: no other account's issue is a bounty here. */
export function findBounty(root: string, id: string): GitHubBounty | null {
  if (!/^bt-[a-f\d]{12}$/.test(id)) return null;
  let own: Issue[];
  try { own = pages(root, `repos/${requireRepository(root)}/issues?state=all&creator=${encodeURIComponent(signedAccount(root))}`).filter(carries(id)); }
  catch (error) {
    if (!(error instanceof BountyRefused)) throw error;
    throw new BountyRefused('unknown-bounty', `no bounty ${id} — this project has no record for it, and GitHub could not be asked for one (${error.reason}); next: omakase-box status lists the bounties this project knows`);
  }
  if (own.length > 1) return invalid('github-bounty-mismatch', `${id} was not picked up from GitHub: issues ${own.map(entry => String(entry['number'])).join(', ')} all name it; nothing was recorded; next: ask the owner which one is the bounty`);
  if (own.length === 0) return null;
  return checkBounty(root, id, own[0]!);
}
