// BT101 stage 2: the door's checks, run when an owed effect is sent, never when it is owed. Each reads the record as
// folded now, so a forged row or a forged owed event sends nothing. A refusal here is final for that row: the command
// that owes it again re-arms it. BT104: no permission is checked here.
import { BountyRefused } from './errors.js';
import { shipRules } from './never-ship.js';
import { checkOutbound } from './publish-sink.js';
import { isOpenStage, type BountyRecord } from './record.js';
import { hitPlace, scanText } from './scan.js';

/** A refusal by the door: the row is settled `refused` under this reason, and nothing of it was sent. */
export class DoorRefused extends BountyRefused {}

const refuse = (reason: string, message: string): never => { throw new DoorRefused(reason, message); };

// Text about to be published is scanned as it goes out; a hit names where, never the value.
export function scanOutgoing(id: string, fields: readonly (readonly [string, string])[]): void {
  const hits = fields.flatMap(([label, text]) => scanText(label, text));
  if (hits.length > 0) refuse('publish-held', [
    `${id}: ${hits.length} secret-shaped hit(s) in what was about to go out; nothing of it was sent`,
    ...hits.map(hit => `  hit: ${hitPlace(hit)} — ${hit.rule}`),
    'next: remove the flagged text and try again; the local record stands'
  ].join('\n'));
}

/** The door for an issue: the owner's word, the scan of its title and body, then BT69's never-ship sink over what the
    push would send. Returns the one commit the push may name. */
export function checkedForIssue(root: string, record: BountyRecord): string {
  const publication = record.github;
  if (publication === undefined) return refuse('nothing-owed', `${record.id} has no publication to send; nothing was posted`);
  // An ending supersedes a post still owed: a closed bounty is never posted (its decision row closes up what went out).
  if (!isOpenStage(record.stage)) return refuse('bounty-ended', `${record.id} is ${record.stage}; an ended bounty is not posted; nothing was posted`);
  scanOutgoing(record.id, [['(issue title)', publication.title], ['(issue body)', publication.body]]);
  return checkOutbound(root, publication.repository, publication.commit, shipRules(root), record.id);
}
