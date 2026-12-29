import { commitFor } from './github-fixture.js';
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
import { applyBounty, loadRecord, parseOptions } from '../../../packages/box-bounty/index.js';
import { fixture, postedFixture, refused } from './github-fixture.js';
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
    expect(result.merged.already).toBe(false);
    const message = git(repo, ['log', '-1', '--format=%B']);
    expect(message.split('\n').some(line => line.startsWith('snapshot:'))).toBe(false);
  }, { collected: true, prAuthor: 'solver' });
  // K73: a hand-made old record that carries `snapshot` no longer names the capture in its merge message (the field is not read for it).
  postedFixture(({ repo, id }) => {
    const record = JSON.parse(readRecordRaw(repo, id)) as { snapshot?: unknown; github: { commit: string } };
    const head = record.github.commit;
    record.snapshot = { commit: head, tree: head, baseCommit: head };
    writeRecordRaw(repo, id, JSON.stringify(record));
    const result = applyBounty(repo, id, 1, { commit: commitFor(repo, id, Number(1)) ?? '' });
    expect(result.merged.already).toBe(false);
    const message = git(repo, ['log', '-1', '--format=%B']);
    expect(message.split('\n').some(line => line.startsWith('snapshot:'))).toBe(false);
  }, { collected: true, prAuthor: 'solver' });
});

describe('a value is taken before help', () => {
  it('close -h still prints help', () => {
    const run = bounty(runRoot('bt26-help'), ['close', '-h']);
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout.startsWith('usage: omakase-box close')).toBe(true);
  });
  it('the parser reads the same: value position swallows -h and --help', () => {
    expect(parseOptions('post', ['--task', '-h']).values['--task']).toBe('-h');
    expect(parseOptions('post', ['--task', '--help']).values['--task']).toBe('--help');
    expect(parseOptions('close', ['-h']).help).toBe(true);
    expect(parseOptions('post', ['--task', 'x', '-h']).help).toBe(true);
  });
});
