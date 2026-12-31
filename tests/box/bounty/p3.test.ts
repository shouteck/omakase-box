// P3: the tool stores nothing of its own. A computer keeps the installed skill, a solver's work folder
// <home folder>/omakase-box/<id>, and the file of an interrupted step inside .git. GitHub is the only record of what was
// submitted. Against the stand-in GitHub and the stand-in board.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { acceptBounty } from '../../../packages/box-bounty/close.js';
import { attemptStatus, setSubmitPauseForTests, submitTakenResult, takenOverview } from '../../../packages/box-bounty/attempt.js';
import { BOARD_DEFAULT } from '../../../packages/box-bounty/board.js';
import { postBounty } from '../../../packages/box-bounty/post.js';
import { requireRepository } from '../../../packages/box-bounty/repository.js';
import { loadTaken, takeBounty, workFolder } from '../../../packages/box-bounty/take.js';
import { setBoardAddress } from './test-env.js';
import { acceptRoutes, websiteHolds, websiteNames } from './website-record.js';
import { postedFixture, unpostedFixture, type GhState } from './github-fixture.js';
import { pullRow, postedRow, websiteAnswer } from './website-answer.js';
import { CLI_DIST, git, makeRepo, runRoot } from './support.js';

const STANDIN = fileURLToPath(new URL('./board-standin.cjs', import.meta.url));
let folder: string;
let board: string;
let server: ChildProcess;
beforeAll(async () => {
  folder = runRoot('p3-board');
  mkdirSync(folder, { recursive: true });
  server = spawn(process.execPath, [STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
  setSubmitPauseForTests(() => undefined);
});
afterAll(() => { server.kill(); setSubmitPauseForTests(null); });

// Each test has its own home and config folders, so what the tool leaves there is all this test's.
let home: string;
const HOME_VARIABLES = ['HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'APPDATA'] as const;
let saved: (string | undefined)[];
beforeEach(() => {
  home = runRoot('p3-home');
  saved = HOME_VARIABLES.map(name => process.env[name]);
  process.env['HOME'] = home;
  process.env['USERPROFILE'] = home;
  process.env['XDG_CONFIG_HOME'] = join(home, '.config');
  process.env['APPDATA'] = join(home, 'AppData', 'Roaming');
});
afterEach(() => { HOME_VARIABLES.forEach((name, index) => { if (saved[index] === undefined) delete process.env[name]; else process.env[name] = saved[index]; }); });

function serve(id: string, body: unknown): void {
  writeFileSync(join(folder, 'routes.json'), JSON.stringify({ [`/bounties/${id}.json`]: { status: 200, body } }));
  setBoardAddress(board);
}
/** The website lists the bounty as open, at the commit its branch holds. */
function listed(bare: string, id: string): void {
  serve(id, { bounty: openBounty(bare, id) });
}
const openBounty = (bare: string, id: string) => ({ id, poster_says: { title: 'Fix the parser' }, state: 'open', reward: { amount: 45 }, automatic_payment: true, poster: 'owner',
  repository: { name: 'owner/project' }, issue_number: 1, answer: { branch: `box-bounty/${id}`, base_commit: git(bare, ['rev-parse', `refs/heads/box-bounty/${id}`]) } });
function take(id: string): string {
  const result = takeBounty(id);
  if (result.kind !== 'taken') throw new Error('not taken');
  return result.workspace;
}
function work(workspace: string, text = 'fixed\n'): void {
  writeFileSync(join(workspace, 'app.txt'), text);
  git(workspace, ['commit', '-qam', 'Fix app.txt']);
}
const cli = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args], { cwd, encoding: 'utf8', env: process.env, timeout: 30000 });
const pull = (number: number, login: string, base: string, headRef: string, headRepo: string, over: Record<string, unknown> = {}): GhState['prs'][number] => ({
  number, user: { login }, base: { ref: base, repo: { full_name: 'owner/project' } }, head: { sha: '0'.repeat(40) }, files: [{ filename: 'app.txt' }], body: '',
  draft: false, state: 'open', headRef, headRepo, title: 'Attempt', html_url: `https://github.com/owner/project/pull/${number}`, node_id: `PR_${number}`, ...over
} as unknown as GhState['prs'][number]);
/** A posted bounty taken by `solver` with one commit, ready to submit. */
function taken(run: (context: Parameters<Parameters<typeof postedFixture>[0]>[0] & { workspace: string }) => void): void {
  postedFixture(context => {
    listed(context.bare, context.id);
    context.update({ account: 'solver', prAuthor: 'solver' });
    const workspace = take(context.id);
    work(workspace);
    run({ ...context, workspace });
  });
}

/** Every file under a folder with its bytes, without the work folders. */
function files(root: string, under = ''): Record<string, string> {
  const found: Record<string, string> = {};
  for (const entry of readdirSync(join(root, under), { withFileTypes: true })) {
    const path = under === '' ? entry.name : `${under}/${entry.name}`;
    if (path === 'omakase-box') continue;
    if (entry.isDirectory()) Object.assign(found, { [`${path}/`]: '' }, files(root, path));
    else found[path] = readFileSync(join(root, path), 'utf8');
  }
  return found;
}
/** The files an older version of the tool wrote, one set whole and one broken. Nothing reads them. */
function oldFiles(): void {
  for (const [at, whole] of [[join(home, '.config', 'box'), true], [join(home, 'AppData', 'Roaming', 'box'), false]] as const) {
    mkdirSync(join(at, 'taken'), { recursive: true });
    writeFileSync(join(at, 'settings.json'), whole ? JSON.stringify({ kind: 'box-owner-settings', board: 'http://127.0.0.1:1', repositories: {} }) : '{ broken');
    writeFileSync(join(at, 'state.json'), whole ? '{"said":{}}' : 'not json');
    writeFileSync(join(at, 'taken', 'bt-0123456789ab.json'), whole ? '{"id":"bt-0123456789ab","stage":"taken"}' : '{');
  }
}

/** Post, take, submit, accept, paid: the whole story for one bounty; `after` runs with it accepted and paid. */
async function journey(after: (context: { id: string; workspace: string }) => void): Promise<void> {
  const posting = (world: { repo: string }) => {
    writeFileSync(join(world.repo, 'TASK.md'), 'P3 journey: repair the app.\n');
    const posted = postBounty({ root: world.repo, taskPath: join(world.repo, 'TASK.md'), reward: '45' });
    if (posted.outcome !== 'posted') throw new Error(posted.outcome);
    return posted.record.id;
  };
  // A posted id is random, so the website's answer is made under a stand-in id and renamed below.
  const standInId = 'bt-000000000000';
  const answer = await websiteAnswer(standInId, async run => {
    await postedRow(run, standInId, 'a'.repeat(40));
    await pullRow(run, standInId, 2, 'solver', 'merged', '2026-11-05T00:00:00.000Z');
    await run('INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES (?, 2, ?, 1, ?)', standInId, 'a'.repeat(40), '2026-11-05T01:00:00.000Z');
    await run(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, payment_intent, at, provider, origin) VALUES (?, 'paid', 2, 'solver', 'acct_1', 45, 'card', 'pi_1', ?, NULL, 'merge')`, standInId, Date.parse('2026-11-06T00:00:00Z'));
  });
  unpostedFixture(world => {
    const id = posting(world);
    listed(world.bare, id);
    world.update({ account: 'solver', prAuthor: 'solver' });
    const workspace = take(id);
    work(workspace);
    const submitted = submitTakenResult(id);
    world.update({ account: 'owner' });
    const head = git(workspace, ['rev-parse', 'HEAD']);
    // The website records the accept it is told of.
    writeFileSync(join(folder, 'routes.json'), JSON.stringify(acceptRoutes(id, { ...openBounty(world.bare, id), ...websiteNames(world.repo, id) }, websiteHolds(submitted.pullRequest, head, 'solver'))));
    acceptBounty(world.repo, id, submitted.pullRequest, head);
    world.update({ account: 'solver' });
    serve(id, JSON.parse(JSON.stringify(answer).replaceAll(standInId, id)) as unknown);
    after({ id, workspace });
  });
}

describe('P3: the tool stores nothing of its own', { timeout: 240000 }, () => {
  // @guards O8
  it('post to accept and take to paid leave only the work folder; old settings, state and take files are never read or changed', async () => {
    oldFiles();
    const before = files(home);
    await journey(({ id }) => {
      expect(attemptStatus(id)).toBe(`${id} paid $45 through Stripe`);
      expect(takenOverview()).toEqual(['bounties you took (1):', `  ${id} on owner/project — ${workFolder(id)}`]);
      expect(files(home)).toEqual(before);
      expect(readdirSync(join(home, 'omakase-box'))).toEqual([id]);
    });
  });

  it('with the folder deleted, status outside any checkout still gives the solver\'s line and the payment', async () => {
    await journey(({ id, workspace }) => {
      rmSync(workspace, { recursive: true, force: true });
      const outside = runRoot('p3-outside');
      const run = cli(outside, 'status', id);
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
      expect(run.stdout.trim()).toBe(`${id} paid $45 through Stripe`);
    });
  });

  it('a pull request opened by hand from another branch of the fork is the one submit updates', () => taken(({ id, workspace, scratch, state, update }) => {
    git(scratch, ['init', '--quiet', '--bare', join(scratch, 'fork.git')]);
    update({ prs: [...state().prs, pull(900, 'solver', `box-bounty/${id}`, 'my-own-branch', 'solver/project')] });
    const result = submitTakenResult(id);
    expect(result).toMatchObject({ pullRequest: 900, branch: 'my-own-branch', target: 'solver/project', outcome: 'updated' });
    expect(git(join(scratch, 'fork.git'), ['rev-parse', 'refs/heads/my-own-branch'])).toBe(git(workspace, ['rev-parse', 'HEAD']));
    expect(state().prs.filter(pr => pr.base.ref === `box-bounty/${id}` && pr.user.login === 'solver')).toHaveLength(1);
  }));

  /** An open pull request of this account from `headRef` of `headRepo` is refused, and no ref moves. */
  const refusedHead = (headRef: (id: string) => string, headRepo: string) => taken(({ id, bare, state, update }) => {
    update({ prs: [...state().prs, pull(900, 'solver', `box-bounty/${id}`, headRef(id), headRepo)] });
    const before = git(bare, ['for-each-ref']);
    expect(() => submitTakenResult(id)).toThrow(expect.objectContaining({ reason: 'pull-request-head' }));
    expect(git(bare, ['for-each-ref'])).toBe(before);
  });

  it('a pull request from the repository\'s own default branch is refused, and nothing is pushed onto it', () => refusedHead(() => 'main', 'owner/project'));

  it('a pull request from a bounty branch of the repository is refused, and nothing is pushed onto it', () => refusedHead(id => `box-bounty/${id}`, 'owner/project'));

  it('a pull request from a repository that is neither this one nor this account\'s fork is refused', () => refusedHead(() => 'their-branch', 'someone/project'));

  it('a pull request from the default branch of this account\'s own fork is updated', () => taken(({ id, workspace, scratch, state, update }) => {
    git(scratch, ['init', '--quiet', '--bare', join(scratch, 'fork.git')]);
    update({ prs: [...state().prs, pull(900, 'solver', `box-bounty/${id}`, 'main', 'solver/project')] });
    expect(submitTakenResult(id)).toMatchObject({ pullRequest: 900, branch: 'main', target: 'solver/project', outcome: 'updated' });
    expect(git(join(scratch, 'fork.git'), ['rev-parse', 'refs/heads/main'])).toBe(git(workspace, ['rev-parse', 'HEAD']));
  }));

  it('another account\'s pull request into the bounty branch, and this account\'s into main, are not this one\'s', () => taken(({ id, state, update }) => {
    update({ prs: [...state().prs, pull(900, 'someone', `box-bounty/${id}`, 'theirs', 'someone/project'), pull(901, 'solver', 'main', 'other-work', 'owner/project')] });
    expect(attemptStatus(id)).toContain(`${id} in progress in `);
    const result = submitTakenResult(id);
    expect(result).toMatchObject({ outcome: 'submitted', branch: `box-solve/${id}-solver` });
    expect([900, 901]).not.toContain(result.pullRequest);
  }));

  it('a pull request on the second page of the list is found; a list that cannot be read pushes nothing and status says so', () => taken(({ id, bare, workspace, state, update }) => {
    const others = Array.from({ length: 100 }, (_, index) => pull(1000 + index, 'someone', `box-bounty/${id}`, `theirs-${index}`, 'someone/project', { state: 'closed', merged: false, merged_at: null }));
    update({ prs: [...state().prs, ...others] });
    const first = submitTakenResult(id);
    expect(submitTakenResult(id)).toMatchObject({ outcome: 'already-submitted', pullRequest: first.pullRequest });

    work(workspace, 'fixed again\n');
    const before = git(bare, ['for-each-ref']);
    update({ ghFailure: { on: `pulls?state=all&base=box-bounty/${id}`, stderr: 'HTTP 503: Service Unavailable', exit: 1 } });
    expect(() => submitTakenResult(id)).toThrow();
    expect(git(bare, ['for-each-ref'])).toBe(before);
    expect(attemptStatus(id)).toBe(`${id}: GitHub could not be read`);
  }));

  it('a take file that is broken, names another bounty, or sits behind a symlinked .git is refused by name, and nothing is sent', () => taken(({ id, bare, workspace, state }) => {
    const file = join(workspace, '.git', 'omakase-box', 'take.json');
    const whole = readFileSync(file, 'utf8');
    const refusedUnsent = () => {
      const calls = state().calls.length;
      const before = git(bare, ['for-each-ref']);
      for (const action of [() => submitTakenResult(id), () => attemptStatus(id), () => loadTaken(id)]) {
        expect(action).toThrow(expect.objectContaining({ reason: 'taken-record-unreadable' }));
      }
      expect(state().calls.length).toBe(calls);
      expect(git(bare, ['for-each-ref'])).toBe(before);
      expect(takenOverview()).toEqual([]);
    };
    for (const text of ['{ broken', JSON.stringify({ ...JSON.parse(whole), id: 'bt-0123456789ab' }), JSON.stringify({ ...JSON.parse(whole), poster: 'a b' })]) {
      writeFileSync(file, text);
      refusedUnsent();
    }
    writeFileSync(file, whole);
    const moved = join(runRoot('p3-git'), 'git');
    renameSync(join(workspace, '.git'), moved);
    symlinkSync(moved, join(workspace, '.git'), 'junction');
    refusedUnsent();
    expect(statSync(join(moved, 'omakase-box', 'take.json')).isFile()).toBe(true);
  }));

  it('of several GitHub remotes origin is chosen; with none named origin the choice is refused', () => {
    const root = makeRepo({ 'app.txt': 'broken\n' });
    git(root, ['remote', 'add', 'origin', 'https://github.com/owner/project.git']);
    git(root, ['remote', 'add', 'upstream', 'https://github.com/other/project.git']);
    expect(requireRepository(root)).toBe('owner/project');
    git(root, ['remote', 'rename', 'origin', 'mine']);
    expect(() => requireRepository(root)).toThrow('several GitHub repositories, and none is origin');
  });

  it('a child started by these tests has no website address, so never the live one', () => {
    expect(BOARD_DEFAULT).toMatch(/^https:\/\//);
    const run = () => {
      const seen = spawnSync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.env.BOX_BOARD_DEFAULT ?? null))'], { encoding: 'utf8', env: process.env });
      expect(seen.stdout).toBe('""');
      const child = cli(runRoot('p3-child'), 'discover');
      expect(`${child.stdout}\n${child.stderr}`).toContain('no website address is set; nothing was read');
      expect(existsSync(join(home, 'omakase-box'))).toBe(false);
    };
    run();
    unpostedFixture(run);
  });
});
