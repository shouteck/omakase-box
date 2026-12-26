import { addSafePath } from './owner-settings.js';
// BT13 — "ask me each time" covers merges, and every message meant for the
// owner opens with a pass-on block in plain words.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyBounty, closeBounty, loadRecord, lookBounty, postBounty } from '../../../packages/box-bounty/index.js';
import { CLI_DIST, git, readRecordRaw, write, writeRecordRaw } from './support.js';
import { fixture, postedFixture, refused } from './github-fixture.js';

// BT110: the bounty names its reward at create; this fixture's record carries $5.
const fixture5 = (run: Parameters<typeof fixture>[0]) => fixture(run, undefined, undefined, undefined, undefined, 5);

const cli = (root: string, ...args: string[]) => spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args], { cwd: root, encoding: 'utf8', env: process.env, timeout: 60000 });

// Write a fixture world's owner settings directly — the bytes a pre-wave
// tool or an owner's hand wrote, so once-markers the tool adds are absent.
const worldSettings = (scratch: string, settings: Record<string, unknown>): void =>
  writeFileSync(join(scratch, 'settings', 'settings.json'), `${JSON.stringify({ kind: 'box-owner-settings', ...settings }, null, 2)}\n`);
const ASK = { bounty: 'ask', at: '2026-10-13T00:00:00.000Z', changes: [] };
const askWorld = (scratch: string): void => worldSettings(scratch, { repositories: { 'owner/project': ASK } });
// A secret-shaped value, built at run time — this file's bytes never hold a
// token-shaped literal (the value needs two character classes to scan).
const secretValue = 'aB3' + 'q'.repeat(30);
const plantSecret = (repo: string): void => {
  write(repo, 'config/creds.txt', `api_key = "${secretValue}"\n`);
  git(repo, ['add', 'config/creds.txt']);
  git(repo, ['commit', '-qm', 'add config']);
};

describe('messages meant for the owner', () => {
  // @guards P5
  it('the secret-scan hold says what was found, where, that nothing was published, and the one next step', () => fixture(({ repo, id, scratch }) => {
    plantSecret(repo);
    const held = cli(repo, 'post', id, '--to', 'github');
    if (held.status !== 0) console.log('STDERR:', held.stderr);
    expect(held.status).toBe(0); // publish-held prints on stdout with exit 0
    expect(held.stdout).toContain('config/creds.txt');
    expect(held.stdout).toContain('nothing was published');
    expect(held.stdout).toContain('next: "config/creds.txt": remove the content, or add "config/creds.txt" to .boxignore, and post again');
    expect(held.stdout).not.toContain('for the owner');
    expect(loadRecord(repo, id).waiting).toBeUndefined();
    // The value itself is never echoed — file and line are named, never the secret.
    expect(held.stdout).not.toContain(secretValue);
  }));

  // @guards P5
  it('a safe-listed scan does not headline "clean"', () => fixture(({ repo, id, scratch }) => {
    plantSecret(repo);
    addSafePath(repo, 'config/creds.txt');
    const preview = cli(repo, 'post', id, '--to', 'github', '--preview');
    expect(preview.status).toBe(0);
    expect(preview.stdout).toContain('Pre-publish scan: 1 secret-shaped hit(s) sit on paths the owner listed safe to publish — not held');
    expect(preview.stdout).not.toContain('Pre-publish scan: clean');
  }));
});
