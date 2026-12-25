// BT116/C: the first sight a bounty keeps of a pull request's head, and whether that head is new work. These are the helpers
// the listing, the merged-solution reader and the decision steps share, so a head pushed by hand is judged the same way
// everywhere. Nothing here imports the merged-solution readers, so they can all use it without a cycle.
import { gitOutcome } from './git.js';
import { api, isObject } from './gh.js';
import type { Containment, FirstSight } from './pay.js';
import type { BountyRecord } from './record.js';

// BT56: the merge scan must not take a commit the owner pushed after posting for a solution's landing. When a pull
// request's head is first recorded, record whether that commit was already on the branch the bounty was created on:
// ancestry and nothing else. The branch is the record's own fact; a record that names none answers false.
export const creatingBranch = (record: BountyRecord): string | null => {
  const branch = record.resume?.kind === 'recorded' ? record.resume.branch : null;
  return branch === null || branch === '(detached HEAD)' ? null : branch;
};

export function alreadyOnBranch(root: string, record: BountyRecord, commit: string): boolean {
  const branch = creatingBranch(record);
  if (branch === null) return false;
  return gitOutcome(root, ['merge-base', '--is-ancestor', commit, `refs/heads/${branch}`]).status === 0;
}

// BT67: the same question asked of GitHub's default branch, which owner work can reach before this machine does.
// Any failed read is an explicit unknown. The default branch is read once per listing.
export function onDefaultBranch(root: string, repository: string, commit: string, defaults: Map<string, string | null>): Containment {
  try {
    if (!defaults.has(repository)) {
      const info = api(root, `repos/${repository}`);
      defaults.set(repository, isObject(info) && typeof info['default_branch'] === 'string' ? info['default_branch'] : null);
    }
    const base = defaults.get(repository);
    if (base === null || base === undefined) return 'unknown';
    const compared = api(root, `repos/${repository}/compare/${encodeURIComponent(base)}...${commit}`);
    const status = isObject(compared) ? compared['status'] : undefined;
    return status === 'behind' || status === 'identical' ? 'contained' : status === 'ahead' || status === 'diverged' ? 'new' : 'unknown';
  } catch { return 'unknown'; }
}

/**
 * Whether a head that GitHub reports as pushed (its merge commit is the head itself) is new work for this bounty: its first
 * sight is kept on the record when there is one; otherwise it is read now, with the same two checks. Only new on both
 * counts is a solution. Each head is answered once per call; the reads run only for such a head.
 */
export function newWorkOf(root: string, record: BountyRecord): (n: number, commit: string) => boolean {
  const defaults = new Map<string, string | null>();
  return (n, commit) => {
    const known = record.github?.seenPullRequests?.find(entry => entry.n === n && entry.commit === commit)
      ?? record.github?.availablePullRequests?.find(entry => entry.n === n && entry.commit === commit);
    if (known !== undefined) {
      const sight: FirstSight | undefined = known.firstSight;
      return known.onBranch !== true && sight !== undefined && sight.local === 'new' && sight.remote === 'new';
    }
    if (creatingBranch(record) === null) return false;
    if (alreadyOnBranch(root, record, commit)) return false;
    return onDefaultBranch(root, record.github!.repository, commit, defaults) === 'new';
  };
}
