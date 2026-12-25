// BT103: the agent names the reward for one bounty (`create --reward`); the usual reward is the owner's, read at post time;
// the tool's own limit on what open bounties promise is gone. Written before the change, each group failing on master.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { allowRepository, applyBounty, BountyRefused, changeConfig, createBounty, loadRecord, lookBounty, postBounty, previewGitHubFacts, renderConfig, renderPreview, renderStatus } from '../../../packages/box-bounty/index.js';
import { readFormat, renderFormat, type BountyFormat } from '../../../packages/box-bounty/format.js';
import { fixture, postedFixture, type GithubFixture } from './github-fixture.js';
import { git, readRecordRaw, recordIds, runRoot } from './support.js';

// The suite runs with the testing allowance on (support.ts); the minimum is what these tests are about, so it is off here.
const ALLOW = 'BOX_BOUNTY_ALLOW_ZERO_FOR_TESTING';
let allowBefore: string | undefined;
beforeEach(() => { allowBefore = process.env[ALLOW]; delete process.env[ALLOW]; });
afterEach(() => { if (allowBefore === undefined) delete process.env[ALLOW]; else process.env[ALLOW] = allowBefore; });

// The reward each posted bounty's issue block states, lowest first.
const issueAmounts = (world: GithubFixture): number[] => world.state().issues.map(issue => blockOf(issue.body).reward.amount).sort((a, b) => a - b);
const blockOf = (body: string): BountyFormat => {
  const block = readFormat(body);
  if (block.kind !== 'present') throw new Error('the body has no format block');
  return block.value;
};
const task = (world: GithubFixture, name: string): string => {
  const path = join(world.scratch, `${name}.md`);
  writeFileSync(path, `Fix the ${name} parser so the tests pass.\n`);
  return path;
};
// create, the way the CLI calls it: a reward as typed, or none.
const make = (world: GithubFixture, name: string, reward?: string) => createBounty({
  repoPath: world.repo, why: 'need another pair of eyes', taskPath: task(world, name), ...(reward === undefined ? {} : { reward })
});
const draftIds = (world: GithubFixture): string[] => recordIds(world.repo);
// The fixture's own owner-settings folder: scratch/settings, which travels with the world.
const settingsFile = (world: GithubFixture): string => join(world.scratch, 'settings', 'settings.json');
const readSettings = (world: GithubFixture): Record<string, unknown> => JSON.parse(readFileSync(settingsFile(world), 'utf8')) as Record<string, unknown>;
const refusalOf = (action: () => unknown): BountyRefused => {
  try { action(); } catch (error) {
    if (error instanceof BountyRefused) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

describe('BT103: the reward a bounty states', () => {
  it('1. create --reward 25 with a usual reward of 10: the preview, the issue and status say 25; a bounty without the flag says 10', () => fixture(world => {
    allowRepository(world.repo, undefined, false, { reward: '10' });
    const named = make(world, 'named', '25');
    const plain = make(world, 'plain');
    expect(renderPreview(named.plan)).toContain('$25');
    expect(renderPreview(plain.plan)).toContain('$10');
    expect(renderStatus(world.repo, { id: named.id })).toContain('$25');
    expect(renderStatus(world.repo, { id: plain.id })).toContain('$10');
    expect(blockOf(previewGitHubFacts(world.repo, named.id).body).reward.amount).toBe(25);
    expect(blockOf(previewGitHubFacts(world.repo, plain.id).body).reward.amount).toBe(10);
    postBounty(world.repo, named.id, 'github');
    postBounty(world.repo, plain.id, 'github');
    expect(issueAmounts(world)).toEqual([10, 25]);
    expect(loadRecord(world.repo, named.id).reward).toEqual({ amount: 25 });
    expect(loadRecord(world.repo, plain.id).reward).toEqual({ amount: 10 });
  }));

  it('2. --reward with no usual reward set posts; with neither, post refuses reward-required and nothing changes', () => fixture(world => {
    allowRepository(world.repo);
    const named = make(world, 'named', '5');
    postBounty(world.repo, named.id, 'github');
    expect(issueAmounts(world)).toEqual([5]);
    const plain = make(world, 'plain');
    const before = JSON.stringify(readRecordRaw(world.repo, plain.id));
    const refusal = refusalOf(() => postBounty(world.repo, plain.id, 'github'));
    expect(refusal.reason).toBe('reward-required');
    expect(refusal.message).toBe('a bounty needs a reward of at least $1; nothing was posted; next: omakase-box create --reward <whole dollars>, or set the usual one with omakase-box config set reward <whole dollars>');
    expect(issueAmounts(world)).toEqual([5]);
    expect(JSON.stringify(readRecordRaw(world.repo, plain.id))).toBe(before);
  }));

  it('3. bad amounts are refused by name and write no draft', () => fixture(world => {
    allowRepository(world.repo, undefined, false, { reward: '10' });
    const before = draftIds(world);
    const cases: [string, string][] = [['0', 'reward-required'], ['-1', 'reward-required'], ['1.5', 'reward-amount-invalid'], ['abc', 'reward-amount-invalid'], ['', 'reward-amount-invalid']];
    for (const [value, reason] of cases) {
      expect(refusalOf(() => make(world, `bad-${value || 'empty'}`, value)).reason, `--reward "${value}"`).toBe(reason);
    }
    expect(draftIds(world)).toEqual(before);
  }));

  it('4. the usual reward changes between create and post: a named draft keeps its reward; one without takes the new usual reward', () => fixture(world => {
    allowRepository(world.repo, undefined, false, { reward: '10' });
    const named = make(world, 'named', '25');
    const plain = make(world, 'plain');
    allowRepository(world.repo, undefined, false, { reward: '40' });
    postBounty(world.repo, named.id, 'github');
    postBounty(world.repo, plain.id, 'github');
    expect(issueAmounts(world)).toEqual([25, 40]);
  }));

  it('5. settings from before, with rewardLimit in an entry and at the top level: every command works, and the field is gone once the entry is written', () => fixture(world => {
    const at = '2026-11-01T00:00:00.000Z';
    writeFileSync(settingsFile(world), JSON.stringify({
      kind: 'box-owner-settings',
      rewardLimit: { amount: 100, at },
      repositories: { 'owner/project': { bounty: 'allowed', at, changes: [], reward: { amount: 10, at }, rewardLimit: { amount: 100, at } } }
    }, null, 2) + '\n');
    expect(renderStatus(world.repo)).toContain('usual reward: $10');
    expect(() => renderConfig(world.repo)).not.toThrow();
    const old = make(world, 'old');
    postBounty(world.repo, old.id, 'github');
    expect(issueAmounts(world)).toEqual([10]);
    changeConfig(world.repo, 'set', 'reward', '12');
    const entry = (readSettings(world)['repositories'] as Record<string, Record<string, unknown>>)['owner/project']!;
    expect(entry).not.toHaveProperty('rewardLimit');
    expect(readSettings(world)).not.toHaveProperty('rewardLimit');
    expect(entry['reward']).toMatchObject({ amount: 12 });
  }));

  it('6. ten open bounties with rewards far above an old limit: the eleventh posts', { timeout: 180000 }, () => fixture(world => {
    allowRepository(world.repo, undefined, false, { reward: '500' });
    for (let index = 0; index < 11; index += 1) {
      const bounty = make(world, `big-${index}`);
      postBounty(world.repo, bounty.id, 'github');
    }
    expect(issueAmounts(world)).toEqual(Array(11).fill(500));
  }));

  it('7. a bounty rebuilt on a copy whose usual reward differs or is unset: apply does not wait for the reward; one edited by another account still waits', { timeout: 180000 }, () => {
    // Each copy runs in its own posted fixture: applying on one copy closes the issue on the shared fake GitHub.
    // The shared posted fixture is built at $0 under the testing allowance, as the BT102 fixtures are; the issue is
    // restated at $25 inside each world.
    process.env[ALLOW] = '1';
    const solver = { prAuthor: 'solver1' } as const;
    const rebuiltOn = (usual: string | null, editedBy?: string[]): { lines: string[]; outcome: unknown } => {
      let result: { lines: string[]; outcome: unknown } = { lines: [], outcome: null };
      postedFixture(world => {
        const block = readFormat(world.state().issues[0]!.body);
        if (block.kind !== 'present') throw new Error('the fixture issue has no format block');
        const body = world.state().issues[0]!.body.slice(0, block.start) + renderFormat({ ...block.value, reward: { amount: 25, currency: 'USD' } });
        world.update({ issues: world.state().issues.map((issue, index) => index === 0 ? { ...issue, body, ...(editedBy === undefined ? {} : { editedBy }) } : issue) });
        const copy = rebuiltCopy(world.bare, usual);
        copy.on(() => {
          lookBounty(copy.repo, world.id, 1);
          const applied = (() => { try { return applyBounty(copy.repo, world.id, 1).outcome; } catch (error) { return error instanceof BountyRefused ? error.reason : error; } })();
          result = { lines: paymentLines(copy), outcome: applied };
        });
      }, solver);
      return result;
    };
    const normal = rebuiltOn('25');
    expect(normal.outcome).toBe('applied');
    for (const usual of ['10', null]) {
      const differs = rebuiltOn(usual);
      expect(differs.outcome, `usual reward ${usual ?? 'unset'}`).toBe('applied');
      expect(differs.lines, `usual reward ${usual ?? 'unset'}`).toEqual(normal.lines);
    }
    expect(rebuiltOn(null, ['collaborator']).outcome).toBe('merge-held');
  });
});

// The payment lines status prints for the bounty, as the owner reads them.
function paymentLines(copy: { repo: string; on: <T>(action: () => T) => T }): string[] {
  return copy.on(() => renderStatus(copy.repo).split('\n').map(line => line.trim()).filter(line => /^payment:/i.test(line)));
}

// A second clone of the fixture's bare remote, with its own owner settings, no shared notes, and the usual reward given
// (null: none). Notes are dropped from the remote first, so the copy rebuilds the bounty from GitHub alone.
function rebuiltCopy(bare: string, usual: string | null) {
  for (const ref of git(bare, ['for-each-ref', '--format=%(refname)', 'refs/box-bounty-records/']).split('\n').filter(line => line !== '')) git(bare, ['update-ref', '-d', ref]);
  git(bare, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  const repo = join(runRoot('bt103-clone'), 'repo');
  execFileSync('git', ['-c', `safe.directory=${bare}`, 'clone', '-q', '--no-local', bare, repo], { encoding: 'utf8', stdio: 'pipe' });
  git(repo, ['remote', 'set-url', 'origin', 'git@github.com:owner/project.git']);
  const settings = join(runRoot('bt103-settings'), 'settings');
  mkdirSync(settings, { recursive: true });
  const at = '2026-10-01T00:00:00.000Z';
  writeFileSync(join(settings, 'settings.json'), JSON.stringify({ kind: 'box-owner-settings', repositories: { 'owner/project': { bounty: 'allowed', at, changes: [], ...(usual === null ? {} : { reward: { amount: Number(usual), at } }) } } }));
  const on = <T>(action: () => T): T => {
    const before = process.env['BOX_BOUNTY_SETTINGS_DIR'];
    process.env['BOX_BOUNTY_SETTINGS_DIR'] = settings;
    try { return action(); } finally { process.env['BOX_BOUNTY_SETTINGS_DIR'] = before; }
  };
  return { repo, on };
}
