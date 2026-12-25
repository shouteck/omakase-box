import { setBoardAddress } from './owner-settings.js';
// BT109: a take that stopped halfway is finished, not begun again. Each stop is made by the stand-in GitHub failing at that
// step, or by a record that was never saved; the repeat take finds what is already on GitHub and creates only what is missing.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadTaken, takeBounty } from '../../../packages/box-bounty/index.js';
import { settingsDir } from '../../../packages/box-bounty/settings.js';
import { postedFixture, type GhState } from './github-fixture.js';
import { git, runRoot } from './support.js';

const STANDIN = fileURLToPath(new URL('./board-standin.cjs', import.meta.url));
let folder: string;
let board: string;
let server: ChildProcess;

beforeAll(async () => {
  folder = runRoot('bt109-take-board');
  mkdirSync(folder, { recursive: true });
  server = spawn(process.execPath, [STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
});
afterAll(() => { server.kill(); });

/** The board lists the posted bounty as it stands on the bare remote, and the take reads the board for it. */
function useBoard(bare: string, id: string): void {
  const base = git(bare, ['rev-parse', `refs/heads/box-bounty/${id}`]);
  const detail = { bounty: { id, state: 'open', reward: { amount: 45 }, pays_on_merge: true, owner: { login: 'owner' }, repository: { name: 'owner/project' },
    answer: { branch: `box-bounty/${id}`, base_commit: base }, solutions: { total: 0 }, payment: { state: 'nothing-owed' }, solution_list: [] } };
  writeFileSync(join(folder, 'routes.json'), JSON.stringify({ [`/bounties/${id}.json`]: { status: 200, body: detail } }));
  setBoardAddress(board);
}
const prsFor = (state: () => GhState, id: string) => state().prs.filter(pr => pr.headRef === `box-solve/${id}`);
const forkCalls = (state: () => GhState) => state().calls.filter(call => call.join(' ').includes('/forks')).length;
const fork = (scratch: string) => join(scratch, 'fork.git');

describe('take again after a stop (BT109)', { timeout: 120000 }, () => {
  it('a stop after the fork: the fork is there and nothing else; the next take pushes the branch, opens one draft, and makes no second fork', () => postedFixture(({ bare, id, scratch, state, update }) => {
    useBoard(bare, id);
    update({ push: false, account: 'solver1' });
    git(scratch, ['init', '--quiet', '--bare', fork(scratch)]);
    update({ forked: 'solver1/project' });
    const result = takeBounty(id);
    expect(forkCalls(state)).toBe(0);
    expect(prsFor(state, id)).toHaveLength(1);
    expect(git(fork(scratch), ['for-each-ref', '--format=%(refname)'])).toBe(`refs/heads/box-solve/${id}`);
    expect(result.lines).toContain('already on GitHub, used as they are: your fork solver1/project');
  }));

  it('a stop after the push: the branch is on the fork and no draft; the next take uses the branch as it is and opens the one draft', () => postedFixture(({ bare, id, scratch, state, update }) => {
    useBoard(bare, id);
    update({ push: false, account: 'solver1', failPulls: true });
    git(scratch, ['init', '--quiet', '--bare', fork(scratch)]);
    expect(() => takeBounty(id)).toThrow();
    const pushed = git(fork(scratch), ['rev-parse', `refs/heads/box-solve/${id}`]);
    expect(loadTaken(id)).toBeNull();
    expect(prsFor(state, id)).toHaveLength(0);
    update({ failPulls: false });
    const again = takeBounty(id);
    expect(git(fork(scratch), ['rev-parse', `refs/heads/box-solve/${id}`])).toBe(pushed);
    expect(prsFor(state, id)).toHaveLength(1);
    expect(forkCalls(state)).toBe(1);
    expect(again.lines.some(line => line.startsWith('already on GitHub, used as they are: your fork solver1/project, branch box-solve/'))).toBe(true);
  }));

  it('a stop after the pull request is opened, before the record is saved: the next take finds the draft, opens no second one, and saves the record', () => postedFixture(({ bare, id, scratch, state, update }) => {
    useBoard(bare, id);
    update({ push: false, account: 'solver1' });
    git(scratch, ['init', '--quiet', '--bare', fork(scratch)]);
    const first = takeBounty(id);
    const number = first.taken.pullRequest!.number;
    rmSync(join(settingsDir(), 'taken', `${id}.json`));
    expect(loadTaken(id)).toBeNull();
    const again = takeBounty(id);
    expect(again.taken.pullRequest!.number).toBe(number);
    expect(prsFor(state, id)).toHaveLength(1);
    expect(loadTaken(id)?.pullRequest?.number).toBe(number);
    expect(again.lines.some(line => line.startsWith('already on GitHub, used as they are:') && line.includes(`draft #${number}`))).toBe(true);
  }));
});
