// The scan of commits about to be published (BT78): the lines each one adds, its message and the names of the files it
// touches. The planner asks it when a post is planned and the sink asks it again just before the push, over the same
// objects, so a repeat of an old post meets today's rules too.
import { gitStdinOutcome } from './git.js';
import { publishListed } from './never-ship.js';
import { binaryPatchPaths, COMMIT_MESSAGE, scanNames, scanPatch, scanText, type ScanHit } from './scan.js';

export interface CommitToScan { readonly sha: string; /** The parent it is compared with; none compares it with nothing. */ readonly parent?: string | undefined; readonly files: readonly string[] }
export interface CommitScan { readonly hits: readonly ScanHit[]; /** Hits on paths the owner listed safe: counted, never held. */ readonly suppressed: number; readonly binary: readonly string[] }

// Many commits to one Git call: a start each is most of the cost. Few enough that the output stays readable in one string.
const BATCH = 50;

/** Null when Git could not read one of them: unread is never clean. */
export function scanCommits(root: string, commits: readonly CommitToScan[], safe: readonly string[]): CommitScan | null {
  const found: ScanHit[] = [];
  const held: ScanHit[] = [];
  const binary: string[] = [];
  const read = (batch: readonly CommitToScan[]): boolean => {
    // -c core.quotepath=false (BT54): a non-ASCII name arrives as written.
    const patch = gitStdinOutcome(root, ['-c', 'core.quotepath=false', 'diff-tree', '--stdin', '-r', '-p', '--no-renames', '--root'], batch.map(commit => `${commit.sha}${commit.parent === undefined ? '' : ` ${commit.parent}`}\n`).join(''));
    // Too much for one string: ask for each alone before saying it cannot be read.
    if (patch.status !== 0 || patch.error !== undefined) return batch.length > 1 && batch.every(commit => read([commit]));
    found.push(...scanPatch(patch.stdout));
    binary.push(...binaryPatchPaths(patch.stdout));
    return true;
  };
  for (let at = 0; at < commits.length; at += BATCH) if (!read(commits.slice(at, at + BATCH))) return null;
  if (commits.length > 0) {
    const log = gitStdinOutcome(root, ['-c', 'log.showSignature=false', 'log', '--stdin', '--no-walk=unsorted', '-z', '--format=%H%n%B'], commits.map(commit => `${commit.sha}\n`).join(''));
    const messages = log.stdout.split('\0').filter(entry => entry !== '');
    if (log.status !== 0 || log.error !== undefined || messages.length !== new Set(commits.map(commit => commit.sha)).size) return null;
    for (const entry of messages) held.push(...scanText(COMMIT_MESSAGE, entry.slice(41)).map(hit => ({ ...hit, commit: entry.slice(0, 40) })));
  }
  for (const { sha, files } of commits) held.push(...scanNames(files.filter(path => !publishListed(safe, path))).map(hit => ({ ...hit, commit: sha })));
  const inFiles = found.filter(hit => !publishListed(safe, hit.path));
  return { hits: [...inFiles, ...held], suppressed: found.length - inFiles.length, binary };
}
