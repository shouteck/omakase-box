// BT110: the owner's settings are written by tests directly, in the file the tool reads, because `config` is gone. Nothing
// in product code exists for this; it is a test helper only. Each helper merges into the file that is already there.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { settingsFile } from '../../../packages/box-bounty/settings.js';

type Json = Record<string, unknown>;

function readSettings(): Json {
  const path = settingsFile();
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Json : { kind: 'box-owner-settings' };
}

/** Merge a patch into the owner's settings file, keeping every other key as it is. */
export function writeOwnerSettings(patch: Json): void {
  writeFileSync(settingsFile(), `${JSON.stringify({ ...readSettings(), ...patch }, null, 2)}\n`);
}

/** The board address the tool calls; '' turns it off. */
export function setBoardAddress(address: string): void {
  writeOwnerSettings({ board: address });
}

/** The instruction block setting for one folder. */

// BT110: a bounty states the reward it names (create --reward). Tests that do not care about the amount name $1 (create refuses $0),
// which is what the usual reward used to give them. Tests about an amount pass their own reward.
import { createBounty as createAsGiven, planBounty as planAsGiven } from '../../../packages/box-bounty/index.js';
type PlanOptions = Parameters<typeof planAsGiven>[0];
/** planBounty with the reward a test did not name: $1. The product refuses a missing reward. */
let namedNext = '1';
/** The reward the next planBounty or createBounty of this test names when it names none. A test sets it where it used to set the usual reward. */
export function rewardNext(value: string | number): void { namedNext = String(value); }
/** Back to the default for the next test; support.ts calls it before each test. */
export function resetRewardNext(): void { namedNext = '1'; }
export function planBounty(options: PlanOptions): ReturnType<typeof planAsGiven> {
  return planAsGiven({ reward: namedNext, ...options });
}
/** createBounty with the reward a test did not name: $1. */
export function createBounty(options: Parameters<typeof createAsGiven>[0]): ReturnType<typeof createAsGiven> {
  return createAsGiven({ reward: namedNext, ...options });
}
/** The product's planBounty, for tests about the refusal of a missing reward. */
export { planAsGiven };
