// BT104: the tool asks no permission. Posting, merging and closing run without a prompt or a refusal
// on a machine no owner ever allowed.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { closeBounty, loadRecord, postBounty } from '../../../packages/box-bounty/index.js';
import { mergeAndAccept } from './finish.js';
import { prHead, commitFor, unpostedFixture } from './github-fixture.js';

describe('BT104 — no permission step', () => {
  it('with no permission ever given, post and accept run without a prompt or a refusal', () => unpostedFixture(({ repo, scratch, state, pr }) => {
    const posted = postBounty({ root: repo, taskPath: join(repo, 'TASK.md'), reward: '1' });
    if (posted.outcome !== 'posted') throw new Error(posted.outcome);
    const { id } = posted.record;
    expect(loadRecord(repo, id).stage).toBe('posted');
    expect(state().issues).toHaveLength(1);
    pr('solver', {}, `box-bounty/${id}`, `box-bounty/${id}`);
    mergeAndAccept(repo, id, 1, { commit: commitFor(repo, id, Number(1)) ?? '' });
    expect(state().issues[0]!['state']).toBe('open');
    closeBounty(repo, id);
    expect(state().issues[0]!['state']).toBe('closed');
  }));

});
