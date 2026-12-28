// BT64 — one repository folder, one spelling. On Windows a folder can be
// reached by its 8.3 short name and its long name; folder.ts gives the one
// spelling every part of the package compares.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// The lesson as a check, on every system: the folder gets its spelling from
// folder.ts only. A new realpathSync call elsewhere in the package fails here
// by file and line; the two kept calls are named with their reasons.
const PACKAGE = join(dirname(fileURLToPath(import.meta.url)), '../../../packages/box-bounty');
const KEPT = [
  /realpathSync\(isAbsolute\(token\)/, // git.ts: an existence probe; it compares nothing
  /realpathSync\(resolveProgram\(name\)\.path\)/, // git.ts: a program's own path, never compared with the root
];
it('no file in the bounty package resolves a folder except through folder.ts', () => {
  const offenders: string[] = [];
  for (const name of readdirSync(PACKAGE).filter(entry => entry.endsWith('.ts') && entry !== 'folder.ts')) {
    let inBlock = false; // inside /* ... */: prose may name the function
    readFileSync(join(PACKAGE, name), 'utf8').split('\n').forEach((line, index) => {
      const opens = line.includes('/*');
      const wasIn = inBlock || opens;
      if (opens && !line.includes('*/', line.indexOf('/*'))) inBlock = true;
      if (inBlock && !opens && line.includes('*/')) inBlock = false;
      if (wasIn || /^\s*\/\//.test(line) || /^import /.test(line)) return;
      if (/(?<![.\w])realpathSync\b/.test(line.replace(/\/\/.*$/, '')) && !KEPT.some(kept => kept.test(line))) offenders.push(`${name}:${index + 1}`);
    });
  }
  expect(offenders).toEqual([]);
});
