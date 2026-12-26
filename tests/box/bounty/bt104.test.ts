// BT104: the tool asks no permission. Posting, merging and closing run without a prompt or a refusal
// on a machine no owner ever allowed; the secret scan is the only hold on what is published.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyBounty, loadRecord, postBounty } from '../../../packages/box-bounty/index.js';
import { fixture, refused, prHead, commitFor } from './github-fixture.js';
import { write } from './support.js';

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

  it('a secret in a named untracked file still stops the post', () => fixture(({ repo, id, scratch, state }) => {
    noOwnerWord(scratch);
    write(repo, 'notes/hint.txt', 'api_key = "AKIA' + 'IOSFODNN7EXAMPLE' + '"\n');
    refused(() => postBounty(repo, id, 'github', { choice: { withChanges: false, include: ['notes/hint.txt'] } }), 'publish-held');
    expect(loadRecord(repo, id).waiting).toBeUndefined(); // BT106: a scan hold is a finding, not an owner wait
    expect(loadRecord(repo, id).scanFindings?.some(finding => finding.settled === null)).toBe(true);
    expect(state().issues).toHaveLength(0);
  }));
});
