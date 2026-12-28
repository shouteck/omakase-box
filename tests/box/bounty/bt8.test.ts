import { join } from 'node:path';
import { describe, it } from 'vitest';
import { postBounty } from '../../../packages/box-bounty/index.js';
import { refused, unpostedFixture } from './github-fixture.js';

describe('the hard stops cannot be switched off', () => {
  // @guards P1
  it('posting a private repository is refused with the tool allowed', () => unpostedFixture(({ repo, update }) => {
    update({ private: true });
    refused(() => postBounty({ root: repo, taskPath: join(repo, 'TASK.md'), reward: '1' }), 'github-private-repository');
  }));
});
