// P4: what was removed is simply not there. A removed command or option gets the one usage error, and neither Git nor gh
// (nor any other program) is started for it. `setup` and `setup --remove` take out the hook entries versions 0.1 to 0.4.3
// wrote, leave everything else byte for byte and never write a file that does not parse.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLI_DIST, git, makeRepo, runRoot, write } from './support.js';

const USAGE = 'omakase-box help lists the commands\n';
const ID = 'bt-000000000000';
/** Every program the CLI starts is written down, one line each. */
const SPY = `
const cp = require('node:child_process'); const fs = require('node:fs');
for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync']) {
  const real = cp[name];
  cp[name] = function (program, ...rest) { fs.appendFileSync(process.env.P4_SPY, String(program) + '\\n'); return real.call(this, program, ...rest); };
}
require('node:module').syncBuiltinESMExports();
`;

describe('P4: a removed command or option is an unknown one', { timeout: 300000 }, () => {
  const repo = makeRepo({ 'TASK.md': 'task\n' });
  const scratch = runRoot('p4-spy');
  const spy = join(scratch, 'spy.cjs');
  writeFileSync(spy, SPY);
  const run = (args: readonly string[]) => {
    const log = join(scratch, 'started.txt');
    writeFileSync(log, '');
    const ran = spawnSync(process.execPath, ['--require', spy, CLI_DIST, ...args], { cwd: repo, encoding: 'utf8', env: { ...process.env, P4_SPY: log }, timeout: 60000 });
    return { ran, started: readFileSync(log, 'utf8') };
  };

  it('the spy sees a program the CLI does start', () => {
    expect(run(['status']).started).not.toBe('');
  });

  const post = ['post', '--task', 'TASK.md', '--reward', '1'];
  it.each([
    ['hook', 'start'], ['hook', 'pause'], ['hook', 'finish'], ['owner', 'setup'], ['answer'], ['questions'], ['reply'], ['undo'],
    ['reject'], ['withdraw'], ['remind'], ['confirm'], ['allow', ID], ['deny'], ['config'], ['find', 'x'], ['describe'],
    ['export'], ['verify'], ['trace'], ['overview'],
    [...post, '--preview'], [...post, '--amount', '5'], [...post, '--price', '5'], [...post, '--budget', '5'], [...post, '--check'],
    [...post, '--setup'], [...post, '--guard'], ['status', ID, '--wait'], ['status', ID, '--timeout', '5'], ['status', '--comments'],
    ['look', ID, '1', '--export'], ['look', ID, '1', '--from', 'folder'], ['apply', ID, '1', '--yes']
  ].map(args => [args.join(' '), args] as const))('omakase-box %s: one usage line, exit 2, no program started', (_name, args) => {
    const { ran, started } = run(args);
    expect(ran.stderr).toBe(USAGE);
    expect(ran.stdout).toBe('');
    expect(ran.status).toBe(2);
    expect(started).toBe('');
  });
});

const hook = (command: string) => `{ "type": "command", "command": "${command}" }`;
const CLAUDE = `{
  // the owner's own comment
  "model": "x",
  "hooks": {
    "SessionStart": [
      { "hooks": [${hook('omakase-box hook start')}] }
    ],
    "Stop": [
      { "hooks": [${hook('notify-send done')}, ${hook('omakase-box hook finish')}] }
    ]
  }
}
`;
const CLEANED = `{
  // the owner's own comment
  "model": "x",
  "hooks": {
    "Stop": [
      { "hooks": [${hook('notify-send done')}] }
    ]
  }
}
`;
const BROKEN = `{ "Stop": [ { "hooks": [${hook('box bounty hook finish')}] } ]`;

/** A home folder and a checkout, each with the old entries, a neighbour's entry and a file that does not parse. */
function world() {
  const root = runRoot('p4-hooks');
  const home = join(root, 'home');
  const work = join(root, 'work');
  const stub = join(root, 'stub');
  for (const dir of [home, work, stub]) mkdirSync(dir, { recursive: true });
  git(work, ['init', '-q', '.']);
  for (const folder of [home, work]) {
    write(folder, '.claude/settings.json', CLAUDE);
    write(folder, '.devin/hooks.v1.json', BROKEN);
  }
  // A stub npm that fails, so `setup` never installs anything.
  if (process.platform === 'win32') writeFileSync(join(stub, 'npm.cmd'), '@echo off\r\nexit /b 1\r\n');
  else { writeFileSync(join(stub, 'npm'), '#!/bin/sh\nexit 1\n'); chmodSync(join(stub, 'npm'), 0o755); }
  // Nothing of this computer's own on PATH that could be an installed omakase-box.
  const env = { ...process.env, HOME: home, USERPROFILE: home, PATH: `${stub}${delimiter}${process.env['PATH'] ?? ''}` };
  const run = (args: string[]) => spawnSync(process.execPath, [CLI_DIST, ...args], { cwd: work, encoding: 'utf8', env, timeout: 60000 });
  const read = (folder: string, path: string) => readFileSync(join(folder, path), 'utf8');
  return { home, work, run, read };
}

describe('P4: setup takes out the old hook entries', { timeout: 120000 }, () => {
  it.each([['setup'], ['setup', '--remove']])('%s %s removes ours, keeps the neighbour\'s and leaves a broken file alone', (...args) => {
    const w = world();
    const ran = w.run(args.filter((arg): arg is string => arg !== undefined));
    expect(ran.status, ran.stderr).toBe(0);
    for (const folder of [w.home, w.work]) {
      expect(w.read(folder, '.claude/settings.json')).toBe(CLEANED);
      expect(w.read(folder, '.devin/hooks.v1.json')).toBe(BROKEN);
    }
    expect(ran.stdout.split('\n').filter(line => line.startsWith('removed the old omakase-box hook entries from '))).toHaveLength(2);
    // With nothing left to remove, nothing is said about hooks and nothing changes.
    const again = w.run(args.filter((arg): arg is string => arg !== undefined));
    expect(again.stdout).not.toContain('hook');
    expect(w.read(w.home, '.claude/settings.json')).toBe(CLEANED);
  });

  it('creates no settings file where there is none', () => {
    const root = runRoot('p4-nohooks');
    const ran = spawnSync(process.execPath, [CLI_DIST, 'setup', '--remove'], { cwd: root, encoding: 'utf8', env: { ...process.env, HOME: root, USERPROFILE: root }, timeout: 60000 });
    expect(ran.status, ran.stderr).toBe(0);
    expect(ran.stdout).not.toContain('hook');
    expect(existsSync(join(root, '.claude'))).toBe(false);
  });
});
