// reads: .github/workflows/verify.yml, .github/workflows/release.yml, scripts/verify.mjs
// K82: four kinds of hosted run. A push to a branch runs Linux only and ends in `quick`; a push to master or a full run ends in
// `checks`; a Mac run (schedule or run=mac) ends in `mac`. Exactly one last job runs for each kind, and only `checks` can satisfy
// branch protection. The test-edit gate's refusal is reported, not enforced, on a quick run alone.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const workflow = readFileSync(`${root}.github/workflows/verify.yml`, 'utf8').replaceAll('\r\n', '\n');
const verify = readFileSync(`${root}scripts/verify.mjs`, 'utf8');
const jobs = new Map(workflow.slice(workflow.indexOf('\njobs:\n') + 7).split(/^(?=  [a-z][\w-]*:$)/m).map(text => [/^  ([\w-]+):$/m.exec(text)?.[1] ?? '', text] as const));
const job = (name: string): string => { const text = jobs.get(name); expect(text, `job ${name}`).toBeDefined(); return text!; };
const conditionOf = (name: string): string => { const found = /^    if: (.+)$/m.exec(job(name)); expect(found, `if of ${name}`).not.toBeNull(); return found![1]!; };

// The committed expression, evaluated as GitHub would for one event (GitHub's ==, !=, && and || read the same in JavaScript).
type Run = { event_name: string; ref: string; inputs?: { run: string } };
const evaluate = (expression: string, run: Run, needs: unknown = {}): unknown =>
  new Function('github', 'inputs', 'needs', 'always', `return (${expression});`)({ workflow: 'verify', event_name: run.event_name, ref: run.ref }, run.inputs ?? {}, needs, () => true);
const PUSH_BRANCH: Run = { event_name: 'push', ref: 'refs/heads/wave/K82' };
const PUSH_MASTER: Run = { event_name: 'push', ref: 'refs/heads/master' };
const FULL: Run = { event_name: 'workflow_dispatch', ref: 'refs/heads/wave/K82', inputs: { run: 'full' } };
const MAC_SCHEDULE: Run = { event_name: 'schedule', ref: 'refs/heads/master' };
const MAC_ASKED: Run = { event_name: 'workflow_dispatch', ref: 'refs/heads/wave/K82', inputs: { run: 'mac' } };
const LAST_JOBS = ['checks', 'quick', 'mac'] as const;
const fullSelect = { select: { outputs: { full: 'true' } } };

describe('K82: one last job for each kind of run', () => {
  it('a dispatch takes a choice input run: mac (the default) or full, and nothing else', () => {
    expect(workflow).toMatch(/^  workflow_dispatch:\n    inputs:\n      run:\n        description: '[^']+'\n        type: choice\n        options: \[mac, full\]\n        default: mac\n        required: false\n/m);
  });

  it('exactly one last job runs for each kind of run', () => {
    const owed = (run: Run) => LAST_JOBS.filter(name => evaluate(conditionOf(name), run, fullSelect) === true);
    expect(owed(PUSH_BRANCH)).toEqual(['quick']);
    expect(owed(PUSH_MASTER)).toEqual(['checks']);
    expect(owed(FULL)).toEqual(['checks']);
    expect(owed(MAC_SCHEDULE)).toEqual(['mac']);
    expect(owed(MAC_ASKED)).toEqual(['mac']);
  });

  it('the quick and Mac jobs are never named checks, so only a full run or a master push can satisfy branch protection', () => {
    expect(job('quick')).not.toMatch(/^  checks:/m);
    expect(job('mac')).not.toMatch(/^  checks:/m);
    expect(job('quick')).toContain('      - name: Every job this push owes passed');
    expect(job('mac')).toContain('      - name: Every job this Mac run owes passed');
  });

  it('the quick job owes what checks owes, and the Mac job owes the jobs that run on macOS', () => {
    expect(job('quick')).toContain('needs: [select, audit, bounty, kitchen, platform, install-node22]');
    expect(job('mac')).toContain('needs: [select, audit, bounty, install-node22]');
    expect(job('mac')).not.toMatch(/needs\.(kitchen|platform)\.result/);
  });

  it('a quick run is Linux alone; the systems of a push to a branch leave out Windows', () => {
    const systems = (run: Run): unknown => JSON.parse(evaluate(/^      systems: \$\{\{ (.+) \}\}$/m.exec(job('select'))![1]!, run) as string);
    expect(systems(PUSH_BRANCH)).toEqual(['ubuntu-24.04']);
    expect(systems(PUSH_MASTER)).toEqual(['ubuntu-24.04', 'windows-2025']);
    expect(systems(FULL)).toEqual(['ubuntu-24.04', 'windows-2025']);
  });
});

describe('K82: the concurrency groups keep each kind apart', () => {
  const group = /^concurrency:\n  group: (.+)$/m.exec(workflow)![1]!;
  const template = (run: Run): string => group.replace(/\$\{\{ (.+?) \}\}/g, (_, expression: string) => String(evaluate(expression, run)));
  it('a push, a full run and a Mac run on the same ref never share a group', () => {
    const groups = [template(PUSH_BRANCH), template(FULL), template(MAC_ASKED)];
    expect(new Set(groups).size).toBe(3);
    expect(template(PUSH_BRANCH)).toBe('push-verify-refs/heads/wave/K82');
    expect(template(FULL)).toBe('full-verify-refs/heads/wave/K82');
    expect(template(MAC_ASKED)).toBe('mac-verify-refs/heads/wave/K82');
  });
  it('a newer run of the same kind cancels the older one: the group is the same and cancel-in-progress is on', () => {
    expect(workflow).toMatch(/^  cancel-in-progress: true$/m);
    expect(template(PUSH_BRANCH)).toBe(template({ ...PUSH_BRANCH, ref: 'refs/heads/wave/K82' }));
  });
});

describe('K82: the quick run alone lets the test-edit gate report without stopping', () => {
  it('the kitchen verify step sets VERIFY_GATE_REPORT_ONLY only on a push to a branch other than master', () => {
    const step = job('kitchen').slice(job('kitchen').indexOf('      - name: verify\n'));
    const env = /^          VERIFY_GATE_REPORT_ONLY: (.+)$/m.exec(step)![1]!;
    const value = (run: Run): unknown => evaluate(env.replace(/^\$\{\{ (.+) \}\}$/, '$1'), run);
    expect(value(PUSH_BRANCH)).toBe('1');
    expect(value(PUSH_MASTER)).toBe('');
    expect(value(FULL)).toBe('');
    expect(value(MAC_SCHEDULE)).toBe('');
  });

  it('only the exact value 1 lets the gate go on, and every other gate refusal still stops the run', () => {
    expect(verify).toContain("if (process.env.VERIFY_GATE_REPORT_ONLY === '1') {");
    expect(verify).toContain("console.error('verify: refusing before any step — the test-edit gate did not pass (rule 2).');");
    expect(verify.indexOf("process.env.VERIFY_GATE_REPORT_ONLY === '1'")).toBeLessThan(verify.indexOf('refusing before any step'));
  });
});

describe('K82: the Mac check in release.yml needs a successful macos-15 job in the run', () => {
  const release = readFileSync(`${root}.github/workflows/release.yml`, 'utf8');
  it('reads each candidate run jobs and requires a successful job whose labels include macos-15', () => {
    expect(release).toContain('--json databaseId,event,conclusion');
    expect(release).toContain('repos/$GITHUB_REPOSITORY/actions/runs/$id/jobs');
    expect(release).toContain("job.conclusion === \"success\" && (job.labels ?? []).includes(\"macos-15\")");
  });
});

// Host-only: the verdict steps are bash, as in checks (K78).
describe.skipIf(process.platform === 'win32')('K82: the quick and Mac verdicts, run through their shell', () => {
  const scriptOf = (name: string): string => job(name).split('        run: |\n')[1]!.replace(/^ {10}/gm, '');
  const verdict = (name: string, env: Record<string, string>) => spawnSync('bash', ['-eo', 'pipefail', '-c', scriptOf(name)], { encoding: 'utf8', env: { ...process.env, ...env } });
  const OK = 'success success success';

  it('quick passes when every job it owes succeeded, and when a wave-only branch skips the heavy ones on purpose', () => {
    expect(verdict('quick', { ALWAYS: OK, HEAVY: OK, FULL: 'true' }).status).toBe(0);
    expect(verdict('quick', { ALWAYS: OK, HEAVY: 'skipped skipped skipped', FULL: 'false' }).status).toBe(0);
  });

  it('quick fails for a failed or skipped job it owes, and for skipped heavy jobs when the run is full', () => {
    expect(verdict('quick', { ALWAYS: 'failure success success', HEAVY: OK, FULL: 'true' }).status).not.toBe(0);
    expect(verdict('quick', { ALWAYS: OK, HEAVY: 'success failure success', FULL: 'true' }).status).not.toBe(0);
    expect(verdict('quick', { ALWAYS: OK, HEAVY: 'skipped skipped skipped', FULL: 'true' }).status).not.toBe(0);
  });

  it('mac passes only when select, audit, bounty and install-node22 all succeeded', () => {
    expect(verdict('mac', { ALWAYS: 'success success', HEAVY: 'success success' }).status).toBe(0);
    expect(verdict('mac', { ALWAYS: 'success success', HEAVY: 'success skipped' }).status).not.toBe(0);
    expect(verdict('mac', { ALWAYS: 'success failure', HEAVY: 'success success' }).status).not.toBe(0);
  });
});
