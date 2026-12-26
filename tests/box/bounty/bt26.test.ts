import { commitFor } from './github-fixture.js';
import { planBounty } from './owner-settings.js';
// BT26 — the run's leftovers closed: every .git/.box segment anywhere in an
// instruction-file path is tool-owned (not the first segment only); one
// reader — baseCommitOf — decides a record's base commit, so `look` never
// hands Git the '(no commits yet)' display sentinel; a new record's apply
// merge message carries no `snapshot:` line; and an option that takes a
// value reads the next word as the value even when it is -h or --help.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyBounty, finalizeBounty, loadRecord, parseOptions, settingsFile } from '../../../packages/box-bounty/index.js';
import { postedFixture, refused } from './github-fixture.js';
import { CLI_DIST, git, makeRepo, readRecordRaw, runRoot, write, writeRecordRaw } from './support.js';

const bounty = (cwd: string, args: string[]) =>
  spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args], { cwd, encoding: 'utf8', env: process.env, timeout: 60000 });


// The pass found the boundary still writable through a Windows 8.3
// short-name alias: `sub/GIT~1/config` reached `sub/.git/config` because
// neither the declared spelling nor realpathSync names the real segment.
// The fix judges each component's on-disk name, so the alias form refuses
// the same way. The alias is discovered (`for %~sI` reports the volume's
// own short spelling — `dir /x` showed GIT~1/BOX~1 on this host), never
// assumed; a filesystem with 8.3 disabled has no alias class to test.

it('an apply merge message has no snapshot: line, for a new record and for one carrying a snapshot field', () => {
  postedFixture(({ repo, id }) => {
    const result = applyBounty(repo, id, 1, { commit: commitFor(repo, id, Number(1)) ?? '' });
    expect(result.outcome).toBe('applied');
    const message = git(repo, ['log', '-1', '--format=%B']);
    expect(message.split('\n').some(line => line.startsWith('snapshot:'))).toBe(false);
  }, { collected: true });
  // K73: a hand-made old record that carries `snapshot` no longer names the capture in its merge message (the field is not read for it).
  postedFixture(({ repo, id }) => {
    const record = JSON.parse(readRecordRaw(repo, id)) as { snapshot?: unknown; github: { commit: string } };
    const head = record.github.commit;
    record.snapshot = { commit: head, tree: head, baseCommit: head };
    writeRecordRaw(repo, id, JSON.stringify(record));
    const result = applyBounty(repo, id, 1, { commit: commitFor(repo, id, Number(1)) ?? '' });
    expect(result.outcome).toBe('applied');
    const message = git(repo, ['log', '-1', '--format=%B']);
    expect(message.split('\n').some(line => line.startsWith('snapshot:'))).toBe(false);
  }, { collected: true });
});

describe('a value is taken before help', () => {
  it('close --reason -h records -h as the reason', () => {
    const repo = makeRepo({ 'TASK.md': 'Repair the app.\n', 'app.txt': 'broken\n' });
    const created = finalizeBounty(planBounty({ repoPath: repo, taskPath: join(repo, 'TASK.md'), title: 'Repair app' }));
    const run = bounty(repo, ['close', created.id, '--reason', '-h', '--json']);
    expect(run.status, run.stderr).toBe(0);
    // BT118: a closed draft is not kept, so the reason is read from the command's own answer.
    expect(JSON.parse(run.stdout)).toMatchObject({ stage: 'rejected', reason: '-h' });
  });
  it('close -h and close --reason x -h still print help', () => {
    const dir = runRoot('bt26-help');
    for (const args of [['close', '-h'], ['close', '--reason', 'x', '-h']]) {
      const run = bounty(dir, args);
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout.startsWith('usage: omakase-box close')).toBe(true);
    }
  });
  it('the parser reads the same: value position swallows -h and --help', () => {
    expect(parseOptions('close', ['--reason', '-h']).values['--reason']).toBe('-h');
    expect(parseOptions('close', ['--reason', '--help']).values['--reason']).toBe('--help');
    expect(parseOptions('close', ['-h']).help).toBe(true);
    expect(parseOptions('close', ['--reason', 'x', '-h']).help).toBe(true);
  });
});
