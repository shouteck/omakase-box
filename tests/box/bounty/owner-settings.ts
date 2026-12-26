// BT110: the owner's settings are written by tests directly, in the file the tool reads, because `config` is gone. Nothing
import { syncInstructions } from '../../../packages/box-bounty/instructions.js';
import { sharePaid } from '../../../packages/box-bounty/chain.js';
import { appendEvents, loadRecord } from '../../../packages/box-bounty/index.js';
// in product code exists for this; it is a test helper only. Each helper merges into the file that is already there.
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { canonicalFolder } from '../../../packages/box-bounty/folder.js';
import { refuseSafeEntry } from '../../../packages/box-bounty/never-ship.js';
import { repositoryIdentity, settingsFile } from '../../../packages/box-bounty/settings.js';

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

/** Keep paths out of every copy of the checkout's repository when it has a GitHub address, else of its folder (the never list, written as the tool wrote it before BT110). */
export function addNeverPath(folder: string, ...paths: string[]): void {
  const address = repositoryIdentity(folder);
  if (address !== null) {
    const settings = readSettings();
    const byAddress = (settings['neverPublish'] ?? {}) as Record<string, string[]>;
    writeOwnerSettings({ neverPublish: { ...byAddress, [address]: [...(byAddress[address] ?? []), ...paths] } });
    return;
  }
  const settings = readSettings();
  const publishing = (settings['publishing'] ?? {}) as Record<string, { never: string[]; safe: string[] }>;
  const key = canonicalFolder(folder);
  // BT110: the removed command merged every key that names this folder (an older spelling too) into one; so does this helper.
  const same = (other: string): boolean => {
    try { return realpathSync.native(other).toLowerCase() === realpathSync.native(folder).toLowerCase(); } catch { return false; }
  };
  const matching = Object.keys(publishing).filter(other => other === key || same(other));
  const never = matching.flatMap(other => publishing[other]?.never ?? []);
  const safe = matching.flatMap(other => publishing[other]?.safe ?? []);
  const rest = Object.fromEntries(Object.entries(publishing).filter(([other]) => !matching.includes(other)));
  writeOwnerSettings({ publishing: { ...rest, [key]: { never: [...never, ...paths], safe } } });
}

/** Let the pre-publish scan skip paths in one folder (the safe list, written as the tool wrote it before BT110). */
export function addSafePath(folder: string, ...paths: string[]): void {
  // BT110: the product's check runs first, as the removed config command ran it: a never-ship look-alike is refused by name.
  const checked = paths.map(path => refuseSafeEntry(folder, path));
  const settings = readSettings();
  const publishing = (settings['publishing'] ?? {}) as Record<string, { never: string[]; safe: string[] }>;
  const key = canonicalFolder(folder);
  const entry = publishing[key] ?? { never: [], safe: [] };
  writeOwnerSettings({ publishing: { ...publishing, [key]: { never: entry.never, safe: [...entry.safe, ...checked] } } });
}

/** The instruction block setting for one folder. */
export function setInstructions(folder: string, enabled: boolean, file?: string): void {
  const settings = readSettings();
  const instructions = (settings['instructions'] ?? {}) as Record<string, { enabled: boolean; file?: string }>;
  const key = canonicalFolder(folder);
  const kept = instructions[key]?.file;
  const chosen = file ?? kept;
  writeOwnerSettings({ instructions: { ...instructions, [key]: { enabled, ...(chosen === undefined ? {} : { file: chosen }) } } });
}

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

/** Turn the instruction block on for a folder the way the owner's setting does, then run the sync setup runs. */
export function turnOnInstructions(folder: string): string {
  setInstructions(folder, true);
  return syncInstructions(folder, true).join('\n');
}

/** Choose an instruction file the way the owner's setting does, then run the sync setup runs: a refusal from either is thrown. */
export function chooseInstructionFile(folder: string, file: string): string {
  setInstructions(folder, true, file);
  return syncInstructions(folder, true).join('\n');
}

/** Record the owner's word that a merged bounty was paid (or withdrawn), the three steps the removed `config set paid` took. */
export function recordPaidFact(repo: string, id: string, amount: number, withdraw = false): void {
  const record = loadRecord(repo, id);
  record.events.push({ stage: 'paid', at: new Date().toISOString(), amount, by: 'owner', ...(withdraw ? { withdrawn: true } : {}) });
  appendEvents(repo, record, 'paid-recorded');
  sharePaid(repo, record, amount, withdraw);
}
