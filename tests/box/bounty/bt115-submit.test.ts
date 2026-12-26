// BT115: `submit` pushes the solver's commits and opens one pull request, ready for review. Every refusal comes before a
// write; a stop after the fork, after the push or after the pull request is finished by running submit again, and the
// end state has one fork, one branch and one pull request. Against the stand-in GitHub (its requests are counted) and the
// stand-in board for the bounty's public answer.
import { setBoardAddress } from './owner-settings.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attemptStatus, loadTaken, submitTakenResult, takeBounty } from '../../../packages/box-bounty/index.js';
import { pullRequestText, setSubmitPauseForTests } from '../../../packages/box-bounty/attempt.js';
import { saveTaken, type Taken } from '../../../packages/box-bounty/take.js';
import { postedFixture, type GhState } from './github-fixture.js';
import { git, runRoot } from './support.js';
import { scratchHomePerTest } from './scratch-home.js';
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
  const bounty = { id, poster_says: { title: 'Fix the parser' }, state: 'open', reward: { amount: 45 }, pays_on_merge: true, owner: { login: 'owner' }, repository: { name: 'owner/project' },
    issue_number: 1, answer: { branch: `box-bounty/${id}`, base_commit: base }, ...over };
  writeFileSync(join(folder, 'routes.json'), JSON.stringify({ [`/bounties/${id}.json`]: { status: 200, body: { bounty } } }));
  setBoardAddress(board);
  return base;
}
/** A taken bounty: the folder, and the record's workspace. */
function takeIt(bare: string, id: string, over: Bounty = {}): string {
  listed(bare, id, over);
  const result = takeBounty(id);
  if (result.kind !== 'taken') throw new Error('not taken');
  return result.taken.workspace!;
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
  reward > 0 ? `For the **$${reward}** bounty in #${issue}.` : `For the bounty in #${issue}.`,
  ...(reward > 0 ? [`Merging or accepting this means @${login} is owed the $${reward}.`] : []),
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
    expect(result.text).toBe(`Submitted: #${pulls[0]!.number} https://github.com/owner/project/pull/${pulls[0]!.number}\nnext: omakase-box status ${id}`);
    expect(loadTaken(id)).toMatchObject({ stage: 'submitted', target: 'solver1/project', pullRequest: { number: pulls[0]!.number } });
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

  it('a stop after the pull request, before the record is saved, is finished without a second pull request', () => postedFixture(({ bare, id, state, update }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    work(workspace);
    const first = submitTakenResult(id);
    const taken = loadTaken(id)!;
    saveTaken({ ...taken, stage: 'taken', pullRequest: undefined } as unknown as Taken);
    const again = submitTakenResult(id);
    expect(again.pullRequest).toBe(first.pullRequest);
    expect(attemptsOf(state, id)).toHaveLength(1);
    expect(loadTaken(id)).toMatchObject({ stage: 'submitted' });
  }));

  it('a second submit with new commits pushes them to the same pull request and says Updated', () => postedFixture(({ bare, id, state, update }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    work(workspace);
    const first = submitTakenResult(id);
    work(workspace, 'fixed again\n', 'Fix it again');
    const second = submitTakenResult(id);
    expect(second.text.startsWith(`Updated: #${first.pullRequest} https://github.com/owner/project/pull/${first.pullRequest}\n`)).toBe(true);
    expect(attemptsOf(state, id)).toHaveLength(1);
    expect(git(bare, ['rev-parse', `refs/heads/box-solve/${id}-solver`])).toBe(git(workspace, ['rev-parse', 'HEAD']));
  }));

  it('a second submit with nothing new says Already submitted, with the same pull request', () => postedFixture(({ bare, id, update }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    work(workspace);
    const first = submitTakenResult(id);
    const again = submitTakenResult(id);
    expect(again.text.startsWith(`Already submitted: #${first.pullRequest} `)).toBe(true);
    expect(again.text.split('\n').at(-1)).toBe(`next: omakase-box status ${id}`);
  }));

  it('a pull request already merged or closed: a new commit is refused by name before anything is pushed', () => postedFixture(({ bare, id, update, state }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    work(workspace);
    const first = submitTakenResult(id);
    update({ prs: state().prs.map(pr => pr.number === first.pullRequest ? { ...pr, state: 'closed', merged: true, merged_at: '2026-12-26T00:00:00Z' } as typeof pr : pr) });
    const before = git(bare, ['rev-parse', `refs/heads/box-solve/${id}-solver`]);
    work(workspace, 'after the merge\n', 'After the merge');
    expect(() => submitTakenResult(id)).toThrow(`pull request #${first.pullRequest} from box-solve/${id}-solver is merged on GitHub, so nothing was pushed or opened; nothing changed; next: omakase-box status ${id}`);
    expect(git(bare, ['rev-parse', `refs/heads/box-solve/${id}-solver`])).toBe(before);
    expect(loadTaken(id)).toMatchObject({ stage: 'submitted', pullRequest: { number: first.pullRequest } });
  }));

  it('two teammates with push access: each has its own branch and pull request, and a second submit updates only its own', () => postedFixture(({ bare, id, update, state, scratch }) => {
    update({ account: 'solver' });
    const first1 = takeIt(bare, id);
    update({ account: 'solver1', prAuthor: 'solver1' });
    work(first1);
    const first = submitTakenResult(id);
    expect(first.branch).toBe(`box-solve/${id}-solver1`);
    // The second teammate takes the same bounty on their own folder: the record points there, as a take does.
    const second1 = join(scratch, 'teammate2');
    git(scratch, ['clone', '--quiet', '--branch', `box-bounty/${id}`, bare, second1]);
    git(second1, ['checkout', '--quiet', '-b', `box-solve/${id}`]);
    git(second1, ['config', 'user.email', 'solver2@example.com']);
    git(second1, ['config', 'user.name', 'solver2']);
    const { target: _target, pullRequest: _pull, ...rest } = loadTaken(id)!;
    saveTaken({ ...rest, workspace: second1, stage: 'taken', branch: `box-solve/${id}` });
    update({ account: 'solver2', prAuthor: 'solver2' });
    work(second1, 'teammate fix\n', 'Teammate fix');
    const second = submitTakenResult(id);
    expect(second.branch).toBe(`box-solve/${id}-solver2`);
    expect(second.pullRequest).not.toBe(first.pullRequest);
    const attempts = () => state().prs.filter(pr => pr.headRef?.startsWith(`box-solve/${id}`)).map(pr => [pr.headRef, pr.user.login, pr.number]);
    expect(attempts()).toEqual([[`box-solve/${id}-solver1`, 'solver1', first.pullRequest], [`box-solve/${id}-solver2`, 'solver2', second.pullRequest]]);
    // The second teammate's next submit updates their own pull request and branch.
    work(second1, 'teammate again\n', 'Teammate again');
    expect(submitTakenResult(id).text.startsWith(`Updated: #${second.pullRequest} `)).toBe(true);
    expect(git(bare, ['rev-parse', `refs/heads/box-solve/${id}-solver2`])).toBe(git(second1, ['rev-parse', 'HEAD']));
    // The first teammate's record is put back: their next submit updates only their own branch.
    saveTaken({ ...loadTaken(id)!, workspace: first1, branch: first.branch as string, target: first.target as string, pullRequest: { number: first.pullRequest, url: first.url } });
    update({ account: 'solver1', prAuthor: 'solver1' });
    work(first1, 'solver1 again\n', 'Solver1 again');
    expect(submitTakenResult(id).text.startsWith(`Updated: #${first.pullRequest} `)).toBe(true);
    expect(git(bare, ['rev-parse', `refs/heads/box-solve/${id}-solver1`])).toBe(git(first1, ['rev-parse', 'HEAD']));
    expect(attempts()).toHaveLength(2);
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
    expect(loadTaken(id)).toMatchObject({ branch: `box-solve/${id}`, pullRequest: { number: 900 } });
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

  it('a commit with a secret is refused by the scan before any fork, push or pull request', () => postedFixture(({ bare, id, update, state, scratch }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    update({ push: false, account: 'solver1' });
    git(scratch, ['init', '--quiet', '--bare', fork(scratch)]);
    work(workspace, 'const key = "' + 'AKIA' + 'IOSFODNN7EXAMPLE' + '";\n', 'Add the key');
    const before = state().calls.length;
    expect(() => submitTakenResult(id)).toThrow(expect.objectContaining({ reason: 'submit-held' }));
    expect(state().calls.slice(before)).toEqual([]);
    expect(git(fork(scratch), ['for-each-ref', '--format=%(refname)'])).toBe('');
    expect(attemptsOf(state, id)).toHaveLength(0);
    const message = (() => { try { submitTakenResult(id); return ''; } catch (error) { return String((error as Error).message); } })();
    expect(message).not.toContain('already pushed');
    expect(message).toContain('nothing was sent');
  }));

  it('no commit that changes a file: nothing-to-submit; uncommitted changes: refused, and the commit or discard is named', () => postedFixture(({ bare, id, state, update }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    expect(() => submitTakenResult(id)).toThrow(expect.objectContaining({ reason: 'nothing-to-submit' }));
    work(workspace);
    writeFileSync(join(workspace, 'app.txt'), 'not committed\n');
    expect(() => submitTakenResult(id)).toThrow(expect.objectContaining({ reason: 'uncommitted-changes', message: expect.stringContaining('commit or discard them first') }));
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
    saveTaken({ ...loadTaken(id)!, stage: 'taken', target: 'owner/project', pullRequest: { number: 900, url: 'https://github.com/owner/project/pull/900' } });
    const result = submitTakenResult(id);
    expect(result.text.startsWith('Submitted: #900 ')).toBe(true);
    const pr = state().prs.find(entry => entry.number === 900)!;
    expect(pr).toMatchObject({ draft: false, body: 'My own words.', title: 'Attempt on bounty' });
    expect(attemptStatus(id)).toContain(`${id} submitted #900`);
  }));

  it('status before submit says the attempt is in progress in its folder; GitHub is read for the issue only, and nothing is written', () => postedFixture(({ bare, id, state, update }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    const before = state().calls.length;
    expect(attemptStatus(id)).toBe(`${id} in progress in ${workspace}; next: omakase-box submit ${id}`);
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
    const long = pullRequestText(id, { repository: 'owner/project', bountyBranch: `box-bounty/${id}`, baseCommit: 'a'.repeat(40), reward: 45, paysOnMerge: true, owner: 'owner', open: true, title: 'x'.repeat(400), issueNumber: 61, closesIssue: null }, 'solver1', board);
    expect(long.title.length).toBe(256);
    expect(long.title.startsWith('Solution: xxx')).toBe(true);
  }));

  it('a bounty with no reward: the first line says so, and there is no owed line', () => {
    const text = pullRequestText('bt-0123456789ab', { repository: 'owner/project', bountyBranch: 'box-bounty/bt-0123456789ab', baseCommit: 'a'.repeat(40), reward: 0, paysOnMerge: true, owner: 'owner', open: true, title: 'T', issueNumber: 7, closesIssue: null }, 'solver1', board);
    expect(text.body).toBe(`For the bounty in #7.\n\n[See the bounty on Omakase Box](${board}/b/bt-0123456789ab/)`);
    expect(text.title).toBe('Solution: T');
  });

  it('a bounty listed on an existing issue keeps its closing line after the third paragraph', () => {
    const text = pullRequestText('bt-0123456789ab', { repository: 'owner/project', bountyBranch: 'main', baseCommit: 'a'.repeat(40), reward: 5, paysOnMerge: true, owner: 'owner', open: true, title: 'T', issueNumber: 3, closesIssue: 'Fixes #3' }, 'solver1', board);
    expect(text.body.split('\n\n').at(-1)).toBe('Fixes #3');
    expect(text.body.split('\n\n').at(-2)).toBe(`[See the bounty on Omakase Box](${board}/b/bt-0123456789ab/)`);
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
