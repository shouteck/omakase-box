import { invalid,isObject,signedAccount,type GitHubPublication,publicationRef,remoteBranchSha,remoteGit,recoverIssue,api,apiOnce,login } from './gh.js';
import { newWorkOf } from './first-sight.js';
import { readPaying } from './board.js';
import { DoorRefused, scanOutgoing } from './outbound.js';
import { emitMergeNotice, showPath } from './notice.js';
import { checkSolutionHistory } from './collect.js';
import { branchChangeExplained, mergedSolutions, mergedWords, type PushedSight } from './merged-solutions.js';
import { acceptanceOf, acceptedMergeCommit, settleAcceptance } from './accept.js';
import { shareMerged } from './chain.js';
import { BountyRefused } from './errors.js';
import { editedByOther,readEnding,type Ending } from './github-bounty.js';
import { git,gitOutcome } from './git.js';
import { attemptsOf,appendEvents,isOpenStage,transitionTo } from './record.js';
import type { BountyRecord } from './record.js';

import { boundAmount,formatFact,formatFor,readFormat,renderFormat } from './format.js';
import { parsePayTo,unattributedOf,type PayOutcome,type Unattributed } from './pay.js';

// A local decision finishes outside: the decision comments, the issue close
// and the bounty-branch removal — retried runs resume by stable comment
// markers so nothing lands twice. The owner decided on 15 October 2026 that
// this runs whatever the standing answer is; when the answer is not
// 'allowed' and this run actually changed GitHub, one line says so through
// the merge-notice listener.
// BT101: called only by reconcile, as the `decision` row's sender, past the door: the owner's word for a bounty picked
// up from another machine (BT52) is checked there, and each decision comment meets the scan here before it is sent.
export function syncGitHubDecision(root: string, record: BountyRecord): void {
  const publication = record.github;
  if (publication === undefined) return;
  // 'reject', 'withdraw' and 'undo' stay in the list for records written
  // while those commands existed; 'close' carries the same work now.
  // A taken or answered step of an apply is not a decision: only the events that end or change the bounty are sent (BT116).
  const decisions = record.events.filter(entry => ['apply', 'reject', 'withdraw', 'undo', 'merged', 'close'].includes(entry.command ?? '') && !(['taken', 'answered', 'posted'] as readonly string[]).includes(entry.stage));
  const event = decisions.at(-1);
  // An ending taken from another copy, or made on this computer only, has nothing to send (BT102).
  if (event === undefined || record.events.findLast(entry => entry.stage !== 'paid' && !isOpenStage(entry.stage))?.command === 'shared') return;
  // Whether this run touched GitHub at all — a posted comment, a closed
  // issue or a removed branch. The unasked line below fires only on change.
  let changed = false;
  // BT116/A: the branch-removed note, written only once the branch is really removed (or already gone).
  let noteBranchRemoval: (() => void) | null = null;
  let branchGone = false;
  try {
    if (signedAccount(root) !== publication.account) return invalid('github-account-changed', 'the account that started this post must finish outside work; next: sign in with gh auth login');
    if (publication.issue === null) {
      publication.issue = recoverIssue(root, publication);
      appendEvents(root, record, 'issue-recorded');
    }
    if (publication.issue !== null) {
      const endpoint = `repos/${publication.repository}/issues/${publication.issue.number}`;
      const snapshot = closingIssue(root, publication);
      const comments = snapshot.comments;
      const other = mergedElsewhere(root, record, publication, publication.issue.number, snapshot.body);
      if (other !== null) {
        publication.state = 'closed';
        publication.pending = null;
        delete publication.pay;
        git(root, ['update-ref', '-d', publicationRef(record.id)]);
        transitionTo(root, record, 'applied', { command: 'shared', merge: other.merge, ...(other.pullRequest === null ? {} : { reason: `pull request #${other.pullRequest}` }) });
        emitMergeNotice(`${record.id} — another copy finished it on GitHub (merged as ${other.merge.slice(0, 12)}); no comment and no payment request from here`);
        return;
      }
      // BT116/E: a rejection or withdrawal is never written while GitHub says a solution is merged into this bounty's branch.
      // A read that fails throws here, so the decision stays pending and nothing is written.
      if (event.stage === 'rejected' || event.stage === 'withdrawn') {
        const sight = newWorkOf(root, record);
        const merged = mergedSolutions(root, publication.repository, publication.branch, publication.account, publication.commit, sight);
        if (merged.length > 0) {
          // An accept comment decides over merges; with none, one merge stands and several wait for the poster.
          const accepted = acceptanceOf(root, record.id, publication.repository, publication.issue.number, publication.account, publication.branch, publication.commit, sight);
          if (accepted === null) throw new BountyRefused('merged-unchosen', `${mergedWords(merged)}, and none is accepted; nothing was written; next: omakase-box accept ${record.id} <number> <commit>`);
          const merge = merged.find(solution => solution.n === accepted.n)?.mergeCommit ?? acceptedMergeCommit(root, publication.repository, accepted.n);
          if (merge === null) throw new BountyRefused('accepted', `${record.id} has an accepted solution (#${accepted.n}); nothing was written; next: omakase-box unaccept ${record.id}`);
          settleAcceptance(root, record, accepted);
          git(root, ['update-ref', '-d', publicationRef(record.id)]);
          publication.state = 'closed';
          publication.pending = null;
          recordAcceptedPayee(root, record, accepted);
          transitionTo(root, record, 'applied', { command: 'close', merge, reason: `pull request #${accepted.n}` });
          // The ending this command shared before GitHub could be read is replaced for every other copy.
          shareMerged(root, record, undefined, merge, false);
          appendEvents(root, record, 'decision-sent');
          return;
        }
      }
      for (const decision of decisions) {
        const marker = `<!-- box-bounty:${record.id}:${decision.command} -->`;
        const fact = decision.command === 'merged' ? `Solution${decision.attempt !== undefined ? ` #${decision.attempt}` : ''} is merged on the bounty's branch as commit ${decision.merge} (${decision.reason ?? decision.merge}) — merged in the owner's checkout; it reaches this repository when the owner pushes it.`
          : decision.stage === 'applied' ? `Applied as commit ${decision.merge}.`
          : decision.stage === 'rejected' ? `Rejected. Recorded reason: ${decision.reason}`
          : decision.stage === 'undone' ? `Undo recorded as commit ${decision.merge}.`
          : 'Withdrawn.';
        const body = `${fact}\n\n${marker}`;
        if (!comments.some(entry => isObject(entry) && entry['body'] === body && isObject(entry['user']) && entry['user']['login'] === publication.account)) {
          // A recorded reason is the agent's own text: it meets the scan as it goes out (BT101's door).
          scanOutgoing(record.id, [['(decision comment)', fact]]);
          const response = api(root, `${endpoint}/comments`, { body });
          if (!isObject(response) || response['body'] !== body || !isObject(response['user']) || response['user']['login'] !== publication.account) return invalid('github-response-invalid', 'GitHub did not confirm the decision comment; next: run omakase-box close again; omakase-box status shows what is recorded');
          comments.push(response);
          changed = true;
        }
      }
      noteBranchRemoval = () => {
      // Before the branch goes, name what removing it loses: a history post's
      // branch can carry commits that exist nowhere else — the poster's
      // unpushed commits and the tool's work-in-progress commit. Their shas
      // stay reachable through the record, but a reader of the issue is owed
      // the names. The marker keeps a retry from naming them twice.
      const pushed = publication.pushed ?? [];
      if (publication.kind === 'history' && pushed.length > 0) {
        const marker = `<!-- box-bounty:${record.id}:branch-removed -->`;
        // Each subject quoted, as the note below: a solver's commit, merged
        // by apply and published by a later post, can be among them (BT43).
        const body = `The bounty branch \`${publication.branch}\` is removed. It carried ${pushed.length} commit(s) that existed only there — their identifiers stay valid in any clone that fetched them: ${pushed.map(commit => `\`${commit.sha}\` ${showPath(commit.subject)}`).join(', ')}.\n\n${marker}`;
        if (!comments.some(entry => isObject(entry) && entry['body'] === body && isObject(entry['user']) && entry['user']['login'] === publication.account)) {
          const response = api(root, `${endpoint}/comments`, { body });
          if (!isObject(response) || response['body'] !== body || !isObject(response['user']) || response['user']['login'] !== publication.account) return invalid('github-response-invalid', 'GitHub did not confirm the branch-removal comment; next: run omakase-box close again; omakase-box status shows what is recorded');
          changed = true;
        }
      }
      };
      const read = readFormat(snapshot.body);
      publication.formatRead = read.kind === 'present' ? 'differs-from-record' : read.kind;
      publication.formatReadAt = new Date().toISOString();
      publication.formatUnavailableAt = null;
      if (read.kind === 'invalid') publication.formatRepair = 'preserved-invalid';
      let closed: unknown;
      if (read.kind === 'present') {
        try {
          // The block already on the issue is the bound public artifact: at
          // close only `state` may change — every other field, the reward
          // among them, keeps the bytes it went public with. Nothing re-read
          // from the record can reach the block here, so it can never be made
          // to disagree with the listing text above it by an edited record
          // (BT11a fix round).
          const body = snapshot.body.slice(0, read.start) + renderFormat({ ...read.value, state: formatFor(record).state });
          closed = api(root, endpoint, { state: 'closed', body }, 'PATCH');
          if (!isObject(closed) || closed['body'] !== body) throw new Error('format update was not confirmed');
          publication.formatRead = formatFact(body, formatFor(record));
          publication.formatRepair = 'updated';
        } catch { publication.formatRepair = 'update-failed'; closed = api(root, endpoint, { state: 'closed' }, 'PATCH'); }
      } else closed = api(root, endpoint, { state: 'closed' }, 'PATCH');
      if (!isObject(closed) || closed['state'] !== 'closed') return invalid('github-response-invalid', 'GitHub did not confirm issue closure; next: run omakase-box close again; omakase-box status shows what is recorded');
      // The record not yet showing 'closed' means this run closed it; a
      // body the PATCH rewrote (the format block) is a real change too.
      if (publication.state !== 'closed' || closed['body'] !== snapshot.body) changed = true;
    }
    // A bounty that stated a reward and ends on a merged solution records
    // whom to pay: the pull request description is re-read now — with the
    // account that last edited it — so the pay message the agent relays says
    // what the solver actually left there (BT11b). $0 and non-merged closes
    // record nothing. Before the branch step, so a branch that cannot advance
    // never holds the message back (BT51).
    // BT67: the payee is gated first, on what this machine saw when it first recorded the merged head; a head that
    // was not new work, or that has no such evidence, names nobody and reads nothing. Recomputed on every unfinished
    // close, so a payee an earlier run recorded is replaced, never kept.
    if (event.merge !== undefined && (boundAmount(record) ?? 0) > 0) {
      const unattributed = attributionOf(publication, record, event);
      if (unattributed !== null) publication.pay = { pr: unattributed.pr, solver: null, link: null, testMode: false, editedBy: null, unattributed: unattributed.reason };
      else {
        const pay = readPay(root, publication, record, event);
        const paying = readPaying(record.id, pay.solver);
        publication.pay = paying === undefined ? pay : { ...pay, paying };
      }
    }
    // A merge moves the bounty branch to the chosen head, so GitHub marks the
    // pull request merged (BT51). A record already closed is finished: an
    // ending from before this step stays as it ended.
    const solution = (event.command === 'apply' || event.command === 'merged') && publication.state !== 'closed' ? decidedSolution(record, event) : null;
    if (solution !== null) {
      const advanced = advanceBountyBranch(root, record, publication, solution, event.merge, event.landing);
      if (advanced.pushed) changed = true;
      if (advanced.notAdvanced !== null) {
        // A retry cannot change these: the head itself is the reason.
        const next = /^head-/.test(advanced.notAdvanced)
          ? 'next: ask the owner — this head will not be moved onto the bounty branch, so GitHub will not mark this pull request merged; whether to credit it and when to remove the branch are the owner\'s call'
          : `next: omakase-box close ${record.id} retries this`;
        publication.pending = `github-decision-pending (bounty-branch-not-advanced: ${advanced.notAdvanced}): local merged stands; ${publication.branch} stays as it is; ${next}`;
        appendEvents(root, record, 'decision-pending');
        return;
      }
      if (advanced.deleted) { changed = true; branchGone = true; }
    } else {
      const tip = remoteBranchSha(root, publication.repository, publication.branch);
      if (tip === null) branchGone = true;
      else if (removeBountyBranch(root, publication, tip, [], newWorkOf(root, record))) { changed = true; branchGone = true; }
    }
    if (branchGone) noteBranchRemoval?.();
    git(root, ['update-ref', '-d', publicationRef(record.id)]);
    publication.state = 'closed';
    // The note prints on close's and apply's output, each subject quoted as
    // in the comment above (BT43 correction 4).
    if (publication.kind === 'history' && (publication.pushed?.length ?? 0) > 0) {
      publication.closedNote = `${publication.branch} carried ${publication.pushed!.length} commit(s) published only there — ${publication.pushed!.map(commit => `${commit.sha.slice(0, 12)} ${showPath(commit.subject)}`).join(', ')} — and is now removed`;
    }
    publication.pending = null;
    delete record.waiting; // the held outside close is done
  } catch (error) {
    const detail = error instanceof BountyRefused ? ` (${error.reason}: ${error.message})` : '';
    // The retry is `close` whatever the local decision was — on an ended
    // record it retries exactly this outside work. The local word names the
    // recorded decision with today's vocabulary.
    const local = ({ undo: 'revert', reject: 'close', withdraw: 'close' } as Record<string, string>)[event.command ?? ''] ?? event.command;
    publication.pending = `github-decision-pending${detail}: local ${local} stands; retry omakase-box close ${record.id} to comment, close the issue and remove ${publication.branch}`;
    if (error instanceof DoorRefused) { appendEvents(root, record, 'decision-refused'); throw error; }
  }
  appendEvents(root, record, publication.state === 'closed' && publication.pending === null ? 'decision-sent' : 'decision-pending');
}

// The merge another copy finished this bounty with: only a closed issue whose block, never edited by another account, names
// a merge this record does not hold. A comment is no evidence, and an open issue is finished here (BT102).
function mergedElsewhere(root: string, record: BountyRecord, publication: GitHubPublication, number: number, body: string): Extract<Ending, { stage: 'applied' }> | null {
  const said = readEnding(body, false);
  if (said?.stage !== 'applied' || record.events.some(event => event.merge === said.merge)) return null;
  const issue = api(root, `repos/${publication.repository}/issues/${number}`);
  if (!isObject(issue) || issue['state'] !== 'closed' || issue['body'] !== body) return null;
  return editedByOther(root, publication.repository, number, publication.account) ? null : said;
}

const branchChanged = (publication: GitHubPublication, tip: string): BountyRefused =>
  new BountyRefused('github-branch-changed', `${publication.branch} on the remote is ${tip}, not the ${publication.commit} this tool posted — it was changed outside the tool; removing it is not this tool's call; next: ask the owner — the remote branch was changed outside the tool and removing it is not this tool's call`);

// The solution a merge decision names: the collected attempt's commit and pull
// request, or the commit and number the hand-merge scan wrote on the event.
// Null when the record names no pull request (records from before pull
// requests were the only return), which keeps the plain tip check.
// BT67: a merged pull request names a payee only when its head's first-sight facts both say new. A returned folder
// (no pull request) is not a GitHub head and keeps its own rule.
function attributionOf(publication: GitHubPublication, record: BountyRecord, event: { attempt?: number; reason?: string }): { pr: number; reason: Unattributed } | null {
  const attempt = event.attempt !== undefined ? attemptsOf(record).find(entry => entry.n === event.attempt) : undefined;
  const pr = attempt?.pullRequest ?? decidedPullRequest(event);
  if (pr === null) return null;
  const commit = decidedSolution(record, event)?.commit;
  const entry = commit === undefined ? undefined : publication.seenPullRequests?.find(seen => seen.n === pr && seen.commit === commit);
  const reason = unattributedOf(entry?.firstSight);
  return reason === null ? null : { pr, reason };
}
function decidedSolution(record: BountyRecord, event: { attempt?: number; reason?: string }): { commit: string; pr: number; collectedAt?: string } | null {
  const attempt = event.attempt !== undefined ? attemptsOf(record).find(entry => entry.n === event.attempt) : undefined;
  const pr = attempt?.pullRequest ?? decidedPullRequest(event);
  const commit = attempt?.commit ?? /^commit ([a-f\d]{40})/.exec(event.reason ?? '')?.[1];
  if (pr === null || commit === undefined) return null;
  return attempt?.at === undefined ? { commit, pr } : { commit, pr, collectedAt: attempt.at };
}
const decidedPullRequest = (event: { reason?: string }): number | null => {
  const match = /pull request #(\d+)/.exec(event.reason ?? '');
  return match !== null ? Number(match[1]) : null;
};

function readPull(root: string, publication: GitHubPublication, pr: number): { merged: boolean; createdAt: string } {
  const data = api(root, `repos/${publication.repository}/pulls/${pr}`);
  if (!isObject(data) || typeof data['created_at'] !== 'string') return invalid('github-response-invalid', 'GitHub returned unreadable pull request facts; next: check gh and rerun the same command');
  return { merged: data['merged'] === true, createdAt: data['created_at'] };
}

// A stranger can open a pull request whose head is the owner's own commit,
// already public. Moving the branch would have GitHub mark that stranger's pull
// request merged. Two facts name it: what landed the head on the owner's branch
// is older than the pull request, and the head was already on the default
// branch on GitHub. A stranger cannot forge the first: that commit's date is
// fixed by its id (BT51).
// A commit date has whole seconds and the collected time has milliseconds, so
// the second is what is compared (BT51-ci2).
export const landedSinceCollected = (landed: number, collectedAt: number): boolean => landed >= Math.floor(collectedAt / 1000) * 1000;
function landedBeforePull(root: string, publication: GitHubPublication, solution: { commit: string; pr: number; collectedAt?: string }, merge: string | undefined): boolean {
  const head = solution.commit;
  const landed = merge === undefined ? Number.NaN : Date.parse(gitOutcome(root, ['show', '-s', '--format=%cI', merge]).stdout.trim());
  // Landed after this machine collected the pull request: it existed by then,
  // so the answer is known without asking GitHub.
  if (solution.collectedAt !== undefined && landedSinceCollected(landed, Date.parse(solution.collectedAt))) return false;
  if (!(landed < Date.parse(readPull(root, publication, solution.pr).createdAt))) return false;
  const info = api(root, `repos/${publication.repository}`);
  if (!isObject(info) || typeof info['default_branch'] !== 'string') return invalid('github-response-invalid', 'GitHub returned an unreadable repository; next: check gh and rerun the same command');
  const compared = api(root, `repos/${publication.repository}/compare/${encodeURIComponent(info['default_branch'])}...${head}`);
  if (!isObject(compared)) return invalid('github-response-invalid', 'GitHub returned an unreadable comparison; next: check gh and rerun the same command');
  return compared['status'] === 'behind' || compared['status'] === 'identical';
}

// The shipped waits, in seconds, after a push before the mark is read.
export const MARK_WAITS = [1, 2, 3, 4];
const pauseRealSeconds = (seconds: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000); };
let pauseSeconds: (seconds: number) => void = pauseRealSeconds;
// Tests replace the pause (as setMergeNoticeListener replaces the notice); null restores the real wait.
export function setMarkPauseForTests(pause: ((seconds: number) => void) | null): void { pauseSeconds = pause ?? pauseRealSeconds; }

// PLATFORM.md 3.3 step 3. Move the bounty branch to the chosen head without
// force, read the pull request back, and remove the branch only when GitHub
// reports it merged — `gh pr merge`'s order. Every way this stops leaves the
// branch and is a named reason; only a branch changed by someone else keeps
// today's refusal.
/**
 * BT116/A: removes the bounty branch whose tip is `tip`. A tip that is the posted commit, one of `known`, or one this copy
 * already has is removed as before, with no GitHub read. Another tip that a GitHub merge explains is removed once GitHub's
 * default branch has it; until then the branch is kept, and one line says so. Any other tip refuses, and nothing is removed.
 */
function removeBountyBranch(root: string, publication: GitHubPublication, tip: string, known: readonly string[] = [], sight?: PushedSight): boolean {
  const here = tip === publication.commit || known.includes(tip) || gitOutcome(root, ['merge-base', '--is-ancestor', tip, 'HEAD']).status === 0;
  if (!here) {
    if (!branchChangeExplained(root, publication.repository, publication.branch, publication.account, publication.commit, tip, sight, true)) throw branchChanged(publication, tip);
    const info = apiOnce(root, `repos/${publication.repository}`);
    const base = isObject(info) && typeof info['default_branch'] === 'string' ? info['default_branch'] : null;
    if (base === null) throw new BountyRefused('github-response-invalid', 'GitHub returned an unreadable repository; nothing was removed; next: run omakase-box close again');
    const compared = apiOnce(root, `repos/${publication.repository}/compare/${encodeURIComponent(base)}...${tip}`);
    const status = isObject(compared) ? compared['status'] : undefined;
    if (status !== 'behind' && status !== 'identical') {
      emitMergeNotice(`${publication.branch} was kept: its tip ${tip.slice(0, 12)} is a merge that the default branch does not have yet`);
      return false;
    }
  }
  remoteGit(root, publication.repository, ['push', `:refs/heads/${publication.branch}`]);
  return true;
}
function advanceBountyBranch(root: string, record: BountyRecord, publication: GitHubPublication, solution: { commit: string; pr: number; collectedAt?: string }, merge: string | undefined, landing?: string): { notAdvanced: string | null; pushed: boolean; deleted: boolean } {
  let pushed = false;
  const stop = (notAdvanced: string) => ({ notAdvanced, pushed, deleted: false });
  try {
    if (landing !== undefined) {
      if (!readPull(root, publication, solution.pr).merged) return stop('not-marked-merged');
      const tip = remoteBranchSha(root, publication.repository, publication.branch);
      if (tip === null) return { notAdvanced: null, pushed, deleted: false };
      return { notAdvanced: null, pushed, deleted: removeBountyBranch(root, publication, tip, landing === undefined ? [] : [landing], newWorkOf(root, record)) };
    }
    if (gitOutcome(root, ['merge-base', '--is-ancestor', publication.commit, solution.commit]).status !== 0) return stop('head-not-descended');
    try { checkSolutionHistory(root, record, publication, solution.commit); }
    catch (error) {
      if (error instanceof BountyRefused) return stop(`head-refused, ${error.reason}`);
      throw error;
    }
    const tip = remoteBranchSha(root, publication.repository, publication.branch);
    if (tip === null) return readPull(root, publication, solution.pr).merged ? { notAdvanced: null, pushed, deleted: false } : stop('bounty-branch-missing');
    // BT116: a tip GitHub made by merging into the branch is not moved; the removal rule judges it.
    if (tip !== publication.commit && tip !== solution.commit) return { notAdvanced: null, pushed, deleted: removeBountyBranch(root, publication, tip, [], newWorkOf(root, record)) };
    if (tip === publication.commit) {
      if (landedBeforePull(root, publication, solution, merge)) return stop('head-predates-pull-request');
      // Without force, so GitHub takes it only as a fast-forward; the proven
      // commit, never a name that resolves again (BT32).
      try { remoteGit(root, publication.repository, ['push', `${solution.commit}:refs/heads/${publication.branch}`]); }
      catch (error) {
        if (error instanceof BountyRefused) return stop('push-refused');
        throw error;
      }
      pushed = true;
    }
    // Real GitHub marks a moment after the push (seen in the sandbox, BT51), so
    // a run that just pushed waits briefly; a late mark past that is the retry's.
    let marked = readPull(root, publication, solution.pr).merged;
    for (const seconds of pushed ? MARK_WAITS : []) {
      if (marked) break;
      pauseSeconds(seconds);
      marked = readPull(root, publication, solution.pr).merged;
    }
    if (!marked) return stop('not-marked-merged');
    return { notAdvanced: null, pushed, deleted: removeBountyBranch(root, publication, tip, [solution.commit], newWorkOf(root, record)) };
  } catch (error) {
    if (error instanceof BountyRefused && error.reason !== 'github-branch-changed') return stop(error.reason);
    throw error;
  }
}

// Acquire the current issue body and every decision comment in one paginated
// GitHub request per page. This replaces the comments-only REST read, so
// preserving an edited visible body costs no extra process on the close path.
function closingIssue(root: string, publication: GitHubPublication): { body: string; comments: unknown[] } {
  const [owner, name] = publication.repository.split('/');
  const comments: unknown[] = [];
  let after: string | null = null;
  let body: string | undefined;
  const seenAfter = new Set<string>();
  for (;;) {
    const data = api(root, 'graphql', {
      query: 'query($owner:String!,$name:String!,$number:Int!,$after:String){repository(owner:$owner,name:$name){issue(number:$number){body author{login} comments(first:100,after:$after){edges{cursor node{body author{login}}} pageInfo{hasNextPage}}}}}',
      variables: { owner, name, number: publication.issue?.number, after }
    });
    if (!isObject(data) || !isObject(data['data']) || !isObject(data['data']['repository']) || !isObject(data['data']['repository']['issue'])) return invalid('github-response-invalid', 'GitHub returned an unreadable closing issue; next: run omakase-box close again; omakase-box status shows what is recorded');
    const issue = data['data']['repository']['issue'];
    if (typeof issue['body'] !== 'string' || !isObject(issue['author']) || issue['author']['login'] !== publication.account || !isObject(issue['comments'])) return invalid('github-issue-mismatch', 'the closing issue body or author did not match this bounty; next: check the issue on GitHub, then run omakase-box close again');
    body ??= issue['body'];
    if (body !== issue['body']) return invalid('github-issue-changed', 'the issue body changed while its comments were read; next: run omakase-box close again');
    const connection = issue['comments'];
    if (!Array.isArray(connection['edges']) || !isObject(connection['pageInfo'])) return invalid('github-response-invalid', 'GitHub returned unreadable closing comments; next: run omakase-box close again; omakase-box status shows what is recorded');
    let last: string | null = null;
    for (const edge of connection['edges']) {
      if (!isObject(edge) || typeof edge['cursor'] !== 'string' || edge['cursor'] === '' || !isObject(edge['node']) || typeof edge['node']['body'] !== 'string') return invalid('github-response-invalid', 'GitHub returned an unreadable closing comment; next: run omakase-box close again; omakase-box status shows what is recorded');
      const node = edge['node'];
      comments.push({ body: node['body'], user: node['author'] });
      last = edge['cursor'];
    }
    const page = connection['pageInfo'];
    if (page['hasNextPage'] === false) return { body, comments };
    if (page['hasNextPage'] !== true || last === null || seenAfter.has(last)) return invalid('github-response-invalid', 'GitHub returned an unreadable comment cursor; next: run omakase-box close again; omakase-box status shows what is recorded');
    after = last; seenAfter.add(after);
  }
}

/** BT112: an accepted solution that ends the bounty names the solver owed, whatever this copy collected: the pay outcome the merge path records. */
export function recordAcceptedPayee(root: string, record: BountyRecord, accepted: { readonly n: number; readonly solver: string }): void {
  const publication = record.github;
  if (publication === undefined || (boundAmount(record) ?? 0) <= 0) return;
  const pay: PayOutcome = { ...readPay(root, publication, record, { reason: `pull request #${accepted.n}` }), solver: accepted.solver };
  const paying = readPaying(record.id, accepted.solver);
  publication.pay = paying === undefined ? pay : { ...pay, paying };
}

// BT11b — whom a merged solution pays. The description of the merged pull
// request is read again at close, with the account that last edited it, so
// the pay message reflects what the solver actually left there. When the
// read fails, the fact recorded at collection stands and the message says
// the description could not be read again.
function readPay(root: string, publication: GitHubPublication, record: BountyRecord, event: { attempt?: number; reason?: string }): PayOutcome {
  const attempt = event.attempt !== undefined ? attemptsOf(record).find(entry => entry.n === event.attempt) : undefined;
  const pr = attempt?.pullRequest ?? decidedPullRequest(event);
  const solver = attempt?.author ?? (pr !== null ? publication.seenPullRequests?.find(entry => entry.n === pr)?.author ?? null : null);
  const recorded = attempt?.payTo ?? (pr !== null ? publication.seenPullRequests?.find(entry => entry.n === pr)?.payTo : undefined);
  if (pr === null) return { pr: null, solver, link: null, testMode: false, editedBy: null };
  try {
    const fresh = closingPullRequest(root, publication, pr);
    const fact = parsePayTo(fresh.body);
    const link = fact.state === 'recognised' || fact.state === 'test-mode' ? fact.link : null;
    return { pr, solver, link, testMode: fact.state === 'test-mode', editedBy: fresh.editor !== null && fresh.editor !== solver ? fresh.editor : null };
  } catch {
    const link = recorded?.state === 'recognised' || recorded?.state === 'test-mode' ? recorded.link : null;
    return { pr, solver, link, testMode: recorded?.state === 'test-mode', editedBy: null, readFailed: true };
  }
}

// The pull request's description plus the account that last edited it — one
// GraphQL read. `userContentEdits` is empty when the description was never
// edited after opening, so a null editor means the solver's own text.
function closingPullRequest(root: string, publication: GitHubPublication, pr: number): { body: string; editor: string | null } {
  const [owner, name] = publication.repository.split('/');
  const data = api(root, 'graphql', {
    query: 'query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){body userContentEdits(last:1){nodes{editor{login}}}}}}',
    variables: { owner, name, number: pr }
  });
  if (!isObject(data) || !isObject(data['data']) || !isObject(data['data']['repository']) || !isObject(data['data']['repository']['pullRequest'])) throw new Error('github-response-invalid: GitHub returned an unreadable pull request');
  const pullRequest = data['data']['repository']['pullRequest'];
  if (typeof pullRequest['body'] !== 'string') throw new Error('github-response-invalid: GitHub returned an unreadable pull request description');
  const edits = pullRequest['userContentEdits'];
  let editor: string | null = null;
  if (isObject(edits) && Array.isArray(edits['nodes'])) {
    const last = edits['nodes'].at(-1);
    if (isObject(last) && isObject(last['editor']) && typeof last['editor']['login'] === 'string') editor = login(last['editor']['login']);
  }
  return { body: pullRequest['body'], editor };
}
