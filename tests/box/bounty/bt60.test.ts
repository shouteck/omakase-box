// BT60: every bounty pays: none is posted at $0. `post` refuses a reward under the minimum, by name, before anything
// reaches GitHub or this computer. No environment variable and no settings entry stands in for --reward.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { boundAmount, loadRecord, postBounty } from '../../../packages/box-bounty/index.js';
import { MINIMUM_REWARD_USD, readFormat } from '../../../packages/box-bounty/format.js';
import { refused, unpostedFixture, type GithubFixture } from './github-fixture.js';
import { git } from './support.js';
import { bountyFolder } from '../../../packages/box-bounty/index.js';

const asked = (world: GithubFixture, reward?: string) => ({ root: world.repo, taskPath: join(world.repo, 'TASK.md'), ...(reward === undefined ? {} : { reward }) });
const nothingReached = (world: GithubFixture): void => {
  expect(world.state().issues, 'an issue reached GitHub').toEqual([]);
  expect(git(world.bare, ['for-each-ref', '--format=%(refname)']).split('\n').filter(ref => ref.includes('box-bounty')), 'a ref reached the remote').toEqual([]);
  expect(existsSync(bountyFolder(world.repo)), 'a file was written').toBe(false);
};

describe('BT60: no bounty is posted without a reward', () => {
  // @guards P9
  it('1. no reward, or 0: refused by name, nothing written and nothing reaches GitHub', () => unpostedFixture(world => {
    for (const reward of [undefined, '0']) refused(() => postBounty(asked(world, reward)), 'reward-required');
    nothingReached(world);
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

});
