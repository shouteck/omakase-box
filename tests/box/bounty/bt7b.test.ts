// BT7b: accept names what it cannot find; Git and gh are checked where needed, by name.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, linkSync, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { expect, it } from 'vitest';
import { BountyRefused, listGitHubAnswers, loadRecord, setMergeNoticeListener, lookBounty } from '../../../packages/box-bounty/index.js';
import { acceptOnly, mergeAndAccept } from './finish.js';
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

it('accept names a pull request that does not exist', () => postedFixture(({ repo, id }) => {
  lookBounty(repo, id, 1);
  // A number no pull request carries — GitHub's miss is the named refusal, nothing written.
  try { acceptOnly(repo, id, 99, { commit: 'a'.repeat(40) }); expect.unreachable('accept of pull request 99 should refuse'); }
  catch (error) {
    expect(error).toBeInstanceOf(BountyRefused);
    expect((error as BountyRefused).reason).toBe('github-pr-missing');
  }
  expect(loadRecord(repo, id).stage).toBe('posted');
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
