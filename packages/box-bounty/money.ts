// What a bounty states, in the owner's name: the money side of the record. The one amount is the reward a bounty names
// itself (`create --reward`, stored on the draft). BT110 removed the usual reward of a repository: nothing reads one. Every
// place that shows or checks a reward before posting uses the rule below, so the number a preview shows is the number posted. The tool keeps no limit on what open bounties promise (BT103): the only
// limit on money is the website's maximum.

import { BountyRefused } from './errors.js';
import { MINIMUM_REWARD_USD } from './format.js';
import type { BountyRecord } from './record.js';


// The whole-dollar check every reward amount passes (`create --reward`): a
// whole number at or above 0, named by its flag when it is not.
export function wholeDollars(flag: string, value: string): number {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new BountyRefused('reward-amount-invalid', `${flag} "${value}" is not a whole dollar amount at or above 0; nothing changed; next: pass a whole dollar amount at or above 0`);
  return Number(value);
}

// The reward a bounty names at create. Zero or less is refused as reward-required, before anything is written — the
// testing allowance does not reach here: it is for posting, never for a reward a person typed.
export function namedReward(value: string): number {
  if (/^-?\d+$/.test(value) && Number(value) <= 0) throw new BountyRefused('reward-required', 'a bounty needs a reward of at least $1; nothing was posted; next: omakase-box create --reward <whole dollars>, or set the usual one with omakase-box create --reward <whole dollars>');
  return wholeDollars('--reward', value);
}

// BT60: no bounty is posted without a reward. This is the one place the testing allowance is read: the kitchen's sandbox
// has one account, so a stated reward there would be a promise nobody means. A bounty posted under it is never listed (the
// board has its own rule), and the allowance is stated in `help` as exactly that. The tool never suggests an amount: the
// minimum is a rule, and what to set is the owner's word.
export function assertMinimumReward(amount: number): void {
  if (amount >= MINIMUM_REWARD_USD || process.env['BOX_BOUNTY_ALLOW_ZERO_FOR_TESTING'] === '1') return;
  throw new BountyRefused('reward-required', 'a bounty needs a reward of at least $1; nothing was posted; next: omakase-box create --reward <whole dollars> on a new bounty');
}

// The reward a bounty states now, without refusing: the one it names, or 0 when it names none. `status` and the create
// preview read this; a post reads it through `rewardForPost`.
export function rewardAmountFor(record: Pick<BountyRecord, 'reward'>): number {
  return record.reward?.amount ?? 0;
}

// The one rule for a post: the reward the record names, then the minimum. A bounty that names none is refused by name.
// A refused post changes nothing, because this runs before anything is written.
export function rewardForPost(record: Pick<BountyRecord, 'reward'>): { readonly amount: number } {
  if (record.reward === undefined) throw new BountyRefused('reward-required', '--reward is missing: this bounty names no reward, so nothing was posted; next: omakase-box create --reward <whole dollars> makes a new bounty with one');
  const amount = record.reward.amount;
  assertMinimumReward(amount);
  return { amount };
}
