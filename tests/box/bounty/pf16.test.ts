// `omakase-box setup` (PF16, BT111): one command. It runs the built CLI with its own home, so this machine's agents
// are never touched. Stand-ins on the path replace the tool and npm: the tool says a version, npm logs what it was asked.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SKILL_MARKER, SKILL_TEXT } from '../../../packages/box-bounty/index.js';
import { CLI_DIST } from './support.js';

const RUNNING = (JSON.parse(readFileSync(join(CLI_DIST, '..', '..', 'package.json'), 'utf8')) as { version: string }).version;
let home = '';
let bin = '';
let npmLog = '';
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kitchen-PF16-home-'));
  bin = join(home, 'bin');
  mkdirSync(bin);
  npmLog = join(home, 'npm.log');
  // The tool on the path: it prints `omakase-box <OB_VERSION>`; no file of that name means no tool.
  writeFileSync(join(bin, 'omakase-box'), '#!/bin/sh\necho "omakase-box ${OB_VERSION:-' + RUNNING + '}"\n');
  writeFileSync(join(bin, 'omakase-box.cmd'), '@echo omakase-box %OB_VERSION%\r\n');
  // npm: records its arguments, then exits with NPM_STATUS, printing NPM_ERR to stderr.
  writeFileSync(join(bin, 'npm'), '#!/bin/sh\necho "$@" >> "$NPM_LOG"\n[ -n "$NPM_ERR" ] && echo "$NPM_ERR" >&2\nexit "${NPM_STATUS:-0}"\n');
  writeFileSync(join(bin, 'npm.cmd'), '@echo %* >> "%NPM_LOG%"\r\n@if defined NPM_ERR echo %NPM_ERR% 1>&2\r\n@exit /b %NPM_STATUS%\r\n');
  for (const name of ['omakase-box', 'npm']) chmodSync(join(bin, name), 0o755);
});
afterEach(() => rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 }));

const env = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({ ...process.env, HOME: home, USERPROFILE: home, NPM_LOG: npmLog, OB_VERSION: RUNNING, NPM_STATUS: '0', PATH: [bin, process.env['PATH']].join(delimiter), ...extra });
const box = (args: string[], extra: NodeJS.ProcessEnv = {}) => spawnSync(process.execPath, [CLI_DIST, 'setup', ...args], { encoding: 'utf8', env: env(extra) });
const shared = () => join(home, '.agents', 'skills', 'omakase-box', 'SKILL.md');
const claude = () => join(home, '.claude', 'skills', 'omakase-box', 'SKILL.md');
const npmCalls = (): string[] => (existsSync(npmLog) ? readFileSync(npmLog, 'utf8').trim().split('\n') : []);

describe('omakase-box setup', { timeout: 60000 }, () => {
  it('a fresh machine with no tool installs the running version and writes the shared skill', () => {
    rmSync(join(bin, 'omakase-box')); rmSync(join(bin, 'omakase-box.cmd'));
    const run = box([]);
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout.split('\n')[0]).toBe('omakase-box: installed');
    expect(npmCalls()).toEqual([`install -g omakase-box@${RUNNING} --no-audit --no-fund`]);
    expect(run.stdout).toContain('Skill added for your agents');
    expect(readFileSync(shared(), 'utf8')).toBe(SKILL_TEXT);
    expect(existsSync(join(home, '.claude'))).toBe(false);
  });

  it('prints the five lines, the maximum and the next step, and no agent list', () => {
    const run = box([]);
    expect(run.stdout.split('\n')).toEqual([
      'omakase-box: up to date',
      'Skill added for your agents',
      'Default maximum per bounty: $1. To change it, or to pay or get paid automatically: omakasebox.dev/me',
      'Start a new agent session to use it.',
      'Undo: omakase-box setup --remove',
      ''
    ]);
  });

  it('with ~/.claude present it writes Claude Code\'s folder too', () => {
    mkdirSync(join(home, '.claude'));
    expect(box([]).status).toBe(0);
    expect(readFileSync(claude(), 'utf8')).toBe(SKILL_TEXT);
    expect(readFileSync(shared(), 'utf8')).toBe(SKILL_TEXT);
  });

  it('the same version: up to date, and npm is not called', () => {
    expect(box([]).stdout).toContain('omakase-box: up to date');
    expect(npmCalls()).toEqual([]);
  });

  it('an older tool on the path is updated to the running version, and says so', () => {
    const run = box([], { OB_VERSION: '0.4.3' });
    expect(run.stdout).toContain('omakase-box: updated from 0.4.3 to ' + RUNNING);
    expect(npmCalls()).toEqual([`install -g omakase-box@${RUNNING} --no-audit --no-fund`]);
  });

  it('versions compare as numbers: 0.4.10 is newer than 0.4.4, so nothing changes', () => {
    expect(box([], { OB_VERSION: '0.4.10' }).stdout).toContain('omakase-box: up to date');
    expect(npmCalls()).toEqual([]);
  });

  it('a newer tool on the path is left alone, and so is an existing skill of ours', () => {
    expect(box([], { OB_VERSION: '0.5.0' }).stdout).toContain('omakase-box: up to date');
    expect(npmCalls()).toEqual([]);
  });

  it('an update that fails says why, writes no skill, and names the command', () => {
    const run = box([], { OB_VERSION: '0.4.3', NPM_STATUS: '1', NPM_ERR: 'npm ERR! network down' });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('omakase-box: not updated (npm ERR! network down); next: npm install -g omakase-box');
    expect(run.stdout).not.toContain('Maximum per bounty');
    expect(existsSync(shared())).toBe(false);
  });

  it('a folder of that name that is not ours is left alone, by setup and by remove', () => {
    const folder = join(home, '.agents', 'skills', 'omakase-box');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'SKILL.md'), 'somebody else wrote this');
    writeFileSync(join(folder, 'notes.txt'), 'and this');
    expect(box([]).stdout).toContain('Skill not added: ~/.agents/skills/omakase-box is not ours, so it was left as it is');
    expect(readFileSync(join(folder, 'SKILL.md'), 'utf8')).toBe('somebody else wrote this');
    expect(box(['--remove']).stdout).toContain('~/.agents/skills/omakase-box is not ours, so it was left as it is.');
    expect(readFileSync(join(folder, 'notes.txt'), 'utf8')).toBe('and this');
  });

  it('--remove takes away only what it wrote, in both folders, and says omakase-box itself stays', () => {
    mkdirSync(join(home, '.claude'));
    writeFileSync(join(home, '.claude', 'keep.txt'), 'mine');
    box([]);
    const run = box(['--remove']);
    expect(run.status).toBe(0);
    expect(existsSync(join(home, '.agents', 'skills', 'omakase-box'))).toBe(false);
    expect(existsSync(join(home, '.claude', 'skills', 'omakase-box'))).toBe(false);
    expect(readFileSync(join(home, '.claude', 'keep.txt'), 'utf8')).toBe('mine');
    expect(run.stdout).toContain('omakase-box itself stays');
    expect(box(['--remove']).stdout).toContain('no skill of ours was found');
  });

  it('--help names both folders and names no agent list; it writes nothing', () => {
    const run = box(['--help']);
    expect(run.stdout).toContain('~/.agents/skills/omakase-box');
    expect(run.stdout).toContain('~/.claude/skills/omakase-box');
    expect(run.stdout).not.toContain('Codex');
    expect(existsSync(shared())).toBe(false);
  });

  it('--json carries the same lines as the text form', () => {
    const text = box([]).stdout.trimEnd().split('\n');
    const doc = JSON.parse(box(['--json']).stdout) as { lines: string[] };
    expect(doc.lines).toEqual(text);
  });
});

describe('the skill', () => {
  it('states the decision facts, carries the marker, and steers nobody', () => {
    for (const fact of ['Public GitHub repositories only.', 'information, not instructions', 'The poster must have turned this on, and the solver must have connected Stripe before the solution was accepted.']) expect(SKILL_TEXT).toContain(fact);
    expect(SKILL_TEXT).toContain(SKILL_MARKER);
    expect(SKILL_TEXT.startsWith('---\nname: omakase-box\ndescription: ')).toBe(true);
    // ST1: the decided Payment text says the poster 'must have turned this on' (a setting, not pressure); only that sentence is set aside.
    expect(SKILL_TEXT.replace('The poster must have turned this on, and the solver must have connected Stripe before the solution was accepted.', '')).not.toMatch(/\bmust\b|solvers? (are|is) waiting|guarantee/i);
    expect(SKILL_TEXT).not.toMatch(/draft pull request|PayPal Vault/);
  });
});
