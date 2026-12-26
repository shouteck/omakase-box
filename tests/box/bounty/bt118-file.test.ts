import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bountyFileIds, bountyFolder, readBountyFile, removeBountyFile, withBountyLock, writeBountyFile } from '../../../packages/box-bounty/bounty-file.js';
import { git, makeRepo, runRoot } from './support.js';

const id = 'bt-0123456789ab';
const folderIn = (): string => join(runRoot('bt118-file'), 'omakase-box');
const reason = (action: () => unknown): string => {
  try { action(); } catch (error) { return (error as { reason?: string }).reason ?? String(error); }
  return 'no refusal';
};

describe('one file per unfinished bounty', () => {
  it('is written, read, listed and removed', () => {
    const folder = folderIn();
    expect(readBountyFile(folder, id)).toEqual({ state: 'missing' });
    expect(bountyFileIds(folder)).toEqual([]);
    writeBountyFile(folder, id, { id, title: 'one' });
    writeBountyFile(folder, id, { id, title: 'two' });
    expect(readBountyFile(folder, id)).toMatchObject({ state: 'read', value: { id, title: 'two' } });
    expect(bountyFileIds(folder)).toEqual([id]);
    expect(readdirSync(folder)).toEqual([`${id}.json`]);
    removeBountyFile(folder, id);
    expect(readdirSync(folder)).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('is for this user only', () => {
    const folder = folderIn();
    writeBountyFile(folder, id, { id });
    expect(statSync(join(folder, `${id}.json`)).mode & 0o777).toBe(0o600);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
  });

  it('is one file for every worktree of a clone', () => {
    const repo = makeRepo({ 'app.txt': 'broken\n' });
    const other = join(runRoot('bt118-worktree'), 'other');
    git(repo, ['worktree', 'add', '-q', '-b', 'other', other]);
    writeBountyFile(bountyFolder(repo), id, { id, title: 'seen' });
    expect(readBountyFile(bountyFolder(other), id)).toMatchObject({ state: 'read', value: { title: 'seen' } });
  });

  it.each([['not JSON', '{half'], ['another bounty', '{"id":"bt-ffffffffffff"}'], ['not an object', '[]']])('that is %s is named and left as it is, and the others go on', (_what, text) => {
    const folder = folderIn();
    writeBountyFile(folder, 'bt-aaaaaaaaaaaa', { id: 'bt-aaaaaaaaaaaa' });
    const path = join(folder, `${id}.json`);
    writeFileSync(path, text);
    expect(readBountyFile(folder, id)).toEqual({ state: 'unreadable', path });
    expect(reason(() => writeBountyFile(folder, id, { id }))).toBe('record-unreadable');
    expect(reason(() => removeBountyFile(folder, id))).toBe('record-unreadable');
    expect(readFileSync(path, 'utf8')).toBe(text);
    expect(readBountyFile(folder, 'bt-aaaaaaaaaaaa')).toMatchObject({ state: 'read' });
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('that cannot be written refuses by name', () => {
    const folder = folderIn();
    writeBountyFile(folder, id, { id, title: 'before' });
    chmodSync(folder, 0o500);
    try {
      expect(reason(() => writeBountyFile(folder, id, { id, title: 'after' }))).toBe('record-write-failed');
      expect(reason(() => withBountyLock(folder, id, () => 'ran'))).toBe('record-write-failed');
    } finally { chmodSync(folder, 0o700); }
    expect(readBountyFile(folder, id)).toMatchObject({ value: { title: 'before' } });
  });
});

describe('the lock of one bounty', () => {
  it('refuses a second process at once, naming the bounty', async () => {
    const folder = folderIn();
    withBountyLock(folder, id, () => undefined);
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    try {
      writeFileSync(join(folder, `${id}.json.lock-${other.pid}`), `${other.pid}\n`);
      let ran = false;
      expect(() => withBountyLock(folder, id, () => { ran = true; })).toThrow(new RegExp(`process ${other.pid}\\) is changing ${id}`));
      expect(ran).toBe(false);
      expect(readdirSync(folder)).toEqual([`${id}.json.lock-${other.pid}`]);
      expect(withBountyLock(folder, 'bt-aaaaaaaaaaaa', () => 'ran')).toBe('ran');
    } finally { other.kill(); }
  });

  it('left by a process that no longer runs is taken over', () => {
    const folder = folderIn();
    withBountyLock(folder, id, () => undefined);
    const dead = spawnSync(process.execPath, ['-e', ''], { stdio: 'ignore' }).pid;
    writeFileSync(join(folder, `${id}.json.lock-${dead}`), `${dead}\n`);
    expect(withBountyLock(folder, id, () => 'ran')).toBe('ran');
    expect(readdirSync(folder)).toEqual([]);
  });

  it('is held through a nested call and released after a failure', () => {
    const folder = folderIn();
    const own = join(folder, `${id}.json.lock-${process.pid}`);
    withBountyLock(folder, id, () => {
      withBountyLock(folder, id, () => undefined);
      expect(existsSync(own)).toBe(true);
    });
    expect(() => withBountyLock(folder, id, () => { throw new Error('stop'); })).toThrow('stop');
    expect(existsSync(own)).toBe(false);
  });
});
