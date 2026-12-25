import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, fingerprint, write } from './support.js';
import { postedFixture, postedMasterFor } from './github-fixture.js';
import { masterFolder, sharedMaster } from './master-cache.js';

// K85: the shared posted master is read, never written, and a failed build is reported as its own error.
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...filesUnder(path));
    else out.push(path);
  }
  return out;
}

const EXPECTED_FILES = [
  'bt6a-N/bin/gh',
  'bt6a-N/solver-N/.git/config',
  'bt6a-N/solver-N/.git/logs/HEAD',
  'bt6a-N/solver-N/.git/logs/refs/heads/box-bounty/bt-ID',
  'repo-N/repo/.git/FETCH_HEAD',
  'repo-N/repo/.git/common/box/box.db',
];

describe('the shared posted master', () => {
  it('a clone changed by one test does not change the master the next test clones', () => {
    const master = postedMasterFor();
    const before = fingerprint(master.repo);
    const stateBefore = readFileSync(master.stateFile, 'utf8');
    postedFixture(({ repo, update }) => {
      write(repo, 'written-by-one-test.txt', 'only this clone\n');
      git(repo, ['add', '-A']);
      git(repo, ['commit', '-q', '-m', 'one test']);
      update({ comments: [{ body: 'one test only', user: { login: 'solver' } }] });
    });
    expect(fingerprint(master.repo)).toEqual(before);
    expect(existsSync(join(master.repo, 'written-by-one-test.txt'))).toBe(false);
    expect(readFileSync(master.stateFile, 'utf8')).toBe(stateBefore);
  });

  it('the files of the master that hold its own absolute paths are the ones listed here, and no others', () => {
    // Found by reading the master after a build (K85): the remote's path in the posting copy's git config, fetch head and
    // reflog, the posting copy's store database, and the launcher. A clone rewrites the remote and the launcher; the rest
    // are the same in every clone and name folders that are not deleted while the run lasts.
    const master = postedMasterFor();
    const folder = dirname(master.scratch);
    const roots = [master.scratch, master.repo, master.bin, master.settings];
    const hits = new Set<string>();
    for (const file of filesUnder(folder)) {
      if (file.endsWith('complete.json')) continue;
      const text = readFileSync(file, 'utf8');
      if (roots.some(root => text.includes(root) || text.includes(root.replaceAll('\\', '/')))) hits.add(relative(folder, file).replaceAll('\\', '/'));
    }
    const normal = [...hits].map(path => path.replace(/-\d+/g, '-N').replace(/bin\/gh(\.exe)?$/, 'bin/gh').replace(/bt-[0-9a-f]+/g, 'bt-ID')).sort();
    expect([...new Set(normal)]).toEqual(EXPECTED_FILES);
  });

  it('a failed build fails the test that needs it with the build error, and a half-built folder is never read', () => {
    expect(() => sharedMaster('k85-fail', { case: 'fail' }, () => { throw new Error('boom from the build'); })).toThrow('boom from the build');
    expect(() => sharedMaster('k85-fail', { case: 'fail' }, () => 'never')).toThrow(/failed to build in another test: boom from the build/);
    const partial = masterFolder('k85-partial', { case: 'partial' });
    mkdirSync(partial, { recursive: true });
    writeFileSync(join(partial, 'half.json'), '{"half":');
    expect(sharedMaster('k85-partial', { case: 'partial' }, () => ({ built: true }))).toEqual({ built: true });
  });

  it('different options get different folders', () => {
    expect(masterFolder('posted', { prAuthor: 'owner' })).not.toBe(masterFolder('posted', { prAuthor: 'solver1' }));
  });
});
