// PC1: a bounty is always the commit it was posted with. The poster adds a commit to the bounty branch: `take`, `submit`,
// `look` and `accept` still work from the posted commit. Real local Git, the stand-in GitHub and the stand-in board.
import { setBoardAddress } from './test-env.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { acceptBounty, lookBounty, submitTakenResult, takeBounty } from '../../../packages/box-bounty/index.js';
import { workFolder } from '../../../packages/box-bounty/take.js';
import { mergeByHand } from './finish.js';
import { sharedPostedFixture } from './github-fixture.js';
import { git, runRoot } from './support.js';
import { scratchHome } from './scratch-home.js';

const STANDIN = fileURLToPath(new URL('./board-standin.cjs', import.meta.url));
let folder: string;
let board: string;
let server: ChildProcess;
let restoreHome: () => void;

beforeAll(async () => {
  restoreHome = scratchHome('pc1');
  folder = runRoot('pc1-board');
  mkdirSync(folder, { recursive: true });
  server = spawn(process.execPath, [STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
});
afterAll(() => { server.kill(); restoreHome(); });

/** The board lists the bounty with the commit it was posted with. */
function listed(id: string, base: string): void {
  const bounty = { id, poster_says: { title: 'Fix the parser' }, state: 'open', reward: { amount: 45 }, automatic_payment: true, poster: 'owner', repository: { name: 'owner/project' },
    issue_number: 1, answer: { branch: `box-bounty/${id}`, base_commit: base } };
  writeFileSync(join(folder, 'routes.json'), JSON.stringify({ [`/bounties/${id}.json`]: { status: 200, body: { bounty } } }));
  setBoardAddress(board);
}

const tipOf = (bare: string, id: string): string => git(bare, ['rev-parse', `refs/heads/box-bounty/${id}`]);
const asPoster = (bare: string, args: readonly string[]): string => git(bare, ['-c', 'user.name=owner', '-c', 'user.email=owner@test.invalid', ...args]);

/** The poster adds a commit holding one new file on top of the bounty branch. */
function addCommit(bare: string, id: string, scratch: string): string {
  const clone = join(scratch, 'poster');
  git(scratch, ['clone', '--quiet', '--branch', `box-bounty/${id}`, bare, clone]);
  writeFileSync(join(clone, 'later.txt'), 'added after posting\n');
  git(clone, ['add', 'later.txt']);
  git(clone, ['-c', 'user.name=owner', '-c', 'user.email=owner@test.invalid', 'commit', '-qm', 'Add later.txt']);
  git(clone, ['push', '--quiet', 'origin', `HEAD:refs/heads/box-bounty/${id}`]);
  return tipOf(bare, id);
}

describe('a commit added to the bounty branch after posting', { timeout: 120000 }, () => {
  let world: ReturnType<typeof sharedPostedFixture>;
  let posted: string;
  let later: string;
  let workspace: string;
  let pull: number;
  let head: string;

  beforeAll(() => {
    world = sharedPostedFixture();
    posted = tipOf(world.bare, world.id);
    later = addCommit(world.bare, world.id, world.scratch);
  }, 120000);

  // @guards R6
  it('take gives a folder at the posted commit, without the later one', () => world.run(() => {
    listed(world.id, posted);
    world.update({ account: 'solver' });
    const result = takeBounty(world.id);
    workspace = result.workspace;
    expect(result.baseCommit).toBe(posted);
    expect(git(workspace, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe(`box-solve/${world.id}`);
    expect(git(workspace, ['rev-parse', 'HEAD'])).toBe(posted);
    expect(existsSync(join(workspace, 'later.txt'))).toBe(false);
    expect(git(workspace, ['status', '--porcelain'])).toBe('');
    expect(JSON.parse(readFileSync(join(workspace, '.git', 'omakase-box', 'take.json'), 'utf8'))).toMatchObject({ baseCommit: posted });
  }));

  it('submit from that folder opens the pull request', () => world.run(() => {
    listed(world.id, posted);
    writeFileSync(join(workspace, 'app.txt'), 'solved\n');
    git(workspace, ['commit', '-qam', 'Fix app.txt']);
    const result = submitTakenResult(world.id);
    expect(result).toMatchObject({ outcome: 'submitted', changedFiles: 1 });
    pull = result.pullRequest;
    head = git(workspace, ['rev-parse', 'HEAD']);
    // As GitHub does for every pull request.
    git(workspace, ['push', '--quiet', world.bare, `${head}:refs/pull/${pull}/head`]);
  }));

  it('look shows only the solver\'s change', () => world.run(() => {
    world.update({ account: 'owner' });
    const seen = lookBounty(world.repo, world.id, pull);
    expect(seen.files).toEqual(['app.txt']);
    expect(seen.diff).not.toContain('later.txt');
  }));

  it('accept works, and with the solution in HEAD the branch is kept and nothing is pushed', () => world.run(() => {
    listed(world.id, posted);
    mergeByHand(world.repo, world.id, pull, head);
    const result = acceptBounty(world.repo, world.id, pull, head);
    expect(result.commit).toBe(head);
    expect(result.branchKept).toBe(`Branch kept: box-bounty/${world.id} (changed outside the tool)`);
    expect(tipOf(world.bare, world.id)).toBe(later);
  }));
});

describe('a bounty branch without the posted commit', { timeout: 120000 }, () => {
  // @guards R6
  it('take refuses, and leaves no folder', () => {
    const world = sharedPostedFixture();
    world.run(() => {
      const posted = tipOf(world.bare, world.id);
      const rewritten = asPoster(world.bare, ['commit-tree', `${posted}^{tree}`, '-m', 'rewritten']);
      git(world.bare, ['update-ref', `refs/heads/box-bounty/${world.id}`, rewritten]);
      listed(world.id, posted);
      expect(() => takeBounty(world.id)).toThrow(expect.objectContaining({
        reason: 'bounty-branch-moved',
        message: `box-bounty/${world.id} on GitHub no longer contains ${posted.slice(0, 12)}, the commit the bounty was posted with; nothing was taken; next: omakase-box discover for other bounties`
      }));
      expect(existsSync(workFolder(world.id))).toBe(false);
    });
  });
});
