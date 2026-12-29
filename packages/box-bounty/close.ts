// The two commands that end a bounty: `accept` and `close`. `finishBranch` is what both do with its branch afterwards.
// Neither writes a comment other than the accept comment, and neither rewrites the issue.
import { acceptanceFor, acceptedLines, checkAccept, isMergedOnGitHub, mergedOf, recordAcceptance, setIssueState, standingAccept } from './accept.js';
import { checkSolutionHistory } from './collect.js';
import { BountyRefused } from './errors.js';
import { boundAmount } from './format.js';
import { api, apiOnce, invalid, isObject, recoverIssue, remoteBranchSha, remoteGit, signedAccount } from './gh.js';
import { gitOutcome } from './git.js';
import { mainBranch, notYours } from './github-bounty.js';
import { branchChangeExplained, mergedWords, posterOf } from './merged-solutions.js';
import { loadRecord, saveRecord, type Acceptance, type BountyRecord } from './record.js';

// The shipped waits, in seconds, after a push before the mark is read.
export const MARK_WAITS = [1, 2, 3, 4];
const pauseRealSeconds = (seconds: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000); };
let pauseSeconds: (seconds: number) => void = pauseRealSeconds;
// Tests replace the pause; null restores the real wait.
export function setMarkPauseForTests(pause: ((seconds: number) => void) | null): void { pauseSeconds = pause ?? pauseRealSeconds; }

/** Why the branch stays, in a few words; `rerun`: whether running `close` again could remove it. */
interface Kept { readonly reason: string; readonly rerun: boolean }

function readPull(root: string, repository: string, n: number): { merged: boolean; open: boolean } {
  const pull = api(root, `repos/${repository}/pulls/${n}`);
  if (!isObject(pull)) return invalid('github-response-invalid', 'GitHub returned unreadable pull request facts; next: check gh and rerun the same command');
  return { merged: typeof pull['merged_at'] === 'string', open: pull['state'] === 'open' };
}

/**
 * BT116/A: whether the branch whose tip is `tip` may be removed: the posted commit, the accepted head, a tip this copy
 * already has, or a GitHub merge the default branch has. Null when it may.
 */
function keptBy(root: string, record: BountyRecord, tip: string, accepted: string | undefined): Kept | null {
  const { repository, branch, commit } = record.github;
  if (tip === commit || tip === accepted || gitOutcome(root, ['merge-base', '--is-ancestor', tip, 'HEAD']).status === 0) return null;
  if (!branchChangeExplained(root, repository, branch, posterOf(record.github), commit, tip, true)) return { reason: 'changed outside the tool', rerun: false };
  const info = apiOnce(root, `repos/${repository}`);
  if (!isObject(info) || typeof info['default_branch'] !== 'string') return { reason: 'the default branch could not be read', rerun: true };
  const compared = apiOnce(root, `repos/${repository}/compare/${encodeURIComponent(info['default_branch'])}...${tip}`);
  const status = isObject(compared) ? compared['status'] : undefined;
  return status === 'behind' || status === 'identical' ? null : { reason: 'the default branch does not have its tip yet', rerun: true };
}

const keptLine = (record: BountyRecord, kept: Kept): string =>
  `Branch kept: ${record.github.branch} (${kept.reason})${kept.rerun ? `; next: omakase-box close ${record.id}` : ''}`;

/**
 * Finishes the bounty branch. With a solution accepted and its pull request not yet marked merged, the head is pushed to
 * the branch without force, so GitHub marks it; the branch is never removed before that mark, which would show the solver
 * a rejected pull request. Returns the line saying the branch was kept, or null when it is gone. A stop is not a failure.
 */
export function finishBranch(root: string, record: BountyRecord, accepted: Acceptance | undefined): string | null {
  const { repository, branch } = record.github;
  const line = (kept: Kept): string => keptLine(record, kept);
  try {
    let tip = remoteBranchSha(root, repository, branch);
    if (tip === null) return null;
    if (accepted !== undefined) {
      let pull = readPull(root, repository, accepted.n);
      if (!pull.merged) {
        if (tip !== accepted.commit) {
          if (gitOutcome(root, ['merge-base', '--is-ancestor', record.github.commit, accepted.commit]).status !== 0) return line({ reason: 'the accepted commit does not descend from the posted one', rerun: false });
          checkSolutionHistory(root, record, record.github, accepted.commit);
          // Never forced: only a tip the accepted commit contains can move to it.
          if (gitOutcome(root, ['merge-base', '--is-ancestor', tip, accepted.commit]).status !== 0) return line({ reason: 'changed outside the tool', rerun: false });
          try { remoteGit(root, repository, ['push', `${accepted.commit}:refs/heads/${branch}`]); }
          catch (error) {
            if (!(error instanceof BountyRefused)) throw error;
            return line({ reason: 'the push was refused', rerun: true });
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
        if (!pull.merged) return line({ reason: 'its pull request is not marked merged', rerun: pull.open });
      }
    }
    const kept = keptBy(root, record, tip, accepted?.commit);
    if (kept !== null) return line(kept);
    remoteGit(root, repository, ['push', `:refs/heads/${branch}`]);
    return null;
  } catch (error) {
    if (!(error instanceof BountyRefused)) throw error;
    return line({ reason: error.reason, rerun: true });
  }
}

/**
 * `accept`'s clean-up: the branch is finished only once the accepted commit is in HEAD or GitHub marks its pull request
 * merged. Until then the branch and the pull request stay as they are.
 */
function finishMerged(root: string, record: BountyRecord, accepted: Acceptance): string | null {
  try {
    if (gitOutcome(root, ['merge-base', '--is-ancestor', accepted.commit, 'HEAD']).status !== 0
      && !isMergedOnGitHub(root, record.github.repository, accepted.n)) return null;
  } catch (error) {
    if (!(error instanceof BountyRefused)) throw error;
    return keptLine(record, { reason: error.reason, rerun: true });
  }
  return finishBranch(root, record, accepted);
}

export interface AcceptResult {
  readonly n: number;
  readonly commit: string;
  readonly solver: string;
  readonly posted: boolean;
  readonly amount: number | undefined;
  readonly recorded: boolean | null;
  readonly branchKept: string | null;
  readonly lines: readonly string[];
}

/** Records the acceptance, then finishes the branch when the solution is merged. Never touches the poster's branch. */
export function acceptBounty(root: string, id: string, n: number, commit: string, options: { readonly reward?: string } = {}): AcceptResult {
  const { record, solver, pending } = checkAccept(root, id, n, commit, options.reward);
  const { posted, website } = recordAcceptance(root, id, pending);
  const kept = finishMerged(root, record, { n, commit: pending.head, solver });
  return {
    n, commit: pending.head, solver, posted, amount: boundAmount(record), recorded: website.recorded, branchKept: kept,
    lines: [...acceptedLines(record, n, solver, website), ...(kept === null ? [] : [kept])]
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

const held = (root: string, record: BountyRecord, commit: string): boolean => ['HEAD', ...mainBranch(root, record.github.repository)?.refs ?? []]
  .some(ref => gitOutcome(root, ['merge-base', '--is-ancestor', commit, ref]).status === 0);

export function closeBounty(root: string, id: string): CloseResult {
  const record = loadRecord(root, id);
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
    if (!isMergedOnGitHub(root, repository, accepted.n) && !held(root, record, accepted.commit)) {
      throw new BountyRefused('accepted', `${id} has an accepted solution (#${accepted.n}); nothing was closed`);
    }
    const { website } = recordAcceptance(root, id, { repository, number, n: accepted.n, head: accepted.commit, standing: standingAccept(root, record) });
    const kept = finishBranch(root, record, accepted);
    return { id, outcome: 'accepted', accepted, recorded: website.recorded, branchKept: kept, lines: [...acceptedLines(record, accepted.n, accepted.solver, website), ...(kept === null ? [] : [kept])] };
  }
  // Two or more merged solutions and none accepted: nobody is chosen for the poster.
  const merged = mergedOf(root, record).filter(solution => !solution.unconfirmed);
  if (merged.length > 1) throw new BountyRefused('merged-unchosen', `${mergedWords(merged)}, and none is accepted; nothing was closed; next: omakase-box accept ${id} <number> <commit>`);
  const already = publication.issueState === 'closed';
  if (!already) setIssueState(root, repository, number, 'closed');
  return closed(id, already ? 'already-closed' : 'closed', finishBranch(root, record, undefined));
}
