// BT60: every bounty pays: none is posted at $0. `post` refuses a reward under the minimum, by name, before anything
// reaches GitHub or this computer. No environment variable and no settings entry stands in for --reward.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boundAmount, loadRecord, postBounty, previewPost } from '../../../packages/box-bounty/index.js';
import { MINIMUM_REWARD_USD, readFormat } from '../../../packages/box-bounty/format.js';
import { refused, unpostedFixture, type GithubFixture } from './github-fixture.js';
import { git, unfinishedId } from './support.js';

const ALLOW = 'BOX_BOUNTY_ALLOW_ZERO_FOR_TESTING';
let before: string | undefined;
beforeEach(() => { before = process.env[ALLOW]; delete process.env[ALLOW]; });
afterEach(() => { if (before === undefined) delete process.env[ALLOW]; else process.env[ALLOW] = before; });

const settingsPath = (world: GithubFixture): string => join(world.scratch, 'settings', 'settings.json');
// The owner's settings with one repository entry carrying the given reward, by hand (a hand-edited file).
const writeReward = (world: GithubFixture, reward: number): void => {
  const at = '2026-11-01T00:00:00.000Z';
  mkdirSync(join(world.scratch, 'settings'), { recursive: true });
  writeFileSync(settingsPath(world), JSON.stringify({ kind: 'box-owner-settings', repositories: { 'owner/project': { bounty: 'allowed', at, changes: [], reward: { amount: reward, at } } } }, null, 2) + '\n');
};
const asked = (world: GithubFixture, reward?: string) => ({ root: world.repo, taskPath: join(world.repo, 'TASK.md'), ...(reward === undefined ? {} : { reward }) });
const nothingReached = (world: GithubFixture): void => {
  expect(world.state().issues, 'an issue reached GitHub').toEqual([]);
  expect(git(world.bare, ['for-each-ref', '--format=%(refname)']).split('\n').filter(ref => ref.includes('box-bounty')), 'a ref reached the remote').toEqual([]);
  expect(unfinishedId(world.repo), 'a file was written').toBeUndefined();
};

describe('BT60: no bounty is posted without a reward', () => {
  // @guards P9
  it('1. no reward, or 0: refused by name, nothing written and nothing reaches GitHub; a settings reward stands in for neither', () => unpostedFixture(world => {
    writeReward(world, 5);
    for (const reward of [undefined, '0']) refused(() => postBounty(asked(world, reward)), 'reward-required');
    nothingReached(world);
  }));

  it('2. the same for --preview: refused before GitHub is asked anything', () => unpostedFixture(world => {
    const calls = world.state().calls.length;
    refused(() => previewPost(asked(world)), 'reward-required');
    expect(() => previewPost(asked(world))).toThrow(/a bounty needs a reward of at least \$1; nothing was posted; next: omakase-box post --task <file> --reward <whole dollars>/);
    expect(world.state().calls.length, 'a gh call was made').toBe(calls);
  }));

  it('3. a reward of the minimum posts, and the issue states it', () => unpostedFixture(world => {
    const result = postBounty(asked(world, String(MINIMUM_REWARD_USD)));
    if (result.outcome !== 'posted') throw new Error(result.outcome);
    const record = loadRecord(world.repo, result.record.id);
    expect(record.stage).toBe('posted');
    expect(boundAmount(record)).toBe(MINIMUM_REWARD_USD);
    expect(world.state().issues).toHaveLength(1);
    const block = readFormat(world.state().issues[0]!.body);
    expect(block.kind === 'present' ? block.value.reward.amount : null).toBe(MINIMUM_REWARD_USD);
  }));

  it('4. the old testing allowance variable lets no $0 post through', () => unpostedFixture(world => {
    for (const value of ['1', '0', 'true']) {
      process.env[ALLOW] = value;
      refused(() => postBounty(asked(world, '0')), 'reward-required');
    }
    nothingReached(world);
  }));
});
