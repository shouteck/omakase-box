// BT102: any copy of a project can finish a bounty by reading GitHub. `github-bounty.ts` reads and checks it; this file
// turns the result into a record held by this process, so every command runs its one code path.

import { BountyRefused } from './errors.js';
import { api,isObject,invalid,pages,remoteGit,signedAccount,type GitHubPublication } from './gh.js';
import { atCommandStart,gitOutcome } from './git.js';
import { bountyIssueTitle } from './issue.js';
import { checkBounty,findBounty,openedBy,type GitHubBounty,type Issue,askEdits,mainBranch } from './github-bounty.js';
import { emitMergeNotice,plainLine,showPath } from './notice.js';
import { saveRecord,setRecordRebuilder } from './record.js';
import type { BountyRecord } from './record.js';
import { requireRepository } from './repository.js';
import { readStored } from './keep.js';

// The commits a merge brings in that `look` does not show: beneath the posted one, on neither the current nor the main branch.
const BENEATH_SHOWN = 20;
export function beneath(root: string, record: BountyRecord): string | null {
  const publication = record.github;
  if (publication.state !== 'posted') return null;
  const listed = gitOutcome(root, ['log', '--format=%H %s', publication.commit, '--not', 'HEAD', ...mainBranch(root, publication.repository)?.refs ?? []]);
  if (listed.status !== 0) return `commits beneath ${publication.commit.slice(0, 12)} that could not be compared with this copy's main branch`;
  const commits = listed.stdout.split('\n').filter(line => line !== '');
  if (commits.length === 0) return null;
  return `${commits.length} commit(s) this copy's main branch lacks, beneath the posted commit: ${commits.slice(0, BENEATH_SHOWN).map(line => `${line.slice(0, 12)} ${showPath(line.slice(41))}`).join(', ')}${commits.length > BENEATH_SHOWN ? `, and ${commits.length - BENEATH_SHOWN} more` : ''}`;
}

// Once per process: the command that rebuilds a record can be the `look` that follows.
const beneathSaid = new Set<string>();
export function sayBeneath(root: string, record: BountyRecord): void {
  const lacking = beneathSaid.has(`${root} ${record.id}`) ? null : beneath(root, record);
  beneathSaid.add(`${root} ${record.id}`);
  if (lacking !== null) emitMergeNotice(`${record.id} — look does not show ${lacking}`);
}

// The posted commit, fetched when this copy lacks it. A closed bounty's branch may be gone, so there it is only tried.
function fetchPostedCommit(root: string, repository: string, branch: string, commit: string, open: boolean): void {
  const held = (): boolean => gitOutcome(root, ['cat-file', '-e', `${commit}^{commit}`]).status === 0;
  if (held()) return;
  try { remoteGit(root, repository, ['fetch', '--no-tags', '--no-recurse-submodules', `refs/heads/${branch}`]); }
  catch (error) { if (open || !(error instanceof BountyRefused)) throw error; }
  if (open && !held()) invalid('github-branch-changed', `${branch} moved while it was read; nothing was recorded; next: rerun the same command`);
}

/** A bounty read from GitHub as a record of this process. */
export function saveBounty(root: string, found: GitHubBounty): BountyRecord {
  const { id, repository, account, branch, commit, issue } = found;
  const open = issue.state === 'open';
  fetchPostedCommit(root, repository, branch, commit, open);
  const publication: GitHubPublication = {
    repository,
    account,
    ...(found.accountId === undefined ? {} : { accountId: found.accountId }),
    branch,
    commit,
    title: issue.title,
    body: issue.body,
    state: 'posted',
    issue: { number: issue.number, url: issue.url },
    issueState: issue.state,
    comments: issue.comments,
    pending: null,
    ...(found.noBlock === true ? { noBlock: true as const } : {})
  };
  const record: BountyRecord = {
    schemaVersion: 1,
    kind: 'box-bounty-record',
    id,
    title: plainLine(found.title),
    stage: open ? 'posted' : 'closed',
    createdAt: found.createdAt,
    postedAt: found.postedAt,
    editedByOther: found.editedByOther,
    ...(found.reward === null ? {} : { reward: { amount: found.reward } }),
    github: publication
  };
  saveRecord(root, record);
  return record;
}

/** The record of a bounty this copy keeps no file of, or null when the signed-in account posted none with that id. */
export function rebuildFromGitHub(root: string, id: string): BountyRecord | null {
  const found = findBounty(root, id);
  return found === null ? null : saveBounty(root, found);
}

/** A bounty the listing shows closed: named from that one read. */
export interface ClosedBounty { readonly id: string; readonly title: string; readonly closedAt: string; readonly issue: { readonly number: number; readonly url: string } }

export interface AccountBounties {
  readonly lines: readonly string[];
  readonly closed: readonly ClosedBounty[];
  /** False when GitHub could not be read, so what is open there is unknown. */
  readonly read: boolean;
}

const MARKER = /<!-- box-bounty:(bt-[a-f\d]{12}) -->/;
const bodyOf = (issue: Issue): string => typeof issue['body'] === 'string' ? issue['body'] : '';

/** The signed-in account's bounties, from one listing. Each open one is read into this process; a closed one is only named. */
export function readAccountBounties(root: string): AccountBounties {
  const lines: string[] = [];
  const closed: ClosedBounty[] = [];
  let repository: string;
  try { repository = requireRepository(root); }
  catch (error) { if (error instanceof BountyRefused) return { lines, closed, read: true }; throw error; } // no one GitHub repository to ask
  try {
    const issues = pages(root, `repos/${repository}/issues?state=all&labels=box-bounty`).filter((entry): entry is Issue => isObject(entry) && entry['pull_request'] === undefined);
    if (issues.length === 0) return { lines, closed, read: true };
    const mine = issues.filter(openedBy(signedAccount(root)));
    askEdits(root, repository, mine.filter(issue => issue['state'] === 'open').map(issue => Number(issue['number'])));
    for (const issue of mine) {
      const id = MARKER.exec(bodyOf(issue))?.[1];
      // Labelled as a bounty and naming none: said, so that an edited issue does not just drop out of the list.
      if (id === undefined && issue['state'] === 'open') lines.push(`issue #${String(issue['number'])} — not read from GitHub (github-issue-mismatch): it carries the box-bounty label and no bounty marker; next: restore its text at ${String(issue['html_url'])}`);
      if (id === undefined || readStored(root, id).state !== 'missing') continue;
      if (issue['state'] !== 'open') {
        const prefix = bountyIssueTitle(id, '');
        const title = typeof issue['title'] === 'string' ? issue['title'] : id;
        closed.push({ id, title: plainLine((title.startsWith(prefix) ? title.slice(prefix.length) : title).replaceAll('&lt;', '<')),
          closedAt: typeof issue['closed_at'] === 'string' ? issue['closed_at'] : '', issue: { number: Number(issue['number']), url: String(issue['html_url']) } });
        continue;
      }
      try { saveBounty(root, checkBounty(root, id, issue)); }
      catch (error) {
        if (!(error instanceof BountyRefused)) throw error;
        lines.push(`${id} — not read from GitHub (${error.reason}): ${error.message}`);
      }
    }
    if (mine.length < issues.length) {
      const others = issues.filter(issue => !mine.includes(issue) && issue['state'] === 'open').length;
      if (others > 0) lines.push(`${others} open bounty issue(s) opened by other accounts; only the account that posted a bounty can finish it`);
    }
    closed.sort((a, b) => b.closedAt.localeCompare(a.closedAt) || a.id.localeCompare(b.id));
  } catch (error) {
    if (!(error instanceof BountyRefused)) throw error;
    return { lines: [...lines, `GitHub was not read (${error.reason}); next: omakase-box status asks again`], closed: [], read: false };
  }
  return { lines, closed, read: true };
}

/** Before a command chooses a bounty: the open ones on GitHub are read, and what would not read is said. */
export const rebuildOpen = (root: string): string[] => [...readAccountBounties(root).lines];

/** A merge or an acceptance needs the terms the block states. */
export function requireBlock(id: string, publication: GitHubPublication | undefined): void {
  if (publication?.noBlock === true) invalid('github-bounty-mismatch', `the issue of ${id} carries no readable format block; nothing was merged or accepted; next: read the issue on GitHub, or end the bounty with omakase-box close ${id}`);
}

setRecordRebuilder(rebuildFromGitHub);
