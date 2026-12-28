// BT109: taking a bounty asks no permission: there is no `allow` command, so it is an unknown command.
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { CLI_DIST } from './support.js';

describe('BT109: taking needs no permission', () => {
  it('allow is an unknown command: one usage line, exit 2', () => {
    const ran = spawnSync(process.execPath, [CLI_DIST, 'bounty', 'allow', 'bt-000000000000'], { encoding: 'utf8', env: process.env, timeout: 60000 });
    expect(ran.status).toBe(2);
    expect(`${ran.stdout}${ran.stderr}`).toBe('omakase-box help lists the commands\n');
  });
});
