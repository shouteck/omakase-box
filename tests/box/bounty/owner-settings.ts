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

// BT110: a bounty states the reward it names (post --reward). Tests that do not care about the amount name $1.
let namedNext = '1';
/** The reward the next `post` helper of this test names when it names none. */
export function rewardNext(value: string | number): void { namedNext = String(value); }
/** Back to the default for the next test; support.ts calls it before each test. */
export function resetRewardNext(): void { namedNext = '1'; }
export const nextReward = (): string => namedNext;
