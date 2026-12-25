// reads: .github/workflows/verify.yml, .github/workflows/release.yml, scripts/verify.mjs
// K82: one workflow, one last job. `verdict` is never skipped and takes its name from the kind of run: `checks` (a push to master,
// or a full run: the merge's check), `quick` (a push to another branch), `mac` (a schedule or run=mac). Only `verdict` may carry
// the name `checks`, so a quick or Mac run can never leave a check with that name on a commit. A full run also writes the commit
// status `checks` through the `status` job, the only write in the file. The gate's refusal is reported, not enforced, on a quick run.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const workflow = readFileSync(`${root}.github/workflows/verify.yml`, 'utf8').replaceAll('\r\n', '\n');
const release = readFileSync(`${root}.github/workflows/release.yml`, 'utf8').replaceAll('\r\n', '\n');
const verify = readFileSync(`${root}scripts/verify.mjs`, 'utf8');
const jobsText = workflow.slice(workflow.indexOf('\njobs:\n') + 7).split(/^(?=  [a-z][\w-]*:$)/m).map(text => [/^  ([\w-]+):$/m.exec(text)?.[1] ?? '', text] as const);
const jobs = new Map(jobsText);
const job = (name: string): string => { const text = jobs.get(name); expect(text, `job ${name}`).toBeDefined(); return text!; };
const conditionOf = (name: string): string => { const found = /^    if: (.+)$/m.exec(job(name)); expect(found, `if of ${name}`).not.toBeNull(); return found![1]!; };
const nameExpressionOf = (name: string): string => /^    name: \$\{\{ (.+) \}\}$/m.exec(job(name))![1]!;

// The committed expression, evaluated as GitHub would for one event (GitHub's ==, !=, && and || read the same in JavaScript).
type Run = { event_name: string; ref: string; inputs?: { run: string } };
const evaluate = (expression: string, run: Run, needs: unknown = {}): unknown =>
  new Function('github', 'inputs', 'needs', 'always', `return (${expression});`)({ workflow: 'verify', event_name: run.event_name, ref: run.ref }, run.inputs ?? {}, needs, () => true);
const PUSH_BRANCH: Run = { event_name: 'push', ref: 'refs/heads/wave/K82' };
const PUSH_MASTER: Run = { event_name: 'push', ref: 'refs/heads/master' };
const FULL: Run = { event_name: 'workflow_dispatch', ref: 'refs/heads/wave/K82', inputs: { run: 'full' } };
const MAC_SCHEDULE: Run = { event_name: 'schedule', ref: 'refs/heads/master' };
const MAC_ASKED: Run = { event_name: 'workflow_dispatch', ref: 'refs/heads/wave/K82', inputs: { run: 'mac' } };
const fullSelect = { select: { outputs: { full: 'true' } } };

describe('K82: one last job, never skipped, named after the kind of run', () => {
  it('a dispatch takes a choice input run: mac (the default) or full, and nothing else', () => {
    expect(workflow).toMatch(/^  workflow_dispatch:\n    inputs:\n      run:\n        description: '[^']+'\n        type: choice\n        options: \[mac, full\]\n        default: mac\n        required: false\n/m);
  });

  it('the verdict job is the only one that can carry the name checks, and it is never skipped', () => {
    for (const [id, text] of jobsText) {
      if (!id) continue;
      const name = /^    name: (.+)$/m.exec(text)?.[1] ?? id;
      const canBeChecks = name === 'checks' || name.includes("'checks'") || id === 'checks';
      expect(canBeChecks, `job ${id} (name ${name}) must not carry the name checks`).toBe(id === 'verdict');
    }
    expect(conditionOf('verdict')).toBe('always()');
  });

  it('the verdict job is named by the kind of run, and each kind of run has exactly one name', () => {
    const name = (run: Run) => evaluate(nameExpressionOf('verdict'), run);
    expect(name(PUSH_MASTER)).toBe('checks');
    expect(name(FULL)).toBe('checks');
    expect(name(PUSH_BRANCH)).toBe('quick');
    expect(name(MAC_SCHEDULE)).toBe('mac');
    expect(name(MAC_ASKED)).toBe('mac');
  });

  it('the verdict job owes every job, and its kind is the same expression as its name', () => {
    expect(job('verdict')).toContain('needs: [select, audit, bounty, kitchen, platform, install-node22]');
    expect(job('verdict')).toMatch(/^          KIND: \$\{\{ (.+) \}\}$/m);
    const kind = /^          KIND: \$\{\{ (.+) \}\}$/m.exec(job('verdict'))![1]!;
    for (const run of [PUSH_MASTER, FULL, PUSH_BRANCH, MAC_SCHEDULE, MAC_ASKED]) expect(evaluate(kind, run)).toBe(evaluate(nameExpressionOf('verdict'), run));
  });

  it('a quick run is Linux alone; a master push and a full run are Linux and Windows', () => {
    const systems = (run: Run): unknown => JSON.parse(evaluate(/^      systems: \$\{\{ (.+) \}\}$/m.exec(job('select'))![1]!, run) as string);
    expect(systems(PUSH_BRANCH)).toEqual(['ubuntu-24.04']);
    expect(systems(PUSH_MASTER)).toEqual(['ubuntu-24.04', 'windows-2025']);
    expect(systems(FULL)).toEqual(['ubuntu-24.04', 'windows-2025']);
  });
});

describe('K82: the commit status for a full run', () => {
  it('runs on a full run only, after the verdict job, on its own, with statuses: write as its only permission', () => {
    expect(job('status')).toContain('    needs: [verdict]\n');
    expect(conditionOf('status')).toBe('always() && inputs.run == \'full\'');
    expect(job('status')).toContain('    name: commit status\n');
    expect(job('status')).toContain('    permissions:\n      statuses: write\n');
    expect(job('status')).not.toContain('actions/checkout');
    expect(job('status').match(/^      - name:/gm)).toHaveLength(1);
  });

  it('the other jobs have no write permission', () => {
    for (const [id, text] of jobsText) if (id && id !== 'status') expect(text, `job ${id}`).not.toMatch(/^    permissions:/m);
  });

  // Host-only: the script is bash, as the verdict's is.
  describe.skipIf(process.platform === 'win32')('run through its shell with a fake gh', () => {
    const script = job('status').split('        run: |\n')[1]!.replace(/^ {10}/gm, '');
    const fake = mkdtempSync(join(tmpdir(), 'k82-gh-'));
    afterAll(() => rmSync(fake, { recursive: true, force: true }));
    writeFileSync(join(fake, 'gh'), '#!/bin/bash\necho "$*" > "$FAKE_ARGS"\n');
    chmodSync(join(fake, 'gh'), 0o755);
    const run = (result: string) => {
      const args = join(fake, `args-${result}`);
      const out = spawnSync('bash', ['-eo', 'pipefail', '-c', script], {
        encoding: 'utf8',
        env: { ...process.env, PATH: `${fake}${delimiter}${dirname(process.execPath)}${delimiter}${process.env['PATH'] ?? ''}`, GITHUB_REPOSITORY: 'shouteck/omakase-box', GITHUB_SHA: 'b'.repeat(40), FAKE_ARGS: args, RESULT: result },
      });
      return { status: out.status, args: readFileSync(args, 'utf8').trim() };
    };

    it('writes success for a successful verdict, and failure for any other result', () => {
      const ok = run('success');
      expect(ok.status).toBe(0);
      expect(ok.args).toContain(`api --method POST repos/shouteck/omakase-box/statuses/${'b'.repeat(40)} -f state=success -f context=checks`);
      for (const result of ['failure', 'cancelled', 'skipped', '']) {
        const bad = run(result);
        expect(bad.args, result).toContain('-f state=failure -f context=checks');
      }
    });
  });
});

describe('K82: the verdict passes only when every job its kind owes succeeded', () => {
  // Host-only: the verdict is a bash step, as checks was (K78).
  describe.skipIf(process.platform === 'win32')('run through its shell', () => {
    const script = job('verdict').split('        run: |\n')[1]!.replace(/^ {10}/gm, '');
    const verdict = (env: Record<string, string>) => spawnSync('bash', ['-eo', 'pipefail', '-c', script], { encoding: 'utf8', env: { ...process.env, ...env } });
    // K84: bounty, install-node22 and platform each have an owed flag (*_ON, and FULL for install): the verdict expects success
    // where a job is owed and a skip where it is not. A platform-only push owes no bounty job and names it.
    const OK = { KIND: 'checks', FULL: 'true', BOUNTY_ON: 'true', PLATFORM_ON: 'true', SKIPPED: 'none', REASON: '', SELECT_AUDIT: 'success success', KITCHEN: 'success', BOUNTY: 'success', INSTALL: 'success', PLATFORM: 'success' };

    it('a master push or a full run passes when every job succeeded', () => {
      expect(verdict(OK).status).toBe(0);
    });

    it('a quick run passes when a wave-only branch skips the heavy jobs on purpose (full=false)', () => {
      expect(verdict({ ...OK, KIND: 'quick', FULL: 'false', BOUNTY_ON: 'false', PLATFORM_ON: 'false', BOUNTY: 'skipped', INSTALL: 'skipped', PLATFORM: 'skipped' }).status).toBe(0);
    });

    it('fails for a failed or skipped job it owes, and for skipped heavy jobs when the run is full', () => {
      expect(verdict({ ...OK, SELECT_AUDIT: 'failure success' }).status).not.toBe(0);
      expect(verdict({ ...OK, KITCHEN: 'skipped' }).status).not.toBe(0);
      expect(verdict({ ...OK, KIND: 'quick', BOUNTY: 'failure' }).status).not.toBe(0);
      expect(verdict({ ...OK, BOUNTY: 'skipped', PLATFORM: 'skipped' }).status).not.toBe(0);
    });

    it('K84: a platform-only push passes with bounty skipped, and fails when bounty ran for it or was skipped while owed', () => {
      const platformOnly = { ...OK, KIND: 'quick', BOUNTY_ON: 'false', BOUNTY: 'skipped', SKIPPED: 'bounty', REASON: 'platform-only push' };
      const passed = verdict(platformOnly);
      expect(passed.status).toBe(0);
      expect(passed.stdout).toContain('Not owed by this push, so skipped: bounty');
      expect(verdict({ ...platformOnly, BOUNTY: 'success' }).status).not.toBe(0);
      expect(verdict({ ...OK, BOUNTY: 'skipped' }).status).not.toBe(0);
    });

    it('K84: a tests/box-only push passes with platform skipped, and fails when platform is skipped while owed', () => {
      expect(verdict({ ...OK, KIND: 'quick', PLATFORM_ON: 'false', PLATFORM: 'skipped', SKIPPED: 'platform' }).status).toBe(0);
      expect(verdict({ ...OK, PLATFORM: 'skipped' }).status).not.toBe(0);
    });

    it('a Mac run passes when select, audit, bounty and install-node22 succeeded; kitchen and platform are not owed', () => {
      const mac = { KIND: 'mac', FULL: 'true', SELECT_AUDIT: 'success success', BOUNTY: 'success', INSTALL: 'success', KITCHEN: 'skipped', PLATFORM: 'skipped' };
      expect(verdict(mac).status).toBe(0);
      expect(verdict({ ...mac, INSTALL: 'skipped' }).status).not.toBe(0);
      expect(verdict({ ...mac, SELECT_AUDIT: 'success failure' }).status).not.toBe(0);
    });
  });
});

describe('K82: the test-edit gate reports without stopping on a quick run alone', () => {
  it('the kitchen verify step sets VERIFY_GATE_REPORT_ONLY only on a push to a branch other than master', () => {
    const step = job('kitchen').slice(job('kitchen').indexOf('      - name: verify\n'));
    const env = /^          VERIFY_GATE_REPORT_ONLY: \$\{\{ (.+) \}\}$/m.exec(step)![1]!;
    expect(evaluate(env, PUSH_BRANCH)).toBe('1');
    expect(evaluate(env, PUSH_MASTER)).toBe('');
    expect(evaluate(env, FULL)).toBe('');
    expect(evaluate(env, MAC_SCHEDULE)).toBe('');
  });

  it('only the exact value 1 lets the gate go on; every other gate refusal still stops the run', () => {
    expect(verify).toContain("if (process.env.VERIFY_GATE_REPORT_ONLY === '1') {");
    expect(verify).toContain("console.error('verify: refusing before any step — the test-edit gate did not pass (rule 2).');");
    expect(verify.indexOf("process.env.VERIFY_GATE_REPORT_ONLY === '1'")).toBeLessThan(verify.indexOf('refusing before any step'));
  });
});

describe('K82: the Mac check in release.yml needs a successful macos-15 job in the run', () => {
  it('reads each candidate run jobs and requires a successful job whose labels include macos-15', () => {
    expect(release).toContain('--json databaseId,event,conclusion');
    expect(release).toContain('repos/$GITHUB_REPOSITORY/actions/runs/$id/jobs');
    expect(release).toContain('job.conclusion === "success" && (job.labels ?? []).includes("macos-15")');
  });
});
