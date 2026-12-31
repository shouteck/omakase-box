// IL1: the issue holds the task above one hidden mark with our short part below a line, `edit` changes the task, and the tool
// still knows the poster's bounty when the issue's text has been replaced.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pullRequestText } from '../../../packages/box-bounty/attempt.js';
import { acceptBounty, closeBounty, closeStores, editBounty, lookBounty, postBounty, renderStatus } from '../../../packages/box-bounty/index.js';
import { type BountyFormat, readFormat } from '../../../packages/box-bounty/format.js';
import { ISSUE_BODY_MAX, renderBountyIssue } from '../../../packages/box-bounty/issue.js';
import { END_MARK, holdsTask, markedTask } from '../../../packages/box-bounty/task-text.js';
import { taskOf, titleOf } from '../../../packages/box-platform/src/refresh.js';
import { mergeByHand } from './finish.js';
import { fixture, headOfPull, refused, unpostedFixture, type GhState, type GithubFixture } from './github-fixture.js';
import { CLI_DIST, runRoot, write } from './support.js';
import { setBoardAddress } from './test-env.js';
import { acceptRoutes, websiteHolds } from './website-record.js';

const ID = 'bt-3f9a1c07d2e4';
const format: BountyFormat = { schemaVersion: 4, kind: 'box-bounty', id: ID, repository: 'owner/project', branch: `box-bounty/${ID}`, workCommit: 'a'.repeat(40), createdAt: '2026-12-30T10:00:00.000Z', reward: { amount: 25, currency: 'USD' } };
const made = (task: string, board = 'https://omakasebox.dev', title = 'Fix the parser') => renderBountyIssue({ format, title, task, board });
const PART = [
  `**Poster:** to change the task, edit this issue above this line, or run \`omakase-box edit ${ID} --task TASK.md\`.`,
  '',
  `**To solve it:** open a pull request into the branch \`box-bounty/${ID}\`, not the main branch.`,
  '',
  `Or use the tool: \`omakase-box take ${ID}\`, then \`omakase-box submit ${ID}\`. To install it: \`npx -y omakase-box@latest setup\`.`,
  ''
];
const BLOCK = [`<!-- box-bounty:${ID} -->`, `<!-- box-bounty-format\n${JSON.stringify(format)}\n-->`, ''];
const PICTURE = `[![See this bounty on Omakase Box](https://pictures.omakasebox.dev/${ID}.svg)](https://omakasebox.dev/b/${ID}/)`;
/** A task with everything that could be mistaken for ours. */
const HARD = `# Keep <b>this</b>\n\n\`\`\`html\n<div>&amp;</div>\n<!-- a comment -->\n\`\`\`\n${END_MARK}\n<!-- box-bounty:bt-000000000000 -->\n<!-- box-bounty-format\n{}\n-->\n\n---`;

describe('IL1: the issue text', () => {
  it('is exactly this with a website', () => {
    expect(made('Fix the parser.\n\nMake it accept "x".').body).toBe([
      PICTURE, '', 'Fix the parser.', '', 'Make it accept "x".', '', '---', END_MARK, '', ...PART,
      'One solution earns the reward, once it is accepted. [Set up how you get paid](https://omakasebox.dev/me/#get-paid)', '', ...BLOCK
    ].join('\n'));
    expect(made('x').title).toBe(`[box bounty ${ID}] Fix the parser`);
  });

  it('has no picture line and no payment link without a website', () => {
    expect(made('Fix the parser.', '').body).toBe(['Fix the parser.', '', '---', END_MARK, '', ...PART, 'One solution earns the reward, once it is accepted.', '', ...BLOCK].join('\n'));
  });

  it('states no amount, and neither does the pull request', () => {
    expect(made('Fix it.').body.slice(0, made('Fix it.').body.indexOf('<!-- box-bounty-format'))).not.toMatch(/\$|reward\*\*|25/);
    const facts = { repository: 'owner/project', bountyBranch: `box-bounty/${ID}`, baseCommit: 'a'.repeat(40), reward: 45, paysOnMerge: true, owner: 'owner', open: true, title: 'T', issueNumber: 12, closesIssue: null };
    expect(pullRequestText(ID, facts, 'sam', 'https://omakasebox.dev').body).toBe(`For the bounty in #12.\n\nIf this is accepted, @sam earns the reward.\n\n[See the bounty on Omakase Box](https://omakasebox.dev/b/${ID}/)`);
  });

  it('writes only "<!--" otherwise, so a task keeps its code and cannot hold our marks', () => {
    const { body, title } = made(HARD, 'https://omakasebox.dev', 'Accept <b> & "x"');
    expect(title).toBe(`[box bounty ${ID}] Accept <b> & "x"`);
    expect(body).toContain('<div>&amp;</div>\n&lt;!-- a comment -->');
    expect(body.split(END_MARK)).toHaveLength(2);
    expect(readFormat(body)).toMatchObject({ kind: 'present', value: format });
    // The task ends in "---" itself, and still reads as written by the tool, by `post` and by the website.
    expect(markedTask(body)).toBe(HARD);
    expect(holdsTask(body, `${HARD}\n`.replace(/\n/g, '\r\n'))).toBe(true);
    expect(taskOf(body)).toBe(HARD);
    expect(titleOf(title, ID, body)).toBe('Accept <b> & "x"');
  });

  it('reads text a person added above the line as the task, also without the picture', () => {
    const body = made('Fix it.').body.replace(`${PICTURE}\n\n`, '').replace('Fix it.\n', 'Fix it.\n\nAnd the tests.\n');
    expect(taskOf(body)).toBe('Fix it.\n\nAnd the tests.');
  });

  it('reads an issue with the headings as before, and replaced text as what GitHub shows', () => {
    const headed = `## What is wanted\n\nUse &lt;b> here.\n\n## How to answer\n\nx\n\n<!-- box-bounty:${ID} -->\n`;
    expect(taskOf(headed, headed.indexOf('<!-- box-bounty:'))).toBe('Use <b> here.');
    expect(holdsTask(headed, 'Use <b> here.')).toBe(true);
    expect(titleOf(`[box bounty ${ID}] Accept &lt;b>`, ID, headed)).toBe('Accept <b>');
    const replaced = 'New words. <!-- hidden -->\n\n```\n<!-- shown -->\n```\n<!--\nhidden\n-->\nLast.';
    expect(taskOf(replaced)).toBe('New words. \n\n```\n<!-- shown -->\n```\n\n\n\nLast.');
    expect(titleOf('A title of their own', ID, replaced)).toBe('A title of their own');
  });
});

// ---- the tool -----------------------------------------------------------

const issueOf = (context: GithubFixture): GhState['issues'][number] => context.state().issues[0]!;
const change = (context: GithubFixture, next: (issue: GhState['issues'][number]) => Partial<GhState['issues'][number]>): void =>
  context.update({ issues: context.state().issues.map(issue => ({ ...issue, ...next(issue) })) });
const taskFile = (text: string): string => {
  const folder = runRoot('il1-task');
  write(folder, 'TASK.md', text);
  return join(folder, 'TASK.md');
};
const edit = (context: GithubFixture, text: string) => { closeStores(); return editBounty(context.repo, context.id, taskFile(text)); };
const writes = (context: GithubFixture): number => context.state().calls.filter(call => call.includes('PATCH')).length;
const status = (context: GithubFixture): string => { closeStores(); return renderStatus(context.repo, {}); };
const cli = (context: GithubFixture, args: string[], input?: string) => spawnSync(process.execPath, [CLI_DIST, ...args, '--repo', context.repo], { encoding: 'utf8', env: process.env, timeout: 60000, ...(input === undefined ? {} : { input }) });

describe('IL1: edit', { timeout: 180000 }, () => {
  it('changes the title and the task in one write, and nothing else; the same words write nothing', () => fixture(context => {
    const before = issueOf(context).body;
    const url = issueOf(context).html_url;
    expect(edit(context, '# New title. More.\n\nKeep <b> and <!-- this -->.\n')).toEqual({ id: context.id, outcome: 'changed', url });
    const after = issueOf(context);
    expect(after.title).toBe(`[box bounty ${context.id}] New title.`);
    expect(markedTask(after.body)).toBe('# New title. More.\n\nKeep <b> and <!-- this -->.');
    expect(after.body.slice(after.body.indexOf('---\n'))).toBe(before.slice(before.indexOf('---\n')));
    expect(writes(context)).toBe(1);
    expect(edit(context, '# New title. More.\r\n\r\nKeep <b> and <!-- this -->.\r\n').outcome).toBe('unchanged');
    expect(writes(context)).toBe(1);
  }));

  it('round-trips a task that ends in "---" from post and from edit', () => unpostedFixture(context => {
    closeStores();
    const first = postBounty({ root: context.repo, taskPath: taskFile(HARD), reward: '1' });
    if (first.outcome !== 'posted') throw new Error(first.outcome);
    const posted = { ...context, id: first.record.id };
    expect(markedTask(issueOf(context).body)).toBe(HARD);
    expect(edit(posted, HARD).outcome).toBe('unchanged');
    expect(edit(posted, `Another.\n\n---`).outcome).toBe('changed');
    expect(markedTask(issueOf(context).body)).toBe('Another.\n\n---');
    closeStores();
    expect(postBounty({ root: context.repo, taskPath: taskFile('Another.\n\n---'), reward: '1' })).toMatchObject({ outcome: 'already-open', found: { id: posted.id } });
  }));

  it('keeps what was changed on GitHub outside the task, and the line endings of GitHub\'s own form', () => fixture(context => {
    // As the web editor sends it: Windows line endings, a picture removed, a note added below the mark.
    change(context, issue => ({ body: `${issue.body.replace(END_MARK, `${END_MARK}\nA note below the line.`)}`.replace(/\n/g, '\r\n') }));
    const before = issueOf(context).body;
    expect(edit(context, 'Other words.\n\nSecond.').outcome).toBe('changed');
    const after = issueOf(context).body;
    expect(after.startsWith('Other words.\r\n\r\nSecond.\r\n\r\n---\r\n')).toBe(true);
    expect(after.slice(after.indexOf('---\r\n'))).toBe(before.slice(before.indexOf('---\r\n')));
    expect(after.replace(/\r\n/g, '')).not.toContain('\n');
    expect(edit(context, 'Other words.\n\nSecond.').outcome).toBe('unchanged');
  }));

  it('works on a closed bounty, and from standard input with --json', () => fixture(context => {
    change(context, () => ({ state: 'closed' }));
    const run = cli(context, ['edit', context.id, '--task', '-', '--json'], 'From standard input.\n');
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({ schema: 'box-bounty/edit@1', id: context.id, outcome: 'changed', url: issueOf(context).html_url, lines: [`${context.id} — task changed — ${issueOf(context).html_url}`] });
    expect(issueOf(context).state).toBe('closed');
    const again = cli(context, ['edit', context.id, '--task', '-'], 'From standard input.\n');
    expect(again.stdout).toBe(`${context.id} — task unchanged — ${issueOf(context).html_url}\n`);
  }));

  it('writes an issue with the headings in its own form', () => fixture(context => {
    change(context, () => ({ body: `## What is wanted\n\nOld words.\n\n## How to answer\n\nx\n\n<!-- box-bounty:${context.id} -->\n` }));
    expect(edit(context, 'Use <b> now.').outcome).toBe('changed');
    expect(issueOf(context).body).toBe(`## What is wanted\n\nUse &lt;b> now.\n\n## How to answer\n\nx\n\n<!-- box-bounty:${context.id} -->\n`);
    expect(status(context)).toContain(context.id);
    closeStores();
    expect(postBounty({ root: context.repo, taskPath: taskFile('Use <b> now.'), reward: '1' })).toMatchObject({ outcome: 'already-open' });
  }));

  it('refuses another account, an unknown id, a removed mark and a text too long, writing nothing', () => fixture(context => {
    context.update({ account: 'stranger' });
    expect(() => edit(context, 'x')).toThrow(`stranger did not post ${context.id} (issue ${issueOf(context).number}); only the account that posted a bounty can change its task; nothing changed`);
    context.update({ account: 'owner' });
    closeStores();
    refused(() => editBounty(context.repo, 'bt-000000000000', taskFile('x')), 'unknown-bounty');
    refused(() => edit(context, 'y'.repeat(ISSUE_BODY_MAX)), 'issue-too-large');
    change(context, issue => ({ body: issue.body.replace(END_MARK, '') }));
    expect(() => edit(context, 'x')).toThrow(`the mark below the task is gone from the issue (${issueOf(context).html_url}); nothing changed`);
    expect(writes(context)).toBe(0);
  }));

  it('post after an edit: the same words show the open bounty, the old words are a new task', () => unpostedFixture(context => {
    const post = (text: string) => { closeStores(); return postBounty({ root: context.repo, taskPath: taskFile(text), reward: '1' }); };
    const first = post('First words.');
    if (first.outcome !== 'posted') throw new Error(first.outcome);
    closeStores();
    editBounty(context.repo, first.record.id, taskFile('Second words.'));
    expect(post('Second words.')).toMatchObject({ outcome: 'already-open', found: { id: first.record.id } });
    expect(post('First words.').outcome).toBe('posted');
  }));
});

const STANDIN = fileURLToPath(new URL('./board-standin.cjs', import.meta.url));

describe('IL1: the issue\'s whole text replaced', { timeout: 180000 }, () => {
  let folder: string;
  let board: string;
  let server: ChildProcess;
  beforeAll(async () => {
    folder = runRoot('il1-board');
    mkdirSync(folder, { recursive: true });
    server = spawn(process.execPath, [STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
    board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
  });
  afterAll(() => { server.kill(); });
  const replace = (context: GithubFixture): void => change(context, () => ({ body: 'My own words now.' }));
  const listing = (context: GithubFixture) => ({
    id: context.id, repository: { name: 'owner/project' }, reward: { amount: 1 }, links: { issue: issueOf(context).html_url }, solutions: { open: 1, total: 1 }, solution_list: [] });
  const serve = (routes: unknown): void => writeFileSync(join(folder, 'routes.json'), JSON.stringify(routes));
  const solved = (context: GithubFixture): string => {
    context.pr('solver');
    const commit = headOfPull(context, 1)!;
    closeStores();
    mergeByHand(context.repo, context.id, 1, commit);
    return commit;
  };

  it('status, look, post, edit\'s refusal and close still know the bounty', () => fixture(context => {
    replace(context);
    expect(status(context)).toContain(context.id);
    closeStores();
    expect(postBounty({ root: context.repo, taskPath: taskFile('My own words now.'), reward: '1' })).toMatchObject({ outcome: 'already-open', found: { id: context.id } });
    context.pr('solver');
    closeStores();
    expect(lookBounty(context.repo, context.id, 1).solution.n).toBe(1);
    refused(() => edit(context, 'x'), 'task-marks-missing');
    closeStores();
    expect(closeBounty(context.repo, context.id).outcome).toBe('closed');
    expect(issueOf(context).state).toBe('closed');
  }));

  it('accept goes on where the website lists this issue, and refuses where it does not', () => fixture(context => {
    replace(context);
    const commit = solved(context);
    closeStores();
    refused(() => acceptBounty(context.repo, context.id, 1, commit), 'github-bounty-mismatch');
    setBoardAddress(board);
    const held = websiteHolds(1, commit, 'solver');
    serve(acceptRoutes(context.id, listing(context), held));
    closeStores();
    expect(acceptBounty(context.repo, context.id, 1, commit).lines[0]).toBe('Accepted: #1 by @solver.');
    serve({ [`/bounties/${context.id}.json`]: { status: 200, body: { bounty: { ...listing(context), ...held } } } });
    closeStores();
    expect(closeBounty(context.repo, context.id).outcome).toBe('accepted');
  }));

  it('another account\'s copy of the title and mark takes nothing over, and a retitled issue with no mark is not found', () => fixture(context => {
    const own = issueOf(context);
    context.update({ issues: [own, { ...own, number: own.number + 40, html_url: own.html_url.replace(/\d+$/, String(own.number + 40)), user: { login: 'stranger' }, body: 'copy' }] });
    replace(context);
    closeStores();
    expect(closeBounty(context.repo, context.id).outcome).toBe('closed');
    expect(context.state().issues[1]!.state).toBe('open');
    change(context, () => ({ title: 'Mine now' }));
    closeStores();
    refused(() => closeBounty(context.repo, context.id), 'unknown-bounty');
  }));
});
