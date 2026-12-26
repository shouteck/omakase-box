import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadRecord, settingsFile } from '../../../packages/box-bounty/index.js';
import { CLI_DIST, ROOT, makeRepo, runRoot } from './support.js';

// BT18: every command reads options through one parser driven by one table —
// an option is understood or refused by name, --help/-h answers everywhere,
// --name=value equals --name value, and --version prints the version.
const cli = (cwd: string, args: string[], input?: string) =>
  spawnSync(process.execPath, [CLI_DIST, ...args], { cwd, encoding: 'utf8', env: process.env, timeout: 60000, ...(input === undefined ? {} : { input }) });
const bounty = (cwd: string, args: string[], input?: string) => cli(cwd, ['bounty', ...args], input);

// Every command the option table lists; '' is the bare `omakase-box` overview.
// BT110: `config` is removed (its option table entry went with it).
const COMMANDS = ['', 'help', 'create', 'status', 'post', 'look', 'apply', 'close'];
const call = (dir: string, command: string, args: string[]) => bounty(dir, [...(command === '' ? [] : [command]), ...args]);

describe('1. --help and -h on every command', () => {
  for (const command of COMMANDS) {
    for (const flag of ['--help', '-h']) {
      it(`omakase-box ${command === '' ? '' : `${command} `}${flag} prints that command's usage`, () => {
        const dir = runRoot('bt18-help'); // a plain folder, no checkout — help needs nothing
        const run = call(dir, command, [flag]);
        expect(run.status, run.stderr).toBe(0);
        expect(run.stdout.startsWith(`usage: omakase-box${command === '' ? ' ' : ` ${command}`}`)).toBe(true);
        expect(run.stderr).toBe('');
        expect(readdirSync(dir)).toEqual([]);
        expect(existsSync(settingsFile())).toBe(false);
      });
    }
  }
});

it('2. status --repo=<path> is the same as status --repo <path>', () => {
  const repo = makeRepo({ 'TASK.md': 'Repair the app.\n', 'app.txt': 'owner bytes\n' });
  const other = runRoot('bt18-elsewhere');
  const spaced = cli(other, ['bounty', 'status', '--repo', repo]);
  const equals = cli(other, ['bounty', 'status', `--repo=${repo}`]);
  expect(spaced.status, spaced.stderr).toBe(0);
  expect(equals.status, equals.stderr).toBe(0);
  expect(equals.stdout).toBe(spaced.stdout);
});

it('3. create --task=TASK.md --reward=1 is the same as the spaced form', () => {
  // Two identical repositories — the second create in one repository would
  // see the first's .box record and report the never-ship removal.
  const repoA = makeRepo({ 'TASK.md': 'Repair the app.\n', 'app.txt': 'owner bytes\n' });
  const repoB = makeRepo({ 'TASK.md': 'Repair the app.\n', 'app.txt': 'owner bytes\n' });
  const spaced = bounty(repoA, ['create', '--reward', '1', '--task', 'TASK.md']);
  const equals = bounty(repoB, ['create', '--task=TASK.md', '--reward=1']);
  expect(spaced.status, spaced.stderr).toBe(0);
  expect(equals.status, equals.stderr).toBe(0);
  const norm = (text: string) => text.replace(/bt-[a-f0-9]{12}/g, 'bt-<id>').split(repoA).join('<repo>').split(realpathSync(repoA)).join('<repo>').split(repoB).join('<repo>').split(realpathSync(repoB)).join('<repo>').split(realpathSync.native(repoA)).join('<repo>').split(realpathSync.native(repoB)).join('<repo>');
  expect(norm(equals.stdout)).toBe(norm(spaced.stdout));
});

describe('4. an unknown option on every command is a usage error naming it', () => {
  for (const command of COMMANDS) {
    it(`omakase-box ${command === '' ? '' : `${command} `}--frobnicate`, () => {
      const dir = runRoot('bt18-unknown');
      const run = call(dir, command, ['--frobnicate']);
      expect(run.status, run.stderr).toBe(2);
      expect(run.stderr).toContain(`unknown option --frobnicate for omakase-box${command === '' ? '' : ` ${command}`}`);
      expect(run.stderr).toContain('usage: omakase-box');
    });
  }
});

it('5. --json is an ordinary option on every command (BT61 retired json-not-supported); the bare overview has none', () => {
  const dir = runRoot('bt18-json');
  // BT61: post, apply and create take it now; outside a checkout each refuses by name, as one document and not as text.
  for (const command of ['post', 'apply', 'create']) {
    const run = bounty(dir, [command, '--json']);
    expect([2, 3], `${command}: ${run.stdout}${run.stderr}`).toContain(run.status);
    expect(run.stderr, command).toBe('');
    expect((JSON.parse(run.stdout) as { schema: string }).schema).toBe('box-bounty/refusal@1');
  }
  // The bare overview is the one command without a document: --json there is a usage error naming the option.
  const overview = spawnSync(process.execPath, [CLI_DIST, '--json'], { cwd: dir, encoding: 'utf8', env: process.env });
  expect(overview.status).toBe(2);
  expect(overview.stderr).toBe('');
  expect((JSON.parse(overview.stdout) as { refused: string; message: string }).message).toContain('unknown option --json');
});

describe('6. an option that takes a value, given without one', () => {
  it.each([
    ['close', ['--reason'], '--reason']
  ])('omakase-box %s %j exits 2 saying needs a value', (command, args, option) => {
    const run = bounty(runRoot('bt18-novalue'), [command, ...args]);
    expect(run.status, run.stderr).toBe(2);
    expect(run.stderr).toContain(`${option} needs a value`);
  });
});

it('7. a non-repeatable option twice errors; --include repeats fine', () => {
  const dir = runRoot('bt18-twice');
  const twice = bounty(dir, ['look', '--full', '--full']);
  expect(twice.status, twice.stderr).toBe(2);
  expect(twice.stderr).toContain('--full was given twice');
  // --include is the one repeatable option: the parse succeeds, so the run
  // gets as far as the repository check — not-a-repository, not a usage error.
  const include = bounty(dir, ['post', '--include', 'a', '--include', 'b']);
  expect(include.status, include.stderr).toBe(3);
  expect(include.stderr).toContain('not-a-repository');
});

it('8. status -h is help; status -x is an unknown option, never an id', () => {
  const dir = runRoot('bt18-dash');
  const help = bounty(dir, ['status', '-h']);
  expect(help.status, help.stderr).toBe(0);
  expect(help.stdout.startsWith('usage: omakase-box status')).toBe(true);
  const unknown = bounty(dir, ['status', '-x']);
  expect(unknown.status, unknown.stderr).toBe(2);
  expect(unknown.stderr).toContain('unknown option -x for omakase-box status');
  expect(unknown.stderr).not.toContain('unknown-bounty');
});

it('9. create --task - still reads the task from standard input', () => {
  const repo = makeRepo({ 'app.txt': 'owner bytes\n' });
  const task = '# Repair the app.\nI tried the existing implementation twice.\n';
  const run = bounty(repo, ['create', '--reward', '1', '--task', '-'], task);
  expect(run.status, run.stderr).toBe(0);
  const id = /bt-[a-f0-9]{12}/.exec(run.stdout)![0];
  expect(loadRecord(repo, id).content?.task).toEqual({ file: 'standard input', text: task });
});

describe('10. the existing named refusals keep their reason names and exit codes', () => {
  // @guards D4
  it.each([
    [['create', '--reward', '1', '--task', 'TASK.md', '--setup'], 'checks-removed'],
    [['create', '--reward', '1', '--task', 'TASK.md', '--check'], 'checks-removed'],
    [['create', '--reward', '1', '--task', 'TASK.md', '--guard'], 'checks-removed'],
    [['create', '--reward', '1', '--task', 'TASK.md', '--amount', '5'], 'reward-agent-set'],
    [['create', '--reward', '1', '--task', 'TASK.md', '--note', 'n'], 'create-option-retired'],
    [['create', '--reward', '1', '--task', 'TASK.md', '--job', 'j'], 'create-option-retired'],
    [['create', '--reward', '1', '--task', 'TASK.md', '--out', 'dir'], 'folder-delivery-retired'],
    [['look', 'bt-000000000000', '1', '--from', 'dir'], 'folder-delivery-retired'],
    [['post', 'bt-000000000000', '--to', 'dir'], 'folder-delivery-retired'],
    [['post', 'bt-000000000000', '--reward', '5'], 'reward-agent-set'],
    [['apply', 'bt-000000000000', '1', '--yes'], 'merge-approval-agent'],
    [['answer'], 'command-removed'],
    [['owner', 'setup'], 'command-removed']
  ])('omakase-box %j refuses (%s) exit 3', (args, reason) => {
    const run = bounty(runRoot('bt18-refusals'), args);
    expect(run.status, run.stderr).toBe(3);
    expect(run.stderr).toContain(`(${reason})`);
  });
});

it('11. omakase-box --version and omakase-box --version print the package version', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'packages', 'box-cli', 'package.json'), 'utf8')) as { version: string };
  for (const args of [['--version'], ['bounty', '--version']]) {
    const run = cli(runRoot('bt18-version'), args);
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout.trim()).toBe(`omakase-box ${pkg.version}`);
  }
});

// BT113: the equals form of create's flags, with --reward in place of the removed --why.
it('3. create --task=TASK.md --reward=1 is the same as the spaced form', () => {
  const repoA = makeRepo({ 'TASK.md': 'Repair the app.\n', 'app.txt': 'owner bytes\n' });
  const repoB = makeRepo({ 'TASK.md': 'Repair the app.\n', 'app.txt': 'owner bytes\n' });
  const spaced = bounty(repoA, ['create', '--reward', '1', '--task', 'TASK.md']);
  const equals = bounty(repoB, ['create', '--task=TASK.md', '--reward=1']);
  expect(spaced.status, spaced.stderr).toBe(0);
  expect(equals.status, equals.stderr).toBe(0);
  const norm = (text: string) => text.replace(/bt-[a-f0-9]{12}/g, 'bt-<id>').split(repoA).join('<repo>').split(repoB).join('<repo>');
  expect(norm(equals.stdout)).toBe(norm(spaced.stdout));
});
