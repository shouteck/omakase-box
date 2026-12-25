// reads: scripts/sandbox-run.mjs, scripts/sandbox-live.mjs, tests/kitchen/sandbox-harness.ts
// BT108: the script's own path from "all three manual steps are done" to the end of run 1, on the stand-ins. The test prepares nothing:
// the tool's task, the solver's settings and the owner's allowance are the script's (prepareTools, called by runRuns).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { runRuns } from '../../scripts/sandbox-run.mjs';
import { makeHarness } from './sandbox-harness.js';

it('run 1 passes from "all three steps done", with nothing prepared by the test', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bt108-main-'));
  const folder = join(dir, 'run');
  const harness = await makeHarness(folder);
  try {
    await harness.manualSteps();
    const results = await runRuns(harness.ctx, { folder, numbers: [1], ownerWorkspace: harness.poster, tidyUp: async () => ({ closed: [], failed: [] }) });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ number: 1, pass: true });
  } finally {
    await harness.stop();
    rmSync(dir, { recursive: true, force: true });
  }
}, 300000);

it('a tool command that fails names the tool\'s reason, and its next words, cut at 300 characters', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bt108-tool-'));
  const folder = join(dir, 'run');
  const harness = await makeHarness(folder);
  try {
    const message = await harness.ctx.tool('owner', 'create', '--title', 'No task', '--task', 'NOT-THERE.md', '--why', 'No task', '--reward', '1', '--json').then(() => '', (error: Error) => error.message);
    expect(message).toMatch(/^omakase-box create \(owner\) exited 3: missing-task/);
    expect(message.length).toBeLessThanOrEqual('omakase-box create (owner) exited 3: '.length + 300);
  } finally {
    await harness.stop();
    rmSync(dir, { recursive: true, force: true });
  }
}, 300000);
