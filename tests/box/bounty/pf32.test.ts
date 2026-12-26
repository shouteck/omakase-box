// PF32: `take` on a bounty an owner listed from the board on an existing issue. Against the stand-in GitHub (a bare
// remote) and PF5's stand-in board: the clone is the default branch, the draft is against it, and its description closes
// the issue, so GitHub links it and the board reads it as this bounty's.
import { setBoardAddress } from './owner-settings.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { submitTaken, takeBounty } from '../../../packages/box-bounty/index.js';
import { postedFixture } from './github-fixture.js';
import { git, runRoot } from './support.js';
import { scratchHomePerTest } from './scratch-home.js';
scratchHomePerTest('pf32');

const STANDIN = fileURLToPath(new URL('./board-standin.cjs', import.meta.url));
let folder: string;
let board: string;
let server: ChildProcess;
const routes = (next: Record<string, { status: number; body: unknown }>) => writeFileSync(join(folder, 'routes.json'), JSON.stringify(next));

beforeAll(async () => {
  folder = runRoot('pf32-board');
  mkdirSync(folder, { recursive: true });
  server = spawn(process.execPath, [STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
});
afterAll(() => { server.kill(); });
beforeEach(() => { writeFileSync(join(folder, 'requests.jsonl'), ''); routes({}); });

describe('take on a listed bounty', { timeout: 120000 }, () => {
  it('take clones the default branch into a folder and writes nothing; submit opens the pull request against it, closing the issue', () => postedFixture(({ bare, id, state, update }) => {
    setBoardAddress(board);
    // The listed issue is open on GitHub (BT117: submit reads it before it pushes).
    update({ issues: [...state().issues, { number: 7, html_url: 'https://github.com/owner/project/issues/7', title: 'Fix the parser', body: 'The parser rejects x.', state: 'open', user: { login: 'owner' } }] });
    
    // The fixture's repository has one branch; it stands for the default branch the board names.
    const main = `box-bounty/${id}`;
    const head = git(bare, ['rev-parse', `refs/heads/${main}`]);
    routes({ [`/bounties/${id}.json`]: { status: 200, body: { bounty: { id, poster_says: { title: 'Fix the parser' }, state: 'open', way_in: 'listed', reward: { amount: 45 }, pays_on_merge: false, owner: { login: 'owner' }, repository: { name: 'owner/project' }, links: { issue: 'https://github.com/owner/project/issues/7' }, answer: { branch: main, base_commit: 'c'.repeat(40), pull_request_base: main, closes_issue: 'Fixes #7' } } } } });
    const before = state().prs.length;
    const result = takeBounty(id);
    expect(result.kind).toBe('taken');
    if (result.kind !== 'taken') return;
    // BT115: take writes nothing to GitHub; the folder is the default branch's head.
    expect(state().prs).toHaveLength(before);
    const workspace = result.taken.workspace!;
    expect(git(workspace, ['rev-parse', 'HEAD'])).toBe(head);
    expect(git(bare, ['for-each-ref', '--format=%(refname)', 'refs/heads/box-solve/'])).toBe('');
    writeFileSync(join(workspace, 'app.txt'), 'fixed\n');
    git(workspace, ['add', 'app.txt']);
    git(workspace, ['commit', '-q', '-m', 'Fix app.txt']);
    expect(submitTaken(id).startsWith('Submitted: #')).toBe(true);
    // The pull request is against the default branch, and its description ends with the closing line.
    const pr = state().prs.at(-1)!;
    expect(pr).toMatchObject({ draft: false, base: { ref: main } });
    expect(pr.body).toMatch(/\n\nFixes #7$/);
    expect(pr.body).not.toContain('Made with omakase-box');
  }));

  it('a posted bounty still needs its bounty branch: an answer naming another branch without closing an issue is refused', () => postedFixture(({ id }) => {
    setBoardAddress(board);
    
    routes({ [`/bounties/${id}.json`]: { status: 200, body: { bounty: { id, state: 'open', reward: { amount: 45 }, pays_on_merge: false, owner: { login: 'owner' }, repository: { name: 'owner/project' }, answer: { branch: 'main', base_commit: 'c'.repeat(40) } } } } });
    expect(() => takeBounty(id)).toThrow(expect.objectContaining({ reason: 'board-unread' }));
  }));
});
