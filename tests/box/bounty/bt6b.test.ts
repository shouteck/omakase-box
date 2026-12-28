import { pullRequestFor, shownCommit } from './github-solver.js';
import { readFileSync, writeFileSync } from 'node:fs';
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
  it('refuses apply when the filter program lives inside the repository and the solution replaces it — before anything is touched', () => withLog(logFile => {
    const repo = filteredRepo();
    inTreeFilter(repo);
    const { id, folder } = delivered(repo);
    // The solver's return: a new filter program and a change to a .dat file
    // Git writes after it — the trap BT7's second pass reproduced.
    write(folder, 'repo/tools/filter.cjs', loggingFilter('SOLVER'));
    write(folder, 'repo/zz.dat', 'solver changed\n');
    const n = pullRequestFor(repo, id, folder);
    expect(cli(repo, 'look', id, String(n)).status).toBe(0);

    const before = fingerprint(repo);
    const applied = cli(repo, 'apply', id, String(n), shownCommit(repo, n));
    expect(applied.status).toBe(3);
    expect(applied.stderr).toContain('apply-unsafe-config');
    expect(applied.stderr).toContain('filter.own.');
    expect(applied.stderr).toContain('tools/filter.cjs');
    // Nothing ran the solver's program, and nothing moved.
    expect(readLog(logFile).filter(line => line.startsWith('SOLVER'))).toEqual([]);
    expect(fingerprint(repo)).toEqual(before);
    expect(readFileSync(join(repo, 'tools', 'filter.cjs'), 'utf8')).toBe(loggingFilter('OWNER'));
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
    expect(applied.stdout).toContain('applied');
    // The owner's filter ran on the landed file — the external program is the
    // owner's, so apply behaves exactly as on master.
    expect(readLog(logFile).some(line => line.startsWith('EXTERNAL smudge'))).toBe(true);
    expect(readFileSync(join(repo, 'new.dat'), 'utf8')).toBe('solver new\n');
  }));
});
