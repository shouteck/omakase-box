// The omakase-box commands that live one level above the store: post and
// close. They compose record writes and outside sync — nothing here is read
// by record.ts. Moved out of record.ts unchanged (BT25); postBounty stays
// the two-line forwarder to postGitHub it was. (retiredRoute and
// requireCurrentDelivery are record-reading predicates with callers in
// github.ts and four other modules — they stayed in record.ts per the
// brief's lower-level-module rule, since moving them here would have closed
// a github.ts <-> commands.ts import cycle.)

import { acceptanceOf, acceptedMergeCommit, mergedOf, settleAcceptance } from './accept.js';
import { mergedWords } from './merged-solutions.js';
import { readBeforeAction } from './rebuild.js';
import { tellBoard } from './board.js';
import { BountyRefused } from './errors.js';
import { boundAmount } from './format.js';
import { postGitHub } from './post.js';
import { sendDecision } from './reconcile.js';
import { recordAcceptedPayee } from './close.js';
import { emitMergeNotice } from './notice.js';
import { payNotice } from './pay.js';
import { dropDurabilityRefs,isOpenStage,loadRecord,settleScanFindings,transitionTo } from './record.js';
import type { BountyRecord } from './record.js';

export function postBounty(repoRoot: string, id: string, to = 'github', opts?: { choice?: import('./gh.js').GitHubChoice }): { record: BountyRecord; destination: string } {
  if (to !== 'github') throw new BountyRefused('folder-delivery-retired', 'folder delivery was retired; next: post to GitHub with omakase-box post <id>. A private repository cannot be handed off with this tool');
  return postGitHub(repoRoot, id, opts);
}

export interface CloseOutcome {
  /** A bounty with a reward that closed on a merge carries the message for
      the owner — whom to pay and where (BT11b). */
  readonly payMessage?: readonly string[];
  readonly record: BountyRecord;
  readonly outcome: 'rejected' | 'withdrawn' | 'already-ended';
  /** BT116: the merged solution this close ended the bounty on, when it was not already recorded as accepted. */
  readonly accepted?: { readonly n: number; readonly solver: string };
}

// `close` is the one command that ends a bounty with nothing merged. On any
// open stage it works: with `--reason` the record lands `rejected` and keeps
// the reason on the event (what `reject` alone could do); without one it
// lands `withdrawn` (what `withdraw` did, including on a draft). On an ended
// bounty it retries any outside work the ending still owes — the resync each
// old ending offered its own stage — and reports the ended state by name.
export function closeBounty(repoRoot: string, id: string, reason?: string): CloseOutcome {
  const text = reason?.trim() ?? '';
  if (reason !== undefined && text === '') {
    throw new BountyRefused('missing-reason', `close needs a nonempty reason or none; next: omakase-box close ${id}, or omakase-box close ${id} --reason "<why the bounty ended without a merge>"`);
  }
  const hereOnly = readBeforeAction(repoRoot, id, 'close');
  const record = loadRecord(repoRoot, id);
  if (isOpenStage(record.stage) && record.github?.state === 'posted' && record.github.issue != null) {
    // A read that fails is no answer: it throws here, and nothing is written.
    const pub = record.github;
    const accepted = acceptanceOf(repoRoot, id, pub.repository, pub.issue!.number, pub.account, pub.branch, pub.commit);
    // Close ends an accepted bounty only when GitHub says the accepted pull request is merged; it then ends as accepted and merged.
    const merge = accepted === null ? null : acceptedMergeCommit(repoRoot, pub.repository, accepted.n);
    if (accepted !== null && merge === null) throw new BountyRefused('accepted', `${id} has an accepted solution (#${accepted.n}); nothing was closed; next: omakase-box unaccept ${id}`);
    if (accepted === null) {
      // Merged solutions with none accepted: nobody is chosen for the poster. With only unconfirmed ones, a stated reason ends it.
      const merged = mergedOf(repoRoot, record);
      const unconfirmed = merged.every(solution => solution.unconfirmed);
      if (merged.length > 0 && (text === '' || !unconfirmed)) {
        const choose = `omakase-box accept ${id} ${merged.length === 1 ? `${merged[0]!.n} ${merged[0]!.head.slice(0, 12)}` : '<number> <commit>'}`;
        const words = merged.length === 1 ? mergedWords(merged) : `${mergedWords(merged)}, and none is accepted`;
        throw new BountyRefused('merged-unchosen', `${words}; nothing was closed; next: ${choose}${unconfirmed ? `, or omakase-box close ${id} --reason "<why>"` : ''}`);
      }
    }
    if (accepted !== null && merge !== null) {
      // BT116: a merge with no accept comment is settled as accept settles it (one comment, the issue closed), then ends accepted.
      const posted = settleAcceptance(repoRoot, record, accepted);
      record.github.state = 'closed';
      record.github.pending = null;
      recordAcceptedPayee(repoRoot, record, accepted);
      transitionTo(repoRoot, record, 'applied', { command: 'close', merge, reason: `pull request #${accepted.n}` });
      // What is still owed on GitHub goes out now, whichever copy closes: the block, the issue and the branch.
      const merged = sendDecision(repoRoot, id);
      tellBoard(merged, 'merged');
      const payMessage = payNotice(merged, boundAmount(merged));
      return { record: merged, outcome: 'already-ended', ...(posted ? { accepted: { n: accepted.n, solver: accepted.solver } } : {}), ...(payMessage === null ? {} : { payMessage }) };
    }
  }
  if (!isOpenStage(record.stage)) {
    const owing = record.github !== undefined && (record.github.pending !== null || record.github.state !== 'closed');
    const settled = record.github === undefined ? record : sendDecision(repoRoot, id);
    if (owing) tellBoard(settled, settled.stage === 'applied' ? 'merged' : 'closed');
    const retryPay = payNotice(settled, boundAmount(settled));
    return { record: settled, outcome: 'already-ended', ...(retryPay === null ? {} : { payMessage: retryPay }) };
  }
  settleScanFindings(repoRoot, record, 'ended');
  const outcome = text !== '' ? 'rejected' : 'withdrawn';
  if (hereOnly && record.github !== undefined) {
    record.github.state = 'closed';
    record.github.pending = null;
  }
  transitionTo(repoRoot, record, outcome, { ...(text !== '' ? { reason: text } : {}), command: hereOnly ? 'shared' : 'close' });
  dropDurabilityRefs(repoRoot, record);
  if (hereOnly) {
    emitMergeNotice(`${id} — ended on this computer only; nothing was written to GitHub`);
    return { record, outcome };
  }
  const ended = record.github === undefined ? record : sendDecision(repoRoot, id);
  tellBoard(ended, ended.stage === 'applied' ? 'merged' : 'closed');
  const payMessage = payNotice(ended, boundAmount(ended));
  // BT116/E: the decision step found a merged solution and ended the bounty as accepted instead.
  if (ended.stage === 'applied') {
    const reason = ended.events.findLast(event => event.stage === 'applied')?.reason ?? '';
    const n = Number(/^pull request #(\d+)$/.exec(reason)?.[1]);
    return { record: ended, outcome: 'already-ended', accepted: { n, solver: ended.github?.seenPullRequests?.find(entry => entry.n === n)?.author ?? '' } };
  }
  return { record: ended, outcome, ...(payMessage === null ? {} : { payMessage }) };
}
