// BT115: `take` writes nothing to GitHub. It reads the bounty from the board, clones the bounty branch into a new folder
// (a public clone, in Git's foreign mode) and makes the local branch box-solve/<id> there. Against the stand-in GitHub,
// every request the stand-in receives is counted: a take makes none, so a count that moves is a write or a read by mistake.
import { setBoardAddress } from './owner-settings.js';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, type ChildProcess } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeTaken, loadTaken, previewTake, takeBounty } from '../../../packages/box-bounty/index.js';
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
  const bounty = { id, poster_says: { title: 'Fix the parser' }, state: 'open', reward: { amount: 45 }, pays_on_merge: true, owner: { login: 'owner' }, repository: { name: 'owner/project' },
    answer: { branch: `box-bounty/${id}`, base_commit: base }, ...over };
  writeFileSync(join(folder, 'routes.json'), JSON.stringify({ [`/bounties/${id}.json`]: { status: 200, body: { bounty } } }));
  setBoardAddress(board);
  return base;
}
const githubCalls = (calls: string[][]): string[] => calls.map(call => call.join(' '));

describe('take writes nothing to GitHub (BT115)', { timeout: 120000 }, () => {
  it('a repository the solver can push to: one folder on box-solve/<id> at the bounty commit; no request reaches GitHub', () => postedFixture(({ bare, id, state }) => {
    const base = listed(bare, id);
    const before = state().calls.length;
    const pulls = state().prs.length;
    const result = takeBounty(id);
    expect(result.kind).toBe('taken');
    expect(githubCalls(state().calls.slice(before))).toEqual([]);
    expect(state().prs).toHaveLength(pulls);
    expect(git(bare, ['for-each-ref', '--format=%(refname)', 'refs/heads/box-solve/'])).toBe('');
    if (result.kind !== 'taken') return;
    const workspace = result.taken.workspace!;
    expect(git(workspace, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe(`box-solve/${id}`);
    expect(git(workspace, ['rev-parse', 'HEAD'])).toBe(base);
    expect(git(workspace, ['status', '--porcelain'])).toBe('');
    expect(loadTaken(id)).toMatchObject({ stage: 'taken', branch: `box-solve/${id}`, bountyBranch: `box-bounty/${id}`, baseCommit: base, workspace });
    expect(loadTaken(id)).not.toHaveProperty('pullRequest');
  }));

  it('prints exactly the four lines: Taken, Folder, the protective sentence, and the next step', () => postedFixture(({ bare, id }) => {
    listed(bare, id);
    const result = takeBounty(id);
    if (result.kind !== 'taken') throw new Error('not taken');
    expect(result.lines).toEqual([
      `Taken: ${id}`,
      `Folder: ${result.taken.workspace}`,
      'This is a stranger\'s code. Work only in this folder, with no credentials in reach.',
      `next: commit your work there, then omakase-box submit ${id}`
    ]);
  }));

  it('a repository the solver cannot push to: still no fork, and no request for one', () => postedFixture(({ bare, id, update, state, scratch }) => {
    listed(bare, id);
    update({ push: false, account: 'solver1' });
    git(scratch, ['init', '--quiet', '--bare', join(scratch, 'fork.git')]);
    const before = state().calls.length;
    takeBounty(id);
    expect(githubCalls(state().calls.slice(before))).toEqual([]);
    expect(state().forked).toBeUndefined();
    expect(git(join(scratch, 'fork.git'), ['for-each-ref', '--format=%(refname)'])).toBe('');
  }));

  it('taking again while the folder exists refuses already-taken and names the folder; a folder that is gone is taken again', () => postedFixture(({ bare, id }) => {
    listed(bare, id);
    const first = takeBounty(id);
    if (first.kind !== 'taken') throw new Error('not taken');
    expect(() => takeBounty(id)).toThrow(expect.objectContaining({ reason: 'already-taken', message: expect.stringContaining(first.taken.workspace!) }));
    rmSync(first.taken.workspace!, { recursive: true, force: true });
    expect(existsSync(first.taken.workspace!)).toBe(false);
    const again = takeBounty(id);
    expect(again.kind).toBe('taken');
    if (again.kind === 'taken') expect(existsSync(again.taken.workspace!)).toBe(true);
  }));

  it('close before submit forgets the take, writes nothing to GitHub, and leaves the folder', () => postedFixture(({ bare, id, state }) => {
    listed(bare, id);
    const result = takeBounty(id);
    if (result.kind !== 'taken') throw new Error('not taken');
    const before = state().calls.length;
    const pulls = state().prs.length;
    expect(closeTaken(id)).toBe(`Withdrawn: ${id}`);
    expect(githubCalls(state().calls.slice(before))).toEqual([]);
    expect(state().prs).toHaveLength(pulls);
    expect(loadTaken(id)?.stage).toBe('withdrawn');
    expect(existsSync(result.taken.workspace!)).toBe(true);
    expect(closeTaken(id)).toContain('already withdrawn');
  }));

  it('preview names the repository, branch, commit, folder and reward, says nothing is written to GitHub, and writes nothing', () => postedFixture(({ bare, id, state }) => {
    const base = listed(bare, id);
    const before = state().calls.length;
    const preview = previewTake(id);
    expect(preview.taken).toBe(false);
    expect(githubCalls(state().calls.slice(before))).toEqual([]);
    const text = preview.lines.join('\n');
    expect(text).toContain('repository: owner/project');
    expect(text).toContain(`branch: box-solve/${id}`);
    expect(text).toContain(`commit: ${base}`);
    expect(text).toContain(`folder: ${join(process.env['HOME']!, 'omakase-box', id)}`);
    expect(text).toContain('reward: $45');
    expect(text).toContain('nothing is written to GitHub.');
    expect(loadTaken(id)).toBeNull();
  }));

  it('a bounty whose branch moved since the board read is refused and no take is recorded', () => postedFixture(({ bare, id }) => {
    listed(bare, id, { answer: { branch: `box-bounty/${id}`, base_commit: 'b'.repeat(40) } });
    expect(() => takeBounty(id)).toThrow(expect.objectContaining({ reason: 'bounty-branch-moved' }));
    expect(loadTaken(id)).toBeNull();
  }));
});
