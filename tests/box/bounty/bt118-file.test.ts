import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { withBountyLock } from '../../../packages/box-bounty/bounty-file.js';
import { git, makeRepo, runRoot } from './support.js';

const id = 'bt-0123456789ab';
const folderIn = (): string => join(runRoot('bt118-file'), 'omakase-box');
const reason = (action: () => unknown): string => {
  try { action(); } catch (error) { return (error as { reason?: string }).reason ?? String(error); }
  return 'no refusal';
};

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
