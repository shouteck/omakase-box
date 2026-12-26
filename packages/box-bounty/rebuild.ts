// BT102: any copy of a project can finish a bounty by reading GitHub. `github-bounty.ts` reads and checks it; this file
// turns the result into an ordinary record held by this process, so every command runs its one code path.

import { acceptanceOf } from './accept.js';
import { BountyRefused } from './errors.js';
import { api,isObject,invalid,pages,pullAuthor,remoteGit,signedAccount,type GitHubPublication } from './gh.js';
import { atCommandStart,gitOutcome } from './git.js';
import { bountyIssueTitle } from './issue.js';
import { checkBounty,endingOf,endingUnknown,findBounty,notYours,openedBy,type Ending,type GitHubBounty,type Issue,editedByOther,askEdits,forgetEdits,mainBranch } from './github-bounty.js';
import { readFormat } from './format.js';
import { emitMergeNotice,plainLine,showPath } from './notice.js';
import { appendEvents,isOpenStage,setRecordRebuilder,transitionTo } from './record.js';
import type { BountyRecord,StageEvent } from './record.js';
import { requireRepository } from './settings.js';
import { readStored } from './keep.js';

const currentBranch = (root: string): string => {
  const name = gitOutcome(root, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
  return name === '' || name === 'HEAD' ? '(detached HEAD)' : name;
};

// The commits a merge brings in that `look` does not show: beneath the posted one, on neither the current nor the main branch.
const BENEATH_SHOWN = 20;
export function beneath(root: string, record: BountyRecord): string | null {
  const publication = record.github;
  if (record.adopted?.reward === undefined || publication?.state !== 'posted') return null;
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

// The ending a poster's block states. Whom the reward is for is read from the pull request it names; unread, it goes unnamed.
function endingEvent(root: string, repository: string, ending: Ending): Pick<StageEvent, 'reason' | 'merge' | 'payee'> {
  if (ending.stage !== 'applied') return {};
  if (ending.pullRequest === null) return { merge: ending.merge };
  const payee = pullAuthor(root, repository, ending.pullRequest);
  return { merge: ending.merge, reason: `pull request #${ending.pullRequest}`, ...(payee === null ? {} : { payee }) };
}

// The posted commit, fetched when this copy lacks it.
function fetchPostedCommit(root: string, repository: string, branch: string, commit: string): void {
  if (gitOutcome(root, ['cat-file', '-e', `${commit}^{commit}`]).status !== 0) {
    remoteGit(root, repository, ['fetch', '--no-tags', '--no-recurse-submodules', `refs/heads/${branch}`]);
    if (gitOutcome(root, ['cat-file', '-e', `${commit}^{commit}`]).status !== 0) invalid('github-branch-changed', `${branch} moved while it was read; nothing was recorded; next: rerun the same command`);
  }
}

function isApplyMerge(root: string, id: string, merge: string): boolean {
  const [parents = '', subject = ''] = gitOutcome(root, ['log', '-1', '--format=%P%n%s', merge]).stdout.split('\n');
  return parents.split(' ').length > 1 && subject.startsWith(`box bounty ${id}:`);
}

// The commits a post published for the first time, as its issue body lists them: closing names them before the branch
// goes. Only commits the posted commit contains are taken; their subjects come from Git, never from the body.
function listedCommits(root: string, commit: string, body: string): { sha: string; subject: string }[] {
  const line = body.split('\n').find(entry => entry.includes("It also carries the poster's work in progress")) ?? '';
  return [...line.matchAll(/`([a-f\d]{12})` /g)].flatMap(found => {
    const sha = gitOutcome(root, ['rev-parse', '--verify', '--quiet', `${found[1]}^{commit}`]).stdout.trim();
    if (sha === '' || gitOutcome(root, ['merge-base', '--is-ancestor', sha, commit]).status !== 0) return [];
    return [{ sha, subject: gitOutcome(root, ['log', '-1', '--format=%s', sha]).stdout.trim() }];
  });
}

/** A bounty read from GitHub as an ordinary record of this process. */
export function saveBounty(root: string, found: GitHubBounty): BountyRecord {
  const { id, repository, account, branch, commit, issue, ending, unknown } = found;
  if (ending === null && unknown !== true) fetchPostedCommit(root, repository, branch, commit);
  const now = found.postedAt;
  const publication: GitHubPublication = {
    repository,
    account,
    kind: 'history',
    branch,
    commit,
    pushed: found.withChanges ? listedCommits(root, commit, issue.body) : [],
    title: issue.title,
    body: issue.body,
    state: ending === null ? 'posted' : 'closed',
    issue: { number: issue.number, url: issue.url },
    pending: null,
    ...(ending?.notHere === true ? { notHere: true as const } : {}),
    ...(found.noBlock === true ? { noBlock: true as const } : {}),
    ...(ending?.stage === 'applied' && ending.notHere !== true && isApplyMerge(root, id, ending.merge) ? { ownMerge: true as const } : {}),
    ...(unknown === true ? { unavailableAt: now, unavailableReason: 'github-ending-unconfirmed' } : {})
  };
  const record: BountyRecord = {
    schemaVersion: 1,
    kind: 'box-bounty-record',
    id,
    title: plainLine(found.title),
    stage: ending?.stage ?? 'posted',
    createdAt: found.createdAt,
    resume: { kind: 'recorded', branch: currentBranch(root), commit, changed: [] },
    ...(found.reward === null ? {} : { reward: { amount: found.reward } }),
    events: [
      { stage: 'posted', at: found.postedAt, destination: issue.url },
      ...(ending === null ? [] : [{ stage: ending.stage, at: ending.at, command: 'shared', ...ending.notHere === true ? { ...(ending.stage === 'applied' ? { merge: ending.merge } : {}) } : endingEvent(root, repository, ending) }])
    ],
    github: publication,
    adopted: { at: now, reward: { editedByOther: found.editedByOther } }
  };
  appendEvents(root, record);
  if (ending === null && unknown !== true) sayBeneath(root, record);
  return record;
}

/** The record of a bounty this copy never saw, or null when the signed-in account posted none with that id. */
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

// The issues of the last listing, for reading only: a write reads its issue again.
const listed = new Map<string, Issue>();
atCommandStart(() => listed.clear());
export const listedIssue = (root: string, repository: string, number: number): Issue | undefined => listed.get(`${root}\n${repository}\n${number}`);

const MARKER = /<!-- box-bounty:(bt-[a-f\d]{12}) -->/;
const bodyOf = (issue: Issue): string => typeof issue['body'] === 'string' ? issue['body'] : '';

// A closed issue whose block still says open and that carries comments may hold an accepted solution: still open.
function maybeAccepted(issue: Issue): boolean {
  const block = readFormat(bodyOf(issue));
  const state = block.kind === 'present' ? block.value.state.kind : null;
  return state !== null && state !== 'closed-merged' && state !== 'closed-none' && issue['comments'] !== 0;
}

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
    const mayBeOpen = (issue: Issue): boolean => issue['state'] === 'open' || maybeAccepted(issue);
    for (const issue of mine) listed.set(`${root}\n${repository}\n${String(issue['number'])}`, issue);
    askEdits(root, repository, mine.filter(mayBeOpen).map(issue => Number(issue['number'])));
    for (const issue of mine) {
      const id = MARKER.exec(bodyOf(issue))?.[1];
      // Labelled as a bounty and naming none: said, so that an edited issue does not just drop out of the list.
      if (id === undefined && issue['state'] === 'open') lines.push(`issue #${String(issue['number'])} — not read from GitHub (github-issue-mismatch): it carries the box-bounty label and no bounty marker; next: restore its text at ${String(issue['html_url'])}`);
      if (id === undefined || readStored(root, id).state !== 'missing') continue;
      const asClosed = (): void => {
        const prefix = bountyIssueTitle(id, '');
        const title = typeof issue['title'] === 'string' ? issue['title'] : id;
        closed.push({ id, title: plainLine((title.startsWith(prefix) ? title.slice(prefix.length) : title).replaceAll('&lt;', '<')),
          closedAt: typeof issue['closed_at'] === 'string' ? issue['closed_at'] : '', issue: { number: Number(issue['number']), url: String(issue['html_url']) } });
      };
      if (!mayBeOpen(issue)) { asClosed(); continue; }
      try {
        const found = checkBounty(root, id, issue);
        if (found.ending === null && found.unknown !== true) saveBounty(root, found);
        else asClosed();
      } catch (error) {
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

// The reward, the text and who edited it, as they are now (BT102). An approval given for what they were is dropped. The
// usual reward on this machine is not a term of a bounty (BT103): only a changed issue body is read again.
function refreshTerms(root: string, record: BountyRecord, publication: GitHubPublication, issue: Issue): void {
  if (issue['body'] === publication.body) return;
  // The poster keeps its own terms when the block cannot be read; an edit by another account still has to be confirmed.
  if (record.adopted === undefined && readFormat(String(issue['body'])).kind !== 'present') {
    record.github = { ...publication, editedByOther: editedByOther(root, publication.repository, publication.issue!.number, publication.account) };
    appendEvents(root, record);
    return;
  }
  const found = checkBounty(root, record.id, issue);
  if (found.commit !== publication.commit) invalid('github-branch-changed', `the issue of ${record.id} now names commit ${found.commit}, not the ${publication.commit} read before; nothing was merged; next: ask the owner`);
  if (found.reward === null) return requireBlock(record.id, { ...publication, noBlock: true });
  record.github = { ...publication, body: found.issue.body };
  record.reward = { amount: found.reward };
  if (record.adopted === undefined) record.github.editedByOther = found.editedByOther;
  else record.adopted = { at: record.adopted.at, reward: { editedByOther: found.editedByOther } };
  appendEvents(root, record);
}

/** A posted bounty, still open here. When its issue is closed it may have ended on another copy, and the record takes
    that ending with no comment and nothing merged. Before a `merge`, whatever cannot be read or counted refuses, and the
    terms of an open bounty are read again; before a `close`, only an ending that cannot be counted does. */
export type Before = 'read' | 'merge' | 'close';
export function settleFromGitHub(root: string, record: BountyRecord, before: Before, fetched?: unknown): void {
  const publication = record.github;
  if (!isOpenStage(record.stage) || publication?.state !== 'posted' || publication.issue === null) return;
  const { number, url } = publication.issue;
  if (fetched === undefined) forgetEdits(root, publication.repository, number);
  const issue = fetched ?? api(root, `repos/${publication.repository}/issues/${number}`);
  if (!isObject(issue) || issue['state'] !== 'open' && issue['state'] !== 'closed' || typeof issue['body'] !== 'string' || !openedBy(publication.account)(issue)) {
    if (before === 'merge') invalid('github-response-invalid', `issue ${number} of ${record.id} could not be read as this bounty's; nothing was merged; next: read ${url}`);
    return;
  }
  if (issue['state'] === 'open') {
    if (before !== 'merge') return;
    const account = signedAccount(root);
    if (account !== publication.account) notYours(record.id, number, account);
    return refreshTerms(root, record, publication, issue);
  }
  // Only an ending the block states is taken by a read; `close` finishes an accepted and merged bounty and names whom to pay.
  const ending = endingOf(root, record.id, publication.repository, publication.account, publication.commit, issue);
  if (ending === null) {
    // BT105: an accepted solution closes the issue and leaves its block alone; the bounty is still open, so nothing ends here.
    if (before !== 'read' && acceptanceOf(root, record.id, publication.repository, number, publication.account, publication.branch, publication.commit) === null) endingUnknown(record.id, url);
    return;
  }
  publication.state = 'closed';
  publication.pending = null;
  transitionTo(root, record, ending.stage, { command: 'shared', ...endingEvent(root, publication.repository, ending) });
  emitMergeNotice(`${record.id} — ended on another copy (${ending.stage === 'applied' ? `merged as ${ending.merge.slice(0, 12)}` : ending.stage}); nothing was done here`);
}

/** What `look`, `apply` and `close` read first: how the bounty stands on GitHub now. True, before a `close` only: the issue
    is closed and its ending cannot be confirmed here, so the bounty ends on this computer alone. */
export function readBeforeAction(root: string, id: string, before: Before = 'read'): boolean {
  const stored = readStored(root, id);
  if (stored.state === 'corrupt') return false;
  const record = stored.record ?? rebuildFromGitHub(root, id);
  if (record === null) return false;
  // An ending this copy only read is not acted on: the bounty is taken as still open and settled again, confirming it.
  if (before !== 'read' && record.github?.notHere === true) {
    record.stage = 'posted';
    record.events = record.events.filter(event => event.stage === 'posted');
    record.github.state = 'posted';
    delete record.github.notHere;
    appendEvents(root, record);
  }
  try { settleFromGitHub(root, record, before); }
  catch (error) {
    if (before === 'close' && error instanceof BountyRefused && error.reason === 'github-ending-unconfirmed') return true;
    // A read that fails is no answer: going on could merge or end a bounty another copy already finished.
    if (!(error instanceof BountyRefused) || error.reason === 'github-ending-unconfirmed' || before !== 'read') throw error;
  }
  return false;
}

setRecordRebuilder(rebuildFromGitHub);
