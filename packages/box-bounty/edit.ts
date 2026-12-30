// `omakase-box edit`: the title and the task of a bounty's issue change, in one write to GitHub, and nothing else does. The
// issue is read immediately before the write. The website is not asked: it reads the change from GitHub.
import { BountyRefused } from './errors.js';
import { api, invalid, isObject, pages, signedAccount } from './gh.js';
import { namedIn, notYours } from './github-bounty.js';
import { bountyIssueTitle, ISSUE_BODY_MAX } from './issue.js';
import { readTaskFile, titleOfTask } from './post.js';
import { loadRecord, type BountyRecord } from './record.js';
import { requireRepository } from './repository.js';
import { holdsTask, taskPart, titleIn, withTask } from './task-text.js';

export interface EditResult { readonly id: string; readonly outcome: 'changed' | 'unchanged'; readonly url: string }

/** The signed-in account's record of this bounty. Another account's bounty is named as theirs, not as unknown. */
function ownRecord(root: string, id: string): BountyRecord {
  try { return loadRecord(root, id); }
  catch (error) {
    if (!(error instanceof BountyRefused) || error.reason !== 'unknown-bounty') throw error;
    const repository = requireRepository(root);
    const theirs = namedIn(pages(root, `repos/${repository}/issues?state=all&labels=box-bounty`).filter(isObject), id)[0];
    const account = signedAccount(root);
    if (theirs === undefined || !isObject(theirs['user']) || theirs['user']['login'] === account) throw error;
    return invalid('github-bounty-not-yours', `${account} did not post ${id} (issue ${String(theirs['number'])}); only the account that posted a bounty can change its task; nothing changed; next: gh auth login as that account`);
  }
}

export function editBounty(root: string, id: string, taskPath: string): EditResult {
  const task = readTaskFile(root, taskPath).text;
  const { stage, github } = ownRecord(root, id);
  if (stage === 'posting' || github.issue === null) throw new BountyRefused('not-github-posted', `${id} is not posted to GitHub; nothing was sent; next: omakase-box status ${id}`);
  const { repository, account } = github;
  const { number, url } = github.issue;
  if (signedAccount(root) !== account) notYours(id, number, account);
  const path = `repos/${repository}/issues/${number}`;
  const issue = api(root, path);
  if (!isObject(issue) || typeof issue['title'] !== 'string' || (typeof issue['body'] !== 'string' && issue['body'] !== null)) {
    return invalid('github-response-invalid', 'GitHub returned an unreadable issue; nothing was sent; next: check gh and run the same command again');
  }
  const body = issue['body'] ?? '';
  const part = taskPart(body) ?? invalid('task-marks-missing', `the mark below the task is gone from the issue; nothing changed; next: edit the task on GitHub: ${url}`);
  const title = titleOfTask(task);
  const prefixed = issue['title'].startsWith(bountyIssueTitle(id, ''));
  if (prefixed && titleIn(issue['title'], id, body) === title && holdsTask(body, task)) return { id, outcome: 'unchanged', url };
  const next = withTask(body, part, task);
  const length = [...next].length;
  if (length > ISSUE_BODY_MAX) invalid('issue-too-large', `the issue body would be ${length} characters and GitHub takes at most ${ISSUE_BODY_MAX}; nothing changed; next: shorten the task`);
  const changed = api(root, path, { title: bountyIssueTitle(id, title), body: next }, 'PATCH');
  if (!isObject(changed) || changed['body'] !== next) return invalid('github-response-invalid', 'GitHub did not confirm the change; next: run the same command again');
  return { id, outcome: 'changed', url };
}

export const editLine = ({ id, outcome, url }: EditResult): string => `${id} — task ${outcome} — ${url}`;
