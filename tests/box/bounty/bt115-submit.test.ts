// BT115: `submit` pushes the solver's commits and opens one pull request, ready for review. Every refusal comes before a
// write; a stop after the fork, after the push or after the pull request is finished by running submit again, and the
// end state has one fork, one branch and one pull request. Against the stand-in GitHub (its requests are counted) and the
// stand-in board for the bounty's public answer.
import { setBoardAddress } from './test-env.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { acceptBounty, attemptStatus, submitTakenResult, takeBounty } from '../../../packages/box-bounty/index.js';
import { pullRequestText, setSubmitPauseForTests } from '../../../packages/box-bounty/attempt.js';
import { postedFixture, type GhState } from './github-fixture.js';
import { git, runRoot } from './support.js';
import { scratchHome, scratchHomePerTest } from './scratch-home.js';
scratchHomePerTest('bt115-submit');

const STANDIN = fileURLToPath(new URL('./board-standin.cjs', import.meta.url));
let folder: string;
let board: string;
let server: ChildProcess;

beforeAll(async () => {
  folder = runRoot('bt115-submit-board');
  mkdirSync(folder, { recursive: true });
  server = spawn(process.execPath, [STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
});
afterAll(() => { server.kill(); setSubmitPauseForTests(null); });

type Bounty = Record<string, unknown>;
/** The board lists the posted bounty as it stands on the bare remote; `over` replaces what the test changes. */
function listed(bare: string, id: string, over: Bounty = {}): string {
  const base = git(bare, ['rev-parse', `refs/heads/box-bounty/${id}`]);
  const bounty = { id, poster_says: { title: 'Fix the parser' }, state: 'open', reward: { amount: 45 }, automatic_payment: true, poster: 'owner', repository: { name: 'owner/project' },
    issue_number: 1, answer: { branch: `box-bounty/${id}`, base_commit: base }, ...over };
  writeFileSync(join(folder, 'routes.json'), JSON.stringify({ [`/bounties/${id}.json`]: { status: 200, body: { bounty } } }));
  setBoardAddress(board);
  return base;
}
/** A taken bounty: its work folder. */
function takeIt(bare: string, id: string, over: Bounty = {}): string {
  listed(bare, id, over);
  const result = takeBounty(id);
  if (result.kind !== 'taken') throw new Error('not taken');
  return result.workspace;
}
/** The solver's work: one commit that changes app.txt. */
function work(workspace: string, text = 'fixed\n', message = 'Fix app.txt'): void {
  writeFileSync(join(workspace, 'app.txt'), text);
  git(workspace, ['commit', '-qam', message]);
}
const attemptsOf = (state: () => GhState, id: string) => state().prs.filter(pr => pr.headRef?.startsWith(`box-solve/${id}`));
const forkRequests = (state: () => GhState) => state().calls.filter(call => call.join(' ').includes('/forks')).length;
const fork = (scratch: string) => join(scratch, 'fork.git');
const bodyOf = (board: string, id: string, login: string, reward = 45, issue = 1) => [
  `For the bounty in #${issue}.`,
  ...(reward > 0 ? [`If this is accepted, @${login} earns the reward.`] : []),
  `[See the bounty on Omakase Box](${board}/b/${id}/)`
].join('\n\n');

describe('submit (BT115)', { timeout: 120000 }, () => {
  it('from a fork: the fork is made, the branch is pushed to it, and one ready pull request goes into the bounty branch', () => postedFixture(({ bare, id, update, state, scratch }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    update({ push: false, account: 'solver1' });
    git(scratch, ['init', '--quiet', '--bare', fork(scratch)]);
    work(workspace);
    const result = submitTakenResult(id);
    expect(forkRequests(state)).toBe(1);
    expect(git(fork(scratch), ['rev-parse', `refs/heads/box-solve/${id}`])).toBe(git(workspace, ['rev-parse', 'HEAD']));
    expect(git(bare, ['for-each-ref', '--format=%(refname)', 'refs/heads/box-solve/'])).toBe('');
    const pulls = attemptsOf(state, id);
    expect(pulls).toHaveLength(1);
    expect(pulls[0]).toMatchObject({ draft: false, title: 'Solution: Fix the parser', base: { ref: `box-bounty/${id}` }, headRef: `box-solve/${id}` });
    expect(pulls[0]!.body).toBe(bodyOf(board, id, 'solver1'));
    expect(result).toMatchObject({ outcome: 'submitted', pullRequest: pulls[0]!.number, url: `https://github.com/owner/project/pull/${pulls[0]!.number}`, target: 'solver1/project' });
    expect(result.text).toBe(`Submitted: #${pulls[0]!.number} https://github.com/owner/project/pull/${pulls[0]!.number}`);
  }));

  it('with push access: no fork; the branch goes to the repository; one ready pull request', () => postedFixture(({ bare, id, state, update }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    work(workspace);
    const result = submitTakenResult(id);
    expect(forkRequests(state)).toBe(0);
    expect(git(bare, ['rev-parse', `refs/heads/box-solve/${id}-solver`])).toBe(git(workspace, ['rev-parse', 'HEAD']));
    expect(attemptsOf(state, id)).toHaveLength(1);
    expect(result.outcome).toBe('submitted');
  }));

  it('a stop after the fork is finished by submit again: one fork, one branch, one pull request', () => postedFixture(({ bare, id, update, state, scratch }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    update({ push: false, account: 'solver1' });
    work(workspace);
    // The fork is made, then the push fails (the fork's repository is not there yet): the stop.
    expect(() => submitTakenResult(id)).toThrow();
    expect(forkRequests(state)).toBe(1);
    expect(attemptsOf(state, id)).toHaveLength(0);
    git(scratch, ['init', '--quiet', '--bare', fork(scratch)]);
    expect(submitTakenResult(id).outcome).toBe('submitted');
    expect(forkRequests(state)).toBe(1);
    expect(git(fork(scratch), ['for-each-ref', '--format=%(refname)'])).toBe(`refs/heads/box-solve/${id}`);
    expect(attemptsOf(state, id)).toHaveLength(1);
  }));

  it('a stop after the push is finished by submit again: the branch is not pushed twice, and the one pull request is opened', () => postedFixture(({ bare, id, update, state }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    work(workspace);
    setSubmitPauseForTests(() => undefined);
    update({ failPulls: true });
    // The push lands; GitHub drops the pull request create, twice over the waits: the stop.
    expect(() => submitTakenResult(id)).toThrow(expect.objectContaining({ reason: 'github-behind' }));
    expect(git(bare, ['rev-parse', `refs/heads/box-solve/${id}-solver`])).toBe(git(workspace, ['rev-parse', 'HEAD']));
    expect(attemptsOf(state, id)).toHaveLength(0);
    update({ failPulls: false });
    const result = submitTakenResult(id);
    expect(result.text.startsWith('Submitted: #')).toBe(true);
    expect(attemptsOf(state, id)).toHaveLength(1);
    expect(git(bare, ['rev-parse', `refs/heads/box-solve/${id}-solver`])).toBe(git(workspace, ['rev-parse', 'HEAD']));
  }));

  it('a pull request create that GitHub refuses once is tried again after a wait, and opens one pull request', () => postedFixture(({ bare, id, update, state }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    work(workspace);
    update({ failPulls: true });
    setSubmitPauseForTests(() => update({ failPulls: false }));
    try {
      expect(submitTakenResult(id).outcome).toBe('submitted');
    } finally { setSubmitPauseForTests(() => undefined); }
    expect(attemptsOf(state, id)).toHaveLength(1);
  }));

  it('a second submit with new commits pushes them to the same pull request and says Updated', () => postedFixture(({ bare, id, state, update }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    work(workspace);
    const first = submitTakenResult(id);
    work(workspace, 'fixed again\n', 'Fix it again');
    const second = submitTakenResult(id);
    expect(second.text).toBe(`Updated: #${first.pullRequest} https://github.com/owner/project/pull/${first.pullRequest}`);
    expect(attemptsOf(state, id)).toHaveLength(1);
    expect(git(bare, ['rev-parse', `refs/heads/box-solve/${id}-solver`])).toBe(git(workspace, ['rev-parse', 'HEAD']));
  }));

  it('accepted, the issue open: take and submit work as before and say which solution is accepted', () => postedFixture(({ bare, id, update, state }) => {
    update({ account: 'solver' });
    const accepted = { state: 'accepted', closed_at: null, accepted: { pull_request: 7 } };
    listed(bare, id, accepted);
    const taken = takeBounty(id);
    expect(taken.accepted).toBe(7);
    expect(taken.lines.slice(0, 3)).toEqual([`Taken: ${id}`, '#7 is already accepted.', `Folder: ${taken.workspace}`]);
    work(taken.workspace);
    const result = submitTakenResult(id);
    expect(attemptsOf(state, id)).toHaveLength(1);
    expect(result).toMatchObject({ outcome: 'submitted', accepted: 7 });
    expect(result.text).toBe(`Submitted: #${result.pullRequest} https://github.com/owner/project/pull/${result.pullRequest}\n#7 is already accepted.`);
    expect(git(bare, ['rev-parse', `refs/heads/box-solve/${id}-solver`])).toBe(git(taken.workspace, ['rev-parse', 'HEAD']));
    expect(attemptStatus(id)).toBe(`${id} not accepted, #7 was`);
  }));

  it('accepted while the solver worked: submit opens the pull request and says so', () => postedFixture(({ bare, id, update, state }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    work(workspace);
    listed(bare, id, { state: 'accepted', closed_at: null, accepted: { pull_request: 7 } });
    expect(submitTakenResult(id).text.split('\n')[1]).toBe('#7 is already accepted.');
    expect(attemptsOf(state, id)).toHaveLength(1);
  }));

  it('accepted and the issue closed: take and submit refuse, by GitHub or by the website, and nothing is sent', () => postedFixture(({ bare, id, update, state }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    work(workspace);
    const accepted = { state: 'accepted', accepted: { pull_request: 7 } };
    const refused = (run: () => unknown) => expect(run).toThrow(expect.objectContaining({ reason: 'bounty-not-open' }));
    // The website knows it is closed, GitHub's stand-in still says open.
    listed(bare, id, { ...accepted, closed_at: '2026-12-30T10:00:00Z' });
    refused(() => submitTakenResult(id));
    rmSync(workspace, { recursive: true, force: true });
    refused(() => takeBounty(id));
    // The website has not noticed, as with a paid bounty: GitHub says it.
    listed(bare, id, { ...accepted, closed_at: null });
    update({ issues: state().issues.map(one => ({ ...one, state: 'closed' })) });
    refused(() => takeBounty(id));
    expect(existsSync(workspace)).toBe(false);
    expect(attemptsOf(state, id)).toHaveLength(0);
    expect(git(bare, ['for-each-ref', '--format=%(refname)', 'refs/heads/box-solve/'])).toBe('');
  }));

  it('a second submit with nothing new says Already submitted, with the same pull request', () => postedFixture(({ bare, id, update }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    work(workspace);
    const first = submitTakenResult(id);
    const again = submitTakenResult(id);
    expect(again.text.startsWith(`Already submitted: #${first.pullRequest} `)).toBe(true);
    expect(again.text).toBe(`Already submitted: #${first.pullRequest} https://github.com/owner/project/pull/${first.pullRequest}`);
  }));

  it('a pull request already merged or closed: a new commit is refused by name before anything is pushed', () => postedFixture(({ bare, id, update, state }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    work(workspace);
    const first = submitTakenResult(id);
    update({ prs: state().prs.map(pr => pr.number === first.pullRequest ? { ...pr, state: 'closed', merged: true, merged_at: '2026-12-26T00:00:00Z' } as typeof pr : pr) });
    const before = git(bare, ['rev-parse', `refs/heads/box-solve/${id}-solver`]);
    work(workspace, 'after the merge\n', 'After the merge');
    expect(() => submitTakenResult(id)).toThrow(`pull request #${first.pullRequest} (https://github.com/owner/project/pull/${first.pullRequest}) is no longer open on GitHub, so nothing was pushed or opened; nothing changed`);
    expect(git(bare, ['rev-parse', `refs/heads/box-solve/${id}-solver`])).toBe(before);
  }));

  // LB1: one text for a merged and a closed pull request, and accept takes no closed, unmerged one.
  it('a pull request closed without a merge: a new commit is pushed nowhere, and accept sends nothing', () => postedFixture(({ bare, id, repo, update, state }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    work(workspace);
    const first = submitTakenResult(id);
    const head = git(bare, ['rev-parse', `refs/heads/box-solve/${id}-solver`]);
    update({ prs: state().prs.map(pr => pr.number === first.pullRequest ? { ...pr, state: 'closed', merged: false } as typeof pr : pr) });
    work(workspace, 'after the close\n', 'After the close');
    expect(() => submitTakenResult(id)).toThrow(`pull request #${first.pullRequest} (https://github.com/owner/project/pull/${first.pullRequest}) is no longer open on GitHub, so nothing was pushed or opened; nothing changed`);
    expect(git(bare, ['rev-parse', `refs/heads/box-solve/${id}-solver`])).toBe(head);
    update({ account: 'owner' });
    const comments = state().comments.length;
    expect(() => acceptBounty(repo, id, first.pullRequest, head)).toThrow(`#${first.pullRequest} is closed; nothing was sent`);
    expect(state().comments).toHaveLength(comments);
  }));

  it('a merged pull request on a bounty closed with nothing accepted: the solver reads "closed, nothing accepted"', () => postedFixture(({ bare, id, update, state }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    work(workspace);
    const first = submitTakenResult(id);
    update({ prs: state().prs.map(pr => pr.number === first.pullRequest ? { ...pr, state: 'closed', merged: true, merged_at: '2026-12-26T00:00:00Z' } as typeof pr : pr),
      issues: state().issues.map(issue => ({ ...issue, state: 'closed' as const })) });
    listed(bare, id, { state: 'closed-none' });
    expect(attemptStatus(id)).toBe(`${id} closed, nothing accepted`);
  }));

  it('two teammates with push access: each has its own branch and pull request, and a second submit updates only its own', () => postedFixture(({ bare, id, update, state, scratch }) => {
    update({ account: 'solver' });
    const first1 = takeIt(bare, id);
    update({ account: 'solver1', prAuthor: 'solver1' });
    work(first1);
    const first = submitTakenResult(id);
    expect(first.branch).toBe(`box-solve/${id}-solver1`);
    // The second teammate takes the same bounty on their own computer: another home folder.
    const restore = scratchHome('bt115-submit-teammate');
    let second1 = '';
    try {
      update({ account: 'solver' });
      second1 = takeIt(bare, id);
      update({ account: 'solver2', prAuthor: 'solver2' });
      work(second1, 'teammate fix\n', 'Teammate fix');
      const second = submitTakenResult(id);
      expect(second.branch).toBe(`box-solve/${id}-solver2`);
      expect(second.pullRequest).not.toBe(first.pullRequest);
      // The second teammate's next submit updates their own pull request and branch.
      work(second1, 'teammate again\n', 'Teammate again');
      expect(submitTakenResult(id).text.startsWith(`Updated: #${second.pullRequest} `)).toBe(true);
      expect(git(bare, ['rev-parse', `refs/heads/box-solve/${id}-solver2`])).toBe(git(second1, ['rev-parse', 'HEAD']));
    } finally { restore(); }
    // Back on the first computer: the next submit updates only the first teammate's branch.
    update({ account: 'solver1', prAuthor: 'solver1' });
    work(first1, 'solver1 again\n', 'Solver1 again');
    expect(submitTakenResult(id).text.startsWith(`Updated: #${first.pullRequest} `)).toBe(true);
    expect(git(bare, ['rev-parse', `refs/heads/box-solve/${id}-solver1`])).toBe(git(first1, ['rev-parse', 'HEAD']));
    const attempts = state().prs.filter(pr => pr.headRef?.startsWith(`box-solve/${id}`)).map(pr => [pr.headRef, pr.user.login]);
    expect(attempts).toEqual([[`box-solve/${id}-solver1`, 'solver1'], [`box-solve/${id}-solver2`, 'solver2']]);
  }));

  it('an attempt the older tool pushed into the repository, with this account\'s own open pull request, keeps box-solve/<id>', () => postedFixture(({ bare, id, update, state }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    update({ account: 'solver1' });
    work(workspace);
    git(workspace, ['push', '--quiet', 'origin', `HEAD:refs/heads/box-solve/${id}`]);
    update({ prs: [...state().prs, { number: 900, user: { login: 'Solver1' }, base: { ref: `box-bounty/${id}`, repo: { full_name: 'owner/project' } }, head: { sha: '0'.repeat(40) },
      files: [{ filename: 'app.txt' }], body: 'My own words.', draft: false, state: 'open', headRef: `box-solve/${id}`, title: 'Attempt on bounty', html_url: 'https://github.com/owner/project/pull/900', node_id: 'PR_900' } as unknown as GhState['prs'][number]] });
    const result = submitTakenResult(id);
    expect(result).toMatchObject({ branch: `box-solve/${id}`, pullRequest: 900 });
    expect(state().prs.filter(pr => pr.headRef?.startsWith(`box-solve/${id}`))).toHaveLength(1);
  }));

  it('a create GitHub refuses for another reason is thrown at once with its own reason, and a later submit ends with one branch and one pull request', () => postedFixture(({ bare, id, update, state }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    update({ account: 'solver1' });
    work(workspace);
    update({ refusePulls: { message: 'Validation Failed', errors: [{ code: 'custom', message: 'Pull requests are limited to collaborators here' }] } });
    const pauses: number[] = [];
    setSubmitPauseForTests(seconds => pauses.push(seconds));
    let refusal: unknown = null;
    try { submitTakenResult(id); } catch (error) { refusal = error; } finally { setSubmitPauseForTests(() => undefined); }
    expect(refusal).toMatchObject({ reason: 'github-rejected', message: expect.stringContaining('Pull requests are limited to collaborators here') });
    expect(pauses).toEqual([]);
    expect(state().prs.filter(pr => pr.headRef?.startsWith(`box-solve/${id}`))).toHaveLength(0);
    expect(git(bare, ['rev-parse', `refs/heads/box-solve/${id}-solver1`])).toBe(git(workspace, ['rev-parse', 'HEAD']));
    update({ refusePulls: undefined });
    const again = submitTakenResult(id);
    expect(again.branch).toBe(`box-solve/${id}-solver1`);
    expect(state().prs.filter(pr => pr.headRef?.startsWith(`box-solve/${id}`))).toHaveLength(1);
  }));

  it('a branch with commits this folder does not have is refused as branch-moved, and nothing is pushed over it', () => postedFixture(({ bare, id, scratch, update }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    work(workspace);
    submitTakenResult(id);
    // Someone else pushed a commit to the solver's branch from another clone.
    const other = join(scratch, 'other');
    git(scratch, ['clone', '--quiet', '--branch', `box-solve/${id}-solver`, bare, other]);
    writeFileSync(join(other, 'notes.txt'), 'from elsewhere\n');
    git(other, ['add', 'notes.txt']);
    git(other, ['commit', '-qm', 'From elsewhere']);
    git(other, ['push', '--quiet', 'origin', `HEAD:refs/heads/box-solve/${id}-solver`]);
    const theirs = git(bare, ['rev-parse', `refs/heads/box-solve/${id}-solver`]);
    work(workspace, 'fixed twice\n', 'Fix twice');
    expect(() => submitTakenResult(id)).toThrow(expect.objectContaining({ reason: 'branch-moved', message: expect.stringContaining('has 1 commit(s) this folder does not have') }));
    expect(git(bare, ['rev-parse', `refs/heads/box-solve/${id}-solver`])).toBe(theirs);
  }));

  it('the bounty closed meanwhile is refused as bounty-not-open, and nothing is sent', () => postedFixture(({ bare, id, state, update }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    work(workspace);
    listed(bare, id, { state: 'closed-none' });
    const before = state().calls.length;
    expect(() => submitTakenResult(id)).toThrow(expect.objectContaining({ reason: 'bounty-not-open' }));
    expect(state().calls.slice(before).filter(call => call.join(' ').includes('/forks') || call.join(' ').includes('/pulls'))).toEqual([]);
    expect(git(bare, ['for-each-ref', '--format=%(refname)', 'refs/heads/box-solve/'])).toBe('');
  }));

  it('no commit that changes a file: nothing-to-submit; uncommitted changes: refused, and uncommitted changes are refused', () => postedFixture(({ bare, id, state, update }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    expect(() => submitTakenResult(id)).toThrow(expect.objectContaining({ reason: 'nothing-to-submit' }));
    work(workspace);
    writeFileSync(join(workspace, 'app.txt'), 'not committed\n');
    expect(() => submitTakenResult(id)).toThrow(expect.objectContaining({ reason: 'uncommitted-changes', message: expect.stringContaining('has uncommitted changes') }));
    expect(attemptsOf(state, id)).toHaveLength(0);
    expect(git(bare, ['for-each-ref', '--format=%(refname)', 'refs/heads/box-solve/'])).toBe('');
  }));

  it('the older tool\'s draft: submit marks it ready and keeps the description it has', () => postedFixture(({ bare, id, update, state }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    work(workspace);
    update({ account: 'solver' });
    git(workspace, ['push', '--quiet', 'origin', `HEAD:refs/heads/box-solve/${id}`]);
    update({ prs: [...state().prs, { number: 900, user: { login: 'solver' }, base: { ref: `box-bounty/${id}`, repo: { full_name: 'owner/project' } }, head: { sha: '0'.repeat(40) },
      files: [{ filename: 'app.txt' }], body: 'My own words.', draft: true, state: 'open', headRef: `box-solve/${id}`, title: 'Attempt on bounty', html_url: 'https://github.com/owner/project/pull/900', node_id: 'PR_900' } as unknown as GhState['prs'][number]] });
    const result = submitTakenResult(id);
    // An open pull request was already there and nothing was pushed, so the heading says so.
    expect(result.text.startsWith('Already submitted: #900 ')).toBe(true);
    const pr = state().prs.find(entry => entry.number === 900)!;
    expect(pr).toMatchObject({ draft: false, body: 'My own words.', title: 'Attempt on bounty' });
    expect(attemptStatus(id)).toContain(`${id} submitted #900`);
  }));

  it('status before submit says the attempt is in progress in its folder; GitHub is read for the issue only, and nothing is written', () => postedFixture(({ bare, id, state, update }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    const before = state().calls.length;
    expect(attemptStatus(id)).toBe(`${id} in progress in ${workspace}`);
    // BT117: the issue is read on GitHub (a read), and no request writes anything.
    const made = state().calls.slice(before).map(call => call.join(' '));
    expect(made.filter(call => /--method|-X|POST|PATCH|PUT|DELETE/.test(call))).toEqual([]);
    expect(made.some(call => call.includes('repos/owner/project/issues/1'))).toBe(true);
  }));

  it('the bounty\'s title is one line, the board\'s escape applies, and 256 characters at most; a mention, a link or a closing word in it adds nothing to the body', () => postedFixture(({ bare, id, state, update }) => {
    update({ account: 'solver' });
    const hostile = 'Fix <b> @someone fixes #3\n## Injected [link](https://evil.example)\r\n';
    const workspace = takeIt(bare, id, { poster_says: { title: hostile } });
    work(workspace);
    submitTakenResult(id);
    const pr = attemptsOf(state, id)[0]! as unknown as { title: string; body: string };
    expect(pr.title).toBe('Solution: Fix &lt;b> @someone fixes #3 ## Injected [link](https://evil.example)');
    expect(pr.title.includes('\n')).toBe(false);
    expect(pr.body).toBe(bodyOf(board, id, 'solver'));
    const long = pullRequestText(id, { repository: 'owner/project', bountyBranch: `box-bounty/${id}`, reward: 45, paysOnMerge: true, owner: 'owner', open: true, title: 'x'.repeat(400), issueNumber: 61, accepted: null }, 'solver1', board);
    expect(long.title.length).toBe(256);
    expect(long.title.startsWith('Solution: xxx')).toBe(true);
  }));

  it('a bounty with no reward: the first line says so, and there is no owed line', () => {
    const text = pullRequestText('bt-0123456789ab', { repository: 'owner/project', bountyBranch: 'box-bounty/bt-0123456789ab', reward: 0, paysOnMerge: true, owner: 'owner', open: true, title: 'T', issueNumber: 7, accepted: null }, 'solver1', board);
    expect(text.body).toBe(`For the bounty in #7.\n\n[See the bounty on Omakase Box](${board}/b/bt-0123456789ab/)`);
    expect(text.title).toBe('Solution: T');
  });

  it('a board answer with no issue number is refused, nothing is sent', () => postedFixture(({ bare, id, state, update }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    work(workspace);
    listed(bare, id, { issue_number: undefined });
    expect(() => submitTakenResult(id)).toThrow(expect.objectContaining({ reason: 'board-unread' }));
    expect(attemptsOf(state, id)).toHaveLength(0);
  }));
});
