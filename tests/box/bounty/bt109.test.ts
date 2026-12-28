// BT109 commit 1: taking a bounty asks no permission: `allow` answers command-removed in one line.
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { CLI_DIST } from './support.js';

describe('BT109: taking needs no permission', () => {
  it('allow answers command-removed in one line, exit 3', () => {
    const ran = spawnSync(process.execPath, [CLI_DIST, 'bounty', 'allow', 'bt-000000000000'], { encoding: 'utf8', env: process.env, timeout: 60000 });
    expect(ran.status).toBe(3);
    const text = `${ran.stdout}${ran.stderr}`.trim();
    expect(text).toContain('command-removed');
    expect(text.split('\n')).toHaveLength(1);
  });

});
