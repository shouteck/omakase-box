// BT13 — "ask me each time" covers merges, and every message meant for the
// owner opens with a pass-on block in plain words.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { allowBounty, applyBounty, changePublishList, closeBounty, loadRecord, lookBounty, postBounty } from '../../../packages/box-bounty/index.js';
import { CLI_DIST, git, readRecordRaw, write, writeRecordRaw } from './support.js';
import { fixture, postedFixture, refused } from './github-fixture.js';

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
  it('the secret-scan hold tells the owner what was found, where, that nothing was published, and their choices', () => fixture(({ repo, id, scratch }) => {
    plantSecret(repo);
    const held = cli(repo, 'post', id, '--to', 'github');
    if (held.status !== 0) console.log('STDERR:', held.stderr);
    expect(held.status).toBe(0); // publish-held prints on stdout with exit 0
    expect(held.stdout).toContain('for the owner — pass this on in these words:');
    expect(held.stdout).toContain('looks like a password or key: file "config/creds.txt"');
    expect(held.stdout).toContain('Nothing has been published');
    expect(held.stdout).toContain('which do you want?');
    expect(held.stdout).toContain('safe-to-publish');
    expect(loadRecord(repo, id).waiting?.reason).toBe('secrets');
    // The value itself is never echoed — file and line are named, never the secret.
    expect(held.stdout).not.toContain(secretValue);
  }));

  // @guards P5
  it('a safe-listed scan does not headline "clean"', () => fixture(({ repo, id, scratch }) => {
    plantSecret(repo);
    changePublishList(repo, 'safe-to-publish', 'add', 'config/creds.txt');
    const preview = cli(repo, 'post', id, '--to', 'github', '--preview');
    expect(preview.status).toBe(0);
    expect(preview.stdout).toContain('Pre-publish scan: 1 secret-shaped hit(s) sit on paths the owner listed safe to publish — not held');
    expect(preview.stdout).not.toContain('Pre-publish scan: clean');
  }));

  it('a partial merge names the files the merge left as they were, and the close says what is owed', () => fixture(({ repo, id, scratch, pr, update, state }) => {
    worldSettings(scratch, { repositories: { 'owner/project': { ...ASK, bounty: 'allowed', reward: { amount: 5, at: '2026-10-13T00:00:00.000Z' } } } });
    postBounty(repo, id, 'github');
    const prSha = pr('solver', { 'new-file.txt': 'the solver added this\n' });
    update({ prs: state().prs.map(one => ({ ...one, body: 'pay-to: https://buy.stripe.com/test_28E7sLbHrbu70eC5C5afS00' })) });
    lookBounty(repo, id, 1);
    // The agent keeps none of the solver's files — a merge that lands the
    // solution's commit but not its content.
    git(repo, ['merge', '--no-ff', '-s', 'ours', '-m', 'hand merge, keeping none', prSha]);
    // BT101 stage 3: the read notices the merge and owes the decision; the pay message comes from the command that sends it.
    const status = cli(repo, 'status');
    expect(status.status).toBe(0);
    expect(status.stdout).toContain('fact: of the files the solution changed, the merge left these as they were: "app.txt", "new-file.txt"');
    expect(status.stdout).not.toContain('Payment:');
    const close = cli(repo, 'close', id);
    expect(close.status, close.stderr).toBe(0);
    expect(close.stdout).toContain('Payment: you owe @solver $5.\n');
    const event = loadRecord(repo, id).events.at(-1);
    expect(event).toMatchObject({ command: 'merged', partial: ['app.txt', 'new-file.txt'] });
    expect(event?.unasked).toBeUndefined(); // allowed — the owner waived asking
  }));
});

describe('a pre-wave ask keeps its meaning, and is told once', () => {
  it('an ask written before ask covered merges gets the once-only notice', () => fixture(({ repo, scratch }) => {
    askWorld(scratch); // hand-written bytes — no askMergeNoticeAt marker
    const first = cli(repo, 'status');
    expect(first.stdout).toContain('ask me each time: it now covers merges too');
    const second = cli(repo, 'status');
    expect(second.stdout).not.toContain('it now covers merges');
  }));

  it('an ask the tool wrote is told already — no notice', () => fixture(({ repo, scratch }) => {
    worldSettings(scratch, {});
    const ask = cli(repo, 'allow', '--ask');
    expect(ask.status).toBe(0);
    const status = cli(repo, 'status');
    expect(status.stdout).not.toContain('it now covers merges');
  }));
});
