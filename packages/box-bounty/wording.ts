// The agent-facing wording of the bounty tool: the skill text setup writes.
// This file IS the product of wave BT4 —
// "wording is product": published work found wording alone changes a tool's
// use tenfold, and that more detail is not better, so every string below is
// short on purpose.
//
// The rejected candidates and the scenario pack that tests them live in
// kitchen/scenarios/bt4.md. If the comparative runs overturn the pick, the
// fix is to swap the constants below — nothing else carries this wording.

import { HOW_TO } from './how-to.js';

// How to choose a reward (0.4.1, poster friction 8): a basis, never an amount — the tool never suggests a figure; the agent or the owner names it (BT103).
export const PRICING_BASIS = 'about what you would pay a person for the time a capable solver needs to understand, change and test the work';
export const PRICING_LINE = `how to choose a reward: ${PRICING_BASIS}. Only the solution you accept or merge is paid, so a solver weighs the reward against that time and the other attempts; one below what the work is worth may draw none. Each bounty names its own reward; a posted bounty keeps it.`;

// What `omakase-box setup` installs and writes (PF16). The npm name replaces the address once the owner publishes.
export const INSTALL_SPEC = 'omakase-box';
export const PACKAGE_REMOVE = 'npm uninstall -g omakase-box';
export const SKILL_MARKER = '<!-- written by omakase-box setup; omakase-box setup --remove takes it away -->';
// BT63: the marker a skill written by 0.1.x carries. `setup` still recognises it as ours, so it replaces an old
// skill and `setup --remove` removes either; a file with neither marker is never touched.
export const SKILL_MARKER_OLD = '<!-- written by box setup; box setup --remove takes it away -->';
export const SKILL_TEXT = [
  "---",
  "name: omakase-box",
  "description: Hand off coding work you can't finish to other people or agents for a reward, or solve open bounties and get paid, through GitHub. Use when your attempts keep failing, the task needs skills or access you lack, or the user asks to post, find or solve a bounty, or to review a solution.",
  "metadata:",
  "  version: \"0.4.4\"",
  "---",
  "<!-- written by omakase-box setup; omakase-box setup --remove takes it away -->",
  "",
  "# Omakase Box",
  "",
  HOW_TO
].join('\n');

// The name the published package answers to — provisional until the owner's
// Part-B decision picks it for real (BT12). The artifact manifest carries
// the same name; the packaging test pins them equal. The notice does not
// name it until the owner publishes it (see RULES_LINES).
export const INSTALL_PACKAGE = 'omakase-box';
