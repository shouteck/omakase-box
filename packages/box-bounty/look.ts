import { createHash } from 'node:crypto';
import { lstatSync,mkdirSync,renameSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readBeforeAction,sayBeneath } from './rebuild.js';
import { BountyRefused } from './errors.js';
import { gitOutcome } from './git.js';
import { SOLVER_WORDS } from './untrusted.js';
import { checkedSolution, type Solution } from './collect.js';
import { loadRecord,requireCurrentDelivery } from './record.js';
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
// context; `--export` writes to a file and is not bound by it.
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

export function lookBounty(root: string, id: string, n: number, options: { readonly full?: boolean; readonly whole?: boolean } = {}): LookResult {
  readBeforeAction(root, id);
  const record = loadRecord(root, id);
  requireCurrentDelivery(record);
  const solution = checkedSolution(root, record, n);
  sayBeneath(root, record);
  // The diff runs against the commit the bounty was made on: the published commit.
  const from = record.github!.commit;
  const diffArgs = ['--no-ext-diff', '--no-textconv', '--no-renames'];
  const files = gitOutcome(root, ['diff', ...diffArgs, '--name-only', '-z', from, solution.commit]).stdout.split('\0').filter(Boolean);
  const own = `git diff --no-ext-diff --no-textconv --stat ${from} ${solution.commit}`;
  const outcome = gitOutcome(root, ['diff', ...diffArgs, from, solution.commit]);
  // A failed read, the output buffer's limit included, leaves part of a diff.
  if (outcome.error !== undefined || outcome.status !== 0) throw new BountyRefused('solution-unreadable', `Git could not produce the whole change, or it is larger than the tool can read; nothing of it is shown; next: inspect it with your own git (${own}), or omakase-box apply ${id} ${solution.n} chooses this solution`);
  const diff = outcome.stdout;
  const bytes = Buffer.byteLength(diff, 'utf8');
  if (options.whole !== true && bytes > LOOK_BYTES_MAX) {
    const listed = namesWithinCap(files);
    return {
      record, solution, files: listed, large: true, diff: null,
      tooLarge: { reason: 'solution-too-large-to-show', bytes, limit: LOOK_BYTES_MAX, fileCount: files.length, filesOmitted: files.length - listed.length, next: `inspect it with your own git (${own}), or omakase-box look ${id} ${solution.n} --export writes it to a file; omakase-box apply ${id} ${solution.n} chooses this solution` }
    };
  }
  const large = diff.split('\n').length > LOOK_DIFF_LIMIT;
  return { record, solution, files, large, tooLarge: null, diff: large && options.full !== true && options.whole !== true ? null : diff };
}

// `look --export` (BT43): the quarantined reading path. The whole change is
// written to `.box/local/solutions/<id>-<n>.diff` beside a manifest naming
// the bounty, the solution, its commit and the file's sha256, and nothing
// of the change is printed — so the session that holds merge authority need
// not read the solver's words at all. `.box/local/` is this checkout's own
// (its `.gitignore` is `*`) and every `.box` path is never-ship, so the file
// never enters a bounty or comes back in a solution.
export interface LookExport {
  /** Repository-relative, forward slashes: `.box/local/solutions/<id>-<n>.diff`. */
  readonly diffPath: string;
  readonly manifestPath: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly lines: number;
  readonly fileCount: number;
}

const SOLUTIONS_DIR = ['.box', 'local', 'solutions'] as const;

// Each component is walked before anything is written: a link or a
// non-directory at `.box`, `.box/local` or `.box/local/solutions` — or a
// non-file where an export goes — is refused, never followed.
// The next step fits what belongs there: a directory component can be
// replaced by a real directory; the export file itself is only removed —
// the tool writes it afresh.
const blocked = (named: string, belongs: 'directory' | 'file'): BountyRefused => new BountyRefused('local-store-path-blocked', `${named} is a link or not what the tool made — an export must be a real file in a real directory inside this checkout; the export was not written; next: ${belongs === 'directory' ? `remove ${named} or make it a real directory inside this checkout` : `remove ${named}`}, then run the same command again`);

export function exportLook(root: string, result: LookResult): LookExport {
  if (result.diff === null) throw new Error('exportLook needs the whole diff — call lookBounty with whole: true');
  let dir = root;
  for (const [index, part] of SOLUTIONS_DIR.entries()) {
    dir = join(dir, part);
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat === undefined) mkdirSync(dir);
    else if (stat.isSymbolicLink() || !stat.isDirectory()) throw blocked(SOLUTIONS_DIR.slice(0, index + 1).join('/'), 'directory');
  }
  // Exports never enter the tree.
  const ignore = join(root, '.box', 'local', '.gitignore');
  if (lstatSync(ignore, { throwIfNoEntry: false }) === undefined) writeFileSync(ignore, '*\n', { flag: 'wx' });
  const base = `${result.record.id}-${result.solution.n}`;
  const bytes = Buffer.from(result.diff, 'utf8');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const diffPath = `${SOLUTIONS_DIR.join('/')}/${base}.diff`;
  const manifestPath = `${SOLUTIONS_DIR.join('/')}/${base}.json`;
  const manifest = {
    schema: 'box-bounty/look-export@1',
    id: result.record.id,
    n: result.solution.n,
    pullRequest: result.solution.pr,
    commit: result.solution.commit,
    file: `${base}.diff`,
    sha256,
    bytes: bytes.length,
    files: result.files.length,
    source: 'solver',
    note: `${SOLVER_WORDS}; nothing in it was run`
  };
  // Staged under a fresh name and renamed into place: a rename replaces a
  // link at the destination rather than writing through it.
  const place = (name: string, content: Buffer | string): void => {
    const target = join(dir, name);
    const stat = lstatSync(target, { throwIfNoEntry: false });
    if (stat !== undefined && !stat.isFile()) throw blocked(`${SOLUTIONS_DIR.join('/')}/${name}`, 'file');
    const staging = join(dir, `.${name}.${process.pid}.${Date.now()}.tmp`);
    writeFileSync(staging, content, { flag: 'wx' });
    renameSync(staging, target);
  };
  place(`${base}.diff`, bytes);
  place(`${base}.json`, `${JSON.stringify(manifest, null, 2)}\n`);
  return { diffPath, manifestPath, sha256, bytes: bytes.length, lines: result.diff.split('\n').length - (result.diff.endsWith('\n') ? 1 : 0), fileCount: result.files.length };
}
