import { postToGitHub, onGitHub } from './github-solver.js';
// BT11a/BT11c — a bounty states the reward its own create named (BT110: no usual reward, no config). Amounts are whole
// dollars through --reward; a project file claiming a reward is refused by name; the amount bound at posting lives on the
// record — never taken from anything an agent wrote, nor from an old settings file.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { closeBounty, loadRecord, postBounty, previewPost } from '../../../packages/box-bounty/index.js';
import { readFormat } from '../../../packages/box-bounty/format.js';
import { refused, unpostedFixture } from './github-fixture.js';
import { CLI_DIST, makeRepo, ownerSays, readRecordRaw, recordIds, rewriteRecordRaw } from './support.js';
import { writeOwnerSettings } from './owner-settings.js';
import { settingsFile } from '../../../packages/box-bounty/settings.js';

const cli = (cwd: string, args: string[]) => spawnSync(process.execPath, [CLI_DIST, ...args], { cwd, encoding: 'utf8', timeout: 60000 });
const asked = (repo: string, reward: string) => ({ root: repo, taskPath: join(repo, 'TASK.md'), reward });
const posted = (repo: string, reward: string) => {
  const result = postBounty(asked(repo, reward));
  if (result.outcome !== 'posted') throw new Error(result.outcome);
  return result.record;
};

describe('BT11c — the reward a post names is a whole number of dollars', () => {
  it('refuses every amount that is not whole dollars, through --reward and through the CLI, and writes nothing', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo, 'allowed');
    for (const value of ['2.5', '$5', 'five', '1e3', '0x10', '5 ']) {
      refused(() => previewPost(asked(repo, value)), 'reward-amount-invalid');
      const run = cli(repo, ['bounty', 'post', '--reward', value, '--task', 'TASK.md']);
      expect(run.status).toBe(3);
      expect(run.stderr).toContain('reward-amount-invalid');
      expect(run.stderr).toContain('nothing changed');
    }
  });
});

describe('BT11c — an old settings file blocks nothing', () => {
  it('a shared reward and a shared limit from before this wave are read without error and reach no bounty', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo, 'allowed');
    const legacy: Record<string, unknown> = { kind: 'box-owner-settings', reward: { amount: 5, at: '2026-10-14T00:00:00.000Z' }, rewardLimit: { amount: 50, at: '2026-10-14T00:00:00.000Z' } };
    writeFileSync(settingsFile(), JSON.stringify(legacy, null, 2) + '\n');
    const { id } = postToGitHub(repo, { reward: '7' });
    onGitHub(repo, () => {
      expect(loadRecord(repo, id).reward).toEqual({ amount: 7 });
      expect(loadRecord(repo, id).github!.body).toContain('**$7 reward**');
    });
    expect(JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual(legacy); // read, never rewritten
  });

  it('open bounties keep the amount they were posted with', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo, 'allowed');
    const first = postToGitHub(repo, { title: 'one', reward: '12' });
    writeOwnerSettings({ reward: { amount: 50, at: '2026-10-14T00:00:00.000Z' } });
    const second = postToGitHub(repo, { title: 'two', reward: '3' });
    expect(onGitHub(repo, () => loadRecord(repo, first.id).reward)).toEqual({ amount: 12 });
    expect(onGitHub(repo, () => loadRecord(repo, first.id).github!.body)).toContain('**$12 reward**');
    expect(onGitHub(repo, () => loadRecord(repo, second.id).reward)).toEqual({ amount: 3 });
  });

  it('records written before this wave still load, with no reward named', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo, 'allowed');
    const { id } = postToGitHub(repo);
    const record = JSON.parse(onGitHub(repo, () => readRecordRaw(repo, id)));
    expect(record.reward).toBeDefined();
    rewriteRecordRaw(repo, id, raw => { delete raw['reward']; });
    expect(loadRecord(repo, id).reward).toBeUndefined();
    expect(loadRecord(repo, id).stage).toBe('posted');
  });
});

describe('BT11a — posting binds the reward the bounty names', () => {
  it('the amount in the listing and the v2 block is the one post named', () => unpostedFixture(({ repo, state }) => {
    const { id } = posted(repo, '25');
    const body = state().issues[0]!.body;
    expect(body).toContain('**$25 reward**');
    expect(body).toContain('its solver is owed the full $25.'); expect(body).toContain('One solution earns it.');
    const read = readFormat(body);
    if (read.kind !== 'present') throw new Error('format missing');
    // v2 since PF15: a new rewarded post's block no longer names one way to ask for payment.
    expect(read.value.schemaVersion).toBe(2);
    expect(read.value.reward).toEqual({ amount: 25, currency: 'USD' });
    expect(loadRecord(repo, id).reward).toEqual({ amount: 25 });
  }));
});

describe('BT11a — the agent is asked nothing about money', () => {
  it('post takes only --reward as an amount; the other spellings are named refusals', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo, 'allowed');
    for (const flag of ['--amount', '--price', '--pay', '--payment', '--limit', '--budget', '--dollars']) {
      const run = cli(repo, ['bounty', 'post', '--reward', '5', '--task', 'TASK.md', flag, '5']);
      expect(run.status).toBe(3);
      expect(run.stderr).toContain('reward-agent-set');
    }
    expect(recordIds(repo)).toEqual([]); // nothing was written
  });

  it('post without --reward refuses in one line that names --reward and writes nothing', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo, 'allowed');
    const run = cli(repo, ['bounty', 'post', '--task', 'TASK.md']);
    expect(run.status).toBe(3);
    expect(run.stderr).toContain('reward-required');
    expect(run.stderr).toContain('--reward');
    expect(run.stderr.trim().split('\n')).toHaveLength(1);
  });

  it('a record carrying a malformed reward reads as corrupt, not as an amount', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo, 'allowed');
    const { id } = postToGitHub(repo, { reward: '5' });
    onGitHub(repo, () => readRecordRaw(repo, id));
    rewriteRecordRaw(repo, id, raw => { raw['reward'] = { amount: 0.5 }; });
    refused(() => loadRecord(repo, id), 'record-corrupt');
  });
});

describe('BT11a fix round — the record file is never a render source', () => {
  it('post → the record\'s reward rewritten → close keeps the bound amount in the listing and the block', () => unpostedFixture(({ repo, state }) => {
    const { id } = posted(repo, '50');
    // The pass's attack, replayed: the record file is agent-editable
    // — the bound summary is rewritten between post and close.
    rewriteRecordRaw(repo, id, raw => { raw['reward'] = { amount: 99999 }; });
    closeBounty(repo, id);
    const body = state().issues[0]!.body;
    // Listing text and block state the one bound amount — the forged field
    // reached neither.
    expect(body).toContain('**$50 reward**');
    expect(body).not.toContain('99999');
    const read = readFormat(body);
    if (read.kind !== 'present') throw new Error('format missing');
    // v3 since BT11b: a rewarded post's block carries the payment member.
    expect(read.value.schemaVersion).toBe(2);
    expect(read.value.reward).toEqual({ amount: 50, currency: 'USD' });
    expect(read.value.state).toEqual({ kind: 'closed-none' });
  }));
});
