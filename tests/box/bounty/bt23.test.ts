import { planBounty } from './owner-settings.js';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyBounty, BountyRefused, closeBounty, finalizeBounty, loadRecord, renderStatus } from '../../../packages/box-bounty/index.js';
import type { BountyRecord } from '../../../packages/box-bounty/index.js';
import { retiredRoute } from '../../../packages/box-bounty/record.js';
import { nextStep } from '../../../packages/box-bounty/render.js';

import { ROOT, git, makeRepo, readRecordRaw, recordFilePath, recordsDir, rewriteRecordRaw, runRoot } from './support.js';
import { withoutGh } from './github-fixture.js';

// BT23: old record shapes are converted in `asRecord` — the one place a file
// becomes a record. What follows proves the conversion table row by row, and
// that the repository's own five ended records still load and show as before.

const created = (repo: string) => finalizeBounty(planBounty({ repoPath: repo, taskPath: join(repo, 'TASK.md') }));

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

const TODAY_STAGES = new Set(['drafted', 'confirmed', 'waiting', 'posted', 'taken', 'answered', 'applied', 'rejected', 'withdrawn', 'undone']);

describe('the conversion table, row by row', () => {
  it('stage `verified` loads as `answered` — in the record and in the history it prints', () => {
    const repo = makeRepo({ 'TASK.md': 'x\n' });
    const made = created(repo);
    const record = rewrite(repo, made.id, raw => {
      raw['stage'] = 'verified';
      raw['events'] = [...(raw['events'] as unknown[]), { stage: 'verified', at: '2026-10-01T00:00:00.000Z', command: 'answer' }];
    });
    expect(record.stage).toBe('answered');
    expect(record.events.at(-1)?.stage).toBe('answered');
    const status = renderStatus(repo, { id: made.id, full: true });
    expect(status).toContain('"stage":"answered"');
    expect(status).not.toContain('"stage":"verified"');
  });

  it('a stage that never existed — `expired` or any other unknown word — fails to load as corrupt', () => {
    const repo = makeRepo({ 'TASK.md': 'x\n' });
    const made = created(repo);
    for (const stage of ['expired', 'something-else-entirely']) {
      writeRaw(repo, made.id, raw => { raw['stage'] = stage; });
      refused(() => loadRecord(repo, made.id), 'record-corrupt');
      expect(renderStatus(repo)).toContain(`! ${made.id}.json — not a readable record`);
    }
    // The same rule applies inside history: an event stage from no design is
    // not a record this tool wrote.
    writeRaw(repo, made.id, raw => {
      raw['stage'] = 'applied';
      raw['events'] = [...(raw['events'] as unknown[]), { stage: 'expired', at: '2026-10-01T00:00:00.000Z' }];
    });
    refused(() => loadRecord(repo, made.id), 'record-corrupt');
  });
});

