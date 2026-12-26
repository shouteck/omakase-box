// BT102: reads one bounty from GitHub and checks it. Nothing here writes: no record, no Git ref, nothing on GitHub. What it
// returns stands on its own; `rebuild.ts` is the thin part that saves it as a private record.
//
// Anyone can open an issue and copy the marker and the format block into it, so a bounty is refused unless its issue was
// opened by the account now signed in and the live bounty branch is at the commit the issue names. What GitHub is never
// trusted for: the owner's permission (this machine's settings decide), a solution (each pull request is collected through
// `answerGitHub`, with every check), and a reward another account may have touched (`editedByOther`: the owner confirms).

import { acceptanceOf, acceptedMergeCommit } from './accept.js';
import { BountyRefused } from './errors.js';
import { readFormat } from './format.js';
import { api,invalid,isObject,pages,remoteBranchSha,signedAccount } from './gh.js';
import { gitOutcome } from './git.js';
import { bountyIssueTitle } from './issue.js';
import { githubRemotes } from './repository.js';
import { requireRepository } from './settings.js';
import { branchChangeExplained, type PushedSight } from './merged-solutions.js';
import { newWorkOf } from './first-sight.js';
import { readStored, sharedRead } from './store.js';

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
  readonly createdAt: string;
  readonly postedAt: string;
  readonly reward: number;
  /** An account other than the poster's edited the issue, or may have. */
  readonly editedByOther: boolean;
  readonly issue: { readonly number: number; readonly url: string; readonly title: string; readonly body: string };
  readonly ending: Ending & { readonly at: string } | null;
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

// An editor GitHub does not name, or more edits than one read returns, counts as another account.
export function editedByOther(root: string, repository: string, number: number, account: string): boolean {
  const [owner, name] = repository.split('/');
  const data = api(root, 'graphql', { query: 'query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){issue(number:$number){userContentEdits(first:100){nodes{editor{login}} pageInfo{hasNextPage}}}}}', variables: { owner, name, number } });
  const repo = isObject(data) && isObject(data['data']) ? data['data']['repository'] : null;
  const issue = isObject(repo) ? repo['issue'] : null;
  if (!isObject(issue)) return invalid('github-response-invalid', 'GitHub returned an unreadable issue history; nothing was recorded; next: check gh and rerun the same command');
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

// GitHub's word for a merge is not enough: the commit must be on this copy's current or main branch, above the posted one.
function confirmMerge(root: string, id: string, repository: string, posted: string, ending: Ending): void {
  if (ending.stage !== 'applied') return;
  const { merge } = ending;
  const branches = ['HEAD', ...mainBranch(root, repository)?.refs ?? []];
  if (merge !== posted && isAncestor(root, posted, merge) && branches.some(ref => isAncestor(root, merge, ref))) return;
  invalid('github-ending-unconfirmed', `${id} was merged on another copy as ${merge}, which is not on this copy's current or main branch: not pulled here, or squashed; nothing was merged; next: git pull if it was not pulled`);
}

/** The ending a closed issue states, its merge confirmed in Git here; null when no closing word counts. */
export function endingOf(root: string, id: string, repository: string, account: string, posted: string, issue: Issue, edited?: boolean): Ending & { readonly at: string } | null {
  const ending = readEnding(String(issue['body']), edited ?? editedByOther(root, repository, Number(issue['number']), account));
  if (ending === null) return null;
  confirmMerge(root, id, repository, posted, ending);
  return { ...ending, at: time(issue['closed_at']) ?? new Date().toISOString() };
}
const time = (value: unknown): string | undefined => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : undefined;

/** BT107: a standing accept whose pull request GitHub says is merged ends the bounty as accepted and merged, whatever the block says. */
export function mergedAcceptEnding(root: string, id: string, repository: string, number: number, poster: string, branch: string, posted: string, sight?: PushedSight): Ending | null {
  const standing = acceptanceOf(root, id, repository, number, poster, branch, posted, sight);
  if (standing === null) return null;
  const merge = acceptedMergeCommit(root, repository, standing.n);
  return merge === null ? null : { stage: 'applied', merge, pullRequest: standing.n };
}

/** Every check on one issue that says it is this bounty's; refuses by name, and never records. */
export function checkBounty(root: string, id: string, issue: Issue): GitHubBounty {
  const refuse = (what: string): never => invalid('github-bounty-mismatch', `${id} was not picked up from GitHub: ${what}; nothing was recorded; next: read the issue on GitHub and ask the owner`);
  const number = issue['number'];
  const body = issue['body'];
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1 || typeof body !== 'string' || !isObject(issue['user'])) return refuse('its issue is unreadable');
  const account = signedAccount(root);
  if (issue['user']['login'] !== account) return notYours(id, number, account);
  const format = readFormat(body);
  if (format.kind !== 'present') return refuse(`issue ${number} carries no readable format block`);
  const { repository, branch, workCommit: commit } = format.value;
  if (format.value.id !== id) return refuse(`issue ${number} names another bounty`);
  if (branch !== `box-bounty/${id}`) return refuse(`issue ${number} names another branch`);
  const url = `https://github.com/${repository}/issues/${number}`;
  if (repository.toLowerCase() !== requireRepository(root).toLowerCase() || issue['html_url'] !== url) return refuse(`issue ${number} names another repository than this copy's remote`);
  const edited = editedByOther(root, repository, number, account);
  // BT105: a closed issue whose block names no ending is open bounty when the poster accepted a solution; otherwise it is unexplained.
  const issueOpen = issue['state'] === 'open';
  // What this copy, or the shared notes, already keep about pushed heads. Read from the store: loading the record would rebuild it from here.
  const kept = readStored(root, id).record ?? sharedRead(root, id);
  const sight = kept?.github === undefined ? undefined : newWorkOf(root, kept);
  const acceptedEnd = issueOpen ? null : mergedAcceptEnding(root, id, repository, number, account, branch, commit, sight);
  const endingRead = issueOpen ? null : endingOf(root, id, repository, account, commit, issue, edited) ?? (acceptedEnd === null ? null : { ...acceptedEnd, at: time(issue['closed_at']) ?? new Date().toISOString() });
  const open = issueOpen || (endingRead === null && acceptanceOf(root, id, repository, number, account, branch, commit, sight) !== null);
  const ending = open ? null : endingRead;
  if (!open && ending === null) return endingUnknown(id, url);
  if (open) {
    const tip = remoteBranchSha(root, repository, branch);
    // BT116: a tip GitHub explains by a merge of a solution into this branch is not a change.
    if (tip !== commit && !branchChangeExplained(root, repository, branch, account, commit, tip, sight)) return invalid('github-branch-changed', `${branch} on GitHub is ${tip ?? 'gone'}, not the ${commit} its issue names; nothing was recorded; next: ask the owner`);
  }
  const prefix = bountyIssueTitle(id, '');
  const issueTitle = typeof issue['title'] === 'string' ? issue['title'] : id;
  return {
    id,
    title: (issueTitle.startsWith(prefix) ? issueTitle.slice(prefix.length) : issueTitle).replaceAll('&lt;', '<'),
    repository, account, branch, commit,
    withChanges: format.value.withChanges,
    createdAt: format.value.createdAt,
    postedAt: time(issue['created_at']) ?? format.value.createdAt,
    reward: format.value.reward.amount,
    editedByOther: edited,
    issue: { number, url, title: issueTitle, body },
    ending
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
