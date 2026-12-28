import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const platform = fileURLToPath(new URL('../../packages/box-platform/', import.meta.url));
const rehearsal = join(platform, 'local-board-rehearsal.mjs');

it.each([
  ['applied by the CLI', []],
  ['squash merged on GitHub', ['--squash']]
])('rehearses a CLI post, discovery, take, submission, merge (%s) and recorded payment on the local board', async (_, extra: string[]) => {
  const scratch = await mkdtemp(join(tmpdir(), 'box-local-rehearsal-'));
  try {
    // The rehearsal starts its own board and reads the stand-in itself.
    const { stdout } = await promisify(execFile)(process.execPath, [rehearsal, scratch, ...extra], { timeout: 85000 });
    expect(stdout).toContain('Posted on the local board:');
    expect(stdout).toContain('Owed on the local board (no money moved):'); // BT110: the paid record step is removed with config; the rehearsal stops at owed
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
  }
}, 90000);
