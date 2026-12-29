// What a bounty states, in the owner's name: the money side of the record. The one amount is the reward a bounty names
// itself (`post --reward`); nothing else supplies one (BT110). The tool keeps no limit on what open bounties promise (BT103):
// the only limit on money is the website's maximum.

import { BountyRefused } from './errors.js';
import { MINIMUM_REWARD_USD } from './format.js';

// The whole-dollar check for an amount at or above 0 (`accept --reward`), named by its flag when it is not.
export function wholeDollars(flag: string, value: string): number {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new BountyRefused('reward-amount-invalid', `${flag} "${value}" is not a whole dollar amount at or above 0; nothing changed; next: pass a whole dollar amount at or above 0`);
  return Number(value);
}

// The reward a bounty names (BT60): no bounty is posted without one. The tool never suggests an amount: the minimum is a
// rule, and what to set is the owner's word.
export function namedReward(value: string | undefined): number {
  if (value === undefined || (/^-?\d+$/.test(value) && Number(value) < MINIMUM_REWARD_USD)) {
    throw new BountyRefused('reward-required', `${value === undefined ? '--reward is missing' : `--reward "${value}" is under the minimum`}: a bounty needs a reward of at least $${MINIMUM_REWARD_USD}; nothing was posted; next: omakase-box post --task <file> --reward <whole dollars>`);
  }
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new BountyRefused('reward-amount-invalid', `--reward "${value}" is not a whole dollar amount; nothing changed; next: omakase-box post --task <file> --reward <whole dollars>`);
  return Number(value);
}
