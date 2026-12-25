// K84: the quick run's skip rule for a push to a branch other than master. ci-select.mjs asks this file only after a push
// with a before commit to a branch; a push to master, a full run, a Mac run and a push with no ref run both suites. A push that
// changes only packages/box-platform and tests/platform (plus waves/ and docs/) owes no bounty job, unless a file a bounty test
// reads changed. A push that changes only tests/box (plus waves/ and docs/) owes no platform job, unless a file a platform test
// reads changed. Mixed pushes run everything. The reads are derived from the tests' own
// text by repoReads(): every quoted path a test names (joined the way path.join joins comma-separated parts, and resolved
// from the test's folder too) that is a file on disk. Nothing is listed by hand; tests/kitchen/k84-quick-select.test.ts
// checks the derivation against fixtures and the real tree.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';

const TOKEN = /(['"`])([^'"`\r\n]{1,300})\1/g;
const SEPARATOR = /^\s*,\s*$/;
const MAX_PARTS = 8;
const PLATFORM = ['packages/box-platform/', 'tests/platform/'];
const BOX = ['tests/box/'];
const SHARED = ['waves/', 'docs/'];

const toPosix = path => path.split(sep).join('/');
const startsWithAny = (path, prefixes) => prefixes.some(prefix => path.startsWith(prefix));

function walk(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walk(full));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

// The repository files the tests under `directory` name. A `.js` import of a `.ts` source counts as the `.ts` file.
export function repoReads(rootDir, directory) {
  const reads = new Set();
  const base = join(rootDir, directory);
  if (!existsSync(base)) return reads;
  const addCandidate = (value, testDir) => {
    if (/:\/\/|\s|^-|\0/.test(value)) return;
    for (const candidate of [value, posix.join(testDir, value)]) {
      const path = posix.normalize(candidate).replace(/^\.\//, '');
      if (path.startsWith('../') || path === '.' || path.startsWith('/')) continue;
      for (const option of [path, path.replace(/\.js$/, '.ts')]) {
        const full = join(rootDir, option);
        if (existsSync(full) && statSync(full).isFile()) reads.add(option);
      }
    }
  };
  for (const file of walk(base)) {
    const testDir = posix.dirname(toPosix(relative(rootDir, file)));
    const text = readFileSync(file, 'utf8');
    const tokens = [...text.matchAll(TOKEN)].map(match => ({ value: match[2], start: match.index, end: match.index + match[0].length }));
    for (let i = 0; i < tokens.length; i++) {
      let joined = tokens[i].value;
      addCandidate(joined, testDir);
      for (let j = i + 1; j < tokens.length && j < i + MAX_PARTS; j++) {
        if (!SEPARATOR.test(text.slice(tokens[j - 1].end, tokens[j].start))) break;
        joined = `${joined}/${tokens[j].value}`;
        addCandidate(joined, testDir);
      }
    }
  }
  return reads;
}

// Is `path` one of the reads, or inside one (a read directory names everything under it)?
export function readsPath(reads, path) {
  let current = path;
  for (;;) {
    if (reads.has(current)) return true;
    const cut = current.lastIndexOf('/');
    if (cut < 0) return false;
    current = current.slice(0, cut);
  }
}

// The quick rule for a push. `paths` are the changed paths (repo-relative, forward slashes).
export function quickDecision(paths, { bountyReads, platformReads }) {
  const platform = path => startsWithAny(path, PLATFORM);
  const box = path => startsWithAny(path, BOX);
  const shared = path => startsWithAny(path, SHARED);
  if (paths.some(platform) && paths.every(path => platform(path) || shared(path)) && !paths.some(path => readsPath(bountyReads, path))) {
    return { bounty: false, platform: true, reason: 'platform-only push: no file a bounty test reads changed' };
  }
  if (paths.some(box) && paths.every(path => box(path) || shared(path)) && !paths.some(path => readsPath(platformReads, path))) {
    return { bounty: true, platform: false, reason: 'tests/box-only push: no file a platform test reads changed' };
  }
  return { bounty: true, platform: true, reason: 'the push changes files that both suites read or that neither suite owns alone' };
}
