// BT108 run 1 (Stripe, automatic) against the stand-ins: the engine, the tool's commands, the board and the Stripe stand-in.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { runStripeAutomatic, resultLine } from '../../scripts/sandbox-runs.mjs';
import { makeHarness } from './sandbox-harness.js';

const scratches: string[] = [];

afterAll(() => {
  for (const dir of scratches) rmSync(dir, { recursive: true, force: true });
});

it('run 1: one Stripe payment of $1, asked from the Stripe stand-in, and the board records it as paid', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bt108-run1-'));
  scratches.push(dir);
  const harness = await makeHarness(join(dir, 'run'));
  try {
    await harness.setUp();
    const state = { run: 1, bounty: null, step: null };
    const result = await runStripeAutomatic(harness.ctx, state);
    console.log(resultLine(result.number, result.expected, result.happened, result.pass));
    expect(result.pass).toBe(true);
  } finally {
    await harness.stop();
  }
}, 180000);
