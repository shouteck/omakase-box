// reads: packages/box-bounty/attempt.ts, tests/box/bounty/github-fixture.ts, tests/box/bounty/bt115-submit.test.ts
// BT108 (Part 1), kept under BT115: `submit` decides "nothing to submit" from Git alone, so a GitHub that lags cannot say it.
// After the push, submit asks GitHub to open the pull request and waits (SUBMIT_WAITS) before it says github-behind. The waits
// are replaced by a recorder; the stand-in GitHub counts its requests and can refuse the pull request create.
import { setBoardAddress } from './test-env.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { submitTakenResult, takeBounty } from '../../../packages/box-bounty/index.js';
import { SUBMIT_WAITS, setSubmitPauseForTests } from '../../../packages/box-bounty/attempt.js';
import { postedFixture, type GhState } from './github-fixture.js';
import { git, runRoot } from './support.js';
import { scratchHomePerTest } from './scratch-home.js';
scratchHomePerTest('bt108');

const STANDIN = fileURLToPath(new URL('./board-standin.cjs', import.meta.url));
let folder: string;
let board: string;
let server: ChildProcess;

beforeAll(async () => {
  folder = runRoot('bt108-lag-board');
  mkdirSync(folder, { recursive: true });
  server = spawn(process.execPath, [STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
});
afterAll(() => { server.kill(); });
afterEach(() => setSubmitPauseForTests(null));

/** Takes the posted bounty through the tool, the board's public answer stood in on this machine. */
function takeIt(bare: string, id: string): string {
  const base = git(bare, ['rev-parse', `refs/heads/box-bounty/${id}`]);
  writeFileSync(join(folder, 'routes.json'), JSON.stringify({ [`/bounties/${id}.json`]: { status: 200, body: { bounty: {
    id, poster_says: { title: 'Fix the parser' }, state: 'open', reward: { amount: 45 }, automatic_payment: true, poster: 'owner', repository: { name: 'owner/project' },
    issue_number: 1, answer: { branch: `box-bounty/${id}`, base_commit: base }
  } } } }));
  setBoardAddress(board);
  const result = takeBounty(id);
  if (result.kind !== 'taken') throw new Error('not taken');
  return result.workspace;
}
/** The solver's own commit, changing app.txt; nothing is pushed by it. */
function commit(workspace: string, id: string): void {
  writeFileSync(join(workspace, 'app.txt'), `fixed for ${id}\n`);
  git(workspace, ['add', 'app.txt']);
  git(workspace, ['commit', '-q', '-m', 'Fix the demo app']);
}
const callsSince = (state: () => GhState, from: number) => state().calls.slice(from);
const pullsOf = (state: () => GhState, id: string) => state().prs.filter(pr => pr.headRef?.startsWith(`box-solve/${id}`));

describe('BT108 under BT115: submit decides from Git, and waits for GitHub to open the pull request', { timeout: 120000 }, () => {
  it('SUBMIT_WAITS are 1, 2, 3 and 4 seconds', () => expect(SUBMIT_WAITS).toEqual([1, 2, 3, 4]));

  it('no commit that changes a file: nothing-to-submit at once, from Git, with no GitHub call', () => postedFixture(({ bare, id, state, update }) => {
    update({ account: 'solver' });
    takeIt(bare, id);
    const before = state().calls.length;
    expect(() => submitTakenResult(id)).toThrow(expect.objectContaining({ reason: 'nothing-to-submit' }));
    expect(callsSince(state, before)).toEqual([]);
    expect(pullsOf(state, id)).toHaveLength(0);
  }));

  it('pushed, and GitHub opens the pull request at once: submitted, and no wait', () => postedFixture(({ bare, id, state, update }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    commit(workspace, id);
    const pauses: number[] = [];
    setSubmitPauseForTests(seconds => pauses.push(seconds));
    expect(submitTakenResult(id).text.startsWith('Submitted: #')).toBe(true);
    expect(pauses).toEqual([]);
    expect(pullsOf(state, id)).toHaveLength(1);
  }));

  it('GitHub does not open the pull request after the four waits: github-behind, the branch is pushed, and no pull request is opened', () => postedFixture(({ bare, id, state, update }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    commit(workspace, id);
    const pauses: number[] = [];
    setSubmitPauseForTests(seconds => pauses.push(seconds));
    update({ failPulls: true });
    expect(() => submitTakenResult(id)).toThrow(expect.objectContaining({ reason: 'github-behind', message: expect.stringContaining('GitHub did not open the pull request') }));
    expect(pauses).toEqual(SUBMIT_WAITS);
    expect(pullsOf(state, id)).toHaveLength(0);
    expect(git(bare, ['rev-parse', `refs/heads/box-solve/${id}-solver`])).toBe(git(workspace, ['rev-parse', 'HEAD']));
  }));

  it('submit again after that stop finishes it: one pull request, and the branch is not pushed twice', () => postedFixture(({ bare, id, state, update }) => {
    update({ account: 'solver' });
    const workspace = takeIt(bare, id);
    commit(workspace, id);
    setSubmitPauseForTests(() => undefined);
    update({ failPulls: true });
    expect(() => submitTakenResult(id)).toThrow(expect.objectContaining({ reason: 'github-behind' }));
    update({ failPulls: false });
    expect(submitTakenResult(id).text.startsWith('Submitted: #')).toBe(true);
    expect(pullsOf(state, id)).toHaveLength(1);
    expect(git(bare, ['rev-parse', `refs/heads/box-solve/${id}-solver`])).toBe(git(workspace, ['rev-parse', 'HEAD']));
  }));
});
