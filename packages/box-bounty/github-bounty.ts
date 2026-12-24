// BT102: reads one bounty from GitHub and checks it. Nothing here writes: no record, no Git ref, nothing on GitHub. What it
// returns stands on its own; `rebuild.ts` is the thin part that saves it as a private record.
//
// Anyone can open an issue and copy the marker and the format block into it, so a bounty is refused unless its issue was
// opened by the account now signed in and the live bounty branch is at the commit the issue names. What GitHub is never
// trusted for: the owner's permission (this machine's settings decide), a solution (each pull request is collected through
// `answerGitHub`, with every check), and a reward another account may have touched (`editedByOther`: the owner confirms).

import { BountyRefused } from './errors.js';
import { readFormat } from './format.js';
import { api,invalid,isObject,pages,remoteBranchSha,signedAccount } from './gh.js';
import { gitOutcome } from './git.js';
import { bountyIssueTitle } from './issue.js';
import { githubRemotes } from './repository.js';
import { requireRepository } from './settings.js';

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

interface History { readonly editedByOther: boolean; readonly comments: readonly { readonly body: string; readonly by: string | null; readonly edited: boolean }[] }

// Who edited the issue, and what was written under it. An editor GitHub does not name, or more edits than one read
// returns, counts as another account: the doubt costs the owner one question, the other way costs them money.
function readHistory(root: string, repository: string, number: number, account: string): History {
  const [owner, name] = repository.split('/');
  const unreadable = (): never => invalid('github-response-invalid', 'GitHub returned an unreadable issue history; nothing was recorded; next: check gh and rerun the same command');
  const comments: History['comments'][number][] = [];
  let editedByOther = false;
  let after: string | null = null;
  for (;;) {
    const data = api(root, 'graphql', {
      query: 'query($owner:String!,$name:String!,$number:Int!,$after:String){repository(owner:$owner,name:$name){issue(number:$number){userContentEdits(first:100){nodes{editor{login}} pageInfo{hasNextPage}} comments(first:100,after:$after){edges{cursor node{body lastEditedAt author{login}}} pageInfo{hasNextPage}}}}}',
      variables: { owner, name, number, after }
    });
    const repo = isObject(data) && isObject(data['data']) ? data['data']['repository'] : null;
    const issue = isObject(repo) ? repo['issue'] : null;
    const written = isObject(issue) ? issue['comments'] : null;
    if (!isObject(issue) || !isObject(written) || !Array.isArray(written['edges']) || !isObject(written['pageInfo'])) return unreadable();
    const edits = issue['userContentEdits'];
    if (!isObject(edits) || !Array.isArray(edits['nodes']) || !isObject(edits['pageInfo']) || edits['pageInfo']['hasNextPage'] !== false
      || edits['nodes'].some(edit => !isObject(edit) || !isObject(edit['editor']) || edit['editor']['login'] !== account)) editedByOther = true;
    let last: string | null = null;
    for (const edge of written['edges']) {
      const node = isObject(edge) ? edge['node'] : null;
      if (!isObject(edge) || typeof edge['cursor'] !== 'string' || !isObject(node) || typeof node['body'] !== 'string') return unreadable();
      last = edge['cursor'];
      comments.push({ body: node['body'], by: isObject(node['author']) && typeof node['author']['login'] === 'string' ? node['author']['login'] : null, edited: node['lastEditedAt'] !== null });
    }
    if (written['pageInfo']['hasNextPage'] !== true) return { editedByOther, comments };
    if (last === null || last === after) return unreadable();
    after = last;
  }
}

export type Ending = { readonly stage: 'withdrawn' } | { readonly stage: 'rejected'; readonly reason: string } | { readonly stage: 'applied'; readonly merge: string; readonly pullRequest: number | null };

// How a closed issue says its bounty ended: the tool's own closing words, counted only from the posting account and only
// while no one else could have changed them. The format block names the pull request, so a merge is read there first.
export function readEnding(id: string, account: string, body: string, history: History): Ending | null {
  const block = history.editedByOther ? null : readFormat(body);
  const state = block?.kind === 'present' ? block.value.state : null;
  if (state?.kind === 'closed-merged') return { stage: 'applied', merge: state.commit, pullRequest: state.pullRequest };
  for (const comment of [...history.comments].reverse()) {
    if (comment.by !== account || comment.edited) continue;
    const said = /^([\s\S]*)\n\n<!-- box-bounty:(bt-[a-f\d]{12}):(apply|merged|close|reject|withdraw) -->$/.exec(comment.body);
    if (said === null || said[2] !== id) continue;
    const fact = said[1]!;
    const merge = /^Applied as commit ([a-f\d]{40})\.$/.exec(fact)?.[1] ?? /^Solution(?: #\d+)? is merged on the bounty's branch as commit ([a-f\d]{40}) /.exec(fact)?.[1];
    if (merge !== undefined) return { stage: 'applied', merge, pullRequest: Number(/pull request #(\d+)/.exec(fact)?.[1] ?? 0) || null };
    if (fact.startsWith('Rejected. Recorded reason: ')) return { stage: 'rejected', reason: fact.slice('Rejected. Recorded reason: '.length) };
    if (fact === 'Withdrawn.') return { stage: 'withdrawn' };
  }
  return state?.kind === 'closed-none' ? { stage: 'withdrawn' } : null;
}

// GitHub's word for a merge is not enough: the commit must be on this copy's current or main branch, above the posted one.
function confirmMerge(root: string, id: string, repository: string, posted: string, ending: Ending): void {
  if (ending.stage !== 'applied') return;
  const { merge } = ending;
  const branches = ['HEAD', ...mainBranch(root, repository)?.refs ?? []];
  if (merge !== posted && isAncestor(root, posted, merge) && branches.some(ref => isAncestor(root, merge, ref))) return;
  invalid('github-ending-unconfirmed', `GitHub says ${id} ended with merge ${merge}, but that commit is not on this copy's current or main branch above the posted commit; nothing was recorded or merged; next: git pull, then run the same command again; if it still says this, ask the owner where the merge was made`);
}

/** The ending a closed issue states, its merge confirmed in Git here; null when no closing word counts. */
export function endingOf(root: string, id: string, repository: string, account: string, posted: string, issue: Issue, history?: History): Ending & { readonly at: string } | null {
  const ending = readEnding(id, account, String(issue['body']), history ?? readHistory(root, repository, Number(issue['number']), account));
  if (ending === null) return null;
  confirmMerge(root, id, repository, posted, ending);
  return { ...ending, at: time(issue['closed_at']) ?? new Date().toISOString() };
}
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
  if (format.kind !== 'present') return refuse(`issue ${number} carries no readable format block`);
  const { repository, branch, workCommit: commit } = format.value;
  if (format.value.id !== id) return refuse(`issue ${number} names another bounty`);
  if (branch !== `box-bounty/${id}`) return refuse(`issue ${number} names another branch`);
  const url = `https://github.com/${repository}/issues/${number}`;
  if (repository.toLowerCase() !== requireRepository(root).toLowerCase() || issue['html_url'] !== url) return refuse(`issue ${number} names another repository than this copy's remote`);
  const history = readHistory(root, repository, number, account);
  const open = issue['state'] === 'open';
  const ending = open ? null : endingOf(root, id, repository, account, commit, issue, history);
  if (!open && ending === null) return invalid('github-ending-unconfirmed', `the issue of ${id} is closed on GitHub, but the account that posted it left no closing word this tool can count; nothing was recorded; next: read ${url}, and ask the owner whether the bounty continues`);
  if (open) {
    const tip = remoteBranchSha(root, repository, branch);
    if (tip !== commit) return invalid('github-branch-changed', `${branch} on GitHub is ${tip ?? 'gone'}, not the ${commit} its issue names; nothing was recorded; next: ask the owner — the branch or the issue was changed outside the tool`);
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
    editedByOther: history.editedByOther,
    issue: { number, url, title: issueTitle, body },
    ending
  };
}

const notYours = (id: string, number: number, account: string): never =>
  invalid('github-bounty-not-yours', `issue ${number} names ${id}, but ${account}, the GitHub account signed in here, did not open it; nothing was read from it or recorded; next: sign in with gh auth login as the account that posted the bounty, or treat the issue as a stranger's`);

const carries = (id: string) => (entry: unknown): entry is Issue =>
  isObject(entry) && entry['pull_request'] === undefined && typeof entry['body'] === 'string' && entry['body'].includes(`<!-- box-bounty:${id} -->`);
export const openedBy = (account: string) => (entry: Issue): boolean => isObject(entry['user']) && entry['user']['login'] === account;

/** The bounty with this id, or null when GitHub carries no issue for it. The label finds it; an issue
    that lost its label is looked for among the account's own. */
export function findBounty(root: string, id: string): GitHubBounty | null {
  if (!/^bt-[a-f\d]{12}$/.test(id)) return null;
  let own: Issue[];
  let others: Issue[];
  let account: string;
  try {
    const repository = requireRepository(root);
    account = signedAccount(root);
    const labelled = pages(root, `repos/${repository}/issues?state=all&labels=box-bounty`).filter(carries(id));
    own = labelled.filter(openedBy(account));
    others = labelled.filter(entry => !openedBy(account)(entry));
    if (own.length === 0) own = pages(root, `repos/${repository}/issues?state=all&creator=${encodeURIComponent(account)}`).filter(carries(id)).filter(openedBy(account));
  } catch (error) {
    if (!(error instanceof BountyRefused)) throw error;
    throw new BountyRefused('unknown-bounty', `no bounty ${id} — this project has no record for it, and GitHub could not be asked for one (${error.reason}); next: omakase-box status lists the bounties this project knows`);
  }
  if (own.length > 1) return invalid('github-bounty-mismatch', `${id} was not picked up from GitHub: issues ${own.map(entry => String(entry['number'])).join(', ')} all name it; nothing was recorded; next: ask the owner which one is the bounty`);
  if (own.length === 0) return others.length === 0 ? null : notYours(id, Number(others[0]!['number']), account);
  return checkBounty(root, id, own[0]!);
}
