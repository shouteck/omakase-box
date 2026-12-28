import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BountyUsage, parseOptions } from '../../../packages/box-bounty/index.js';
import { CLI_DIST, runRoot, write } from './support.js';
import { scratchHomePerTest } from './scratch-home.js';
scratchHomePerTest('cli');

// The command line: how a person or agent actually drives it, and the arg shapes
// it must take without a shell.

describe('post argument parsing', () => {
  it('parses the documented form', () => {
    const parsed = parseOptions('post', ['--task', 'TASK.md', '--reward', '2', '--repo', '.']);
    expect(parsed.values).toEqual({ '--task': 'TASK.md', '--reward': '2', '--repo': '.' });
  });

  it('rejects missing, unknown and removed input with usage wording', () => {
    for (const argv of [
      ['--task'],
      ['nonsense'],
      ['--task', 'a', '--task', 'b'],
      ['--title', 'a'],
      ['--to', 'github'],
      ['--check']
    ]) {
      expect(() => parseOptions('post', argv), argv.join(' ')).toThrowError(BountyUsage);
    }
  });
});

describe('omakase-box post outside a checkout (built cli)', () => {
  it('refuses by name and names the command actually run', () => {
    if (!existsSync(CLI_DIST)) throw new Error('packages/box-cli/dist/cli.js is missing — run the build first');
    const dir = runRoot('plain');
    write(dir, 'TASK.md', 'task\n');
    const run = spawnSync(process.execPath, [CLI_DIST, 'bounty', 'post', '--reward', '1', '--task', 'TASK.md'], { cwd: dir, encoding: 'utf8' });
    expect(run.status).toBe(3);
    expect(run.stderr).toContain('not-a-repository');
    expect(run.stderr).toContain('omakase-box post');
  });
});

describe('omakase-box help (built cli)', () => {
  const cli = (cwd: string, args: string[]) =>
    spawnSync(process.execPath, [CLI_DIST, ...args], { cwd, encoding: 'utf8' });
  const built = existsSync(CLI_DIST);

  it('prints exactly the help screen — and works outside a checkout', () => {
    if (!built) throw new Error('packages/box-cli/dist/cli.js is missing — run the build first');
    const dir = runRoot('plain');
    mkdirSync(dir, { recursive: true });
    const run = cli(dir, ['bounty', 'help']);
    expect(run.status).toBe(0);
    expect(run.stdout.startsWith('omakase-box: hand off coding work for a reward, or solve bounties and get paid\n\nPost a bounty\n')).toBe(true);
    expect(run.stdout.endsWith('\nNeeds git 2.40 and GitHub CLI 2.0, signed in (or GH_TOKEN).\n')).toBe(true);
    for (const word of ['post', 'look', 'apply', 'close', 'status', 'discover', 'take', 'submit', 'setup']) {
      expect(run.stdout).toContain(word);
    }
    // help lists only commands that exist — no removed name. find, describe and hook still work but are not listed.
    expect(run.stdout).not.toMatch(/\b(answer|answers|reject|withdraw|questions|reply|remind|confirm)\b/);
    expect(run.stdout).not.toMatch(/^\s+(find|describe|hook)\b/m);
  });

  it('a wrong verb names the command run', () => {
    if (!built) throw new Error('packages/box-cli/dist/cli.js is missing — run the build first');
    const dir = runRoot('plain');
    mkdirSync(dir, { recursive: true });
    const wrong = cli(dir, ['bounty', 'frobnicate']);
    expect(wrong.status).toBe(2);
    expect(wrong.stderr).toContain('frobnicate');
    expect(wrong.stderr).toContain('omakase-box help');
  });

  it('status outside a checkout names the command actually run', () => {
    if (!built) throw new Error('packages/box-cli/dist/cli.js is missing — run the build first');
    const dir = runRoot('plain');
    mkdirSync(dir, { recursive: true });
    const run = cli(dir, ['bounty', 'status']);
    expect(run.status).toBe(3);
    expect(run.stderr).toContain('not-a-repository');
    expect(run.stderr).toContain('omakase-box status');
  });
});
