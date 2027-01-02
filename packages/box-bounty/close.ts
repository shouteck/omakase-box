// `accept` records the choice and leaves the issue, the branch and the pull requests alone; `close` ends the bounty: it
// closes the issue, then `finishBranch` does what is due on the branch (AC1). The one comment either writes is `accept`'s,
// and neither rewrites the issue. Neither waits for a payment or changes what is owed. With a website set `close` goes by
// its record of an acceptance and never makes one.
import { acceptanceFor, acceptedLines, checkAccept, recordAcceptance, setIssueState, type Website } from './accept.js';
import { checkSolutionTree } from './collect.js';
import { BountyRefused } from './errors.js';
import { boardAddress, boardUnreachable, rewardOf, websiteDown, websiteLacks } from './board.js';
import { api, apiOnce, invalid, isObject, pages, remoteBranchSha, remoteGit, signedAccount } from './gh.js';
import { gitOutcome } from './git.js';
import { mainBranch, notYours } from './github-bounty.js';
import { loadRecord, saveRecord, type Acceptance, type BountyRecord } from './record.js';

// The shipped waits, in seconds, after a push before the mark is read.
export const MARK_WAITS = [1, 2, 3, 4];
const pauseRealSeconds = (seconds: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000); };
let pauseSeconds: (seconds: number) => void = pauseRealSeconds;
// Tests replace the pause; null restores the real wait.
export function setMarkPauseForTests(pause: ((seconds: number) => void) | null): void { pauseSeconds = pause ?? pauseRealSeconds; }

/** Why the branch stays: the line `close` prints, and its `branchKept`. */
const keptFor = (record: BountyRecord, reason: string): string => `Branch kept: ${record.github.branch} (${reason})`;

function readPull(root: string, repository: string, n: number): { merged: boolean; open: boolean } {
  const pull = api(root, `repos/${repository}/pulls/${n}`);
  if (!isObject(pull)) return invalid('github-response-invalid', 'GitHub returned unreadable pull request facts');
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
  if (!isObject(info) || typeof info['default_branch'] !== 'string') return keptFor(record, 'the default branch could not be read');
  const compared = apiOnce(root, `repos/${repository}/compare/${encodeURIComponent(info['default_branch'])}...${tip}`);
  const status = isObject(compared) ? compared['status'] : undefined;
  return status === 'behind' || status === 'identical' ? null : `Branch kept: ${record.github.branch} has commits that are not in main`;
}

/** What became of the branch: the line saying why it stays, or null when it is gone; and what `close` prints about it. */
export interface Finished { readonly kept: string | null; readonly lines: readonly string[] }
const stays = (kept: string): Finished => ({ kept, lines: [kept] });

/** How many pull requests into the branch are open. GitHub closes them with it. Null when the list could not be read: that
    stops nothing. Read anew, never from this run's earlier list: `close` may just have made one merged. */
function openPulls(root: string, repository: string, branch: string): number | null {
  try {
    return pages(root, `repos/${repository}/pulls?state=open&base=${encodeURIComponent(branch)}`).filter(pull => isObject(pull) && pull['state'] !== 'closed' && typeof pull['merged_at'] !== 'string').length;
  } catch (error) {
    if (!(error instanceof BountyRefused)) throw error;
    return null;
  }
}

const closedWithIt = (open: number | null): string[] => open === null ? ['GitHub closes any open pull request into it.']
  : open === 0 ? [] : [open === 1 ? '1 open pull request was closed with it.' : `${open} open pull requests were closed with it.`];

/**
 * Finishes the bounty branch. With a solution accepted, merged here by the poster and containing the branch's tip, the head
 * is pushed to the branch without force, so GitHub marks its pull request merged; the branch is not removed before that
 * mark. In every other case nothing is pushed. A stop is not a failure.
 */
export function finishBranch(root: string, record: BountyRecord, accepted: Acceptance | undefined): Finished {
  const { repository, branch } = record.github;
  try {
    let tip = remoteBranchSha(root, repository, branch);
    if (tip === null) return { kept: null, lines: [] };
    if (accepted !== undefined) {
      let pull = readPull(root, repository, accepted.n);
      if (!pull.merged && pull.open && held(root, record, accepted.commit) && isAncestor(root, tip, accepted.commit)) {
        if (tip !== accepted.commit) {
          checkSolutionTree(root, accepted.commit);
          try { remoteGit(root, repository, ['push', `${accepted.commit}:refs/heads/${branch}`]); }
          catch (error) {
            if (!(error instanceof BountyRefused)) throw error;
            return stays(keptFor(record, 'the push was refused'));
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
        if (!pull.merged) return stays(keptFor(record, 'its pull request is not marked merged'));
      }
    }
    const kept = keptBy(root, record, tip);
    if (kept !== null) return stays(kept);
    const open = openPulls(root, repository, branch);
    // Conditional on the tip just checked: a commit pushed meanwhile is not lost.
    remoteGit(root, repository, ['push', `--force-with-lease=refs/heads/${branch}:${tip}`, `:refs/heads/${branch}`]);
    return { kept: null, lines: [`Branch removed: ${branch}`, ...closedWithIt(open)] };
  } catch (error) {
    if (!(error instanceof BountyRefused)) throw error;
    return stays(keptFor(record, error.reason));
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
    lines: acceptedLines(record, n, solver, website)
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

const closed = (id: string, outcome: 'closed' | 'already-closed', branch: Finished): CloseResult => ({
  id, outcome, accepted: null, recorded: null, branchKept: branch.kept,
  // A bounty that left the website may have been accepted before: then only the solver's and the poster's own pages say so.
  lines: [outcome === 'closed' ? `Closed: ${id}. ${websiteLacks(id) ? 'Omakase Box does not list it; anything owed is on omakasebox.dev/me.' : 'Nothing was accepted.'}` : `Closed already: ${id}.`, ...branch.lines]
});

export function closeBounty(root: string, id: string): CloseResult {
  const record = loadRecord(root, id);
  const publication = record.github;
  const account = signedAccount(root);
  if (account !== publication.account) notYours(id, publication.issue?.number ?? 0, account);
  const { repository } = publication;
  const number = publication.issue!.number;
  // A read that fails is no answer: it throws here, and nothing is written. The website's record says what is accepted,
  // so without its answer nothing is written either.
  if (websiteDown(id)) throw boardUnreachable();
  const accepted = acceptanceFor(root, record);
  if (accepted !== null) {
    const wasClosed = publication.issueState === 'closed';
    const website: Website = { recorded: boardAddress() === '' ? null : true };
    // The issue first, then the branch: a stop in between is finished by running `close` again.
    if (!wasClosed) setIssueState(root, repository, number, 'closed');
    const branch = finishBranch(root, record, accepted);
    const first = wasClosed ? `Closed already: ${id}.` : `Closed: ${id}.`;
    return { id, outcome: 'accepted', accepted, recorded: website.recorded, branchKept: branch.kept, lines: [first, ...acceptedLines(record, accepted.n, accepted.solver, website), ...branch.lines] };
  }
  const already = publication.issueState === 'closed';
  if (!already) setIssueState(root, repository, number, 'closed');
  return closed(id, already ? 'already-closed' : 'closed', finishBranch(root, record, undefined));
}
