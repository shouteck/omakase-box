// BT102: any copy of a project can finish a bounty by reading GitHub. `github-bounty.ts` reads and checks it; this file only
// saves the result as an ordinary private record, so every command then runs its one code path.

import { acceptanceOf } from './accept.js';
import { BountyRefused } from './errors.js';
import { api,isObject,invalid,pages,publicationRef,remoteGit,signedAccount,type GitHubPublication } from './gh.js';
import { git,gitOutcome } from './git.js';
import { checkBounty,endingOf,endingUnknown,findBounty,mainHolds,mergedAcceptEnding,notYours,openedBy,type Ending,type GitHubBounty,type Issue } from './github-bounty.js';
import { emitMergeNotice,plainLine,showPath } from './notice.js';
import { appendEvents,transitionTo } from './record.js';
import { newWorkOf } from './first-sight.js';
import type { BountyRecord,StageEvent } from './record.js';
import { requireRepository } from './settings.js';
import { RESUME_STAYED } from './wording.js';

const currentBranch = (root: string): string => {
  const name = gitOutcome(root, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
  return name === '' || name === 'HEAD' ? '(detached HEAD)' : name;
};

// The commits a merge brings in that `look` does not show: beneath the posted one, and not on this copy's main branch.
const BENEATH_SHOWN = 20;
export function beneath(root: string, record: BountyRecord): string | null {
  const publication = record.github;
  if (record.adopted?.reward === undefined || publication?.state !== 'posted') return null;
  const listed = gitOutcome(root, ['log', '--format=%H %s', publication.commit, ...mainHolds(root, publication.repository)]);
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

const endingEvent = (ending: Ending): Pick<StageEvent, 'reason' | 'merge'> => ending.stage === 'applied'
  ? { merge: ending.merge, ...(ending.pullRequest !== null ? { reason: `pull request #${ending.pullRequest}` } : {}) }
  : {};

// The posted commit, held here under the same ref the posting machine keeps it, so no garbage collection drops it.
function keepPostedCommit(root: string, id: string, repository: string, branch: string, commit: string): void {
  if (gitOutcome(root, ['cat-file', '-e', `${commit}^{commit}`]).status !== 0) {
    remoteGit(root, repository, ['fetch', '--no-tags', '--no-recurse-submodules', `refs/heads/${branch}`]);
    if (gitOutcome(root, ['cat-file', '-e', `${commit}^{commit}`]).status !== 0) invalid('github-branch-changed', `${branch} moved while it was read; nothing was recorded; next: rerun the same command`);
  }
  git(root, ['update-ref', publicationRef(id), commit]);
}

/** Saves a bounty read from GitHub as an ordinary private record. `shared` is the shared notes' row when there is one: it
    adds what the issue does not carry (why, part of, the task text) and is trusted for nothing else. */
export function saveBounty(root: string, found: GitHubBounty, shared?: BountyRecord): BountyRecord {
  const { id, repository, account, branch, commit, issue, ending } = found;
  if (ending === null) keepPostedCommit(root, id, repository, branch, commit);
  const base = shared?.github?.base;
  const publication: GitHubPublication = {
    repository,
    account,
    kind: 'history',
    branch,
    commit,
    ...(base !== undefined ? { base } : {}),
    pushed: shared?.github?.pushed ?? [],
    title: issue.title,
    body: issue.body,
    state: ending === null ? 'posted' : 'closed',
    issue: { number: issue.number, url: issue.url },
    pending: null
  };
  const now = new Date().toISOString();
  const partOf = shared?.partOf;
  const record: BountyRecord = {
    schemaVersion: 1,
    kind: 'box-bounty-record',
    id,
    title: plainLine(shared?.title ?? found.title),
    ...(shared?.why !== undefined ? { why: plainLine(shared.why) } : {}),
    ...(partOf !== undefined && partOf.trim() !== '' && !/[\r\n]/.test(partOf) ? { partOf } : {}),
    noteSource: 'legacy',
    stage: ending?.stage ?? 'posted',
    ...(shared?.content !== undefined ? { content: shared.content } : {}),
    createdAt: found.createdAt,
    resume: { kind: 'recorded', branch: currentBranch(root), commit: base ?? commit, changed: [], note: null },
    reward: { amount: found.reward },
    events: [
      { stage: 'posted', at: shared?.events.find(event => event.stage === 'posted')?.at ?? found.postedAt, destination: issue.url },
      ...(ending === null ? [] : [{ stage: ending.stage, at: ending.at, command: 'shared', ...endingEvent(ending) }])
    ],
    attempts: [],
    github: publication,
    adopted: { at: now, reward: { editedByOther: found.editedByOther } }
  };
  appendEvents(root, record, 'adopted');
  if (ending !== null) {
    emitMergeNotice(`${id} — ended on another copy; its ending was read from its issue on GitHub`);
    return record;
  }
  emitMergeNotice(`${id} — posted from another machine; picked up here from its issue. ${RESUME_STAYED}`);
  sayBeneath(root, record);
  return record;
}

/** The record of a bounty this copy never saw, or null when the signed-in account posted none with that id. */
export function rebuildFromGitHub(root: string, id: string): BountyRecord | null {
  const found = findBounty(root, id);
  return found === null ? null : saveBounty(root, found);
}

/** Every open bounty on GitHub that `known` does not name becomes a local record. One line for each that will not bind,
    and one for the issues other accounts opened: only the account that opened a bounty can finish it. */
export function rebuildOpen(root: string, known: (id: string) => boolean): string[] {
  const lines: string[] = [];
  let repository: string;
  try { repository = requireRepository(root); }
  catch (error) { if (error instanceof BountyRefused) return []; throw error; } // no one GitHub repository to ask
  try {
    const issues = pages(root, `repos/${repository}/issues?state=open&labels=box-bounty`).filter((entry): entry is Issue => isObject(entry) && entry['pull_request'] === undefined);
    if (issues.length === 0) return [];
    const mine = issues.filter(openedBy(signedAccount(root)));
    for (const issue of mine) {
      const id = /<!-- box-bounty:(bt-[a-f\d]{12}) -->/.exec(typeof issue['body'] === 'string' ? issue['body'] : '')?.[1];
      if (id === undefined || known(id)) continue;
      try { saveBounty(root, checkBounty(root, id, issue)); }
      catch (error) { if (!(error instanceof BountyRefused)) throw error; lines.push(`${id} — not picked up here (${error.reason}): ${error.message}`); }
    }
    if (mine.length < issues.length) lines.push(`${issues.length - mine.length} open bounty issue(s) opened by other accounts; only the account that posted a bounty can finish it`);
  } catch (error) {
    if (!(error instanceof BountyRefused)) throw error;
    lines.push(`GitHub was not read for bounties posted from another copy (${error.reason}); next: omakase-box status asks again`);
  }
  return lines;
}

// The reward, the text and who edited it, as they are now (BT102). An approval given for what they were is dropped. The
// usual reward on this machine is not a term of a bounty (BT103): only a changed issue body is read again.
function refreshTerms(root: string, record: BountyRecord, publication: GitHubPublication, issue: Issue): void {
  if (issue['body'] === publication.body) return;
  const found = checkBounty(root, record.id, issue);
  if (found.commit !== publication.commit) invalid('github-branch-changed', `the issue of ${record.id} now names commit ${found.commit}, not the ${publication.commit} read before; nothing was merged; next: ask the owner`);
  record.github = { ...publication, body: found.issue.body };
  record.reward = { amount: found.reward };
  record.adopted = { at: record.adopted!.at, reward: { editedByOther: found.editedByOther } };
  appendEvents(root, record, 'adopted');
}

/** A bounty rebuilt here from GitHub, still open here. When its issue is closed it ended on another copy, and the record
    takes that ending with no comment and nothing merged. Before a `merge`, whatever cannot be read or counted refuses, and
    the terms of an open bounty are read again; before a `close`, only an ending that cannot be counted does. */
export type Before = 'read' | 'merge' | 'close';
export function settleFromGitHub(root: string, record: BountyRecord, before: Before, fetched?: unknown): void {
  const publication = record.github;
  if (record.adopted?.reward === undefined || publication?.state !== 'posted' || publication.issue === null) return;
  const { number, url } = publication.issue;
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
  const ending = endingOf(root, record.id, publication.repository, publication.account, publication.commit, issue) ?? mergedAcceptEnding(root, record.id, publication.repository, number, publication.account, publication.branch, publication.commit, newWorkOf(root, record));
  if (ending === null) {
    // BT105: an accepted solution closes the issue and leaves its block alone; the bounty is still open, so nothing ends here.
    if (before !== 'read' && acceptanceOf(root, record.id, publication.repository, number, publication.account, publication.branch, publication.commit, newWorkOf(root, record)) === null) endingUnknown(record.id, url);
    return;
  }
  publication.state = 'closed';
  publication.pending = null;
  transitionTo(root, record, ending.stage, { command: 'shared', ...endingEvent(ending) });
  emitMergeNotice(`${record.id} — ended on another copy (${ending.stage === 'applied' ? `merged as ${ending.merge.slice(0, 12)}` : ending.stage}); nothing was done here`);
}
