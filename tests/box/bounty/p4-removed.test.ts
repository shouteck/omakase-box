// P4: what was removed is simply not there. A removed command or option gets the one usage error, and neither Git nor gh
// (nor any other program) is started for it. The one kept form is `hook start|pause|finish`, which old host settings may
// still call: it exits 0 and does nothing, and `setup` does not touch those settings.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLI_DIST, makeRepo, runRoot, write } from './support.js';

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
    ['hook', 'on'], ['owner', 'setup'], ['answer'], ['questions'], ['reply'], ['undo'],
    ['reject'], ['withdraw'], ['remind'], ['confirm'], ['allow', ID], ['deny'], ['config'], ['find', 'x'], ['describe'],
    ['export'], ['verify'], ['trace'], ['overview'],
    [...post, '--preview'], [...post, '--amount', '5'], [...post, '--price', '5'], [...post, '--budget', '5'], [...post, '--check'],
    [...post, '--setup'], [...post, '--guard'], ['status', ID, '--wait'], ['status', ID, '--timeout', '5'], ['status', '--comments'],
    ['look', ID, '1', '--export'], ['look', ID, '1', '--from', 'folder'], ['accept', ID, '1', '--yes']
  ].map(args => [args.join(' '), args] as const))('omakase-box %s: one usage line, exit 2, no program started', (_name, args) => {
    const { ran, started } = run(args);
    expect(ran.stderr).toBe(USAGE);
    expect(ran.stdout).toBe('');
    expect(ran.status).toBe(2);
    expect(started).toBe('');
  });
});

describe('P4: an old hook entry left in a host\'s settings', { timeout: 120000 }, () => {
  const root = runRoot('p4-old-hook');
  writeFileSync(join(root, 'spy.cjs'), SPY);

  it.each(['start', 'pause', 'finish'])('hook %s exits 0, prints nothing and starts no program', word => {
    const log = join(root, `${word}.txt`);
    writeFileSync(log, '');
    const ran = spawnSync(process.execPath, ['--require', join(root, 'spy.cjs'), CLI_DIST, 'hook', word], { cwd: root, encoding: 'utf8', env: { ...process.env, P4_SPY: log }, timeout: 60000 });
    expect(ran.status).toBe(0);
    expect(ran.stdout).toBe('');
    expect(ran.stderr).toBe('');
    expect(readFileSync(log, 'utf8')).toBe('');
  });

  it('setup and setup --remove leave a settings file that holds an old entry byte for byte', () => {
    const home = join(root, 'home');
    const stub = join(root, 'stub');
    mkdirSync(stub, { recursive: true });
    const settings = '{\n  // the owner\'s own comment\n  "hooks": { "Stop": [ { "hooks": [ { "type": "command", "command": "omakase-box hook finish" } ] } ] }\n}\n';
    write(home, '.claude/settings.json', settings);
    // A stub npm that fails, so `setup` never installs anything.
    if (process.platform === 'win32') writeFileSync(join(stub, 'npm.cmd'), '@echo off\r\nexit /b 1\r\n');
    else { writeFileSync(join(stub, 'npm'), '#!/bin/sh\nexit 1\n'); chmodSync(join(stub, 'npm'), 0o755); }
    const env = { ...process.env, HOME: home, USERPROFILE: home, PATH: `${stub}${delimiter}${process.env['PATH'] ?? ''}` };
    for (const args of [['setup'], ['setup', '--remove']]) {
      const ran = spawnSync(process.execPath, [CLI_DIST, ...args], { cwd: home, encoding: 'utf8', env, timeout: 60000 });
      expect(ran.status, ran.stderr).toBe(0);
      expect(readFileSync(join(home, '.claude', 'settings.json'), 'utf8')).toBe(settings);
    }
  });
});
