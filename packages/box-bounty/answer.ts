// `apply`: an ordinary Git merge of the named solution, then `accept`, then the bounty branch is finished.
import { acceptedLines, checkAccept, recordAcceptance } from './accept.js';
import { finishBranch } from './close.js';
import { checkedSolution } from './collect.js';
import { BountyRefused } from './errors.js';
import { boundAmount } from './format.js';
import { gitOutcome, ownerMerge } from './git.js';
import { ignoredInTheWay } from './ignored.js';
import { showPath } from './notice.js';
import { sayBeneath } from './rebuild.js';

const TAIL = 2000;
// A plain path reads as itself; anything that could pass for the tool's own words is quoted.
const named = (path: string): string => /^[\w./@+-]+$/.test(path) ? path : showPath(path);

export interface ApplyResult {
  readonly id: string;
  readonly n: number;
  readonly commit: string;
  readonly solver: string;
  /** `commit` is the merge commit this run made; null when the branch already held the solution. */
  readonly merged: { readonly branch: string; readonly commit: string | null; readonly already: boolean };
  readonly accepted: { readonly posted: boolean; readonly amount: number | null };
  /** Whether the website records this acceptance; null when it does not list the bounty or no website is set. */
  readonly recorded: boolean | null;
  readonly branchKept: string | null;
  readonly next: string | null;
  readonly lines: readonly string[];
}

const stdoutOf = (root: string, args: readonly string[]): string => {
  const outcome = gitOutcome(root, args);
  return outcome.status === 0 ? outcome.stdout.trim() : '';
};

/** Merges `head` into the current branch; the merge commit, or null when the branch already holds it. */
function merge(root: string, id: string, n: number, title: string, head: string): string | null {
  if (gitOutcome(root, ['merge-base', '--is-ancestor', head, 'HEAD']).status === 0) return null;
  const mergeHead = (): string => stdoutOf(root, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
  const midMerge = mergeHead() !== '';
  // In the middle of a merge Git refuses on its own, and nothing is written.
  const ignored = midMerge ? [] : ignoredInTheWay(root, head);
  if (ignored === null) throw new BountyRefused('merge-failed', `Git cannot say what merging #${n} would write; nothing was merged or accepted; next: fix what Git reports, then run the same command again`);
  if (ignored.length > 0) {
    throw new BountyRefused('ignored-file-in-the-way', `#${n} would overwrite ${ignored.map(named).join(', ')}, which Git ignores; nothing was merged or accepted; next: move ${ignored.length === 1 ? 'it' : 'them'} aside, then run the same command again`);
  }
  const outcome = ownerMerge(root, `Merge #${n} for ${id}: ${title}`, head);
  if (outcome.status === 0) {
    // The owner's settings can end a merge without a commit (`--squash`, `--no-commit`).
    if (gitOutcome(root, ['merge-base', '--is-ancestor', head, 'HEAD']).status !== 0) {
      throw new BountyRefused('merge-failed', 'git merge made no merge commit; nothing was accepted; next: git reset --merge, take --squash or --no-commit out of your Git merge settings, then run the same command again');
    }
    return stdoutOf(root, ['rev-parse', 'HEAD']);
  }
  const conflicts = !midMerge && mergeHead() === head ? gitOutcome(root, ['diff', '--name-only', '-z', '--diff-filter=U']).stdout.split('\0').filter(Boolean) : [];
  if (conflicts.length > 0) {
    throw new BountyRefused('merge-conflict', `#${n} conflicts in ${conflicts.map(named).join(', ')}; it is not accepted; next: resolve and commit, then run omakase-box apply ${id} ${n} ${head.slice(0, 12)} again, or git merge --abort`);
  }
  const words = `${outcome.stderr}\n${outcome.stdout}`.trim() || outcome.error?.message || `git merge exited ${outcome.status}`;
  throw new BountyRefused('merge-failed', `${words.slice(-TAIL)}; nothing was accepted; next: fix what Git reports, then run the same command again`);
}

export function applyBounty(root: string, id: string, n?: number, options: { readonly reward?: string | undefined; readonly commit?: string | undefined } = {}): ApplyResult {
  if (n === undefined || options.commit === undefined) throw new BountyRefused('commit-missing', `name the pull request and commit ${id} shows in look: omakase-box apply ${id} <n> <commit>; nothing was merged; next: omakase-box status ${id}`);
  const { record, solver, pending } = checkAccept(root, id, n, options.commit, options.reward, `omakase-box apply ${id} ${n} ${options.commit}`);
  const solution = checkedSolution(root, record, n, 'nothing was merged', pending.standing === null ? undefined : pending.head);
  if (solution.commit !== pending.head) throw new BountyRefused('pull-request-moved', `#${n} is at ${solution.commit.slice(0, 7)}, not ${options.commit.slice(0, 12)}; nothing was merged; next: omakase-box look ${id} ${n}`);
  sayBeneath(root, record);
  const branch = stdoutOf(root, ['branch', '--show-current']);
  const shown = branch === '' ? 'HEAD' : branch;
  const commit = merge(root, id, n, record.title, pending.head);
  const { posted, website } = recordAcceptance(root, id, pending, failed =>
    new BountyRefused('accept-incomplete', `#${n} is merged into ${shown}, but it is not accepted yet (${failed.reason}); next: run the same command again`));
  const accepted = acceptedLines(record, n, solver, website);
  const kept = finishBranch(root, record, { n, commit: pending.head, solver });
  let next: string | null = null;
  if (branch !== '') {
    if (stdoutOf(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']) === '') next = `git push -u origin ${branch}`;
    else if (stdoutOf(root, ['rev-list', '--count', '@{u}..HEAD']) !== '0') next = 'git push';
  }
  return {
    id, n, commit: pending.head, solver,
    merged: { branch: shown, commit, already: commit === null },
    accepted: { posted, amount: boundAmount(record) ?? null },
    recorded: website.recorded,
    branchKept: kept, next,
    lines: [
      commit === null ? `Merged already: #${n} is in ${shown}.` : `Merged: #${n} into ${shown} as ${commit.slice(0, 12)}.`,
      ...accepted,
      ...(kept === null ? [] : [kept]),
      ...(next === null ? [] : [`next: ${next}`])
    ]
  };
}
