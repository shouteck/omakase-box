import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLI_DIST, ROOT, makeRepo, runRoot, testHome } from './support.js';
import { unpostedFixture } from './github-fixture.js';

// BT18: every command reads options through one parser driven by one table —
// an option is understood or refused by name, --help/-h answers everywhere,
// --name=value equals --name value, and --version prints the version.
const cli = (cwd: string, args: string[], input?: string) =>
  spawnSync(process.execPath, [CLI_DIST, ...args], { cwd, encoding: 'utf8', env: process.env, timeout: 60000, ...(input === undefined ? {} : { input }) });
const bounty = (cwd: string, args: string[], input?: string) => cli(cwd, ['bounty', ...args], input);

// Every command the option table lists; '' is `omakase-box` with no command, which prints the help.
// BT110: `config` is removed (its option table entry went with it).
const COMMANDS = ['', 'help', 'status', 'post', 'look', 'apply', 'close'];
const call = (dir: string, command: string, args: string[]) => bounty(dir, [...(command === '' ? [] : [command]), ...args]);

describe('1. --help and -h on every command', () => {
  for (const command of COMMANDS) {
    for (const flag of ['--help', '-h']) {
      it(`omakase-box ${command === '' ? '' : `${command} `}${flag} prints that command's usage`, () => {
        const dir = runRoot('bt18-help'); // a plain folder, no checkout — help needs nothing
        const run = call(dir, command, [flag]);
        expect(run.status, run.stderr).toBe(0);
        expect(run.stdout.startsWith(command === '' ? 'omakase-box: ' : `usage: omakase-box ${command}`), run.stdout).toBe(true);
        expect(run.stderr).toBe('');
        expect(readdirSync(dir)).toEqual([]);
        expect(existsSync(testHome)).toBe(true);
        expect(readdirSync(testHome)).toEqual([]);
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

it('3. post --task=TASK.md --reward=1 is the same as the spaced form', () => unpostedFixture(({ repo }) => {
  const spaced = bounty(repo, ['post', '--reward', '1', '--task', 'TASK.md']);
  expect(spaced.status, spaced.stderr).toBe(0);
  const id = /bt-[a-f\d]{12}/.exec(spaced.stdout)![0];
  // The same task and reward again: the post already open is the one reported.
  const equals = bounty(repo, ['post', '--task=TASK.md', '--reward=1']);
  expect(equals.status, equals.stderr).toBe(0);
  expect(equals.stdout).toContain(`${id} — already open for $1`);
}));

describe('4. an unknown option on every command is the one usage error', () => {
  for (const command of COMMANDS) {
    it(`omakase-box ${command === '' ? '' : `${command} `}--frobnicate`, () => {
      const dir = runRoot('bt18-unknown');
      const run = call(dir, command, ['--frobnicate']);
      expect(run.status, run.stderr).toBe(2);
      expect(run.stderr).toBe('omakase-box help lists the commands\n');
    });
  }
});

it('5. --json is an ordinary option on every command (BT61 retired json-not-supported); a run with no command takes none', () => {
  const dir = runRoot('bt18-json');
  // BT61: post and apply take it now; outside a checkout each refuses by name, as one document and not as text.
  for (const command of ['post', 'apply']) {
    const run = bounty(dir, [command, '--json']);
    expect([2, 3], `${command}: ${run.stdout}${run.stderr}`).toContain(run.status);
    expect(run.stderr, command).toBe('');
    expect((JSON.parse(run.stdout) as { schema: string }).schema).toBe('box-bounty/refusal@1');
  }
  // With no command there is nothing to document: --json there is the usage error.
  const overview = spawnSync(process.execPath, [CLI_DIST, '--json'], { cwd: dir, encoding: 'utf8', env: process.env });
  expect(overview.status).toBe(2);
  expect(overview.stderr).toBe('');
  expect((JSON.parse(overview.stdout) as { refused: string; message: string }).message).toBe('omakase-box help lists the commands');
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

it('7. an option twice errors; --include and --with-changes are unknown options of post', () => {
  const dir = runRoot('bt18-twice');
  const twice = bounty(dir, ['look', '--full', '--full']);
  expect(twice.status, twice.stderr).toBe(2);
  expect(twice.stderr).toContain('--full was given twice');
  for (const args of [['post', '--include', 'a'], ['post', '--with-changes']]) {
    const gone = bounty(dir, args);
    expect(gone.status, gone.stderr).toBe(2);
    expect(gone.stderr).toBe('omakase-box help lists the commands\n');
  }
});

it('8. status -h is help; status -x is the usage error, never an id', () => {
  const dir = runRoot('bt18-dash');
  const help = bounty(dir, ['status', '-h']);
  expect(help.status, help.stderr).toBe(0);
  expect(help.stdout.startsWith('usage: omakase-box status')).toBe(true);
  const unknown = bounty(dir, ['status', '-x']);
  expect(unknown.status, unknown.stderr).toBe(2);
  expect(unknown.stderr).toBe('omakase-box help lists the commands\n');
});

it('11. omakase-box --version and omakase-box --version print the package version', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'packages', 'box-cli', 'package.json'), 'utf8')) as { version: string };
  for (const args of [['--version'], ['bounty', '--version']]) {
    const run = cli(runRoot('bt18-version'), args);
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout.trim()).toBe(`omakase-box ${pkg.version}`);
  }
});
