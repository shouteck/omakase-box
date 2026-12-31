// The post's sends: the branch and the issue. Each runs from the record as saved, and a rerun of the same command
// finishes one that stopped. GitHub takes no idempotency key: the markers and recoverIssue say whether it already went.
import { BountyRefused } from './errors.js';
import { FORMAT_MARKER, formatFor, readFormat, renderFormat } from './format.js';
import { api, ensureLabel, invalid, isObject, issueNumber, namesGitHubCause, publicationRef, pushOrRefuse, recoverIssue, remoteBranchSha } from './gh.js';
import { git } from './git.js';
import { saveRecord, type BountyRecord } from './record.js';
import { dropStored, readStored } from './keep.js';

const folded = (root: string, id: string): BountyRecord | null => readStored(root, id).record;

// The branch push and the issue: the recorded commit is the one object pushed, then the issue is found by its marker
// or created. A push GitHub refuses before anything went out leaves nothing behind; every other stop keeps the file.
export function sendIssue(root: string, id: string): void {
  const record = folded(root, id);
  if (record === null) throw new BountyRefused('nothing-owed', `${id} has no publication to send; nothing was posted`);
  if (record.stage !== 'posting') throw new BountyRefused('bounty-ended', `${record.id} is ${record.stage}; an ended bounty is not posted; nothing was posted`);
  const publication = record.github;
  const repository = publication.repository;
  try {
    const tip = remoteBranchSha(root, repository, publication.branch);
    if (tip !== null && tip !== publication.commit) invalid('github-branch-changed', `${publication.branch} on the remote is ${tip}, not the ${publication.commit} this tool approved — it was changed outside the tool; nothing was posted`);
    pushOrRefuse(root, repository, `${publication.commit}:refs/heads/${publication.branch}`);
    publication.state = 'branch-pushed';
    saveRecord(root, record);
    if (publication.issue === null) {
      publication.issue = recoverIssue(root, publication) ?? (() => {
        ensureLabel(root, repository);
        // A post stopped by an earlier version holds an older block: the issue is made with today's.
        const body = readFormat(publication.body).kind === 'present' ? publication.body
          : publication.body.slice(0, publication.body.indexOf(FORMAT_MARKER)) + renderFormat(formatFor(record));
        const created = api(root, `repos/${repository}/issues`, { title: publication.title, body, labels: ['box-bounty'] });
        const labels = isObject(created) && Array.isArray(created['labels']) ? created['labels'] : [];
        if (!labels.some(entry => isObject(entry) && entry['name'] === 'box-bounty')) return invalid('github-response-invalid', 'the box-bounty label did not land on the issue');
        return issueNumber(created, repository);
      })();
    }
    publication.state = 'posted'; publication.pending = null;
    saveRecord(root, record);
  } catch (error) {
    // A refused first push published nothing: nothing is kept, so a rerun publishes the commit that is HEAD then.
    if (error instanceof BountyRefused && error.reason === 'github-push-refused' && publication.state === 'preparing' && publication.issue === null) {
      git(root, ['update-ref', '-d', publicationRef(id)]);
      dropStored(root, id);
      throw error;
    }
    publication.pending = `post-incomplete: ${publication.state}; issue ${publication.issue?.url ?? 'not recorded'}`;
    saveRecord(root, record);
    if (error instanceof BountyRefused && error.reason === 'github-branch-changed') throw error;
    // A named GitHub cause travels with the refusal (BT50).
    const cause = namesGitHubCause(error) ? `; ${error.reason}: ${error.message}` : '';
    return invalid('github-post-incomplete', `post-incomplete: ${publication.state}; issue ${publication.issue?.url ?? 'not recorded'}${cause}`);
  }
}
