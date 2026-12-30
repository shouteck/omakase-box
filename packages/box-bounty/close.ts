// `accept` records the choice and leaves the issue, the branch and the pull requests alone; `close` ends the bounty: it
// closes the issue, then `finishBranch` does what is due on the branch (AC1). Neither writes a comment other than the
// accept comment, and neither rewrites the issue. Neither waits for a payment or changes what is owed.
import { acceptanceFor, acceptedLines, checkAccept, recordAcceptance, setIssueState, standingAccept } from './accept.js';
import { checkSolutionTree } from './collect.js';
import { BountyRefused } from './errors.js';
import { rewardOf } from './board.js';
import { api, apiOnce, invalid, isObject, recoverIssue, remoteBranchSha, remoteGit, signedAccount } from './gh.js';
import { gitOutcome } from './git.js';
import { mainBranch, notYours } from './github-bounty.js';
import { loadRecord, saveRecord, type Acceptance, type BountyRecord } from './record.js';
import { removeWebhook } from './webhook.js';

// The shipped waits, in seconds, after a push before the mark is read.
export const MARK_WAITS = [1, 2, 3, 4];
const pauseRealSeconds = (seconds: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000); };
let pauseSeconds: (seconds: number) => void = pauseRealSeconds;
// Tests replace the pause; null restores the real wait.
export function setMarkPauseForTests(pause: ((seconds: number) => void) | null): void { pauseSeconds = pause ?? pauseRealSeconds; }

/** Why the branch stays: the line `close` prints, and its `branchKept`. */
const keptFor = (record: BountyRecord, reason: string, rerun: boolean): string =>
  `Branch kept: ${record.github.branch} (${reason})${rerun ? `; next: omakase-box close ${record.id}` : ''}`;

function readPull(root: string, repository: string, n: number): { merged: boolean; open: boolean } {
  const pull = api(root, `repos/${repository}/pulls/${n}`);
  if (!isObject(pull)) return invalid('github-response-invalid', 'GitHub returned unreadable pull request facts; next: check gh and rerun the same command');
  return { merged: typeof pull['merged_at'] === 'string', open: pull['state'] === 'open' };
}

const isAncestor = (root: string, commit: string, of: string): boolean => gitOutcome(root, ['merge-base', '--is-ancestor', commit, of]).status === 0;

/** Whether the commit is in HEAD or in this copy's main refs. */
const held = (root: string, record: BountyRecord, commit: string): boolean => ['HEAD', ...mainBranch(root, record.github.repository)?.refs ?? []]
  .some(ref => isAncestor(root, commit, ref));

/**
 * The branch is removed only when nothing on it would be lost: its tip is the posted commit or beneath it, in HEAD or this
 * copy's main refs, or in GitHub's default branch. An issue with no format block names no posted commit. Null when it may go.
 */
function keptBy(root: string, record: BountyRecord, tip: string): string | null {
  const { repository, commit, noBlock } = record.github;
  if (noBlock !== true && (tip === commit || isAncestor(root, tip, commit))) return null;
  if (held(root, record, tip)) return null;
  const info = apiOnce(root, `repos/${repository}`);
  if (!isObject(info) || typeof info['default_branch'] !== 'string') return keptFor(record, 'the default branch could not be read', true);
  const compared = apiOnce(root, `repos/${repository}/compare/${encodeURIComponent(info['default_branch'])}...${tip}`);
  const status = isObject(compared) ? compared['status'] : undefined;
  return status === 'behind' || status === 'identical' ? null : `Branch kept: ${record.github.branch} has commits that are not in main`;
}

/**
 * Finishes the bounty branch. With a solution accepted, merged here by the poster and containing the branch's tip, the head
 * is pushed to the branch without force, so GitHub marks its pull request merged; the branch is not removed before that
 * mark. In every other case nothing is pushed. Returns the line saying the branch was kept, or null when it is gone. A stop
 * is not a failure.
 */
export function finishBranch(root: string, record: BountyRecord, accepted: Acceptance | undefined): string | null {
  const { repository, branch } = record.github;
  try {
    let tip = remoteBranchSha(root, repository, branch);
    if (tip === null) return null;
    if (accepted !== undefined) {
      let pull = readPull(root, repository, accepted.n);
      if (!pull.merged && pull.open && held(root, record, accepted.commit) && isAncestor(root, tip, accepted.commit)) {
        if (tip !== accepted.commit) {
          checkSolutionTree(root, record, accepted.commit);
          try { remoteGit(root, repository, ['push', `${accepted.commit}:refs/heads/${branch}`]); }
          catch (error) {
            if (!(error instanceof BountyRefused)) throw error;
            return keptFor(record, 'the push was refused', true);
          }
          tip = accepted.commit;
          // Real GitHub marks a moment after the push (seen in the sandbox, BT51).
          pull = readPull(root, repository, accepted.n);
          for (const seconds of MARK_WAITS) {
            if (pull.merged) break;
            pauseSeconds(seconds);
            pull = readPull(root, repository, accepted.n);
          }
        }
        if (!pull.merged) return keptFor(record, 'its pull request is not marked merged', pull.open);
      }
    }
    const kept = keptBy(root, record, tip);
    if (kept !== null) return kept;
    // Conditional on the tip just checked: a commit pushed meanwhile is not lost.
    remoteGit(root, repository, ['push', `--force-with-lease=refs/heads/${branch}:${tip}`, `:refs/heads/${branch}`]);
    return null;
  } catch (error) {
    if (!(error instanceof BountyRefused)) throw error;
    return keptFor(record, error.reason, true);
  }
}

export interface AcceptResult {
  readonly n: number;
  readonly commit: string;
  readonly solver: string;
  readonly posted: boolean;
  readonly amount: number;
  readonly recorded: boolean | null;
  readonly lines: readonly string[];
}

/** Records the acceptance. Never touches a branch. */
export function acceptBounty(root: string, id: string, n: number, commit: string): AcceptResult {
  const { record, solver, pending } = checkAccept(root, id, n, commit);
  const { posted, website } = recordAcceptance(root, id, pending);
  return {
    n, commit: pending.head, solver, posted, amount: rewardOf(record) ?? 0, recorded: website.recorded,
    lines: [...acceptedLines(record, n, solver, website), `next: omakase-box close ${id}`]
  };
}

export interface CloseResult {
  readonly id: string;
  readonly outcome: 'closed' | 'already-closed' | 'accepted';
  readonly accepted: Acceptance | null;
  /** Whether the website records this acceptance; null when nothing is accepted, the bounty is not listed or no website is set. */
  readonly recorded: boolean | null;
  readonly branchKept: string | null;
  readonly lines: readonly string[];
}

const closed = (id: string, outcome: 'closed' | 'already-closed', branchKept: string | null): CloseResult => ({
  id, outcome, accepted: null, recorded: null, branchKept,
  lines: [outcome === 'closed' ? `Closed: ${id}. Nothing was accepted.` : `Closed already: ${id}.`, ...(branchKept === null ? [] : [branchKept])]
});

/** A post that never finished: the issue it may have made is closed and the branch removed; then its file goes. */
function closeUnposted(root: string, record: BountyRecord): CloseResult {
  const publication = record.github;
  publication.issue ??= recoverIssue(root, publication);
  if (publication.issue !== null) setIssueState(root, publication.repository, publication.issue.number, 'closed');
  const kept = finishBranch(root, record, undefined);
  // With no issue on GitHub, the file is the only way back to a branch that was kept.
  if (kept === null || publication.issue !== null) {
    record.stage = 'closed';
    saveRecord(root, record);
  }
  return closed(record.id, 'closed', kept);
}

export function closeBounty(root: string, id: string): CloseResult {
  const record = loadRecord(root, id);
  const result = closeOne(root, record);
  // Last, however the close came out. A post that never finished has its issue filled in on this record by now.
  const { repository, issue } = record.github;
  const removed = removeWebhook(root, repository, issue?.number ?? null);
  return removed === null ? result : { ...result, lines: [...result.lines, removed] };
}

function closeOne(root: string, record: BountyRecord): CloseResult {
  const { id } = record;
  const publication = record.github;
  const account = signedAccount(root);
  if (record.stage === 'posting') {
    if (account !== publication.account) return invalid('github-account-changed', 'the account that started this post must finish outside work; next: sign in with gh auth login');
    return closeUnposted(root, record);
  }
  if (account !== publication.account) notYours(id, publication.issue?.number ?? 0, account);
  const { repository } = publication;
  const number = publication.issue!.number;
  // A read that fails is no answer: it throws here, and nothing is written.
  const accepted = acceptanceFor(root, record);
  if (accepted !== null) {
    const wasClosed = publication.issueState === 'closed';
    const { website } = recordAcceptance(root, id, { repository, number, n: accepted.n, head: accepted.commit, standing: standingAccept(root, record) });
    // The issue first, then the branch: a stop in between is finished by running `close` again.
    if (!wasClosed) setIssueState(root, repository, number, 'closed');
    const kept = finishBranch(root, record, accepted);
    const first = wasClosed ? `Closed already: ${id}.` : `Closed: ${id}.`;
    return { id, outcome: 'accepted', accepted, recorded: website.recorded, branchKept: kept, lines: [first, ...acceptedLines(record, accepted.n, accepted.solver, website), ...(kept === null ? [] : [kept])] };
  }
  const already = publication.issueState === 'closed';
  if (!already) setIssueState(root, repository, number, 'closed');
  return closed(id, already ? 'already-closed' : 'closed', finishBranch(root, record, undefined));
}
