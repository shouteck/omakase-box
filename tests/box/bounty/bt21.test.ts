// BT21 — the edges hold. A bounty the agent merged itself still closes up on
// GitHub whatever the owner's standing answer is, and says so once; an
// instruction file can never be pointed at Git's or the tool's own files; a
// clashing apply leaves the index usable for the agent's own merge; and the
// inside-project path walk is one shared implementation both callers keep
// their own reason names on.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { applyBounty, closeBounty, loadRecord, renderStatus, resolveRepoRoot, setMergeNoticeListener } from '../../../packages/box-bounty/index.js';
import { postedFixture, refused, prHead, commitFor } from './github-fixture.js';
import { RECORDS_DIR_REL, boxFile, git, makeRepo, recordsDir, runRoot, write } from './support.js';

const noticed: string[] = [];
setMergeNoticeListener(line => noticed.push(line));

// The agent's own merge of a solution commit — its own Git, its own settings.
const mergeSolution = (repo: string, sha: string): string => {
  git(repo, ['merge', '--no-ff', '-X', 'theirs', '-m', 'agent merged the solution', sha]);
  return git(repo, ['rev-parse', 'HEAD']);
};

const unasked = (): string[] => noticed.filter(line => line.includes('without asking'));



it('a clashing apply leaves the index usable — the agent merge reaches its conflict', () => postedFixture(({ repo, id, waitingPr }) => {
  write(repo, 'app.txt', 'owner moved on\n');
  git(repo, ['add', 'app.txt']);
  git(repo, ['commit', '-qm', 'owner moved app']);
  const pristine = git(repo, ['status', '--porcelain']);
  expect(() => applyBounty(repo, id, 1, { commit: commitFor(repo, id, Number(1)) ?? '' })).toThrow('conflicts in');
  git(repo, ['merge', '--abort']);
  // The agent then tries the same merge with its own Git. The refusal K15
  // saw was "not uptodate"/"needs update" from a stale index; the normal
  // outcome is the merge's own conflict state.
  const safe = `safe.directory=${repo.split('\\').join('/')}`;
  const own = spawnSync('git', ['-c', safe, '-c', 'user.name=bt-test', '-c', 'user.email=bt-test@test.invalid', '-C', repo, 'merge', '--no-commit', waitingPr], { encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  const detail = `${own.stdout}\n${own.stderr}`;
  expect(detail).not.toMatch(/not uptodate|needs update|would be overwritten|uncommitted changes/i);
  expect(detail).toContain('CONFLICT');
  expect(git(repo, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])).not.toBe('');
  git(repo, ['merge', '--abort']);
  expect(git(repo, ['status', '--porcelain'])).toBe(pristine);
}, { collected: true, prAuthor: 'solver' }));

