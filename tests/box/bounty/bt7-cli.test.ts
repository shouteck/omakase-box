import { prHead } from './github-fixture.js';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { closeStores, postBounty } from '../../../packages/box-bounty/index.js';
import { fixture, sharedFixture } from './github-fixture.js';
import { CLI_DIST, git, write, recordExists } from './support.js';

const cli = (repo: string, ...args: string[]) => spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args, '--repo', repo], { encoding: 'utf8', env: process.env });
const files = { 'app.txt': 'broken\n', 'unrelated.txt': 'owner\n', 'staged.txt': 'owner staged base\n' };

// One world for the whole journey, split into consecutive `it`s (K24):
// the single journey test ran past half its limit. `context` names the
// shared world so the moved lines keep their shape — same calls, same
// order.
const journey = sharedFixture('Repair app', files);
const context = journey;

it('names and runs the whole CLI journey with omitted ids, preserving unrelated dirty and staged owner files — posting and the folded-away commands', () => journey.run(() => {
  context.pr('solver', { 'extra.txt': 'solver added\n' });
  // The commands BT7c and BT8 folded away are unknown commands: one usage error.
  for (const gone of [['answer', '--pr', '1'], ['questions'], ['reply', '--text', 'hi'], ['undo'], ['reject', '--reason', 'x'], ['withdraw'], ['remind'], ['confirm']]) {
    const result = cli(context.repo, ...gone);
    expect(result.status).toBe(2);
    expect(result.stderr).toBe('omakase-box help lists the commands\n');
  }
}));

it('names and runs the whole CLI journey with omitted ids, preserving unrelated dirty and staged owner files — look', () => journey.run(() => {
  // look <n> reads the pull request and shows its change.
  const look = cli(context.repo, 'look', '1');
  expect(look.status).toBe(0);
  // BT17's label: the solver's authorship, nothing run or checked out.
  expect(look.stdout).toContain('written by the solver');
  expect(look.stdout).toContain('nothing in it was run or checked out');
  expect(look.stdout).toContain('+fixed');
  expect(look.stdout).toMatch(/#1 is at [0-9a-f]{7}\.|If you accept #1 at [0-9a-f]{7}, /);
  // Nothing is created to remove: no copy, no unlook.
  expect(look.stdout).not.toContain('unlook');
  expect(cli(context.repo, 'unlook', '1').status).toBe(2);
}));

it('names each bounty when omitted ids are ambiguous and keeps nothing of a closed one', () => fixture(context => {
  write(context.repo, 'SECOND.md', 'Another task\n');
  const second = postBounty({ root: context.repo, taskPath: join(context.repo, 'SECOND.md'), reward: '1' });
  if (second.outcome !== 'posted') throw new Error(second.outcome);
  for (const command of [['look', '1'], ['close']]) {
    const result = cli(context.repo, ...command);
    expect(result.status).toBe(3); expect(result.stderr).toContain('bounty-ambiguous');
    expect(result.stderr).toContain(context.id); expect(result.stderr).toContain(second.record.id);
  }
  expect(cli(context.repo, 'close', second.record.id).status).toBe(0);
  // BT118: nothing of a closed bounty is kept here. This process posted it, so it first forgets what it held in memory.
  closeStores();
  expect(recordExists(context.repo, second.record.id)).toBe(false);
}, 'Repair app', files));
