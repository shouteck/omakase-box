import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { applyBounty, lookBounty, postBounty } from '../../../packages/box-bounty/index.js';
import { fixture } from './github-fixture.js';
import type { GithubFixture } from './github-fixture.js';
import { git, runRoot, write } from './support.js';
import { headOfPull } from './github-fixture.js';

// BT7 Correction 1, item 1: filters follow whose content it is. A repository
// that needs a clean/smudge filter (git-crypt, git-lfs) keeps one form of a
// file in the working tree and another in Git. Where only the owner's content
// is in play the owner's filter runs as in plain Git: a landed merge leaves the working-tree form and a clean status.
// `look` reads the solver's change off objects — the stored form is what the
// printed diff shows, and no filter runs to print it.
//
// The stand-in filter is `required`, lives outside the repository, and writes
// down every run with the folder it ran in: clean stores `ENC:` + text, smudge
// gives the text back.

interface Armed { readonly log: () => string[]; readonly ranIn: (folder: string) => string[]; readonly clear: () => void }

const fold = (path: string): string => path.replaceAll('\\', '/').toLowerCase();

function arm(repo: string): Armed {
  const scratch = runRoot('bt7-filter');
  const logFile = join(scratch, 'runs.log');
  const script = join(scratch, 'crypt.cjs');
  writeFileSync(script, [
    "const fs = require('node:fs');",
    'const mode = process.argv[2];',
    `fs.appendFileSync(${JSON.stringify(logFile)}, mode + ' ' + process.cwd() + '\\n');`,
    'const input = fs.readFileSync(0);',
    "const stored = input.subarray(0, 4).toString() === 'ENC:';",
    "process.stdout.write(mode === 'clean' ? (stored ? input : Buffer.concat([Buffer.from('ENC:'), input])) : (stored ? input.subarray(4) : input));"
  ].join('\n'));
  const command = (mode: string): string => `"${process.execPath.replaceAll('\\', '/')}" "${script.replaceAll('\\', '/')}" ${mode}`;
  git(repo, ['config', 'filter.crypt.clean', command('clean')]);
  git(repo, ['config', 'filter.crypt.smudge', command('smudge')]);
  git(repo, ['config', 'filter.crypt.required', 'true']);
  const log = (): string[] => existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean) : [];
  return { log, ranIn: folder => log().filter(line => fold(line).endsWith(fold(folder))), clear: () => writeFileSync(logFile, '') };
}

// Tracked changes as plain Git — the owner's own view, filter and all — sees them.
const trackedChanges = (repo: string): string[] =>
  git(repo, ['status', '--porcelain']).split('\n').filter(line => line !== '' && !line.startsWith('??'));

// The owner commits a filtered file, the bounty is posted, and a solver — whose
// clone has no such filter — adds `new.dat` in the stored form and fixes app.txt.
function filteredBounty(context: GithubFixture): Armed & { readonly id: string } {
  const filter = arm(context.repo);
  write(context.repo, '.gitattributes', '*.dat filter=crypt\n');
  write(context.repo, 'secret.dat', 'committed plaintext\n');
  git(context.repo, ['add', '.gitattributes', 'secret.dat']);
  git(context.repo, ['-c', 'user.name=owner', '-c', 'user.email=owner@example.invalid', 'commit', '-qm', 'a filtered file']);
  git(context.repo, ['push', 'https://github.com/owner/project.git', 'main']);
  const posted = postBounty({ root: context.repo, taskPath: join(context.repo, 'TASK.md'), reward: '1' });
  if (posted.outcome !== 'posted') throw new Error(posted.outcome);
  const branch = `box-bounty/${posted.record.id}`;
  context.pr('solver', { 'new.dat': 'ENC:solver new\n' }, branch, branch);
  lookBounty(context.repo, posted.record.id, 1);
  return { ...filter, id: posted.record.id };
}

const files = { 'app.txt': 'broken\n', 'untouched.txt': 'owner bytes\n' };

it('a clean apply leaves the working-tree form and a clean status; look prints the stored form and runs no filter; undo is clean too', () => fixture(context => {
  const filter = filteredBounty(context);
  filter.clear();
  // `look` reads the change off objects: the printed diff shows the stored
  // form (ENC:), and no filter runs to produce it.
  const looked = lookBounty(context.repo, filter.id, 1);
  expect(looked.diff).toContain('+ENC:solver new');
  expect(filter.log()).toEqual([]);

  filter.clear();
  expect(applyBounty(context.repo, filter.id, 1, { commit: headOfPull(context, 1) }).merged.already).toBe(false);
  expect(readFileSync(join(context.repo, 'new.dat'), 'utf8')).toBe('solver new\n');
  expect(readFileSync(join(context.repo, 'secret.dat'), 'utf8')).toBe('committed plaintext\n');
  expect(git(context.repo, ['cat-file', 'blob', 'HEAD:new.dat'])).toBe('ENC:solver new');
  expect(trackedChanges(context.repo)).toEqual([]);
  expect(filter.ranIn(context.repo).some(line => line.startsWith('smudge '))).toBe(true);

  // Reversal is ordinary Git now — `undo` is gone and the merge `apply`
  // landed reverts like any merge, with the owner's own filter running as
  // plain Git runs it.
  git(context.repo, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'revert', '--no-edit', '-m', '1', 'HEAD']);
  expect(existsSync(join(context.repo, 'new.dat'))).toBe(false);
  expect(readFileSync(join(context.repo, 'secret.dat'), 'utf8')).toBe('committed plaintext\n');
  expect(trackedChanges(context.repo)).toEqual([]);
}, 'Repair app', files, 0, false));
