// The held-action bookkeeping: the waiting mark a held action leaves on the
// record, and the shown-state comparison an owner's one-bounty answer to a
// secret-scan hold is bound to. BT104 removed the permission step (ownerGate,
// allowedByFor): posting and merging never wait for a permission.

import type { WaitingFor } from './record.js';
import { appendEvents,transitionTo } from './record.js';
import type { BountyRecord } from './record.js';

// An action held for the owner: mark the record so status and the
// open-bounties line show the named waiting state. A bounty already waiting
// keeps its first wait time — the state does not move just because the same
// held command ran again. A recorded owner answer carries forward only
// while the wait is still the same action to the same destination — a hold
// the answered rerun uncovered keeps it; a different held action never
// inherits it.
export function waitForOwner(repoRoot: string, record: BountyRecord, waiting: WaitingFor): void {
  // Merge waits never carry an owner answer on the record: the answer
  // lives in the owner's settings outside the repository (BT13) — a
  // record field is forgeable by whoever edits the checkout's files.
  const carried = waiting.for !== 'merge' && record.waiting !== undefined && record.waiting.for === waiting.for && record.waiting.to === waiting.to
    ? record.waiting.answered : undefined;
  record.waiting = { ...waiting, at: record.waiting?.at ?? waiting.at, ...(carried !== undefined ? { answered: carried } : {}) };
  if (record.stage === 'waiting') appendEvents(repoRoot, record, 'held');
  else transitionTo(repoRoot, record, 'waiting');
}

// What the owner was shown would be published, compared field by field —
// the shape WaitingFor.shown and WaitingFor.answered.shown both carry.
export function sameShown(a: WaitingFor['shown'], b: WaitingFor['shown']): boolean {
  return a !== undefined && b !== undefined
    && a.base === b.base && a.head === b.head && a.tip === b.tip
    && a.pushed.join('\n') === b.pushed.join('\n')
    && a.include.join('\n') === b.include.join('\n')
    && a.leftHome === b.leftHome && a.untracked === b.untracked;
}
