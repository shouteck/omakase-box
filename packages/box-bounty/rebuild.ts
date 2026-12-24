// BT102: any copy of a project can finish a bounty by reading GitHub. `github-bounty.ts` reads and checks it; this file only
// saves the result as an ordinary private record, so every command then runs its one code path.

import { BountyRefused } from './errors.js';
import { api,isObject,invalid,pages,publicationRef,remoteGit,signedAccount,type GitHubPublication } from './gh.js';
import { git,gitOutcome } from './git.js';
import { checkBounty,endingOf,findBounty,mainBranch,openedBy,type Ending,type GitHubBounty,type Issue } from './github-bounty.js';
import { emitMergeNotice,showPath } from './notice.js';
import { rewardDoubts } from './pay.js';
import { appendEvents,transitionTo } from './record.js';
import type { BountyRecord,StageEvent } from './record.js';
import { repoReward,requireRepository } from './settings.js';
import { RESUME_STAYED } from './wording.js';

const currentBranch = (root: string): string => {
  const name = gitOutcome(root, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
  return name === '' || name === 'HEAD' ? '(detached HEAD)' : name;
};

// `look` shows only what comes after the posted commit, so whatever sits beneath it that this copy's main branch lacks is
// named. Once per process: the command that rebuilds a record can be the `look` that follows.
const BENEATH_SHOWN = 20;
const beneathSaid = new Set<string>();
export function sayBeneath(root: string, record: BountyRecord): void {
  const publication = record.github;
  if (record.adopted?.reward === undefined || publication?.state !== 'posted' || beneathSaid.has(`${root} ${record.id}`)) return;
  beneathSaid.add(`${root} ${record.id}`);
  const main = mainBranch(root, publication.repository);
  const listed = main === null ? null : gitOutcome(root, ['log', '--format=%H %s', publication.commit, '--not', main.refs[0]!]);
  if (main === null || listed === null || listed.status !== 0) {
    emitMergeNotice(`${record.id} — the commits beneath the posted commit ${publication.commit.slice(0, 12)} could not be compared with this copy's main branch; look shows only what comes after it`);
    return;
  }
  const commits = listed.stdout.split('\n').filter(line => line !== '');
  if (commits.length === 0) return;
  const shown = commits.slice(0, BENEATH_SHOWN).map(line => `${line.slice(0, 12)} ${showPath(line.slice(41))}`);
  emitMergeNotice(`${record.id} — the posted commit carries ${commits.length} commit(s) this copy's ${main.name} branch lacks; look shows only what comes after them, and a merge brings them in: ${shown.join(', ')}${commits.length > shown.length ? `, and ${commits.length - shown.length} more` : ''}`);
}

const endingEvent = (ending: Ending): Pick<StageEvent, 'reason' | 'merge'> => ending.stage === 'applied'
  ? { merge: ending.merge, ...(ending.pullRequest !== null ? { reason: `pull request #${ending.pullRequest}` } : {}) }
  : ending.stage === 'rejected' ? { reason: ending.reason } : {};

// The posted commit, held here under the same ref the posting machine keeps it, so no garbage collection drops it.
function keepPostedCommit(root: string, id: string, repository: string, branch: string, commit: string): void {
  if (gitOutcome(root, ['cat-file', '-e', `${commit}^{commit}`]).status !== 0) {
    remoteGit(root, repository, ['fetch', '--no-tags', '--no-recurse-submodules', `refs/heads/${branch}`]);
    if (gitOutcome(root, ['cat-file', '-e', `${commit}^{commit}`]).status !== 0) invalid('github-branch-changed', `${branch} moved while it was read; nothing was recorded; next: rerun the same command`);
  }
  git(root, ['update-ref', publicationRef(id), commit]);
}

// The commits the post first published, for the closing comment that names what removing the branch loses. The issue says
// only that there are some; which ones is what GitHub's default branch lacks now.
function firstPublished(root: string, repository: string, commit: string): { sha: string; subject: string }[] {
  try { remoteGit(root, repository, ['fetch', '--no-tags', '--no-recurse-submodules', 'HEAD']); }
  catch (error) { if (error instanceof BountyRefused) return []; throw error; }
  return gitOutcome(root, ['log', '--reverse', '--format=%H %s', commit, '--not', 'FETCH_HEAD']).stdout.split('\n').filter(line => line !== '').map(line => ({ sha: line.slice(0, 40), subject: line.slice(41) }));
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
    pushed: shared?.github?.pushed ?? (ending === null && found.withChanges ? firstPublished(root, repository, commit) : []),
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
    title: shared?.title ?? found.title,
    ...(shared?.why !== undefined ? { why: shared.why } : {}),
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
    adopted: { at: now, reward: { editedByOther: found.editedByOther, setting: repoReward(root).amount } }
  };
  appendEvents(root, record, 'adopted');
  if (ending !== null) {
    emitMergeNotice(`${id} — ended on another copy; its ending was read from its issue on GitHub`);
    return record;
  }
  emitMergeNotice(`${id} — posted from another machine; picked up here from its issue. ${RESUME_STAYED}`);
  sayBeneath(root, record);
  if (rewardDoubts(record).length > 0) emitMergeNotice(`${id} — the owner has to confirm the reward before a merge: ${rewardDoubts(record).join(' ')}`);
  return record;
}

/** The record of a bounty this copy never saw, or null when GitHub carries no issue for it. */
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
    if (mine.length < issues.length) lines.push(`${issues.length - mine.length} open issue(s) labelled box-bounty were opened by other accounts; they are not picked up here`);
  } catch (error) {
    if (!(error instanceof BountyRefused)) throw error;
    lines.push(`GitHub was not read for bounties posted from another copy (${error.reason}); next: omakase-box status asks again`);
  }
  return lines;
}

/** A bounty rebuilt here from GitHub, still open here, whose issue is now closed: it ended on another copy, and the record
    takes that ending with no comment and nothing merged. A closed issue with no closing word that counts changes nothing,
    as on the posting machine. */
export function settleFromGitHub(root: string, record: BountyRecord, fetched?: unknown): void {
  const publication = record.github;
  if (record.adopted?.reward === undefined || publication?.state !== 'posted' || publication.issue === null) return;
  const issue = fetched ?? api(root, `repos/${publication.repository}/issues/${publication.issue.number}`);
  if (!isObject(issue) || issue['state'] !== 'closed' || typeof issue['body'] !== 'string' || !openedBy(publication.account)(issue)) return;
  const ending = endingOf(root, record.id, publication.repository, publication.account, publication.commit, issue);
  if (ending === null) return;
  publication.state = 'closed';
  publication.pending = null;
  transitionTo(root, record, ending.stage, { command: 'shared', ...endingEvent(ending) });
  emitMergeNotice(`${record.id} — ended on another copy (${ending.stage === 'applied' ? `merged as ${ending.merge.slice(0, 12)}` : ending.stage}); nothing was done here`);
}
