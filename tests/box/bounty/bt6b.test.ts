import { pullRequestFor, shownCommit } from './github-solver.js';
import {chmodSync, readFileSync, unlinkSync, utimesSync, writeFileSync} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixture } from './github-fixture.js';
import { fingerprint, git, makeRepo, runRoot, write } from './support.js';
import { cli, delivered, filteredRepo, inTreeFilter, loggingFilter, readLog, withLog } from './bt6b-shared.js';

// BT6b: "nothing a solver wrote runs" holds for the tool's own merge whatever
// the owner's Git configuration is. The defect was reproduced on
// master through the built CLI; every run below is `node dist/cli.js bounty`.
//
// Defect 1: owner configuration `filter.own.clean/smudge = node
// tools/filter.cjs`, committed `*.dat filter=own`, tracked tools/filter.cjs.
// A solution that replaces tools/filter.cjs and changes a .dat file Git
// writes after it makes the merge run the solver's program on the owner's
// machine. The fix: `apply` refuses by name whenever a configured command
// Git could run at merge/checkout resolves inside the repository or cannot
// be placed, before the working tree, index or branch is touched. Reversing
// a landed merge is plain `git revert` — the owner's own Git on the owner's
// own configuration — so there is no tool-side undo to guard.

describe('defect 1 — a merge must never run a program the solution can supply or change', () => {
  // `apply` is the poster's decision to use the work: an ordinary merge under the poster's own Git settings. Nothing in a
  // solution runs before that, when it is looked at, checked or accepted.
  it('look, accept, status, close and a refused apply run no configured program; the merge itself runs the poster\'s settings', () => withLog(logFile => {
    const repo = filteredRepo();
    write(repo, '.gitattributes', '*.dat filter=own merge=own diff=own\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-qm', 'attributes']);
    const { id, folder } = delivered(repo);
    write(folder, 'repo/tools/filter.cjs', loggingFilter('SOLVER'));
    write(folder, 'repo/zz.dat', 'solver changed\n');
    write(folder, 'repo/data.dat', 'solver changed\n');
    write(folder, 'repo/secret.txt', 'solver\n');
    const n = pullRequestFor(repo, id, folder);
    // Both sides changed data.dat, so a merge of it asks the merge driver.
    write(repo, 'data.dat', 'owner changed\n');
    git(repo, ['commit', '-qam', 'owner moved']);
    // Ignored here only, so the pull request can carry a file of the same name.
    write(repo, '.git/info/exclude', 'secret.txt\n');
    write(repo, 'secret.txt', 'owner secret\n');
    inTreeFilter(repo);
    const program = (mode: string): string => `node tools/filter.cjs ${mode}`;
    git(repo, ['config', 'merge.own.driver', `${program('merge')} %A`]);
    git(repo, ['config', 'diff.own.textconv', program('textconv')]);
    git(repo, ['config', 'diff.external', program('external')]);
    git(repo, ['config', 'core.fsmonitor', program('fsmonitor')]);
    for (const hook of ['post-index-change', 'pre-merge-commit', 'post-merge', 'post-checkout', 'reference-transaction']) {
      const path = join(repo, '.git', 'hooks', hook);
      writeFileSync(path, `#!/bin/sh\necho "HOOK ${hook}" >> "$BT6B_FILTER_LOG"\n`);
      chmodSync(path, 0o755);
    }
    const commit = shownCommit(repo, n);
    const ran = (...args: string[]): { status: number | null; stderr: string; log: string[] } => {
      writeFileSync(logFile, '');
      // Stat-dirty, so a command that reads the working tree would have to run the clean filter.
      utimesSync(join(repo, 'zz.dat'), new Date(), new Date());
      const run = cli(repo, ...args);
      return { status: run.status, stderr: run.stderr, log: readLog(logFile) };
    };
    const seen: Record<string, string[]> = {};
    for (const [name, args] of [['status', ['status', id]], ['look', ['look', id, String(n)]], ['accept', ['accept', id, String(n), commit]], ['status after accept', ['status', id]], ['close', ['close', id]], ['refused apply', ['apply', id, String(n), commit]]] as const) {
      const result = ran(...args);
      seen[name] = result.log;
      if (name === 'close') expect(result.stderr).toContain('close refused (accepted)');
      else if (name === 'refused apply') expect(result.stderr).toContain('apply refused (ignored-file-in-the-way)');
      else expect(result.status, `${name}: ${result.stderr}`).toBe(0);
    }
    expect(seen).toEqual({ status: [], look: [], accept: [], 'status after accept': [], close: [], 'refused apply': [] });

    unlinkSync(join(repo, 'secret.txt'));
    git(repo, ['checkout', '-q', 'HEAD~1', '--', 'data.dat']);
    git(repo, ['commit', '-qam', 'owner put it back']);
    const applied = ran('apply', id, String(n), commit);
    expect(applied.status, applied.stderr).toBe(0);
    // The documented behaviour: the merge ran the poster's filter, in the solution's version of the script; no hook ran.
    expect(applied.log).toContain('SOLVER smudge');
    expect(applied.log.filter(line => line.startsWith('HOOK pre-merge') || line.startsWith('HOOK post-merge'))).toEqual([]);
  }));

  it('lands a solution as today when every configured command resolves outside the repository — filters applied', () => withLog(logFile => {
    const repo = filteredRepo();
    const external = join(runRoot('bt6b-ext'), 'crypt.cjs');
    writeFileSync(external, loggingFilter('EXTERNAL'));
    const command = (mode: string): string => `"${process.execPath.replaceAll('\\', '/')}" "${external.replaceAll('\\', '/')}" ${mode}`;
    git(repo, ['config', 'filter.own.clean', command('clean')]);
    git(repo, ['config', 'filter.own.smudge', command('smudge')]);
    git(repo, ['config', 'filter.own.required', 'true']);
    const { id, folder } = delivered(repo);
    write(folder, 'repo/new.dat', 'solver new\n');
    write(folder, 'repo/app.txt', 'fixed\n');
    const n = pullRequestFor(repo, id, folder);
    expect(cli(repo, 'look', id, String(n)).status).toBe(0);

    const applied = cli(repo, 'apply', id, String(n), shownCommit(repo, n));
    expect(applied.status).toBe(0);
    expect(applied.stdout).toContain('Merged:');
    // The owner's filter ran on the landed file — the external program is the
    // owner's, so apply behaves exactly as on master.
    expect(readLog(logFile).some(line => line.startsWith('EXTERNAL smudge'))).toBe(true);
    expect(readFileSync(join(repo, 'new.dat'), 'utf8')).toBe('solver new\n');
  }));
});
