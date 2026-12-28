// An ordinary `git merge` overwrites files Git ignores without a word, and Git keeps no copy of them. Before `apply`
// merges, every path the merge would write that this branch does not track is looked for on disk.
import { lstatSync, readdirSync, type Stats } from 'node:fs';
import { join } from 'node:path';
import { gitOutcome, ownerGitOutcome } from './git.js';

const nul = (text: string): string[] => text.split('\0').filter(Boolean);
const fold = (name: string): string => name.normalize('NFC').toLowerCase();

const statOf = (path: string): Stats | null => {
  try { return lstatSync(path); } catch { return null; }
};

/** The name the disk holds for `name` in `folder`: on a disk that ignores case it may be spelled differently. */
function onDisk(folder: string, name: string): string {
  const entries = readdirSync(folder);
  return entries.includes(name) ? name : entries.find(entry => fold(entry) === fold(name)) ?? name;
}

/**
 * The ignored files here that merging `head` into the current branch would overwrite or remove, as the disk spells them.
 * Null when Git cannot say what the merge would write.
 */
export function ignoredInTheWay(root: string, head: string): string[] | null {
  const merged = ownerGitOutcome(root, ['merge-tree', '--write-tree', '-z', 'HEAD', head]);
  const tree = merged.stdout.split('\0')[0]?.trim() ?? '';
  if (!/^[a-f\d]{40}$/.test(tree)) return null;
  const added = gitOutcome(root, ['diff-tree', '-r', '-z', '--name-only', '--no-renames', '--diff-filter=A', 'HEAD', tree]);
  const index = gitOutcome(root, ['ls-files', '-z']);
  if (added.status !== 0 || index.status !== 0) return null;
  const tracked = new Set(nul(index.stdout));
  const found = new Set<string>();
  for (const path of nul(added.stdout)) {
    const segments = path.split('/');
    let folder = root;
    const actual: string[] = [];
    for (let depth = 0; depth < segments.length; depth += 1) {
      if (statOf(join(folder, segments[depth]!)) === null) break;
      actual.push(onDisk(folder, segments[depth]!));
      folder = join(folder, actual[depth]!);
      const stat = statOf(folder)!;
      const name = actual.join('/');
      const last = depth === segments.length - 1;
      if (stat.isDirectory()) {
        // A folder where the merge writes a file: what is ignored inside it would go with it.
        if (last) for (const file of nul(gitOutcome(root, ['ls-files', '-z', '-o', '-i', '--exclude-standard', '--', `:(literal)${name}`]).stdout)) found.add(file);
        continue;
      }
      // A file: the one the merge writes, or one where the merge needs a folder.
      if (!tracked.has(name) && gitOutcome(root, ['check-ignore', '-q', '--', `./${name}`]).status === 0) found.add(name);
      break;
    }
  }
  return [...found].sort();
}
