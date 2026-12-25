import { postToGitHub, closeGitHub } from './github-solver.js';
// BT11a — the amount a bounty states is bound at posting, from the reward its own create named (BT110: no usual reward,
// no config). The agent is asked nothing about money beyond a named reward on create: a project file claiming a reward
// is refused by name, and the amount bound at posting lives on the record — never taken from anything an agent wrote.
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { finalizeBounty, loadRecord, postBounty, planBounty as planAsGiven } from '../../../packages/box-bounty/index.js';
import { readFormat } from '../../../packages/box-bounty/format.js';
import { fixture, refused } from './github-fixture.js';
import { CLI_DIST, makeRepo, ownerSays, rewriteRecordRaw, write } from './support.js';
import { planBounty } from './owner-settings.js';

const cli = (cwd: string, args: string[]) => spawnSync(process.execPath, [CLI_DIST, ...args], { cwd, encoding: 'utf8', timeout: 60000 });
const draft = (repo: string, title?: string, reward?: string): { id: string } =>
  finalizeBounty(planBounty({ repoPath: repo, taskPath: join(repo, 'TASK.md'), why: 'stuck', ...(title === undefined ? {} : { title }), ...(reward === undefined ? {} : { reward }) }));

describe('BT11a — posting binds the reward the bounty names', () => {
  it('the amount in the listing and the v2 block is the one create named', () => fixture(({ repo, state }) => {
    const { id } = finalizeBounty(planAsGiven({ repoPath: repo, taskPath: join(repo, 'TASK.md'), why: 'stuck', reward: '25' }));
    postBounty(repo, id, 'github');
    const body = state().issues[0]!.body;
    expect(body).toContain('$25 for the merged solution');
    expect(body).toContain('paid by the poster directly'); expect(body).toContain("Posting an answer doesn't guarantee payment.");
    const read = readFormat(body);
    if (read.kind !== 'present') throw new Error('format missing');
    // v2 since PF15: a new rewarded post's block no longer names one way to ask for payment.
    expect(read.value.schemaVersion).toBe(2);
    expect(read.value.reward).toEqual({ amount: 25, currency: 'USD' });
    expect(loadRecord(repo, id).reward).toEqual({ amount: 25 });
  }));

  it('a bounty states the reward its create named, on the record and in the posted block', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo, 'allowed');
    const { id } = draft(repo, undefined, '7');
    postToGitHub(repo, id);
    expect(loadRecord(repo, id).reward).toEqual({ amount: 7 });
    expect(loadRecord(repo, id).github!.body).toContain('$7 for the merged solution');
  });
});

describe('BT11a — the agent is asked nothing about money', () => {
  it('create takes only --reward as an amount; the other spellings and post amount flags are named refusals', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo, 'allowed');
    for (const flag of ['--amount', '--price', '--pay', '--payment', '--limit', '--budget', '--dollars']) {
      const run = cli(repo, ['bounty', 'create', '--reward', '5', '--task', 'TASK.md', '--why', 'stuck', flag, '5']);
      expect(run.status).toBe(3);
      expect(run.stderr).toContain('reward-agent-set');
    }
    const { id } = draft(repo);
    for (const flag of ['--reward', '--amount', '--limit']) {
      const run = cli(repo, ['bounty', 'post', id, flag, '50']);
      expect(run.status).toBe(3);
      expect(run.stderr).toContain('reward-agent-set');
    }
    expect(loadRecord(repo, id).stage).toBe('drafted'); // nothing was posted
  });

  it('create without --reward refuses in one line that names --reward and writes nothing', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo, 'allowed');
    const run = cli(repo, ['bounty', 'create', '--reward', '1', '--task', 'TASK.md', '--why', 'stuck']);
    expect(run.status).toBe(3);
    expect(run.stderr).toContain('reward-required');
    expect(run.stderr).toContain('--reward');
    expect(run.stderr.trim().split('\n')).toHaveLength(1);
  });

  // @guards O1
  it('a project file claiming a reward is refused by name and grants nothing', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n', '.box/settings.json': '{"reward": 50}\n' });
    refused(() => planBounty({ repoPath: repo, taskPath: join(repo, 'TASK.md'), why: 'stuck', }), 'project-claims-reward');
    const repo2 = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo2, 'allowed');
    const { id } = draft(repo2);
    write(repo2, 'settings.json', '{"reward": 500}\n');
    refused(() => postToGitHub(repo2, id), 'project-claims-reward');
    expect(loadRecord(repo2, id).reward).toEqual({ amount: 1 }); // the claim granted nothing
  });

  it('a record carrying a malformed reward reads as corrupt, not as an amount', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo, 'allowed');
    const { id } = draft(repo);
    postToGitHub(repo, id);
    rewriteRecordRaw(repo, id, raw => { raw['reward'] = { amount: 0.5 }; });
    refused(() => loadRecord(repo, id), 'record-corrupt');
  });
});

describe('BT11a fix round — the record file is never a render source', () => {
  it('post → the record\'s reward rewritten → close keeps the bound amount in the listing and the block', () => fixture(({ repo, state }) => {
    const { id } = finalizeBounty(planAsGiven({ repoPath: repo, taskPath: join(repo, 'TASK.md'), why: 'stuck', reward: '50' }));
    postBounty(repo, id, 'github');
    // The pass's attack, replayed: the record file is agent-editable
    // — the bound summary is rewritten between post and close.
    rewriteRecordRaw(repo, id, raw => { raw['reward'] = { amount: 99999 }; });
    closeGitHub(repo, id);
    const body = state().issues[0]!.body;
    // Listing text and block state the one bound amount — the forged field
    // reached neither.
    expect(body).toContain('$50 for the merged solution');
    expect(body).not.toContain('99999');
    const read = readFormat(body);
    if (read.kind !== 'present') throw new Error('format missing');
    // v3 since BT11b: a rewarded post's block carries the payment member.
    expect(read.value.schemaVersion).toBe(2);
    expect(read.value.reward).toEqual({ amount: 50, currency: 'USD' });
    expect(read.value.state).toEqual({ kind: 'closed-none' });
  }));

  it('a reward named on a draft that never posted loads as that bounty\'s reward; the amount is whole dollars only', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo, 'allowed');
    const { id } = draft(repo, undefined, '50');
    expect(loadRecord(repo, id).reward).toEqual({ amount: 50 });
    rewriteRecordRaw(repo, id, raw => { raw['reward'] = { amount: 0.5 }; });
    refused(() => loadRecord(repo, id), 'record-corrupt');
  });
});
