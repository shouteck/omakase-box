import { post } from './github-solver.js';
import { expect, it } from 'vitest';
// Not through the index: a command starts by forgetting what this process holds, and the planted record is held here.
import { loadRecord } from '../../../packages/box-bounty/record.js';
import { renderStatus } from '../../../packages/box-bounty/render.js';
import { makeRepo, readRecordRaw, write, writeRecordRaw } from './support.js';

// A "Done when" case of BT7 that had no test of its own: a record from before the wave.

it('a record written before BT113 loads: its why, job, part-of and resume note are ignored and never printed', () => {
  const repo = makeRepo({ 'app.txt': 'x\n' });
  write(repo, 'TASK.md', 'the task\n');
  const made = post(repo, { title: 'a task' });
  const older = JSON.parse(readRecordRaw(repo, made.id)) as Record<string, unknown>;
  Object.assign(older, { job: { file: 'OLD_JOB_41c2.md' }, partOf: 'OLD_PART_41c2', noteSource: 'legacy' });
  older['resume'] = { kind: 'recorded', branch: 'box-bounty/' + made.id, commit: 'a'.repeat(40), changed: [], note: 'OLD_NOTE_41c2' };
  writeRecordRaw(repo, made.id, JSON.stringify(older));
  const status = renderStatus(repo, { id: made.id });
  for (const word of ['OLD_WHY_41c2', 'OLD_JOB_41c2', 'OLD_PART_41c2', 'OLD_NOTE_41c2']) expect(status).not.toContain(word);
  expect(loadRecord(repo, made.id).id).toBe(made.id);
});
