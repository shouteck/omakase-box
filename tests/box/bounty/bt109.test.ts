// BT109 commit 1: taking a bounty asks no permission. An old settings file that still holds `solving` is read without an
// error, ignored and not rewritten; `allow` answers command-removed in one line; a take saved as `waiting` is not a take.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { attemptStatus, loadTaken, takenOverview } from '../../../packages/box-bounty/index.js';
import { loadSettings } from '../../../packages/box-bounty/settings.js';
import { settingsDir } from '../../../packages/box-bounty/settings.js';
import { CLI_DIST, ownerSettingsRoot } from './support.js';

const OLD_SETTINGS = {
  kind: 'box-owner-settings',
  board: 'https://example.test',
  repositories: { 'owner/project': { reward: { amount: 10, at: '2026-10-01T00:00:00.000Z' } } },
  solving: { mode: 'allowed', floor: 30, paysOnMergeOnly: true, skip: ['owner/other'], approved: [], at: '2026-10-02T00:00:00.000Z' }
};

describe('BT109: taking needs no permission', () => {
  it('an old settings file with a solving entry is read without error, its entry ignored, and the file not rewritten', () => {
    mkdirSync(ownerSettingsRoot, { recursive: true });
    const path = join(ownerSettingsRoot, 'settings.json');
    const before = `${JSON.stringify(OLD_SETTINGS, null, 2)}\n`;
    writeFileSync(path, before);
    const settings = loadSettings();
    expect(settings.repositories['owner/project']?.reward?.amount).toBe(10);
    expect(settings).not.toHaveProperty('solving');
    expect(readFileSync(path, 'utf8')).toBe(before);
    // BT110: config is removed; status reads the same settings file.
    const shown = spawnSync(process.execPath, [CLI_DIST, 'bounty', 'status'], { encoding: 'utf8', env: process.env, timeout: 60000 });
    expect(shown.status, shown.stderr).toBe(0);
    expect(shown.stdout).not.toMatch(/solving/);
  });

  it('allow answers command-removed in one line, exit 3, and changes nothing', () => {
    const before = existsSync(join(ownerSettingsRoot, 'settings.json')) ? readFileSync(join(ownerSettingsRoot, 'settings.json'), 'utf8') : null;
    const ran = spawnSync(process.execPath, [CLI_DIST, 'bounty', 'allow', 'bt-000000000000'], { encoding: 'utf8', env: process.env, timeout: 60000 });
    expect(ran.status).toBe(3);
    const text = `${ran.stdout}${ran.stderr}`.trim();
    expect(text).toContain('command-removed');
    expect(text.split('\n')).toHaveLength(1);
    expect(existsSync(join(ownerSettingsRoot, 'settings.json')) ? readFileSync(join(ownerSettingsRoot, 'settings.json'), 'utf8') : null).toBe(before);
  });

  it('a take saved with stage waiting (the old permission step) is read as not taken', () => {
    const id = 'bt-0000000000aa';
    mkdirSync(join(settingsDir(), 'taken'), { recursive: true });
    writeFileSync(join(settingsDir(), 'taken', `${id}.json`), `${JSON.stringify({ kind: 'box-taken', id, repository: 'owner/project', stage: 'waiting', at: '2026-10-03T00:00:00.000Z', reward: 45 }, null, 2)}\n`);
    expect(loadTaken(id)).toBeNull();
    expect(takenOverview().some(line => line.includes(id))).toBe(false);
    expect(() => attemptStatus(id)).toThrow(expect.objectContaining({ reason: 'not-taken' }));
  });
});
