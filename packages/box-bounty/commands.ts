// The omakase-box commands that live one level above the store: post and
// close. They compose record writes and outside sync — nothing here is read
// by record.ts. Moved out of record.ts unchanged (BT25); postBounty stays
// the two-line forwarder to postGitHub it was. (retiredRoute and
// requireCurrentDelivery are record-reading predicates with callers in
// github.ts and four other modules — they stayed in record.ts per the
// brief's lower-level-module rule, since moving them here would have closed
// a github.ts <-> commands.ts import cycle.)

import { newWorkOf } from './first-sight.js';
import { acceptanceOf, acceptedMergeCommit, mergedOf, settleAcceptance } from './accept.js';
import { mergedWords } from './merged-solutions.js';
import { syncBeforeAction } from './adopt.js';
import { BountyRefused } from './errors.js';
import { boundAmount } from './format.js';
import { postGitHub } from './post.js';
import { sendDecision } from './reconcile.js';
import { recordAcceptedPayee } from './close.js';
import { emitMergeNotice } from './notice.js';
import { payNotice } from './pay.js';
import { dropDurabilityRefs,isOpenStage,loadRecord,settleScanFindings,transitionTo } from './record.js';
import { shareClosed } from './chain.js';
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
  const hereOnly = syncBeforeAction(repoRoot, id, 'close');
  const record = loadRecord(repoRoot, id);
  if (isOpenStage(record.stage) && record.github?.state === 'posted' && record.github.issue != null) {
    // BT116/E: a read that fails is no answer here. The ending is recorded, and the decision step reads GitHub again before it
    // writes anything: a merged solution settles the bounty as accepted, and a failed read leaves the decision pending.
    const pub = record.github;
    let accepted: ReturnType<typeof acceptanceOf> = null;
    let answered = true;
    try { accepted = acceptanceOf(repoRoot, id, pub.repository, pub.issue!.number, pub.account, pub.branch, pub.commit, newWorkOf(repoRoot, record)); }
    catch (error) { if (!(error instanceof BountyRefused)) throw error; answered = false; }
    // BT107: close ends an accepted bounty only when GitHub says the accepted pull request is merged; it then ends as accepted and merged.
    const merge = accepted === null ? null : acceptedMergeCommit(repoRoot, pub.repository, accepted.n);
    if (accepted !== null && merge === null) throw new BountyRefused('accepted', `${id} has an accepted solution (#${accepted.n}); nothing was closed; next: omakase-box unaccept ${id}`);
    if (accepted === null && answered) {
      // BT116: several merged solutions and none accepted: nobody is chosen for the poster, so close refuses and names accept.
      // The listing was read by acceptanceOf above and is not read again.
      const merged = mergedOf(repoRoot, record);
      if (merged.length > 1) throw new BountyRefused('merged-unchosen', `${mergedWords(merged)}, and none is accepted; nothing was closed; next: omakase-box accept ${id} <number> <commit>`);
    }
    if (accepted !== null && merge !== null) {
      // BT116: a merge with no accept comment is settled as accept settles it (one comment, the issue closed), then ends accepted.
      const posted = settleAcceptance(repoRoot, record, accepted);
      record.github.state = 'closed';
      record.github.pending = null;
      recordAcceptedPayee(repoRoot, record, accepted);
      transitionTo(repoRoot, record, 'applied', { command: 'close', merge, reason: `pull request #${accepted.n}` });
      const merged = loadRecord(repoRoot, id);
      const payMessage = payNotice(merged, boundAmount(merged));
      return { record: merged, outcome: 'already-ended', ...(posted ? { accepted: { n: accepted.n, solver: accepted.solver } } : {}), ...(payMessage === null ? {} : { payMessage }) };
    }
  }
  if (!isOpenStage(record.stage)) {
    const settled = record.github === undefined ? record : sendDecision(repoRoot, id);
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
  // BT32: a posted bounty ending is a shared chain event (a draft's close
  // is not — the draft never left the machine, so its ending does not either).
  if (ended.github?.issue !== undefined && ended.github?.issue !== null && ended.stage !== 'applied') {
    shareClosed(repoRoot, ended, outcome, text !== '' ? text : undefined, false);
  }
  const payMessage = payNotice(ended, boundAmount(ended));
  // BT116/E: the decision step found a merged solution and ended the bounty as accepted instead.
  if (ended.stage === 'applied') {
    const reason = ended.events.findLast(event => event.stage === 'applied')?.reason ?? '';
    const n = Number(/^pull request #(\d+)$/.exec(reason)?.[1]);
    return { record: ended, outcome: 'already-ended', accepted: { n, solver: ended.github?.seenPullRequests?.find(entry => entry.n === n)?.author ?? '' } };
  }
  return { record: ended, outcome, ...(payMessage === null ? {} : { payMessage }) };
}
