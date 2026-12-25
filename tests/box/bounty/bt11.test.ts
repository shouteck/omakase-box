import { postToGitHub, collectPullRequest, applyGitHub, closeGitHub, statusGitHub } from './github-solver.js';
// BT11a — the owner's usual reward, bound at posting — and BT11c, which put it
// on each repository's own entry: one usual reward per repository on the
// owner's list, $0 unless the owner named otherwise for that repository, and
// never the shared setting again. BT103 removed the limit: the usual reward is
// the only money an owner sets. The agent is asked nothing about money beyond
// a named reward on create: a project file claiming a reward is refused by
// name, and the amount bound at posting lives on the record — never taken from
// anything an agent wrote.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { allowRepository, BountyRefused, changeConfig, closeBounty, denyRepository, finalizeBounty, loadRecord, loadSettings, planBounty, postBounty, readReward, repoReward, renderConfig, renderDescribe, renderStatus, settingsFile, stateFile } from '../../../packages/box-bounty/index.js';
import { readFormat } from '../../../packages/box-bounty/format.js';
import { fixture, refused } from './github-fixture.js';
import { CLI_DIST, git, makeRepo, ownerSays, readRecordRaw, rewriteRecordRaw, write } from './support.js';

const cli = (cwd: string, args: string[]) => spawnSync(process.execPath, [CLI_DIST, ...args], { cwd, encoding: 'utf8', timeout: 60000 });
const draft = (repo: string, title?: string): { id: string } =>
  finalizeBounty(planBounty({ repoPath: repo, taskPath: join(repo, 'TASK.md'), why: 'stuck', ...(title === undefined ? {} : { title }), }));

describe('BT11c — each repository carries its own usual reward', () => {
  it('refuses every amount that is not a whole number of dollars at or above 0', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    for (const value of ['2.5', '-1', '$5', 'five', '1e3', '0x10', '5 ']) {
      refused(() => changeConfig(repo, 'set', 'reward', value), 'reward-amount-invalid');
    }
    // `allow` amounts answer to the same rule, as CLI options in the same
    // breath as the yes.
    git(repo, ['remote', 'add', 'origin', 'https://github.com/owner/thing.git']);
    for (const value of ['2.5', '-1', '$5', 'five', '1e3']) {
      const run = cli(repo, ['bounty', 'allow', '--reward', value]);
      expect(run.status).toBe(3);
      expect(run.stderr).toContain('reward-amount-invalid');
      expect(run.stderr).toContain('nothing changed');
    }
    expect(repoReward(repo)).toEqual({ amount: 0 });
    expect(loadSettings().repositories['owner/thing']).toBeUndefined(); // a refused allow wrote nothing
  });

  it('the first amount above $0 gets the plain-words statement — once ever; back to $0 needs nothing else', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo, 'allowed');
    expect(repoReward(repo)).toEqual({ amount: 0 });
    // The first amount above $0 gets the plain-words statement — once ever.
    const first = changeConfig(repo, 'set', 'reward', '5');
    expect(first).toContain('a promise, made in your name, that you pay');
    expect(changeConfig(repo, 'set', 'reward', '6')).not.toContain('promise, made in your name');
    expect(repoReward(repo)).toEqual({ amount: 6 });
    expect(changeConfig(repo, 'set', 'reward', '0')).toContain('reward: $0');
  });

  it('allow takes the usual reward in the same breath; with none the repository states $0', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    git(repo, ['remote', 'add', 'origin', 'https://github.com/owner/shop.git']);
    const paid = cli(repo, ['bounty', 'allow', '--reward', '10']);
    expect(paid.status).toBe(0);
    expect(paid.stdout).toContain('owner/shop');
    expect(paid.stdout).toContain('the usual reward on owner/shop is $10');
    expect(repoReward(repo)).toEqual({ amount: 10 });
    // A bare re-allow keeps what the entry says; deny removes the entry and
    // its money with it, so the next allow states $0 again.
    allowRepository(repo);
    expect(repoReward(repo)).toEqual({ amount: 10 });
    const denied = denyRepository(repo);
    expect(denied).toContain('reward ($10) went with the entry');
    allowRepository(repo);
    expect(repoReward(repo)).toEqual({ amount: 0 });
    const free = cli(repo, ['bounty', 'allow']);
    expect(free.stdout).toContain('no usual reward is set on owner/shop');
  });

  it('one repository\'s usual reward never reaches another', () => {
    const repoA = makeRepo({ 'TASK.md': 'task\n' });
    const repoB = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repoA, 'allowed');
    ownerSays(repoB, 'allowed');
    changeConfig(repoA, 'set', 'reward', '10');
    expect(repoReward(repoA)).toEqual({ amount: 10 });
    expect(repoReward(repoB)).toEqual({ amount: 0 });
    // A bounty posted on B states $0 while A's usual reward is $10.
    const { id } = draft(repoB);
    postToGitHub(repoB, id);
    expect(loadRecord(repoB, id).reward).toEqual({ amount: 0 });
    expect(loadRecord(repoB, id).github!.body).toContain('No reward ·');
    // Compact status stays silent on a bare $0 (BT17); the full view states
    // it, and neither surface ever names A's $10 on B.
    expect(statusGitHub(repoB)).not.toContain('$10');
    expect(statusGitHub(repoA)).toContain('usual reward: $10');
  });

  it('a repository reached only through all-projects states $0 and cannot be paid on', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    git(repo, ['remote', 'add', 'origin', 'https://github.com/owner/wide.git']);
    changeConfig(repo, 'set', 'all-projects', 'true');
    expect(repoReward(repo)).toEqual({ amount: 0 });
    refused(() => changeConfig(repo, 'set', 'reward', '5'), 'reward-repository-unlisted');
    // The all-projects extra itself can never carry a reward.
    refused(() => changeConfig(repo, 'set', 'reward', '5', undefined, 'all-projects'), 'reward-all-projects');
    expect(loadSettings().default?.reward).toBeUndefined();
    // The same named refusals land for a repository nobody listed.
    refused(() => changeConfig(repo, 'set', 'reward', '5', undefined, 'owner/nolist'), 'reward-repository-unlisted');
    expect(loadSettings().repositories['owner/nolist']).toBeUndefined();
  });

  it('config set writes a named repository without entering its checkout', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo, 'allowed'); // lists tests/<dir>, the checkout's own address
    allowRepository(null, 'owner/shop');
    expect(changeConfig(repo, 'set', 'reward', '10', undefined, 'owner/shop')).toContain('owner/shop usual reward: $10');
    expect(readReward('owner/shop')).toEqual({ amount: 10 });
    // This checkout's own repository is untouched — the named change reached
    // no other entry.
    expect(repoReward(repo)).toEqual({ amount: 0 });
    const run = cli(repo, ['bounty', 'config', 'set', 'reward', '3', 'owner/shop']);
    expect(run.status).toBe(0);
    expect(readReward('owner/shop')).toEqual({ amount: 3 });
  });

  it('bare config shows one line per repository: its decision and its usual reward', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo, 'allowed');
    const bare = renderConfig(repo);
    const address = Object.keys(loadSettings().repositories)[0]!;
    expect(bare).toContain(`${address}: allowed`);
    expect(bare).toContain('; usual reward $0;');
    // The money explanations are the long form's (BT14).
    const bareFull = renderConfig(repo, { full: true });
    expect(bareFull).toContain('a repository with no usual reward has none set');
    expect(bareFull).toContain('omakase-box config set reward <whole dollars>');
    expect(bareFull).not.toMatch(/\blimit\b/);
    changeConfig(repo, 'set', 'reward', '5');
    const full = renderConfig(repo);
    expect(full).toContain(`${address}: allowed`);
    expect(full).toContain('; usual reward $5;');
    expect(full).not.toMatch(/\blimit\b/);
    // Another listed repository's line carries its own number.
    allowRepository(null, 'owner/elsewhere');
    changeConfig(null, 'set', 'reward', '9', undefined, 'owner/elsewhere');
    const table = renderConfig(repo);
    expect(table).toContain('owner/elsewhere: allowed');
    expect(table).toContain('; usual reward $9;');
    expect(table).not.toContain('promise');
  });
});

describe('BT11c — the setting written before this wave applies to nothing', () => {
  it('a shared reward and a shared limit retire on load, are told once, and reach no repository', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo, 'allowed');
    const address = Object.keys(loadSettings().repositories)[0]!;
    // The pre-BT11c file: one shared reward above the list, and a limit that
    // BT103 ignores on load and drops on the next write.
    const legacy = JSON.parse(readFileSync(settingsFile(), 'utf8'));
    legacy['reward'] = { amount: 5, at: '2026-10-14T00:00:00.000Z' };
    legacy['rewardLimit'] = { amount: 50, at: '2026-10-14T00:00:00.000Z' };
    writeFileSync(settingsFile(), JSON.stringify(legacy, null, 2) + '\n');
    expect(repoReward(repo)).toEqual({ amount: 0 }); // applied to nothing
    const first = renderConfig(repo);
    expect(first).toContain('a shared reward of $5');
    expect(first).toContain('has no usual reward until you set its own');
    expect(first).toContain('omakase-box config set reward <whole dollars>');
    expect(first).not.toMatch(/\blimit\b/);
    expect(renderConfig(repo)).not.toContain('a shared reward of $5'); // told once ever
    const migrated = JSON.parse(readFileSync(settingsFile(), 'utf8'));
    expect(migrated['reward']).toBeUndefined();
    expect(migrated['rewardLimit']).toBeUndefined();
    // BT22: the retired record is the tool's memory — it lives in state.json.
    expect(migrated['retiredReward']).toBeUndefined();
    expect(JSON.parse(readFileSync(stateFile(), 'utf8'))['retiredReward']).toBeDefined();
    // The repository's own entry still states $0 until the owner names one.
    expect(readReward(address)).toEqual({ amount: 0 });
  });

  it('open bounties keep the amount they were posted with', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo, 'allowed');
    changeConfig(repo, 'set', 'reward', '12');
    const { id } = draft(repo);
    postToGitHub(repo, id);
    expect(loadRecord(repo, id).reward).toEqual({ amount: 12 });
    // Retire this repository's money as a pre-wave shared setting — the
    // bounty out there still promises $12 even though new ones now state $0.
    const settings = JSON.parse(readFileSync(settingsFile(), 'utf8'));
    const address = Object.keys(settings['repositories'])[0]!;
    delete settings['repositories'][address]['reward'];
    settings['reward'] = { amount: 12, at: '2026-10-14T00:00:00.000Z' };
    writeFileSync(settingsFile(), JSON.stringify(settings, null, 2) + '\n');
    expect(repoReward(repo)).toEqual({ amount: 0 });
    expect(loadRecord(repo, id).github!.body).toContain('$12 for the merged solution');
    const second = draft(repo, 'next');
    postToGitHub(repo, second.id);
    expect(loadRecord(repo, second.id).reward).toEqual({ amount: 0 });
  });
});

describe('BT11a — posting binds the usual reward in force', () => {
  it('a bounty posted after the usual reward changes states the new one; the open one keeps its own', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo, 'allowed');
    const first = draft(repo, 'one');
    const second = draft(repo, 'two');
    changeConfig(repo, 'set', 'reward', '10');
    postToGitHub(repo, first.id);
    expect(loadRecord(repo, first.id).reward?.amount).toBe(10);
    changeConfig(repo, 'set', 'reward', '12');
    postToGitHub(repo, second.id);
    expect(loadRecord(repo, second.id).reward?.amount).toBe(12);
    expect(loadRecord(repo, first.id).reward?.amount).toBe(10);
  });

  it('records written before this wave read as $0 and still post', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo, 'allowed');
    const { id } = draft(repo);
    const record = JSON.parse(readRecordRaw(repo, id));
    expect(record.reward).toBeUndefined(); // create binds nothing
    postToGitHub(repo, id);
    expect(loadRecord(repo, id).reward).toEqual({ amount: 0 });
    expect(loadRecord(repo, id).github!.body).toContain('No reward ·');
  });

  it('status states the usual reward and nothing about a limit or what is promised', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo, 'allowed');
    draft(repo);
    // A bare $0 with nothing set is silent in the compact view (BT17);
    // the full view always states it.
    expect(statusGitHub(repo)).not.toContain('usual reward: $');
    changeConfig(repo, 'set', 'reward', '10');
    const status = renderStatus(repo);
    expect(status).toContain('usual reward: $10');
    expect(status).not.toMatch(/\blimit\b|promised/);
  });
});

describe('BT11a — the agent is asked nothing about money', () => {
  it('create takes only --reward as an amount; the other spellings and post amount flags are named refusals', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo, 'allowed');
    for (const flag of ['--amount', '--price', '--pay', '--payment', '--limit', '--budget', '--dollars']) {
      const run = cli(repo, ['bounty', 'create', '--task', 'TASK.md', '--why', 'stuck', flag, '5']);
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

  // @guards O1
  it('a project file claiming a reward is refused by name and grants nothing', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n', '.box/settings.json': '{"reward": 50}\n' });
    refused(() => planBounty({ repoPath: repo, taskPath: join(repo, 'TASK.md'), why: 'stuck', }), 'project-claims-reward');
    const repo2 = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo2, 'allowed');
    const { id } = draft(repo2);
    write(repo2, 'settings.json', '{"reward": 500}\n');
    refused(() => postToGitHub(repo2, id), 'project-claims-reward');
    expect(repoReward(repo2)).toEqual({ amount: 0 }); // the claim granted nothing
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

describe('BT11a — the public side and the words around it', () => {
  it('posts the owner\'s amount in the listing and the v2 block', () => fixture(({ repo, id, state }) => {
    allowRepository(repo); // the fixture world allows all-projects; money needs this repository named (BT11c)
    changeConfig(repo, 'set', 'reward', '25');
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

  it('describe generates its money sentence from the usual reward', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo, 'allowed');
    expect(renderDescribe(repo)).toContain('No usual reward is set: a bounty states the reward its agent names');
    changeConfig(repo, 'set', 'reward', '7');
    const text = renderDescribe(repo);
    expect(text).toContain('The usual reward is $7');
    expect(text).toContain('posting an answer does not guarantee it');
    expect(text).not.toMatch(/\blimit\b/);
  });

  it('the first-use message carries the reward fact as a fourth fact', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    const { id } = draft(repo);
    const run = cli(repo, ['bounty', 'post', id]);
    expect(run.status).toBe(0); // a held post prints the owner lines and exits 0
    expect(run.stdout).toContain('waiting for the owner');
    expect(run.stdout).toContain('Each bounty states what it pays — the reward its agent names, or none, and a bounty naming none is not posted.');
    expect(run.stdout).toContain('allow this repository: omakase-box allow');
  });

  it('an owner whose settings predate the wave is told once that each repository can set a usual reward', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    ownerSays(repo, 'allowed');
    const first = statusGitHub(repo);
    expect(first).toContain('each repository can set a usual reward');
    expect(first).toContain('omakase-box config set reward <whole dollars>');
    expect(statusGitHub(repo)).not.toContain('each repository can set a usual reward'); // once ever
  });

  it('allow states the usual reward each bounty will carry and how to set it', () => {
    const repo = makeRepo({ 'TASK.md': 'task\n' });
    git(repo, ['remote', 'add', 'origin', 'https://github.com/owner/thing.git']);
    const run = cli(repo, ['bounty', 'allow']);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('no usual reward is set on owner/thing');
    expect(run.stdout).toContain('config set reward');
    const paid = cli(repo, ['bounty', 'allow', '--reward', '5']);
    expect(paid.status).toBe(0);
    expect(paid.stdout).toContain('the usual reward on owner/thing is $5');
    expect(paid.stdout).not.toMatch(/\blimit\b/);
  });
});

describe('BT11a fix round — the record file is never a render source', () => {
  it('post → the record\'s reward rewritten → close keeps the bound amount in the listing and the block', () => fixture(({ repo, id, state }) => {
    allowRepository(repo);
    changeConfig(repo, 'set', 'reward', '50');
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
    const { id } = draft(repo);
    rewriteRecordRaw(repo, id, raw => { raw['reward'] = { amount: 50 }; });
    expect(loadRecord(repo, id).reward).toEqual({ amount: 50 });
    rewriteRecordRaw(repo, id, raw => { raw['reward'] = { amount: 0.5 }; });
    refused(() => loadRecord(repo, id), 'record-corrupt');
  });
});
