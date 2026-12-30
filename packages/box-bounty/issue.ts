import { type BountyFormat, renderFormat } from './format.js';
import { END_MARK, PICTURE_ALT, titlePrefix, writtenTask } from './task-text.js';

export const ISSUE_BODY_MAX = 65_536;

export const bountyIssueTitle = (id: string, title: string): string => `${titlePrefix(id)}${title}`;

/** The picture of a bounty stands on the host "pictures." before the website's own. */
function pictureLine(board: string, id: string): string {
  const site = new URL(board);
  return `[![${PICTURE_ALT}](${site.protocol}//pictures.${site.host}/${id}.svg)](${board}/b/${id}/)`;
}

export function renderBountyIssue(input: { format: BountyFormat; title: string; task: string; board: string }): { branch: string; title: string; body: string } {
  const { format, title, task, board } = input;
  const { id, branch } = format;
  const earns = 'One solution earns the reward, once it is accepted.';
  const body = [
    ...(board === '' ? [] : [pictureLine(board, id), '']),
    writtenTask(task),
    // With this blank line GitHub draws "---" as a line; without it the text above becomes a heading.
    '',
    '---',
    END_MARK,
    '',
    `**Poster:** to change the task, edit this issue above this line, or run \`omakase-box edit ${id} --task TASK.md\`.`,
    '',
    `**To solve it:** open a pull request into the branch \`${branch}\`, not the main branch.`,
    '',
    `Or use the tool: \`omakase-box take ${id}\`, then \`omakase-box submit ${id}\`. To install it: \`npx -y omakase-box@latest setup\`.`,
    '',
    board === '' ? earns : `${earns} [Set up how you get paid](${board}/me/#get-paid)`,
    '',
    `<!-- box-bounty:${id} -->`,
    ''
  ].join('\n');
  return { branch, title: bountyIssueTitle(id, title), body: body + renderFormat(format) };
}
