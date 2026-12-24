// reads: .github/workflows/verify.yml, scripts/ci-select.mjs, scripts/suite.mjs
// K79: a branch's hosted run judges the whole branch, not only its last push. A product change pushed first and a wave-file
// change pushed after must still owe the heavy jobs. The select step's real shell picks the commit to compare with, and the
// real script answers, in scratch repositories; the real checkout's tests and suite rules are the ones consulted.
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const selector = join(root, 'scripts', 'ci-select.mjs');
const workflow = readFileSync(join(root, '.github', 'workflows', 'verify.yml'), 'utf8').replaceAll('\r\n', '\n');
const selectStep = workflow.slice(workflow.indexOf('      - name: Select the jobs this push owes'), workflow.indexOf('\n  bounty:'));
const script = selectStep.split('        run: |\n')[1]!.replace(/^ {10}/gm, '');
const scratch: string[] = [];
afterAll(() => { for (const dir of scratch) rmSync(dir, { recursive: true, force: true }); });

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', `safe.directory=${cwd.replaceAll('\\', '/').replace(/\/+$/, '')}`, '-c', 'user.name=k79', '-c', 'user.email=k79@test.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
const PRODUCT = 'packages/box-bounty/tool.ts';
const WAVE = 'waves/K79-branch.md';

// A scratch repository on master with one base commit, and origin/master pointing at it. `scripts` is a link to this checkout's
// scripts, so the step runs the real script; it is kept out of Git.
function repository(): { dir: string; base: string } {
  const dir = mkdtempSync(join(tmpdir(), 'kitchen-K79-'));
  scratch.push(dir);
  git(dir, 'init', '-q', '-b', 'master');
  appendFileSync(join(dir, '.git', 'info', 'exclude'), 'scripts\n');
  symlinkSync(join(root, 'scripts'), join(dir, 'scripts'), 'dir');
  const base = commit(dir, 'base', { [PRODUCT]: 'base\n' });
  git(dir, 'update-ref', 'refs/remotes/origin/master', base);
  return { dir, base };
}

function commit(dir: string, message: string, files: Record<string, string>): string {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', message);
  return git(dir, 'rev-parse', 'HEAD');
}

// The old step: `ci-select.mjs <before> <after>` with the push's own before commit.
function selectDirectly(dir: string, before: string, after: string): boolean {
  const run = spawnSync(process.execPath, [selector, before, after], { cwd: dir, encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: '' } });
  expect(run.status, run.stderr).toBe(0);
  return /^full=true\b/m.test(run.stdout);
}

// The select step's real shell, with the values GitHub gives it. Returns whether the step chose a full run.
function runStep(dir: string, event: { EVENT: string; REF: string; BEFORE: string; AFTER: string }): boolean {
  const run = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, ...event, GITHUB_OUTPUT: join(dir, '.git', 'github-output') },
  });
  expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
  const answer = /^full=(true|false)\b/m.exec(run.stdout);
  expect(answer, run.stdout).not.toBeNull();
  return answer![1] === 'true';
}

describe.skipIf(process.platform === 'win32')('K79: the select step judges the whole branch', () => {
  it('the step reads the event, ref, before and after from the names the workflow gives it', () => {
    expect(selectStep).toContain('        env:\n          EVENT: ${{ github.event_name }}\n          REF: ${{ github.ref }}\n          BEFORE: ${{ github.event.before }}\n          AFTER: ${{ github.sha }}\n');
  });

  it('a product change pushed first and a wave-file change pushed after: full, where the last push alone was not', () => {
    const { dir, base } = repository();
    git(dir, 'checkout', '-q', '-b', 'wave/K79-a', base);
    const first = commit(dir, 'product', { [PRODUCT]: 'product change\n' });
    const second = commit(dir, 'wave', { [WAVE]: 'wave\n' });
    expect(selectDirectly(dir, first, second), 'the old step: the last push alone').toBe(false);
    expect(runStep(dir, { EVENT: 'push', REF: 'refs/heads/wave/K79-a', BEFORE: first, AFTER: second })).toBe(true);
  });

  it('a branch that changes only wave files: not full, from its first push and from a later one', () => {
    const { dir, base } = repository();
    git(dir, 'checkout', '-q', '-b', 'wave/K79-b', base);
    const first = commit(dir, 'wave one', { [WAVE]: 'one\n' });
    const second = commit(dir, 'wave two', { [WAVE]: 'two\n' });
    expect(runStep(dir, { EVENT: 'push', REF: 'refs/heads/wave/K79-b', BEFORE: base, AFTER: first })).toBe(false);
    expect(runStep(dir, { EVENT: 'push', REF: 'refs/heads/wave/K79-b', BEFORE: first, AFTER: second })).toBe(false);
  });

  it('a branch that has merged a newer master and itself changes only wave files: not full', () => {
    const { dir, base } = repository();
    git(dir, 'checkout', '-q', '-b', 'wave/K79-c', base);
    const first = commit(dir, 'wave', { [WAVE]: 'first\n' });
    git(dir, 'checkout', '-q', 'master');
    const newer = commit(dir, 'master moves on', { [PRODUCT]: 'master change\n' });
    git(dir, 'update-ref', 'refs/remotes/origin/master', newer);
    git(dir, 'checkout', '-q', 'wave/K79-c');
    git(dir, 'merge', '-q', '--no-edit', 'master');
    const second = commit(dir, 'wave again', { [WAVE]: 'second\n' });
    expect(runStep(dir, { EVENT: 'push', REF: 'refs/heads/wave/K79-c', BEFORE: first, AFTER: second })).toBe(false);
  });

  it('on master the before commit is still the one compared', () => {
    const { dir, base } = repository();
    git(dir, 'checkout', '-q', 'master');
    const product = commit(dir, 'master product', { [PRODUCT]: 'master product\n' });
    const wave = commit(dir, 'master wave', { [WAVE]: 'master wave\n' });
    git(dir, 'update-ref', 'refs/remotes/origin/master', wave);
    expect(runStep(dir, { EVENT: 'push', REF: 'refs/heads/master', BEFORE: product, AFTER: wave })).toBe(false);
    expect(runStep(dir, { EVENT: 'push', REF: 'refs/heads/master', BEFORE: base, AFTER: wave })).toBe(true);
  });

  it('a run asked for by hand, or on a schedule, has no before commit: full even for a wave-only branch', () => {
    const { dir, base } = repository();
    git(dir, 'checkout', '-q', '-b', 'wave/K79-d', base);
    const wave = commit(dir, 'wave', { [WAVE]: 'wave\n' });
    expect(runStep(dir, { EVENT: 'workflow_dispatch', REF: 'refs/heads/wave/K79-d', BEFORE: '', AFTER: wave })).toBe(true);
    expect(runStep(dir, { EVENT: 'schedule', REF: 'refs/heads/master', BEFORE: '', AFTER: wave })).toBe(true);
  });

  it('a merge base that cannot be read is a full run', () => {
    const { dir } = repository();
    git(dir, 'checkout', '-q', '--orphan', 'wave/K79-e');
    git(dir, 'rm', '-rq', '--cached', '.');
    const orphan = commit(dir, 'unrelated', { [WAVE]: 'unrelated\n' });
    expect(runStep(dir, { EVENT: 'push', REF: 'refs/heads/wave/K79-e', BEFORE: '', AFTER: orphan })).toBe(true);
  });
});
