import { planBounty } from './owner-settings.js';
import { postToGitHub, collectPullRequest, applyPullRequest, applyGitHub, closeGitHub, statusGitHub, pullRequestFor, solverCli } from './github-solver.js';
import { spawnSync } from 'node:child_process';
import { cpSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyBounty, BountyRefused, finalizeBounty, lookBounty, postBounty, renderStatus, resolveRepoRoot } from '../../../packages/box-bounty/index.js';
import type { CreateOptions } from '../../../packages/box-bounty/index.js';
import { git, makeRepo, ownerSays, readRecord, runRoot, write, writeRecord, writeRecordRaw } from './support.js';

// Report, do not judge. `look` binds the returned folder and writes a report
// of facts: who sent it and when, the change with counts and lines, a dry merge
// read of the current code, and eager flags — ending with the nothing-was-run
// sentence. Every answer is a numbered attempt that waits on a decision;
// `apply` names the attempt, and ordinary git reverts an applied merge.
// Nothing in the report is a verdict.

function options(repo: string, extra: Partial<CreateOptions> = {}): CreateOptions {
  write(repo, 'TASK.md', 'the task\n');
  return { repoPath: repo, title: 'a task', taskPath: join(repo, 'TASK.md'), ...extra };
}

function posted(repo: string, extra: Partial<CreateOptions> = {}): { id: string; delivered: string } {
  const result = finalizeBounty(planBounty(options(repo, extra)));
  ownerSays(repo, 'allowed');
  const { destination } = postToGitHub(repo, result.id);
  return { id: result.id, delivered: destination };
}

function returned(delivered: string, mutate?: (dir: string) => void): string {
  const dir = join(runRoot('answer'), 'returned');
  cpSync(delivered, dir, { recursive: true });
  mutate?.(dir);
  return dir;
}

const expectRefusal = (fn: () => unknown, reason: string): BountyRefused => {
  try {
    fn();
    expect.unreachable('expected a refusal');
  } catch (error) {
    expect(error).toBeInstanceOf(BountyRefused);
    expect((error as BountyRefused).reason).toBe(reason);
    return error as BountyRefused;
  }
  throw new Error('unreachable');
};

const refExists = (repo: string, ref: string): boolean =>
  spawnSync('git', ['-C', repo, 'rev-parse', '--verify', '-q', ref], { encoding: 'utf8' }).status === 0;

// `refs/box-bounty/<id>` meant the legacy snapshot pin before BT32, which is
// what "gone" asserts here; BT32 gives the same name to the shared chain
// ref, so gone reads: absent, or its tip holds `event.json` (a chain
// commit). The `-answer-N` pins keep the strict check above.
const refGone = (repo: string, id: string): boolean => {
  const tip = spawnSync('git', ['-C', repo, 'rev-parse', '--verify', '-q', `refs/box-bounty/${id}`], { encoding: 'utf8' });
  if (tip.status !== 0) return true;
  return spawnSync('git', ['-C', repo, 'cat-file', '-e', `${tip.stdout.trim()}:event.json`], { encoding: 'utf8' }).status === 0;
};

describe('the fact report', () => {
  it('states who sent it and when, the change, the merge read, flags, the nothing-was-run sentence, and the next command', () => {
    const repo = makeRepo({ 'src/app.py': 'x\n' });
    const { id, delivered } = posted(repo);
    const dir = returned(delivered, root => write(root, 'repo/src/app.py', 'fixed\n'));

    const result = collectPullRequest(repo, id, dir);
    const report = result.solution.report.join('\n');
    expect(report).toContain(`report — attempt 1 for ${id}`);
    expect(report).toContain('from: GitHub account solver — arrived');
    expect(report).toContain('1 changed, 0 added, 0 deleted');
    expect(report).toContain('lines added');
    expect(report).toContain('current code: the solution would merge cleanly');
    expect(report).toContain('nothing in the solution was run and this report says nothing about whether it works');
    expect(report).toContain(`next: omakase-box look ${id} 1 to read the change; omakase-box apply ${id} 1 ${result.solution.commit} to merge it; or omakase-box close ${id} --reason "<why>"`);
    // No check path exists to report on.
    expect(report).not.toContain('check:');
    expect(report).not.toContain('guard:');
  });

  it('a conflicting merge read is a fact in the report, not an ending', () => {
    const repo = makeRepo({ 'src/app.py': 'x\n' });
    const { id, delivered } = posted(repo);
    write(repo, 'src/app.py', 'moved\n');
    git(repo, ['add', '-A']);
    git(repo, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'moved']);
    const dir = returned(delivered, root => write(root, 'repo/src/app.py', 'fixed\n'));
    const result = collectPullRequest(repo, id, dir);
    expect(result.solution.report.join('\n')).toContain('would conflict in "src/app.py"');
    expect(result.solution.report.join('\n')).toContain('nothing in the solution was run');
  });
});

describe('flags — observations, never blocks', () => {
  it('a test path, adds, deletes and a large change are each flagged', () => {
    const repo = makeRepo({ 'src/app.py': 'x\n', 'stale.txt': 'gone\n' });
    const { id, delivered } = posted(repo);
    const dir = returned(delivered, root => {
      write(root, 'repo/src/app.py', 'fixed\n');
      write(root, 'repo/tests/app.test.js', 'process.exit(0)\n');
      rmSync(join(root, 'repo', 'stale.txt'));
      for (let i = 0; i < 22; i += 1) write(root, `repo/gen/f${i}.txt`, `f${i}\n`);
    });
    const report = collectPullRequest(repo, id, dir).solution.report.join('\n');
    expect(report).toContain('marked as a test by the stated rule');
    expect(report).toContain('the solution adds 23 file(s)');
    expect(report).toContain('the solution deletes 1 file(s)');
    expect(report).toContain('above the stated size');
  });
});

describe('several answers — each is its own attempt', () => {

  it('each pull request is named by its number — no ref is kept, status lists both', () => {
    const repo = makeRepo({ 'src/app.py': 'x\n' });
    const { id, delivered } = posted(repo);
    collectPullRequest(repo, id, returned(delivered, root => write(root, 'repo/src/app.py', 'still broken\n')));
    const second = collectPullRequest(repo, id, returned(delivered, root => write(root, 'repo/src/app.py', 'fixed\n')));
    expect(second.solution.n).toBe(2);
    expect(readRecord(repo, id).stage).toBe('posted');
    expect(refExists(repo, `refs/box-bounty/${id}-answer-1`)).toBe(false);
    expect(refExists(repo, `refs/box-bounty/${id}-answer-2`)).toBe(false);
    const status = statusGitHub(resolveRepoRoot(repo), { full: true });
    expect(status).toContain('#1 by solver');
    expect(status).toContain('#2 by solver');

    expectRefusal(() => applyGitHub(repo, id), 'commit-missing');
    expectRefusal(() => applyGitHub(repo, id, 9), 'github-pr-missing');
    const applied = applyGitHub(repo, id, 2);
    expect(applied.outcome).toBe('applied');
    expect(applied.attempt).toBe(2);
    expect(readFileSync(join(repo, 'src', 'app.py'), 'utf8')).toBe('fixed\n');
    expect(readRecord(repo, id).events.at(-1)!.solution?.pr).toBe(2);
  }, 90000);
});

describe('the words are policed — facts, never verdicts', () => {
  const BANNED = /\b(correct|correctly|safe|safely|good|recommended|recommendation|should accept|should reject)\b/i;
  // A solver-supplied path reaches the report only inside JSON quoting, so the
  // rule reads the tool's prose: the text with quoted spans — solver data,
  // never the tool's statements — blanked out.
  const prose = (text: string): string => text.replace(/"(?:[^"\\]|\\.)*"/g, '""');

  // K23: one posted world carries all four answers — the scenarios differ in
  // the returned solution and the owner's later commit, never in the world's
  // build, so four attempts on one bounty prove exactly what four worlds did
  // at a fifth of the Git starts. Assertions are unchanged.
  // K24: the single four-answer `it` ran past half its 30 s limit under load,
  // so it is two consecutive legs on the same world — same checks, same
  // order. The suite wipes owner settings before each `it`, so the second
  // leg re-states the same decision.
  describe("no attempt's report carries a verdict word", () => {
    let repo: string;
    let id: string;
    let delivered: string;

    it('the clean answer and the flagged answer', () => {
      repo = makeRepo({ 'src/app.py': 'x\n', 'tests/t.js': 'x\n' });
      ({ id, delivered } = posted(repo));
      // answered — clean merge read
      const clean = collectPullRequest(repo, id, returned(delivered, root => write(root, 'repo/src/app.py', 'fixed\n')));
      expect(clean.solution.report.join('\n')).not.toMatch(BANNED);
      expect(statusGitHub(resolveRepoRoot(repo))).not.toMatch(BANNED);

      // answered — with flags firing
      const flagged = collectPullRequest(repo, id, returned(delivered, root => {
        write(root, 'repo/tests/t.js', 'y\n');
        write(root, 'repo/new.txt', 'n\n');
      }));
      expect(flagged.solution.report.join('\n')).not.toMatch(BANNED);
    });

    it('the quoted-path answer and the conflicted answer', () => {
      ownerSays(repo, 'allowed');
      // answered — a solver-named path carrying verdict words stays quoted data
      const named = collectPullRequest(repo, id, returned(delivered, root => write(root, 'repo/tests/should accept.py', 'x\n')));
      const namedReport = named.solution.report.join('\n');
      expect(namedReport).toContain('"tests/should accept.py"');
      expect(prose(namedReport)).not.toMatch(BANNED);
      expect(prose(statusGitHub(resolveRepoRoot(repo)))).not.toMatch(BANNED);

      // answered — with a merge conflict
      write(repo, 'src/app.py', 'moved\n');
      git(repo, ['add', '-A']);
      git(repo, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'moved']);
      const conflicted = collectPullRequest(repo, id, returned(delivered, root => write(root, 'repo/src/app.py', 'fixed\n')));
      expect(conflicted.solution.report.join('\n')).not.toMatch(BANNED);
      expect(prose(statusGitHub(resolveRepoRoot(repo)))).not.toMatch(BANNED);
    });
  });

});
