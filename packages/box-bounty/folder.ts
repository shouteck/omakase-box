import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

// BT64: one repository folder, one spelling. On Windows a folder can be
// reached by its 8.3 short name and its long name, and JavaScript's
// realpathSync keeps whichever it was given, while Git's toplevel and
// realpathSync.native give the long one. Keys and inside-or-outside
// comparisons built from both spellings disagreed. Every place
// that turns the repository folder (or a path judged against it) into a key
// or a base uses this one function. On macOS it gives the resolved
// /private/... form; on Linux it is plain realpath.
export function canonicalFolder(path: string): string {
  return realpathSync.native(path);
}

/** A path that may not exist yet (a file a merge could create), in the same
    spelling: the nearest existing ancestor canonical, the rest re-appended.
    A lexical fallback here kept the given spelling while the root was
    resolved, so a solver's not-yet-written path read as outside the
    repository (macOS /var vs /private/var, K50 run 42802182752). */
export function canonicalPath(target: string): string {
  const tail: string[] = [];
  let cursor = target;
  while (!existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) return target; // no existing ancestor — keep the spelling
    tail.unshift(basename(cursor));
    cursor = parent;
  }
  return join(canonicalFolder(cursor), ...tail);
}
