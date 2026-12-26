// BT7b: a clashing apply states the facts and offers no resolving command;
// apply names what it cannot find; Git and gh are checked where needed, by name.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, linkSync, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { expect, it } from 'vitest';
import { answerGitHub, applyBounty, BountyRefused, listGitHubAnswers, loadRecord, setMergeNoticeListener } from '../../../packages/box-bounty/index.js';
import { postedFixture, prHead, commitFor } from './github-fixture.js';
import { CLI_DIST, git, runRoot, write } from './support.js';

const noticedLines: string[] = [];
setMergeNoticeListener(line => noticedLines.push(line));

const mergeSolution = (repo: string, sha: string, extra?: (repo: string) => void): string => {
  if (extra === undefined) git(repo, ['merge', '--no-ff', '-X', 'theirs', '-m', 'agent merged the solution', sha]);
  else {
    git(repo, ['merge', '--no-ff', '--no-commit', sha]);
    extra(repo);
    git(repo, ['add', '-A']);
    git(repo, ['-c', 'user.name=bt', '-c', 'user.email=bt@test.invalid', 'commit', '-qm', 'agent merged the solution']);
  }
  return git(repo, ['rev-parse', 'HEAD']);
};

it('a clashing apply states the facts, changes nothing, and offers no resolving command', () => postedFixture(({ repo, id }) => {
  // The owner moves the clashing file after the bounty was posted — the
  // solver's fix for the same line now conflicts.
  write(repo, 'app.txt', 'owner moved on\n');
  git(repo, ['add', 'app.txt']);
  git(repo, ['-c', 'user.name=bt', '-c', 'user.email=bt@test.invalid', 'commit', '-qm', 'owner moved app']);
  answerGitHub(repo, id, 1);
  const head = git(repo, ['rev-parse', 'HEAD']);
  const pristine = git(repo, ['status', '--porcelain']);
  const result = applyBounty(repo, id, 1, { commit: commitFor(repo, id, Number(1)) ?? '' });
  expect(result.outcome).toBe('conflict');
  expect(result.conflicts).toEqual(['app.txt']);
  expect(result.clean).toEqual([]);
  expect(result.commits?.join('\n')).toContain('owner moved app');
  // Nothing changed: branch unmoved, worktree and index exactly as before.
  expect(git(repo, ['rev-parse', 'HEAD'])).toBe(head);
  expect(git(repo, ['status', '--porcelain'])).toBe(pristine);
  const record = loadRecord(repo, id);
  expect(record.stage).toBe('answered');
  expect(record.conflicts?.paths).toEqual(['app.txt']);
}, { collected: false }));

it('apply names a pull request or attempt that does not exist', () => postedFixture(({ repo, id }) => {
  answerGitHub(repo, id, 1);
  // A number no attempt and no pull request carries: apply treats it as a
  // pull request first — GitHub's miss is the named refusal, nothing written.
  try { applyBounty(repo, id, 99, { commit: commitFor(repo, id, Number(99)) ?? '' }); expect.unreachable('apply of attempt 99 should refuse'); }
  catch (error) {
    expect(error).toBeInstanceOf(BountyRefused);
    expect((error as BountyRefused).reason).toBe('github-pr-missing');
  }
  expect(loadRecord(repo, id).stage).toBe('answered');
}));

it('any command without Git refuses by name before anything runs', () => postedFixture(({ repo }) => {
  const bin = runRoot('bt7b-nogit');
  mkdirSync(bin, { recursive: true });
  const run = spawnSync(process.execPath, [CLI_DIST, 'bounty', 'status'], {
    cwd: repo, encoding: 'utf8',
    env: { ...process.env, PATH: bin }
  });
  expect(run.status).toBe(3);
  expect(run.stderr).toMatch(/refused \(git-missing\)/);
  expect(run.stderr).toMatch(/https:\/\/git-scm\.com/);
}));

it('a Git too old to carry the pins refuses by name', () => postedFixture(({ repo }) => {
  const bin = runRoot('bt7b-oldgit');
  mkdirSync(bin, { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH ?? ''}` };
  if (process.platform === 'win32') {
    // git.exe is node itself, like the gh stand-in: a preload recognises the
    // renamed binary and answers `version` with an old release.
    try { linkSync(process.execPath, join(bin, 'git.exe')); }
    catch { copyFileSync(process.execPath, join(bin, 'git.exe')); }
    writeFileSync(join(bin, 'git-preload.cjs'), [
      'if (/(^|[\\\\/])git\\.exe$/i.test(process.execPath)) {',
      "  console.log('git version 1.9.0');",
      '  process.exit(0);',
      '}',
      ''
    ].join('\n'));
    env['NODE_OPTIONS'] = `${process.env.NODE_OPTIONS ?? ''} --require ${join(bin, 'git-preload.cjs').split('\\').join('/')}`.trim();
  } else {
    writeFileSync(join(bin, 'git'), "#!/bin/sh\necho 'git version 1.9.0'\n");
    chmodSync(join(bin, 'git'), 0o755);
  }
  const run = spawnSync(process.execPath, [CLI_DIST, 'bounty', 'status'], { cwd: repo, encoding: 'utf8', env });
  expect(run.status).toBe(3);
  expect(run.stderr).toMatch(/refused \(git-too-old\)/);
  expect(run.stderr).toMatch(/https:\/\/git-scm\.com/);
}));

it('a gh too old for GitHub bounties refuses by name', () => postedFixture(({ repo, id, update }) => {
  update({ ghVersion: '1.9.0' });
  try { listGitHubAnswers(repo, id); expect.unreachable('gh 1.9 should refuse'); }
  catch (error) {
    expect(error).toBeInstanceOf(BountyRefused);
    expect((error as BountyRefused).reason).toBe('github-cli-too-old');
    expect((error as BountyRefused).message).toContain('https://cli.github.com');
  }
}));
