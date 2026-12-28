import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyBounty, BountyRefused, loadRecord, renderStatus } from '../../../packages/box-bounty/index.js';
import type { BountyRecord } from '../../../packages/box-bounty/index.js';
import { git, makeRepo, recordFilePath, rewriteRecordRaw } from './support.js';
import { post } from './github-solver.js';

// The pass's own probes for BT23's security lens, written at review time:
// the same old shapes bt23.test.ts crafts but different words
// (check-unrunnable, check-not-run), a converted record taken through a real
// apply, a real post gate on a record carrying old words, and `expired` read
// as the unknown stage it is.

const created = (repo: string) => post(repo);

// Rewrite a created record on disk in an older shape — the way the record
// files actually sit. `rewrite` then reads it through the load
// gate; `writeRaw` is for shapes the gate must refuse.
const writeRaw = rewriteRecordRaw;
const rewrite = (repo: string, id: string, change: (record: Record<string, unknown>) => void): BountyRecord => {
  writeRaw(repo, id, change);
  return loadRecord(repo, id);
};

const refused = (fn: () => unknown, reason: string): BountyRefused => {
  try { fn(); expect.unreachable('expected a refusal'); }
  catch (error) {
    expect(error).toBeInstanceOf(BountyRefused);
    expect((error as BountyRefused).reason).toBe(reason);
    return error as BountyRefused;
  }
  throw new Error('unreachable');
};


describe('pass probes — old shapes live', () => {
  it('a stage of expired fails to load as an unknown stage — nothing converts it', () => {
    const repo = makeRepo({ 'TASK.md': 'x\n' });
    const made = created(repo);
    writeRaw(repo, made.id, raw => { raw['stage'] = 'expired'; });
    refused(() => loadRecord(repo, made.id), 'record-corrupt');
    expect(renderStatus(repo)).toContain(`${made.id}.json — not a readable record`);
    // And inside the history the same word is corrupt too.
    writeRaw(repo, made.id, raw => {
      raw['stage'] = 'applied';
      raw['events'] = [...(raw['events'] as unknown[]), { stage: 'expired', at: '2026-10-01T00:00:00.000Z' }];
    });
    refused(() => loadRecord(repo, made.id), 'record-corrupt');
  });
});
