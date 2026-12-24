// reads: .github/workflows/verify.yml, scripts/ci-select.mjs
// K77: Mac jobs run on master and when asked for on a branch, not on every branch push. The dangerous directions are a branch
// commit that looks fully green without its Mac jobs, and a run or a write token reaching a fork's code.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const workflow = readFileSync(`${root}.github/workflows/verify.yml`, 'utf8').replaceAll('\r\n', '\n');
const jobs = new Map(workflow.slice(workflow.indexOf('\njobs:\n') + 7).split(/^(?=  [a-z][\w-]*:$)/m).map(text => [/^  ([\w-]+):$/m.exec(text)?.[1] ?? '', text] as const));
const job = (name: string): string => { const text = jobs.get(name); expect(text, `job ${name}`).toBeDefined(); return text!; };

// GitHub's ==, !=, && and || over strings and numbers read the same in JavaScript, so the committed expression itself is evaluated.
type Run = { event_name: string; ref: string; run_attempt?: number };
const evaluate = (expression: string, run: Run): unknown => new Function('github', `return (${expression});`)({ workflow: 'verify', run_attempt: 1, ...run });
const PUSH = { event_name: 'push', ref: 'refs/heads/wave/X1' };
const MASTER = { event_name: 'push', ref: 'refs/heads/master' };
const ASKED = { event_name: 'workflow_dispatch', ref: 'refs/heads/wave/X1' };

describe('K77: which systems a run uses', () => {
  const systems = (run: Run): unknown => JSON.parse(evaluate(/^      systems: \$\{\{ (.+) \}\}$/m.exec(job('select'))![1]!, run) as string);
  it('a branch push uses Linux and Windows, master adds Mac, and a run asked for by hand uses Mac alone', () => {
    expect(systems(PUSH)).toEqual(['ubuntu-24.04', 'windows-2025']);
    expect(systems({ ...PUSH, ref: 'refs/heads/devin/master' })).toEqual(['ubuntu-24.04', 'windows-2025']);
    expect(systems(MASTER)).toEqual(['ubuntu-24.04', 'windows-2025', 'macos-15']);
    expect(systems(ASKED)).toEqual(['macos-15']);
  });

  it('every job with a Mac leg takes its systems from there, and no other job names a Mac', () => {
    for (const name of ['bounty', 'kitchen', 'platform', 'install-node22']) {
      expect(job(name)).toContain('os: ${{ fromJSON(needs.select.outputs.systems) }}');
      expect(job(name)).toContain('needs: select');
      expect(job(name)).toContain('runs-on: ${{ matrix.os }}');
      expect(job('mac-result')).toMatch(new RegExp(`needs: \\[.*\\b${name}\\b.*\\]`));
    }
    expect([...jobs.values()].filter(text => /runs-on: macos/.test(text))).toEqual([]);
  });

  it('a run asked for by hand has no before commit and owes every job', () => {
    const run = spawnSync(process.execPath, ['scripts/ci-select.mjs', '', 'a'.repeat(40)], { cwd: root, encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: '' } });
    expect(run.stdout).toMatch(/^full=true /m);
  });
});

describe('K77: a branch commit is not fully green before its Mac jobs', () => {
  const condition = /^    if: (.+)$/m;
  it('every branch push marks its commit pending; master, a hand-started run and a rerun do not', () => {
    const owed = condition.exec(job('mac-owed'))![1]!;
    expect(evaluate(owed, PUSH)).toBe(true);
    expect(evaluate(owed, MASTER)).toBe(false);
    expect(evaluate(owed, ASKED)).toBe(false);
    expect(evaluate(owed, { ...PUSH, run_attempt: 2 })).toBe(false);
    expect(job('mac-owed')).toContain('-f context=mac -f state=pending');
    expect(job('mac-owed')).not.toContain('needs:');
  });

  it('the result is recorded whatever happened to the Mac jobs, and only for a run asked for by hand', () => {
    expect(condition.exec(job('mac-result'))![1]).toBe("always() && github.event_name == 'workflow_dispatch'");
  });

  // Host-only: on Windows `bash` can be WSL's; the step itself only ever runs on Linux.
  it.skipIf(process.platform === 'win32')('only four successes make it green; a failed, cancelled or skipped job does not', () => {
    const script = job('mac-result').split('        run: |\n')[1]!.replace(/^ {10}/gm, '');
    const report = (results: string) => spawnSync('bash', ['-e', '-c', `gh() { printf '%s\\n' "$@"; }\n${script}`], { encoding: 'utf8', env: { ...process.env, RESULTS: results, GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: 'abc', RUN_URL: 'u' } });
    const green = report('success success success success');
    expect(green.stdout).toContain('repos/o/r/statuses/abc\n');
    expect(green.stdout).toContain('context=mac\n');
    expect(green.stdout).toContain('state=success\n');
    expect(green.status).toBe(0);
    for (const bad of ['failure', 'cancelled', 'skipped']) {
      const red = report(`success ${bad} success success`);
      expect(red.stdout, bad).toContain('state=failure\n');
      expect(red.status, bad).not.toBe(0);
    }
  });

  it('a Mac run and a push do not cancel each other, but a newer push cancels a stale Mac run', () => {
    const template = (text: string, run: Run): string => text.replace(/\$\{\{ (.+?) \}\}/g, (_, expression: string) => String(evaluate(expression, run)));
    const group = /^concurrency:\n  group: (.+)$/m.exec(workflow)![1]!;
    const owed = /^    concurrency:\n      group: (.+)\n      cancel-in-progress: true$/m.exec(job('mac-owed'))![1]!;
    expect(template(group, ASKED)).not.toBe(template(group, PUSH));
    expect(template(owed, PUSH)).toBe(template(group, ASKED));
  });
});

describe('K77: forks still get nothing', () => {
  it('the only triggers are a push and a run asked for by hand', () => {
    const on = workflow.slice(workflow.indexOf('\non:\n') + 5, workflow.indexOf('\nconcurrency:'));
    expect([...on.matchAll(/^  (\w+):/gm)].map(match => match[1])).toEqual(['workflow_dispatch', 'push']);
  });

  it('only the two status jobs may write, only a status, and neither uses an action or the repository', () => {
    expect(workflow).toMatch(/^permissions:\n  contents: read\n/m);
    expect(workflow).not.toContain('secrets.');
    expect([...jobs].filter(([, text]) => /: write\b/.test(text)).map(([name]) => name)).toEqual(['mac-owed', 'mac-result']);
    for (const name of ['mac-owed', 'mac-result']) {
      expect(job(name)).toContain('    permissions:\n      statuses: write\n    ');
      expect(job(name).match(/: write\b/g)).toHaveLength(1);
      expect(job(name)).not.toMatch(/\buses:/);
      expect(job(name)).not.toContain('scripts/');
    }
  });
});
