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
type Run = { event_name: string; ref: string };
const evaluate = (expression: string, run: Run, needs: unknown = {}): unknown =>
  new Function('github', 'needs', `return (${expression});`)({ workflow: 'verify', run_attempt: 1, ...run }, needs);
const fullIs = (full: string): unknown => ({ select: { outputs: { full } } });
const PUSH_BRANCH = { event_name: 'push', ref: 'refs/heads/wave/X1' };
const PUSH_MASTER = { event_name: 'push', ref: 'refs/heads/master' };
const SCHEDULE = { event_name: 'schedule', ref: 'refs/heads/master' };
const ASKED = { event_name: 'workflow_dispatch', ref: 'refs/heads/master' };

describe('K78: which systems a run uses', () => {
  const systems = (run: Run): unknown => JSON.parse(evaluate(/^      systems: \$\{\{ (.+) \}\}$/m.exec(job('select'))![1]!, run) as string);
  it('a push, master included, is Linux and Windows; a daily or hand-started run is Mac alone', () => {
    expect(systems(PUSH_BRANCH)).toEqual(['ubuntu-24.04', 'windows-2025']);
    expect(systems(PUSH_MASTER)).toEqual(['ubuntu-24.04', 'windows-2025']);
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
  it('kitchen and platform run on a push only; bounty and install-node22 run on the Mac daily and on request', () => {
    for (const run of [SCHEDULE, ASKED]) {
      expect(evaluate(conditionOf('kitchen'), run, fullIs('true'))).toBe(false);
      expect(evaluate(conditionOf('platform'), run, fullIs('true'))).toBe(false);
      expect(evaluate(conditionOf('bounty'), run, fullIs('true'))).toBe(true);
      expect(evaluate(conditionOf('install-node22'), run, fullIs('true'))).toBe(true);
    }
  });

  it('a push with full true runs kitchen, platform, bounty and install-node22; full false skips the heavy ones', () => {
    expect(evaluate(conditionOf('kitchen'), PUSH_BRANCH, fullIs('true'))).toBe(true);
    expect(evaluate(conditionOf('platform'), PUSH_MASTER, fullIs('true'))).toBe(true);
    expect(evaluate(conditionOf('bounty'), PUSH_MASTER, fullIs('true'))).toBe(true);
    expect(evaluate(conditionOf('install-node22'), PUSH_MASTER, fullIs('true'))).toBe(true);
    expect(evaluate(conditionOf('platform'), PUSH_MASTER, fullIs('false'))).toBe(false);
    expect(evaluate(conditionOf('bounty'), PUSH_MASTER, fullIs('false'))).toBe(false);
  });

  it('checks and kitchen never run for a daily or hand-started run', () => {
    expect(conditionOf('checks')).toBe("always() && github.event_name == 'push'");
    expect(conditionOf('kitchen')).toBe("github.event_name == 'push'");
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

  it('the group of a push to master differs from that of a scheduled run on master, and from a hand-started one', () => {
    expect(template(group, PUSH_MASTER)).toBe('verify-refs/heads/master');
    expect(template(group, SCHEDULE)).toBe('mac-verify-refs/heads/master');
    expect(template(group, ASKED)).toBe('mac-verify-refs/heads/master');
    expect(template(group, PUSH_MASTER)).not.toBe(template(group, SCHEDULE));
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

  // Host-only: the step runs in bash with a fake gh on PATH.
  describe.skipIf(process.platform === 'win32')('run through its shell with a fake gh', () => {
    const script = release.slice(release.indexOf('      - name: A Mac run passed on this commit')).split('        run: |\n')[1]!.split('\n      - name:')[0]!.replace(/^ {10}/gm, '');
    const fake = mkdtempSync(join(tmpdir(), 'k78-gh-'));
    afterAll(() => rmSync(fake, { recursive: true, force: true }));
    writeFileSync(join(fake, 'gh'), '#!/bin/bash\nprintf \'%s\\n\' "$@" > "$FAKE_ARGS"\nprintf \'%s\' "$FAKE_OUTPUT"\nexit "$FAKE_STATUS"\n');
    chmodSync(join(fake, 'gh'), 0o755);
    const SHA = 'a'.repeat(40);
    const run = (output: string, status = 0) => spawnSync('bash', ['-eo', 'pipefail', '-c', script], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${fake}${delimiter}${dirname(process.execPath)}${delimiter}${process.env['PATH'] ?? ''}`,
        GITHUB_REPOSITORY: 'shouteck/omakase-box',
        GITHUB_SHA: SHA,
        FAKE_ARGS: join(fake, 'args'),
        FAKE_OUTPUT: output,
        FAKE_STATUS: String(status),
      },
    });
    const PASS_MESSAGE = 'A Mac run passed';
    const FAIL_MESSAGE = 'No passing Mac run on this commit. Run: gh workflow run verify.yml --ref master, then rerun this job.';

    it('asks gh for the runs of verify.yml on this commit', () => {
      run('[]');
      expect(readFileSync(join(fake, 'args'), 'utf8').split('\n').filter(Boolean)).toEqual(['run', 'list', '--repo', 'shouteck/omakase-box', '--workflow', 'verify.yml', '--commit', SHA, '--json', 'event,conclusion']);
    });

    it('passes with a successful scheduled run or a successful hand-started run on this commit', () => {
      const scheduled = run('[{"event":"schedule","conclusion":"success"}]');
      expect(scheduled.status).toBe(0);
      expect(scheduled.stdout).toContain(PASS_MESSAGE);
      const asked = run('[{"event":"push","conclusion":"failure"},{"event":"workflow_dispatch","conclusion":"success"}]');
      expect(asked.status).toBe(0);
    });

    it('fails with only a push success, a failed Mac run, or an empty list, and says what to run', () => {
      for (const output of ['[{"event":"push","conclusion":"success"}]', '[{"event":"schedule","conclusion":"failure"}]', '[]']) {
        const result = run(output);
        expect(result.status, output).toBe(1);
        expect(result.stdout, output).toContain(FAIL_MESSAGE);
      }
    });

    it('fails when gh itself fails, and when its output is not a list', () => {
      const failing = run('', 1);
      expect(failing.status).not.toBe(0);
      expect(failing.stdout).not.toContain(PASS_MESSAGE);
      const garbage = run('not json');
      expect(garbage.status).not.toBe(0);
      expect(garbage.stdout).not.toContain(PASS_MESSAGE);
    });
  });
});
