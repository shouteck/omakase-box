// What a test chooses about the tool's environment. BOX_BOARD_DEFAULT is the website the tool calls; support.ts sets it to
// '' (none) for every test and every child process, so no test reaches the live website.

/** The website address the tool calls; '' turns it off. support.ts puts '' back before each test. */
export function setBoardAddress(address: string): void {
  process.env['BOX_BOARD_DEFAULT'] = address;
}

// BT110: a bounty states the reward it names (post --reward). Tests that do not care about the amount name $1.
let namedNext = '1';
/** The reward the next `post` helper of this test names when it names none. */
export function rewardNext(value: string | number): void { namedNext = String(value); }
/** Back to the default for the next test; support.ts calls it before each test. */
export function resetRewardNext(): void { namedNext = '1'; }
export const nextReward = (): string => namedNext;
