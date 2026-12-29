import { acceptanceFor } from './accept.js';
import { sayBeneath } from './rebuild.js';
import { BountyRefused } from './errors.js';
import { remoteBranchSha } from './gh.js';
import { gitOutcome } from './git.js';
import { checkedSolution, type Solution } from './collect.js';
import { loadRecord } from './record.js';
import type { BountyRecord } from './record.js';

// `look` is a print path: the change the solver's pull request makes against
// the commit the bounty named, computed on objects the tool already fetched.
// Nothing is checked out, no folder is made, nothing is left to remove and
// nothing a solver wrote runs — the reads below are diffs over objects, and
// --no-ext-diff/--no-textconv keep solver-selected programs out of them.
// A large change lists its files first; --full prints the whole diff.
//
// `<n>` is a pull request's number: `look` reads and checks that pull request now.

// A diff longer than this is large: `look` prints the changed-file list and
// names `omakase-box look <id> <n> --full` for the whole change instead of
// flooding the agent's context with hundreds of lines it may not need.
export const LOOK_DIFF_LIMIT = 200;

// The most of a change the tool ever prints or serialises, `--full` and
// `--json` alike (BT49): over it nothing of the diff is shown, never a part
// passed off as the whole. The tool's own bar, sized to protect an agent's
// context.
export const LOOK_BYTES_MAX = 2 * 1024 * 1024;

export interface LookResult {
  readonly record: BountyRecord;
  readonly solution: Solution;
  /** Every path the change touches, in Git's own name order. */
  readonly files: readonly string[];
  /** The full diff — null when the change is large and `full` was not asked for. */
  readonly diff: string | null;
  readonly large: boolean;
  /** Set when the change is over LOOK_BYTES_MAX: `diff` is null even with
      `full`. `files` is then held to the same cap; `fileCount` is the truth. */
  readonly tooLarge: { readonly reason: 'solution-too-large-to-show'; readonly bytes: number; readonly limit: number; readonly fileCount: number; readonly filesOmitted: number; readonly next: string } | null;
}

// As many names as the byte cap holds, in Git's order: a change can be all
// file names, and the list must not become the flood the diff was held from.
function namesWithinCap(files: readonly string[]): readonly string[] {
  let bytes = 0;
  let kept = 0;
  for (const name of files) {
    bytes += Buffer.byteLength(name, 'utf8') + 1;
    if (bytes > LOOK_BYTES_MAX) break;
    kept += 1;
  }
  return files.slice(0, kept);
}

function acceptedIfMoved(root: string, record: BountyRecord): string | undefined {
  const { repository, branch, commit } = record.github;
  return remoteBranchSha(root, repository, branch) === commit ? undefined : acceptanceFor(root, record)?.commit;
}

export function lookBounty(root: string, id: string, n: number, options: { readonly full?: boolean } = {}): LookResult {
  const record = loadRecord(root, id);
  // An accepted solution's branch is this tool's own doing, pushed or removed; the acceptance is read only then.
  const accepted = record.stage === 'posting' ? undefined : acceptedIfMoved(root, record);
  const solution = checkedSolution(root, record, n, 'nothing was collected', accepted);
  sayBeneath(root, record);
  // The diff runs against the commit the bounty was made on: the published commit.
  const from = record.github!.commit;
  const diffArgs = ['--no-ext-diff', '--no-textconv', '--no-renames'];
  const files = gitOutcome(root, ['diff', ...diffArgs, '--name-only', '-z', from, solution.commit]).stdout.split('\0').filter(Boolean);
  const own = `git diff --no-ext-diff --no-textconv --stat ${from} ${solution.commit}`;
  const outcome = gitOutcome(root, ['diff', ...diffArgs, from, solution.commit]);
  // A failed read, the output buffer's limit included, leaves part of a diff.
  if (outcome.error !== undefined || outcome.status !== 0) throw new BountyRefused('solution-unreadable', `Git could not produce the whole change, or it is larger than the tool can read; nothing of it is shown; next: inspect it with your own git (${own}), or omakase-box apply ${id} ${solution.n} ${solution.commit} chooses this solution`);
  const diff = outcome.stdout;
  const bytes = Buffer.byteLength(diff, 'utf8');
  if (bytes > LOOK_BYTES_MAX) {
    const listed = namesWithinCap(files);
    return {
      record, solution, files: listed, large: true, diff: null,
      tooLarge: { reason: 'solution-too-large-to-show', bytes, limit: LOOK_BYTES_MAX, fileCount: files.length, filesOmitted: files.length - listed.length, next: `inspect it with your own git (${own}); omakase-box apply ${id} ${solution.n} ${solution.commit} chooses this solution` }
    };
  }
  const large = diff.split('\n').length > LOOK_DIFF_LIMIT;
  return { record, solution, files, large, tooLarge: null, diff: large && options.full !== true ? null : diff };
}
