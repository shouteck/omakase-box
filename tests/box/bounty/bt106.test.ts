import { rewardNext } from './test-env.js';
// BT106 — the permission commands are gone.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { postBounty } from '../../../packages/box-bounty/index.js';
import { unpostedFixture } from './github-fixture.js';

describe('a post asks nothing first', () => {
  // @guards P4
  // @guards O1
  it('with nothing set on this computer, post makes the bounty', () => unpostedFixture(({ repo }) => {
    expect(postBounty({ root: repo, taskPath: join(repo, 'TASK.md'), reward: '1' }).outcome).toBe('posted');
  }));
});
