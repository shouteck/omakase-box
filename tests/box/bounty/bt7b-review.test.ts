// BT7b pass review — adversarial cases the wave's own tests do not carry.
// Scratch additions by the reviewer; each states which attack it stands for.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync, linkSync, copyFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { expect, it } from 'vitest';
import { answerGitHub, loadRecord, setMergeNoticeListener } from '../../../packages/box-bounty/index.js';
import { postedFixture, prHead } from './github-fixture.js';
import { CLI_DIST, boxFile, git, readRecordRaw, rewriteRecordRaw, runRoot, write } from './support.js';

const noticedLines: string[] = [];
setMergeNoticeListener(line => noticedLines.push(line));

const cli = (repo: string, env: NodeJS.ProcessEnv, ...args: string[]) =>
  spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args], { cwd: repo, encoding: 'utf8', env, timeout: 60000 });

const openPath = (repo: string) => boxFile(repo, 'OPEN');

const mergeSolution = (repo: string, sha: string): string => {
  git(repo, ['merge', '--no-ff', '-X', 'theirs', '-m', 'agent merged the solution', sha]);
  return git(repo, ['rev-parse', 'HEAD']);
};

// The requirement refusals: missing Git refuses by name on more than status,
// and nothing is written first.
it('commands refuse git-missing before writing anything', () => postedFixture(({ repo, id }) => {
  answerGitHub(repo, id, 1); // give the scan a candidate so gitProgram is truly reached
  const bin = runRoot('bt7b-review-nogit');
  mkdirSync(bin, { recursive: true });
  const env = { ...process.env, PATH: bin };
  for (const args of [['status'], ['look', id, '1'], ['apply', id, '1', prHead(Number(1)) ?? '']]) {
    const recBefore = readRecordRaw(repo, id);
    const run = cli(repo, env, ...args);
    expect(run.status, `bounty ${args[0]} with no git`).toBe(3);
    expect(run.stderr).toMatch(/refused \(git-missing\)/);
    expect(run.stderr).toMatch(/https:\/\/git-scm\.com/);
    expect(readRecordRaw(repo, id)).toEqual(recBefore);
  }
}, { collected: false }), 60000);

// The version boundary: 2.39 refuses with the found version named.
it('git 2.39.9 is refused as too old, naming what was found', () => postedFixture(({ repo, id }) => {
  answerGitHub(repo, id, 1);
  const bin = runRoot('bt7b-review-oldgit');
  mkdirSync(bin, { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH ?? ''}` };
  if (process.platform === 'win32') {
    // git.exe is node itself, like the gh stand-in: a preload recognises the
    // renamed binary and answers `version` with an old release.
    try { linkSync(process.execPath, join(bin, 'git.exe')); }
    catch { copyFileSync(process.execPath, join(bin, 'git.exe')); }
    writeFileSync(join(bin, 'git-preload.cjs'), [
      'if (/(^|[\\\\/])git\\.exe$/i.test(process.execPath)) {',
      "  console.log('git version 2.39.9');",
      '  process.exit(0);',
      '}',
      ''
    ].join('\n'));
    env['NODE_OPTIONS'] = `${process.env.NODE_OPTIONS ?? ''} --require ${join(bin, 'git-preload.cjs').split('\\').join('/')}`.trim();
  } else {
    // POSIX knows no PATHEXT: `git` resolves only an executable at that exact
    // name, so the old version rides a plain shell script on PATH.
    writeFileSync(join(bin, 'git'), "#!/bin/sh\necho 'git version 2.39.9'\n");
    chmodSync(join(bin, 'git'), 0o755);
  }
  const run = cli(repo, env, 'status');
  expect(run.status).toBe(3);
  expect(run.stderr).toMatch(/refused \(git-too-old\)/);
  expect(run.stderr).toContain('2.40');
  // Nit: the message reports major.minor only — a 2.39.9 binary reads '2.39'.
  expect(run.stderr).toContain('2.39');
}, { collected: false }), 60000);

// The recorded merge must be the landing commit, not the candidate sha — and
// the never-ship extras diff must read the real merge's first-parent diff.

// A solution whose commit lands directly on the first-parent chain (fast-
// forward land) is its own landing point — recorded merge == the commit.

// A candidate entering twice via two different side branches: the deepest
// containing commit — its FIRST entry into the first-parent chain — wins.

// Octopus: two solutions land in ONE merge commit — same first-parent index.
// The tool must still close, deterministically, on one solution.

// Boundary probe for the binary search: a solution landed at the deepest
// non-root chain position, with a long chain tip-ward of it.

// Boundary probe the other way: the landing IS the tip — chain index 0.

// Shallowest case: the fixture's main is one base commit, so the landing
// merge is both the tip and a direct child of the root — search bounds.
