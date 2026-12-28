// BT39: Git output is read through a 512 MiB buffer everywhere — no project
// size can overflow it into ENOBUFS.
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { git as bountyGit, GitFailed } from '../../../packages/box-bounty/git.js';
import { makeRepo } from './support.js';

const gitStdin = (repo: string, args: readonly string[], input: string): string => execFileSync('git', ['-C', repo, ...args], { input, encoding: 'utf8' }).trim();

describe('Git reads carry a named large buffer, not the 1 MiB default', () => {
  it('reads a tree listing far over 1 MiB through the generic helper', () => {
    const repo = makeRepo({ 'a.txt': 'x\n' });
    const blob = gitStdin(repo, ['hash-object', '-w', '--stdin'], 'blob-bytes\n');
    const names = 70000;
    const listing = Array.from({ length: names }, (_, i) => `100644 blob ${blob}\tlong-file-name-${String(i).padStart(6, '0')}.txt`).join('\n') + '\n';
    const tree = gitStdin(repo, ['mktree'], listing);
    const commit = bountyGit(repo, [
      '-c', 'user.name=bt39', '-c', 'user.email=bt39@test.invalid',
      'commit-tree', tree, '-p', 'HEAD', '-m', 'a tree with 40,000 entries'
    ]);
    // The listing that overflowed at 100k files.
    const out = bountyGit(repo, ['-c', 'core.quotepath=false', 'ls-tree', '-r', '-z', '--format=%(objecttype) %(objectsize) %(path)', commit]);
    expect(out.length).toBeGreaterThan(2 * 1024 * 1024);
    expect(out.split('\0').filter(Boolean)).toHaveLength(names);
  });

  it('a Git process failure is still a named failure carrying the command', () => {
    const repo = makeRepo({ 'a.txt': 'x\n' });
    try {
      bountyGit(repo, ['ls-tree', 'not-a-commit-000000000000000000000000']);
      expect.unreachable('the read should fail');
    } catch (error) {
      expect(error).toBeInstanceOf(GitFailed);
      expect(String(error)).toContain('ls-tree');
      expect(String(error)).toContain('not-a-commit');
    }
  });
});
