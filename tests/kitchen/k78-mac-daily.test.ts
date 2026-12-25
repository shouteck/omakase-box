// reads: .github/workflows/verify.yml, .github/workflows/release.yml, scripts/ci-select.mjs
// K78: Mac runs daily on master and when asked for by hand, for the tool and its install only; a push never waits for one.
// The dangerous directions: a push that owes a job and still looks green (checks), a Mac run that cancels or is cancelled by a
// push, a release that ships without a passing Mac run on its commit, and a write token or a fork's run reaching repository code.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const workflow = readFileSync(`${root}.github/workflows/verify.yml`, 'utf8').replaceAll('\r\n', '\n');
const release = readFileSync(`${root}.github/workflows/release.yml`, 'utf8').replaceAll('\r\n', '\n');
const jobs = new Map(workflow.slice(workflow.indexOf('\njobs:\n') + 7).split(/^(?=  [a-z][\w-]*:$)/m).map(text => [/^  ([\w-]+):$/m.exec(text)?.[1] ?? '', text] as const));
const job = (name: string): string => { const text = jobs.get(name); expect(text, `job ${name}`).toBeDefined(); return text!; };
const conditionOf = (name: string): string => { const found = /^    if: (.+)$/m.exec(job(name)); expect(found, `if of ${name}`).not.toBeNull(); return found![1]!; };

// GitHub's ==, !=, && and || over strings read the same in JavaScript, so the committed expression itself is evaluated.
// K82: `inputs` is the workflow_dispatch input (`run`); a push or a schedule has none.
type Run = { event_name: string; ref: string; inputs?: { run: string } };
const evaluate = (expression: string, run: Run, needs: unknown = {}): unknown =>
  new Function('github', 'inputs', 'needs', 'always', `return (${expression});`)({ workflow: 'verify', run_attempt: 1, event_name: run.event_name, ref: run.ref }, run.inputs ?? {}, needs, () => true);
const fullIs = (full: string): unknown => ({ select: { outputs: { full } } });
const PUSH_BRANCH = { event_name: 'push', ref: 'refs/heads/wave/X1' };
const PUSH_MASTER = { event_name: 'push', ref: 'refs/heads/master' };
const SCHEDULE = { event_name: 'schedule', ref: 'refs/heads/master' };
const ASKED = { event_name: 'workflow_dispatch', ref: 'refs/heads/master', inputs: { run: 'mac' } };
const FULL = { event_name: 'workflow_dispatch', ref: 'refs/heads/wave/X1', inputs: { run: 'full' } };

describe('K78: which systems a run uses', () => {
  const systems = (run: Run): unknown => JSON.parse(evaluate(/^      systems: \$\{\{ (.+) \}\}$/m.exec(job('select'))![1]!, run) as string);
  it('a push to master and a full run are Linux and Windows; a push to another branch is Linux alone; a daily or mac run is Mac alone', () => {
    expect(systems(PUSH_BRANCH)).toEqual(['ubuntu-24.04']);
    expect(systems(PUSH_MASTER)).toEqual(['ubuntu-24.04', 'windows-2025']);
    expect(systems(FULL)).toEqual(['ubuntu-24.04', 'windows-2025']);
    expect(systems(SCHEDULE)).toEqual(['macos-15']);
    expect(systems(ASKED)).toEqual(['macos-15']);
  });

  it('the jobs with a Mac leg take their systems from select, and no job names a Mac runner itself', () => {
    for (const name of ['bounty', 'kitchen', 'platform', 'install-node22']) {
      expect(job(name)).toContain('os: ${{ fromJSON(needs.select.outputs.systems) }}');
      expect(job(name)).toContain('needs: select');
      expect(job(name)).toContain('runs-on: ${{ matrix.os }}');
    }
    expect([...jobs.values()].filter(text => /runs-on: macos/.test(text))).toEqual([]);
  });

  it('a run asked for by hand has no before commit and owes every job', () => {
    const run = spawnSync(process.execPath, ['scripts/ci-select.mjs', '', 'a'.repeat(40)], { cwd: root, encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: '' } });
    expect(run.stdout).toMatch(/^full=true /m);
  });
});

describe('K78: which jobs a daily or hand-started run owes', () => {
  it('kitchen and platform run on a push or a full run only; bounty and install-node22 run on the Mac daily and on request', () => {
    for (const run of [SCHEDULE, ASKED]) {
      expect(evaluate(conditionOf('kitchen'), run, fullIs('true'))).toBe(false);
      expect(evaluate(conditionOf('platform'), run, fullIs('true'))).toBe(false);
      expect(evaluate(conditionOf('bounty'), run, fullIs('true'))).toBe(true);
      expect(evaluate(conditionOf('install-node22'), run, fullIs('true'))).toBe(true);
    }
    expect(evaluate(conditionOf('kitchen'), FULL, fullIs('true'))).toBe(true);
    expect(evaluate(conditionOf('platform'), FULL, fullIs('true'))).toBe(true);
  });

  it('a push with full true runs kitchen, platform, bounty and install-node22; full false skips the heavy ones', () => {
    expect(evaluate(conditionOf('kitchen'), PUSH_BRANCH, fullIs('true'))).toBe(true);
    expect(evaluate(conditionOf('platform'), PUSH_MASTER, fullIs('true'))).toBe(true);
    expect(evaluate(conditionOf('bounty'), PUSH_MASTER, fullIs('true'))).toBe(true);
    expect(evaluate(conditionOf('install-node22'), PUSH_MASTER, fullIs('true'))).toBe(true);
    expect(evaluate(conditionOf('platform'), PUSH_MASTER, fullIs('false'))).toBe(false);
    expect(evaluate(conditionOf('bounty'), PUSH_MASTER, fullIs('false'))).toBe(false);
  });

  it('checks runs on a push to master and on a full run, never on a daily or hand-started run', () => {
    expect(evaluate(conditionOf('checks'), SCHEDULE, fullIs('true'))).toBe(false);
    expect(evaluate(conditionOf('checks'), ASKED, fullIs('true'))).toBe(false);
    expect(evaluate(conditionOf('checks'), PUSH_BRANCH, fullIs('true'))).toBe(false);
    expect(evaluate(conditionOf('checks'), PUSH_MASTER, fullIs('true'))).toBe(true);
    expect(evaluate(conditionOf('checks'), FULL, fullIs('true'))).toBe(true);
  });

  it('kitchen never runs for a daily or hand-started run', () => {
    expect(evaluate(conditionOf('kitchen'), SCHEDULE, fullIs('true'))).toBe(false);
    expect(evaluate(conditionOf('kitchen'), ASKED, fullIs('true'))).toBe(false);
  });
});

describe('K78: triggers, permissions and what may write', () => {
  it('the triggers are exactly workflow_dispatch, schedule and push, with one daily cron', () => {
    const on = workflow.slice(workflow.indexOf('\non:\n') + 5, workflow.indexOf('\nconcurrency:'));
    expect([...on.matchAll(/^  (\w+):/gm)].map(match => match[1])).toEqual(['workflow_dispatch', 'schedule', 'push']);
    expect(on).toContain("    - cron: '17 4 * * *'");
    expect([...on.matchAll(/cron:/g)]).toHaveLength(1);
  });

  it('no pull request trigger, no secret, and no write permission anywhere in verify.yml', () => {
    expect(workflow).not.toMatch(/^\s*pull_request\w*:/m);
    expect(workflow).not.toContain('secrets.');
    expect(workflow).not.toMatch(/: write\b/);
    expect(workflow).toMatch(/^permissions:\n  contents: read\n/m);
  });

  it('the status jobs are gone', () => {
    expect(jobs.has('mac-owed')).toBe(false);
    expect(jobs.has('mac-result')).toBe(false);
  });
});

describe('K78: a daily Mac run and a push never cancel each other', () => {
  const template = (text: string, run: Run): string => text.replace(/\$\{\{ (.+?) \}\}/g, (_, expression: string) => String(evaluate(expression, run)));
  const group = /^concurrency:\n  group: (.+)$/m.exec(workflow)![1]!;

  it('a push, a full run and a Mac run on one ref each have their own group (K82)', () => {
    expect(template(group, PUSH_MASTER)).toBe('push-verify-refs/heads/master');
    expect(template(group, PUSH_BRANCH)).toBe('push-verify-refs/heads/wave/X1');
    expect(template(group, FULL)).toBe('full-verify-refs/heads/wave/X1');
    expect(template(group, SCHEDULE)).toBe('mac-verify-refs/heads/master');
    expect(template(group, ASKED)).toBe('mac-verify-refs/heads/master');
    expect(new Set([template(group, PUSH_MASTER), template(group, SCHEDULE), template(group, ASKED)]).size).toBe(2);
  });
});

describe('K78: the checks job passes only when every job the push owes passed', () => {
  const checksJob = job('checks');
  it('needs every job of a push, runs on a push only, and reads results without checking out or running an action', () => {
    expect(checksJob).toContain('needs: [select, audit, bounty, kitchen, platform, install-node22]');
    expect(checksJob).toContain('runs-on: ubuntu-24.04');
    expect(checksJob).toContain('timeout-minutes: 5');
    expect(checksJob).not.toMatch(/\buses:/);
    expect(checksJob).not.toContain('actions/checkout');
    expect(checksJob).toContain('      - name: Every job this push owes passed\n        env:\n          ALWAYS: ${{ needs.select.result }} ${{ needs.audit.result }} ${{ needs.kitchen.result }}\n          HEAVY: ${{ needs.bounty.result }} ${{ needs.platform.result }} ${{ needs.install-node22.result }}\n          FULL: ${{ needs.select.outputs.full }}\n');
  });

  // Host-only: the step's own shell is bash, which Windows may not provide as the runner's.
  describe.skipIf(process.platform === 'win32')('run through its shell', () => {
    const script = checksJob.split('        run: |\n')[1]!.replace(/^ {10}/gm, '');
    const check = (always: string[], heavy: string[], full: string) => spawnSync('bash', ['-eo', 'pipefail', '-c', script], {
      encoding: 'utf8',
      env: { ...process.env, ALWAYS: always.join(' '), HEAVY: heavy.join(' '), FULL: full },
    });
    const ok = ['success', 'success', 'success'];
    const skipped = ['skipped', 'skipped', 'skipped'];
    const BAD = ['failure', 'cancelled', 'skipped', ''];

    it('passes when every job succeeded, and when full is false and the heavy jobs were skipped', () => {
      expect(check(ok, ok, 'true').status).toBe(0);
      expect(check(ok, ok, 'false').status).toBe(0);
      expect(check(ok, skipped, 'false').status).toBe(0);
    });

    it('fails when the heavy jobs were skipped and full is true or empty', () => {
      expect(check(ok, skipped, 'true').status).not.toBe(0);
      expect(check(ok, skipped, '').status).not.toBe(0);
    });

    it('fails when a heavy job was skipped while full is false but its neighbours ran', () => {
      expect(check(ok, ['success', 'skipped', 'success'], 'false').status).not.toBe(0);
    });

    it('fails for failure, cancelled, skipped or empty in each of the six places', () => {
      for (const value of BAD) {
        for (let place = 0; place < 3; place++) {
          const always = ok.map((word, index) => (index === place ? value : word));
          const result = check(always, ok, 'true');
          expect(result.status, `ALWAYS[${place}]=${value}`).not.toBe(0);
          expect(result.stdout, `ALWAYS[${place}]=${value}`).toContain('Not every job this push owes passed');
        }
        for (let place = 0; place < 3; place++) {
          const heavy = ok.map((word, index) => (index === place ? value : word));
          expect(check(ok, heavy, 'true').status, `HEAVY[${place}]=${value} with full true`).not.toBe(0);
          expect(check(ok, heavy, 'false').status, `HEAVY[${place}]=${value} with full false`).not.toBe(0);
        }
      }
    });

    it('fails for a non-skipped problem in an always job while the heavy jobs are skipped on purpose', () => {
      for (const value of ['failure', 'cancelled', 'skipped', '']) {
        for (let place = 0; place < 3; place++) {
          const always = ok.map((word, index) => (index === place ? value : word));
          expect(check(always, skipped, 'false').status, `ALWAYS[${place}]=${value}`).not.toBe(0);
        }
      }
    });

    it('fails for a heavy job that is failure, cancelled or empty while the others are skipped on purpose', () => {
      for (const value of ['failure', 'cancelled', '']) {
        for (let place = 0; place < 3; place++) {
          const heavy = skipped.map((word, index) => (index === place ? value : word));
          expect(check(ok, heavy, 'false').status, `HEAVY[${place}]=${value}`).not.toBe(0);
        }
      }
    });
  });
});

describe('K78: a release needs a passing Mac run on its commit', () => {
  it('the check comes before the release, and the release job may read actions and write nothing new', () => {
    const at = release.indexOf('      - name: A Mac run passed on this commit');
    expect(at, 'the Mac check step').toBeGreaterThan(-1);
    expect(at).toBeLessThan(release.indexOf('      - name: Create the release'));
    expect(release).toMatch(/^permissions:\n  contents: write\n  actions: read\n/m);
  });

  // Host-only: the step runs in bash with a fake gh on PATH. K82: the run must have a successful job on macos-15, read from the jobs API.
  describe.skipIf(process.platform === 'win32')('run through its shell with a fake gh', () => {
    const script = release.slice(release.indexOf('      - name: A Mac run passed on this commit')).split('        run: |\n')[1]!.split('\n      - name:')[0]!.replace(/^ {10}/gm, '');
    const fake = mkdtempSync(join(tmpdir(), 'k78-gh-'));
    afterAll(() => rmSync(fake, { recursive: true, force: true }));
    // Each call appends its arguments as one line: `run` answers FAKE_OUTPUT, `api` answers FAKE_JOBS.
    writeFileSync(join(fake, 'gh'), '#!/bin/bash\necho "$*" >> "$FAKE_ARGS"\nif [ "$1" = api ]; then printf \'%s\' "$FAKE_JOBS"; else printf \'%s\' "$FAKE_OUTPUT"; fi\nexit "$FAKE_STATUS"\n');
    chmodSync(join(fake, 'gh'), 0o755);
    const SHA = 'a'.repeat(40);
    const MAC_JOBS = JSON.stringify({ jobs: [{ conclusion: 'success', labels: ['macos-15'] }, { conclusion: 'success', labels: ['ubuntu-24.04'] }] });
    const FULL_JOBS = JSON.stringify({ jobs: [{ conclusion: 'success', labels: ['ubuntu-24.04'] }, { conclusion: 'success', labels: ['windows-2025'] }] });
    const run = (output: string, { status = 0, jobs = MAC_JOBS }: { status?: number; jobs?: string } = {}) => {
      writeFileSync(join(fake, 'args'), '');
      return spawnSync('bash', ['-eo', 'pipefail', '-c', script], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${fake}${delimiter}${dirname(process.execPath)}${delimiter}${process.env['PATH'] ?? ''}`,
          GITHUB_REPOSITORY: 'shouteck/omakase-box',
          GITHUB_SHA: SHA,
          FAKE_ARGS: join(fake, 'args'),
          FAKE_OUTPUT: output,
          FAKE_STATUS: String(status),
          FAKE_JOBS: jobs,
        },
      });
    };
    const PASS_MESSAGE = 'A Mac run passed';
    const FAIL_MESSAGE = 'No passing Mac run on this commit. Run: gh workflow run verify.yml --ref master, then rerun this job.';
    const SCHEDULED = '[{"databaseId":1,"event":"schedule","conclusion":"success"}]';

    it('asks gh for the runs of verify.yml on this commit, then the jobs of a run', () => {
      run('[]');
      expect(readFileSync(join(fake, 'args'), 'utf8').split('\n').filter(Boolean)[0]).toBe(`run list --repo shouteck/omakase-box --workflow verify.yml --commit ${SHA} --json databaseId,event,conclusion`);
    });

    it('passes with a successful scheduled run, or a successful hand-started run, that has a successful macos-15 job', () => {
      const scheduled = run(SCHEDULED);
      expect(scheduled.status).toBe(0);
      expect(scheduled.stdout).toContain(PASS_MESSAGE);
      const asked = run('[{"databaseId":2,"event":"push","conclusion":"failure"},{"databaseId":3,"event":"workflow_dispatch","conclusion":"success"}]');
      expect(asked.status).toBe(0);
    });

    it('fails with only a push success, a failed Mac run, or an empty list, and says what to run', () => {
      for (const output of ['[{"databaseId":4,"event":"push","conclusion":"success"}]', '[{"databaseId":5,"event":"schedule","conclusion":"failure"}]', '[]']) {
        const result = run(output);
        expect(result.status, output).toBe(1);
        expect(result.stdout, output).toContain(FAIL_MESSAGE);
      }
    });

    it('fails for a successful full run, which has no macos-15 job (K82)', () => {
      const full = run('[{"databaseId":6,"event":"workflow_dispatch","conclusion":"success"}]', { jobs: FULL_JOBS });
      expect(full.status).toBe(1);
      expect(full.stdout).toContain(FAIL_MESSAGE);
    });

    it('fails for a successful Mac run whose macos-15 job did not succeed', () => {
      const failed = run(SCHEDULED, { jobs: JSON.stringify({ jobs: [{ conclusion: 'failure', labels: ['macos-15'] }] }) });
      expect(failed.status).toBe(1);
    });

    it('fails when gh itself fails, when its output is not a list, and when the jobs cannot be read', () => {
      const failing = run('', { status: 1 });
      expect(failing.status).not.toBe(0);
      expect(failing.stdout).not.toContain(PASS_MESSAGE);
      const garbage = run('not json');
      expect(garbage.status).not.toBe(0);
      expect(garbage.stdout).not.toContain(PASS_MESSAGE);
      const noJobs = run(SCHEDULED, { jobs: 'not json' });
      expect(noJobs.status).not.toBe(0);
      expect(noJobs.stdout).not.toContain(PASS_MESSAGE);
    });
  });
});
