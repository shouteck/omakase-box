// BT115: `take` writes nothing to GitHub. It reads the bounty from the board, clones the bounty branch into a new folder
// (a public clone, in Git's foreign mode) and makes the local branch box-solve/<id> there. Against the stand-in GitHub,
// every request the stand-in receives is kept: a take only reads, so a request that names a method is a write by mistake.
import { setBoardAddress } from './test-env.js';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, type ChildProcess } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadTaken, takeBounty } from '../../../packages/box-bounty/index.js';
import { postedFixture } from './github-fixture.js';
import { git, runRoot } from './support.js';
import { scratchHomePerTest } from './scratch-home.js';
scratchHomePerTest('bt115-take');

const STANDIN = fileURLToPath(new URL('./board-standin.cjs', import.meta.url));
let folder: string;
let board: string;
let server: ChildProcess;

beforeAll(async () => {
  folder = runRoot('bt115-take-board');
  mkdirSync(folder, { recursive: true });
  server = spawn(process.execPath, [STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
});
afterAll(() => { server.kill(); });

/** The board lists the posted bounty as it stands on the bare remote; the take reads the board for it. */
function listed(bare: string, id: string, over: Record<string, unknown> = {}): string {
  const base = git(bare, ['rev-parse', `refs/heads/box-bounty/${id}`]);
  const bounty = { id, poster_says: { title: 'Fix the parser' }, state: 'open', reward: { amount: 45 }, automatic_payment: true, poster: 'owner', repository: { name: 'owner/project' },
    issue_number: 1, answer: { branch: `box-bounty/${id}`, base_commit: base }, ...over };
  writeFileSync(join(folder, 'routes.json'), JSON.stringify({ [`/bounties/${id}.json`]: { status: 200, body: { bounty } } }));
  setBoardAddress(board);
  return base;
}
// The waiting pull request is another account's: the signed-in one has none to continue.
const OTHERS = { prAuthor: 'someone' };
const writes = (calls: string[][]): string[] => calls.filter(call => call.includes('--method')).map(call => call.join(' '));

describe('take writes nothing to GitHub (BT115)', { timeout: 120000 }, () => {
  it('a repository the solver can push to: one folder on box-solve/<id> at the bounty commit; nothing is written to GitHub', () => postedFixture(({ bare, id, state }) => {
    const base = listed(bare, id);
    const before = state().calls.length;
    const pulls = state().prs.length;
    const result = takeBounty(id);
    expect(result.kind).toBe('taken');
    expect(writes(state().calls.slice(before))).toEqual([]);
    expect(state().prs).toHaveLength(pulls);
    expect(git(bare, ['for-each-ref', '--format=%(refname)', 'refs/heads/box-solve/'])).toBe('');
    if (result.kind !== 'taken') return;
    const workspace = result.workspace;
    expect(git(workspace, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe(`box-solve/${id}`);
    expect(git(workspace, ['rev-parse', 'HEAD'])).toBe(base);
    expect(git(workspace, ['status', '--porcelain'])).toBe('');
    expect(JSON.parse(readFileSync(join(workspace, '.git', 'omakase-box', 'take.json'), 'utf8'))).toEqual({ id, repository: 'owner/project', baseCommit: base, issue: 1, poster: 'owner' });
    expect(loadTaken(id)).toEqual({ id, repository: 'owner/project', baseCommit: base, issue: 1, poster: 'owner', workspace });
  }, OTHERS));

  it('prints exactly the four lines: Taken, Folder, the protective sentence, and the next step', () => postedFixture(({ bare, id }) => {
    listed(bare, id);
    const result = takeBounty(id);
    if (result.kind !== 'taken') throw new Error('not taken');
    expect(result.lines).toEqual([
      `Taken: ${id}`,
      `Folder: ${result.workspace}`,
      'This is a stranger\'s code. Work only in this folder, with no credentials in reach.',
      `next: commit your work there, then omakase-box submit ${id}`
    ]);
  }, OTHERS));

  it('a repository the solver cannot push to: still no fork, and no write to GitHub', () => postedFixture(({ bare, id, update, state, scratch }) => {
    listed(bare, id);
    update({ push: false, account: 'solver1' });
    git(scratch, ['init', '--quiet', '--bare', join(scratch, 'fork.git')]);
    const before = state().calls.length;
    takeBounty(id);
    expect(writes(state().calls.slice(before))).toEqual([]);
    expect(state().forked).toBeUndefined();
    expect(git(join(scratch, 'fork.git'), ['for-each-ref', '--format=%(refname)'])).toBe('');
  }, OTHERS));

  it('taking again while the folder exists refuses already-taken and names the folder; a folder that is gone is taken again', () => postedFixture(({ bare, id }) => {
    listed(bare, id);
    const first = takeBounty(id);
    if (first.kind !== 'taken') throw new Error('not taken');
    expect(() => takeBounty(id)).toThrow(expect.objectContaining({ reason: 'already-taken', message: expect.stringContaining(first.workspace) }));
    rmSync(first.workspace, { recursive: true, force: true });
    expect(existsSync(first.workspace)).toBe(false);
    const again = takeBounty(id);
    expect(again.kind).toBe('taken');
    if (again.kind === 'taken') expect(existsSync(again.workspace)).toBe(true);
  }, OTHERS));

  it('the take is at the branch\'s present tip, whatever commit the board\'s answer names', () => postedFixture(({ bare, id }) => {
    listed(bare, id, { answer: { branch: `box-bounty/${id}`, base_commit: 'b'.repeat(40) } });
    takeBounty(id);
    expect(loadTaken(id)?.baseCommit).toBe(git(bare, ['rev-parse', `refs/heads/box-bounty/${id}`]));
  }, OTHERS));
});
