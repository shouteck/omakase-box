import { type BountyFormat, publicText, renderFormat } from './format.js';
import { showPath } from './notice.js';

export const ISSUE_BODY_MAX = 65_536;
export const ISSUE_TITLE_MAX = 256;
export const AGENT_PREPARE_MARKER = '<!-- box-bounty-agent-prepare -->';
export const hasPrepareMarker = (body: string): boolean => body.includes('<!-- box-bounty-agent-prepare');
// The task's own words in the issue stand between these two. `post` reads them back to tell whether a task is already open,
// so the words and the reading are here, together.
const WANTED = '## What is wanted\n\n';
const ANSWER = '\n\n## How to answer';
export const taskWords = (task: string): string => publicText(task.replace(/\r\n/g, '\n').trim());
/** The task's words in an issue body, or null. A task may hold either heading itself: the first opens and the last closes. */
export function wantedIn(body: string): string | null {
  const text = body.replace(/\r\n/g, '\n');
  const from = text.indexOf(WANTED);
  const to = text.lastIndexOf(ANSWER);
  return from < 0 || to < from + WANTED.length ? null : text.slice(from + WANTED.length, to);
}

export const bountyIssueTitle = (id: string, title: string): string => `[box bounty ${id}] ${publicText(title)}`;

export function renderBountyIssue(input: {
  format: BountyFormat; title: string; task: string; board: string;
  licence: { file: string | null; declared: string | null }; prepared?: boolean;
}): { branch: string; title: string; body: string } {
  const { format, title, task, board, licence, prepared = false } = input;
  const branch = format.branch;
  const reward = format.reward.amount;
  // BT114 (owner's text): the first line states the reward and links the bounty on the board; with no board, no link.
  const headline = reward > 0 ? `**$${reward} reward**` : '**No reward**';
  const body = [
    board === '' ? headline : `${headline} · [See it on Omakase Box](${board}/b/${format.id}/)`,
    '',
    `${WANTED}${publicText(task.trim())}${ANSWER}`,
    '',
    `1. Fork this repository and start from the branch \`${branch}\`.`,
    `2. Open a pull request into that same branch, not the main branch.`,
    '',
    `Or let the tool do both: \`omakase-box take ${format.id}\`. To install it: \`npx -y omakase-box setup\`.`,
    '',
    '## Reward',
    '',
    ...(reward > 0 ? [
      `Once a solution is accepted or merged, its solver is owed the full $${reward}. One solution earns it.`,
      '',
      board === '' ? 'To be paid, say how in your pull request.' : `[Set up how you get paid](${board}/me/#get-paid)`
    ] : ['No reward is stated.']),
    '',
    // The licence file's name and package.json's declared licence are read from the branch root, where an applied
    // solution can have put them: both quoted (BT43 correction 5).
    licence.file !== null
      ? publicText(`Licence: ${showPath(licence.file)}${licence.declared !== null ? ` (package.json declares ${showPath(licence.declared)})` : ''}`)
      : 'Licence: no licence file was found at the branch root.',
    '',
    `<!-- box-bounty:${format.id} -->`,
    ...(prepared ? [AGENT_PREPARE_MARKER] : []),
    ''
  ].join('\n');
  return { branch, title: bountyIssueTitle(format.id, title), body: body + renderFormat(format) };
}
