// BT104: the tool asks no permission. Posting, merging and closing run without a prompt or a refusal
// on a machine no owner ever allowed.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyBounty, loadRecord, postBounty } from '../../../packages/box-bounty/index.js';
import { fixture, prHead, commitFor } from './github-fixture.js';

// The fixture's owner settings folder is scratch/settings; no permission is written into it.
const noOwnerWord = (scratch: string): void => rmSync(join(scratch, 'settings', 'settings.json'), { force: true });

describe('BT104 — no permission step', () => {
  it('with no permission ever given, post and apply run without a prompt or a refusal', () => fixture(({ repo, id, scratch, state, pr }) => {
    noOwnerWord(scratch);
    postBounty(repo, id, 'github');
    expect(loadRecord(repo, id).stage).toBe('posted');
    expect(state().issues).toHaveLength(1);
    pr('solver');
    applyBounty(repo, id, 1, { commit: commitFor(repo, id, Number(1)) ?? '' });
    expect(loadRecord(repo, id).stage).toBe('applied');
  }));

});
