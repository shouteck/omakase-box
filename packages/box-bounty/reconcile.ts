// The two sends a command makes outside: the post (the branch and the issue) and the decision (comments, the issue's state,
// the branch's removal). Each runs from the record as saved, is checked through the door (outbound.ts), and a rerun of the
// same command finishes one that stopped. GitHub takes no idempotency key: the markers and recoverIssue say whether it
// already went.
import { syncGitHubDecision } from './close.js';
import { BountyRefused } from './errors.js';
import { api, ensureLabel, invalid, isObject, issueNumber, namesGitHubCause, recoverIssue, remoteGit } from './gh.js';
import { emitMergeNotice, inRead } from './notice.js';
import { sentEarlierLine } from './wording.js';
import { checkedForIssue, DoorRefused } from './outbound.js';
import { appendEvents, type BountyRecord } from './record.js';
import { readStored } from './keep.js';

const folded = (root: string, id: string): BountyRecord | null => readStored(root, id).record;

// The branch push and the issue: BT69's checked commit is the one object pushed, then the issue is found by its marker
// or created. A failure leaves the publication's pending line for `post` to name.
export function sendIssue(root: string, id: string): void {
  const record = folded(root, id);
  if (record === null) throw new DoorRefused('nothing-owed', `${id} has no record; nothing was posted`);
  const checked = checkedForIssue(root, record);
  const publication = record.github!;
  const repository = publication.repository;
  try {
    remoteGit(root, repository, ['push', `${checked}:refs/heads/${publication.branch}`]);
    publication.state = 'branch-pushed';
    appendEvents(root, record);
    if (publication.issue === null) {
      publication.issue = recoverIssue(root, publication) ?? (() => {
        ensureLabel(root, repository);
        const created = api(root, `repos/${repository}/issues`, { title: publication.title, body: publication.body, labels: ['box-bounty'] });
        const labels = isObject(created) && Array.isArray(created['labels']) ? created['labels'] : [];
        if (!labels.some(entry => isObject(entry) && entry['name'] === 'box-bounty')) return invalid('github-response-invalid', 'the box-bounty label did not land on the issue; next: check the issue on GitHub; omakase-box status shows what was recorded');
        return issueNumber(created, repository);
      })();
    }
    publication.state = 'posted'; publication.pending = null;
    appendEvents(root, record);
  } catch (error) {
    publication.pending = `post-incomplete: ${publication.state}; issue ${publication.issue?.url ?? 'not recorded'}; retry omakase-box post ${id} or remove with omakase-box close ${id}`;
    appendEvents(root, record);
    // A named GitHub cause travels with the refusal (BT50); its own next step is dropped, since this one says how to
    // resume the post.
    const cause = namesGitHubCause(error) ? `; ${error.reason}: ${error.message.split('; next:')[0]}` : '';
    return invalid('github-post-incomplete', `${publication.pending}${cause}; next: retry omakase-box post ${id} or remove it with omakase-box close ${id}`);
  }
}

// BT101 stage 3: a read only observes (notice.ts keeps the flag, below every module that asks it).
export { asRead, inRead, readOnlyProcess } from './notice.js';

/** An ending sends its decision outside; the record as it now stands is returned, since the send wrote its own copy. A send
    that cannot finish leaves the pending line on the record, which the command's output names. `owedEarlier` marks a rerun:
    what an earlier run left unsent is said as it goes out. */
export function sendDecision(root: string, id: string, options: { readonly owedEarlier?: boolean } = {}): BountyRecord {
  if (!inRead()) {
    const record = folded(root, id);
    if (record?.github !== undefined) {
      const wasPending = record.github.pending !== null;
      try { syncGitHubDecision(root, record); }
      catch (error) { if (!(error instanceof BountyRefused)) throw error; }
      const after = folded(root, id)?.github;
      if (options.owedEarlier === true && wasPending && after?.state === 'closed' && after.pending === null) emitMergeNotice(sentEarlierLine(`decision:${id}`, 'decision comments and issue state'));
    }
  }
  const record = folded(root, id);
  if (record === null) throw new BountyRefused('record-corrupt', `the record of ${id} could not be read after its decision was sent; next: omakase-box status ${id}`);
  return record;
}
