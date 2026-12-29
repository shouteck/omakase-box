import { pullRequestFor, shownCommit } from './github-solver.js';
import {chmodSync, readFileSync, utimesSync, writeFileSync} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixture } from './github-fixture.js';
import { fingerprint, git, write } from './support.js';
import { cli, delivered, filteredRepo, inTreeFilter, loggingFilter, readLog, withLog } from './bt6b-shared.js';

// BT6b: nothing a solver wrote runs, whatever the owner's Git configuration is. Every run below is `node dist/cli.js bounty`.

describe('no command of the tool runs a program the solution can supply or change', () => {
  // Nothing in a solution runs when it is looked at, checked or accepted. Merging it is the poster's own Git.
  it('look, accept, status and close run no configured program', () => withLog(logFile => {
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
    for (const [name, args] of [['status', ['status', id]], ['look', ['look', id, String(n)]], ['accept', ['accept', id, String(n), commit]], ['status after accept', ['status', id]], ['close', ['close', id]]] as const) {
      const result = ran(...args);
      seen[name] = result.log;
      if (name === 'close') expect(result.stderr).toContain('close refused (accepted)');
      else expect(result.status, `${name}: ${result.stderr}`).toBe(0);
    }
    expect(seen).toEqual({ status: [], look: [], accept: [], 'status after accept': [], close: [] });
  }));
});
