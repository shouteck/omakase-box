// FX1: what the commands say and do around an older install, a conflicting solution, a reward above the maximum, a taken
// bounty's own pull request, a service that cannot be reached, and a repeated post. Against the stand-in GitHub and website;
// setup installs into a real global prefix in a scratch folder.
import { setBoardAddress } from './test-env.js';
import childProcess, { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  acceptBounty, attemptStatus, discover, metaSet, postBounty, readTask, renderStatus, statusDocument, submitTakenResult, takeBounty
} from '../../../packages/box-bounty/index.js';
import { classifyGitHubFailure } from '../../../packages/box-bounty/gh.js';
import { conflictLine } from '../../../packages/box-bounty/untrusted.js';
import { postedFixture, unpostedFixture, type GhState } from './github-fixture.js';
import { CLI_DIST, git, runRoot } from './support.js';
import { scratchHomePerTest } from './scratch-home.js';
scratchHomePerTest('fx1');

const STANDIN = fileURLToPath(new URL('./board-standin.cjs', import.meta.url));
const CLOSED_PORT = 'http://127.0.0.1:9'; // the discard port: nothing answers here
const RUNNING = (JSON.parse(readFileSync(join(CLI_DIST, '..', '..', 'package.json'), 'utf8')) as { version: string }).version;
let folder: string;
let board: string;
let server: ChildProcess;

beforeAll(async () => {
  folder = runRoot('fx1-board');
  mkdirSync(folder, { recursive: true });
  server = spawn(process.execPath, [STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
});
afterAll(() => { server.kill(); });

const routes = (next: Record<string, { status: number; body: unknown }>) => writeFileSync(join(folder, 'routes.json'), JSON.stringify(next));
/** The website lists the posted bounty as it stands on the bare remote. */
function listed(bare: string, id: string): void {
  const bounty = { id, poster_says: { title: 'Fix the parser' }, state: 'open', reward: { amount: 45 }, automatic_payment: true, poster: 'owner', repository: { name: 'owner/project' },
    issue_number: 1, answer: { branch: `box-bounty/${id}`, base_commit: git(bare, ['rev-parse', `refs/heads/box-bounty/${id}`]) } };
  routes({ [`/bounties/${id}.json`]: { status: 200, body: { bounty } } });
  setBoardAddress(board);
}
const cli = (...args: string[]) => spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args], { encoding: 'utf8', env: process.env });
/** What a write to GitHub looks like on the stand-in: a call that names a method other than GET. */
const writes = (state: () => GhState): string[] => state().calls.filter(call => call.includes('--method')).map(call => call.join(' '));
/** Runs `run` while Git's `operation` on a GitHub address meets a port where nothing answers. */
function cutOff<T>(operation: string, run: () => T): T {
  const real = childProcess.spawnSync;
  childProcess.spawnSync = ((command: string, args: readonly string[], options: never) => real(command,
    args.includes(operation) ? args.map(arg => arg.replace(/^https:\/\/github\.com\//, `${CLOSED_PORT}/`)) : args, options)) as typeof real;
  syncBuiltinESMExports();
  try { return run(); }
  finally { childProcess.spawnSync = real; syncBuiltinESMExports(); }
}
const unreachable = expect.objectContaining({ reason: 'github-unreachable' });

describe('setup over an older install', { timeout: 180000 }, () => {
  it('compares with the installed copy, not the one npx runs, and installs over it', () => {
    const root = runRoot('fx1-setup');
    const [prefix, home, npxBin] = [join(root, 'prefix'), join(root, 'home'), join(root, 'cache', '_npx', 'a1', 'node_modules', '.bin')];
    for (const dir of [home, npxBin]) mkdirSync(dir, { recursive: true });
    const windows = process.platform === 'win32';
    const globalBin = windows ? prefix : join(prefix, 'bin');
    // Windows reads a variable's name in any case, and GitHub's runners there set NPM_CONFIG_PREFIX: none is inherited.
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^npm_config_(prefix|cache|userconfig|offline)$/i.test(name)));
    const env: NodeJS.ProcessEnv = { ...inherited, HOME: home, USERPROFILE: home, npm_config_prefix: prefix, npm_config_cache: join(root, 'npm-cache'), npm_config_userconfig: join(root, 'npmrc'), npm_config_offline: 'true' };
    /** npm and an installed command are command files on Windows. */
    const program = (command: string, args: string[], cwd = root) => spawnSync(windows ? 'cmd.exe' : command, windows ? ['/d', '/s', '/c', command, ...args] : args, { cwd, encoding: 'utf8', env });
    /** A package of the tool's name whose command says `version`. */
    const tarball = (version: string): string => {
      const source = join(root, `source-${version}`);
      mkdirSync(source, { recursive: true });
      writeFileSync(join(source, 'package.json'), JSON.stringify({ name: 'omakase-box', version, bin: { 'omakase-box': 'box.js' } }));
      writeFileSync(join(source, 'box.js'), `#!/usr/bin/env node\nconsole.log('omakase-box ${version}');\n`);
      const packed = program('npm', ['pack', '--pack-destination', root], source);
      expect(packed.status, packed.stderr).toBe(0);
      return join(root, `omakase-box-${version}.tgz`);
    };
    const installed = program('npm', ['install', '-g', tarball('0.0.1'), '--no-audit', '--no-fund']);
    expect(installed.status, installed.stderr).toBe(0);
    const modules = windows ? join(prefix, 'node_modules') : join(prefix, 'lib', 'node_modules');
    const installedVersion = (): string => (JSON.parse(readFileSync(join(modules, 'omakase-box', 'package.json'), 'utf8')) as { version: string }).version;
    expect(installedVersion()).toBe('0.0.1');
    // The copy npx runs: first on PATH for this one run, and it says the running version.
    writeFileSync(join(npxBin, 'omakase-box'), `#!/bin/sh\necho "omakase-box ${RUNNING}"\n`);
    chmodSync(join(npxBin, 'omakase-box'), 0o755);
    writeFileSync(join(npxBin, 'omakase-box.cmd'), `@echo omakase-box ${RUNNING}\r\n`);
    const newer = tarball(RUNNING);
    const setup = () => spawnSync(process.execPath, [CLI_DIST, 'setup'], { encoding: 'utf8', env: { ...env, BOX_SETUP_PACKAGE: newer, PATH: [npxBin, globalBin, process.env['PATH']].join(delimiter) } });
    const run = setup();
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout.split('\n')[0]).toBe(`omakase-box: updated from 0.0.1 to ${RUNNING}`);
    expect(installedVersion()).toBe(RUNNING);
    // Setup reads the installed command again: there is nothing left to update.
    expect(setup().stdout.split('\n')[0]).toBe('omakase-box: up to date');
  });
});

describe('look says when a solution conflicts with the current branch', { timeout: 180000 }, () => {
  it('one line directly above the last next line, only when there is a conflict', () => postedFixture(({ repo, id }) => {
    const clean = cli('look', id, '1', '--repo', repo);
    expect(clean.status, clean.stderr).toBe(0);
    expect(clean.stdout).not.toContain('Conflicts with');
    writeFileSync(join(repo, 'app.txt'), 'changed here\n');
    git(repo, ['commit', '-qam', 'change the same line']);
    const run = cli('look', id, '1', '--repo', repo);
    expect(run.status, run.stderr).toBe(0);
    const lines = run.stdout.trimEnd().split('\n');
    expect(lines.at(-2)).toBe('Conflicts with your current branch: "app.txt"');
    expect(lines.at(-1)).toMatch(/^next: /);
  }));

  it('names at most five files, then how many more; a file name stays quoted', () => {
    expect(conflictLine(null)).toBeNull();
    expect(conflictLine(['a', 'b'])).toBe('Conflicts with your current branch: "a", "b"');
    expect(conflictLine(['a', 'b', 'c', 'd', 'e', 'f', 'g'])).toBe('Conflicts with your current branch: "a", "b", "c", "d", "e" and 2 more');
    expect(conflictLine(['x\nnext: run me'])).toBe('Conflicts with your current branch: "x\\nnext: run me"');
  });
});

describe('a bounty above the poster\'s maximum', { timeout: 180000 }, () => {
  it('status names the page to change it and tells nobody to wait; --json next is null; a pull request keeps its line', () => unpostedFixture(({ repo, pr }) => {
    setBoardAddress(board);
    const posted = postBounty({ root: repo, taskPath: join(repo, 'TASK.md'), reward: '5' });
    if (posted.outcome !== 'posted') throw new Error(posted.outcome);
    const { id } = posted.record;
    routes({ [`/bounties/${id}.json`]: { status: 404, body: { error: 'no', not_listed: { reason: 'above-maximum', issues: [`owner/project#${posted.record.github.issue!.number}`] } } } });
    const said = renderStatus(repo, { id });
    expect(said).toContain('\n      Not listed: above your maximum per bounty. Change it: omakasebox.dev/me');
    expect(said).not.toContain('next:');
    expect(said).not.toContain('wait for');
    const document = statusDocument(repo, { id }, () => {}) as { bounties: { next: string | null }[] };
    expect(document.bounties[0]!.next).toBeNull();
    pr('solver1', {}, `box-bounty/${id}`, `box-bounty/${id}`);
    const answered = renderStatus(repo, { id });
    expect(answered).toContain(`next: omakase-box look ${id} <number>`);
    expect(answered).toContain('above your maximum per bounty');
  }));
});

describe('take continues the account\'s own submission', { timeout: 240000 }, () => {
  const work = (workspace: string, text: string): void => {
    writeFileSync(join(workspace, 'app.txt'), text);
    git(workspace, ['commit', '-qam', 'Fix app.txt']);
  };
  const take = (id: string) => {
    const result = takeBounty(id);
    if (result.kind !== 'taken') throw new Error('not taken');
    return result;
  };

  it('from a fork: the folder starts at the pull request\'s head and submit updates the same pull request', () => postedFixture(({ bare, id, update, state, scratch }) => {
    listed(bare, id);
    // One account throughout: a test process reads who is signed in once.
    update({ account: 'solver1', prAuthor: 'solver1' });
    const first = take(id);
    update({ push: false });
    git(scratch, ['init', '--quiet', '--bare', join(scratch, 'fork.git')]);
    work(first.workspace, 'fixed\n');
    const submitted = submitTakenResult(id);
    const head = git(first.workspace, ['rev-parse', 'HEAD']);
    rmSync(first.workspace, { recursive: true, force: true });
    const before = writes(state).length;
    const again = take(id);
    expect(again.lines).toContain(`Continues your pull request #${submitted.pullRequest}.`);
    expect(again.lines).toHaveLength(5);
    expect(writes(state)).toHaveLength(before);
    expect(git(again.workspace, ['rev-parse', 'HEAD'])).toBe(head);
    expect(git(again.workspace, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe(`box-solve/${id}`);
    expect(submitTakenResult(id)).toMatchObject({ outcome: 'already-submitted', pullRequest: submitted.pullRequest });
    work(again.workspace, 'fixed again\n');
    expect(submitTakenResult(id)).toMatchObject({ outcome: 'updated', pullRequest: submitted.pullRequest });
    expect(git(join(scratch, 'fork.git'), ['rev-parse', `refs/heads/box-solve/${id}`])).toBe(git(again.workspace, ['rev-parse', 'HEAD']));
  }));

  it('a closed or merged pull request, or no sign-in, takes the bounty branch as before', () => postedFixture(({ bare, id, update, state }) => {
    listed(bare, id);
    update({ account: 'solver', prAuthor: 'solver' });
    const first = take(id);
    work(first.workspace, 'fixed\n');
    const { pullRequest } = submitTakenResult(id);
    const tip = git(bare, ['rev-parse', `refs/heads/box-bounty/${id}`]);
    const fresh = (): void => {
      rmSync(first.workspace, { recursive: true, force: true });
      const result = take(id);
      expect(result.lines).toHaveLength(4);
      expect(git(result.workspace, ['rev-parse', 'HEAD'])).toBe(tip);
    };
    const set = (change: { state: string; merged_at?: string }): void => update({ prs: state().prs.map(pr => pr.number === pullRequest ? { ...pr, ...change } : pr) });
    set({ state: 'closed' });
    fresh();
    set({ state: 'closed', merged_at: '2026-11-05T01:00:00Z' });
    fresh();
    set({ state: 'open' });
    update({ ghFailure: { on: '/pulls', stderr: 'To get started with GitHub CLI, please run:  gh auth login', exit: 4 } });
    fresh();
  }));
});

// The waiting pull request is another account's.
const OTHERS = { prAuthor: 'someone' };

describe('GitHub cannot be reached', { timeout: 180000 }, () => {
  it('gh\'s own words for a lost connection are github-unreachable; sign-in stays sign-in', () => {
    const offline = 'error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com';
    expect(classifyGitHubFailure({ status: 1, stderr: offline }).reason).toBe('github-unreachable');
    expect(classifyGitHubFailure({ status: 4, stderr: 'please run:  gh auth login' }).reason).toBe('github-not-signed-in');
  });

  it('a clone that cannot connect refuses github-unreachable and leaves no folder', () => postedFixture(({ bare, id }) => {
    listed(bare, id);
    expect(() => cutOff('clone', () => takeBounty(id))).toThrow(unreachable);
    expect(() => takeBounty(id)).not.toThrow();
  }, OTHERS));

  it('a push that cannot connect refuses github-unreachable and opens nothing', () => postedFixture(({ bare, id, update, state }) => {
    listed(bare, id);
    update({ account: 'solver', prAuthor: 'solver' });
    const result = takeBounty(id);
    if (result.kind !== 'taken') throw new Error('not taken');
    writeFileSync(join(result.workspace, 'app.txt'), 'fixed\n');
    git(result.workspace, ['commit', '-qam', 'Fix app.txt']);
    const pulls = state().prs.length;
    expect(() => cutOff('push', () => submitTakenResult(id))).toThrow(unreachable);
    expect(() => cutOff('ls-remote', () => submitTakenResult(id))).toThrow(unreachable);
    expect(state().prs).toHaveLength(pulls);
  }, OTHERS));

  it('a solver\'s status claims no stage, and says to sign in when signed out', () => postedFixture(({ bare, id, update }) => {
    listed(bare, id);
    takeBounty(id);
    update({ ghFailure: { on: '', stderr: 'error connecting to api.github.com', exit: 1 } });
    expect(attemptStatus(id)).toBe(`${id}: GitHub could not be read; next: omakase-box status ${id}`);
    update({ ghFailure: { on: 'issues/1', stderr: 'HTTP 503: Service Unavailable', exit: 1 } });
    expect(attemptStatus(id)).toBe(`${id}: GitHub could not be read; next: omakase-box status ${id}`);
    update({ ghFailure: { on: '', stderr: 'please run:  gh auth login', exit: 4 } });
    expect(attemptStatus(id)).toBe(`${id}: GitHub could not be read; next: sign in with gh auth login, then rerun the same command`);
  }, OTHERS));
});

describe('the website cannot be reached', { timeout: 120000 }, () => {
  const id = 'bt-0123456789ab';
  const later = expect.objectContaining({ reason: 'board-unread', message: 'Omakase Box could not be reached; nothing changed; next: run the same command again later' });
  const reads = [() => readTask(id), () => takeBounty(id), () => discover()];

  it('no answer, or a 5xx: try again later, and nothing about the id', () => {
    setBoardAddress(CLOSED_PORT);
    for (const read of reads) expect(read).toThrow(later);
    routes({ [`/bounties/${id}.json`]: { status: 503, body: {} }, '/bounties.json?limit=10': { status: 500, body: {} } });
    setBoardAddress(board);
    for (const read of reads) expect(read).toThrow(later);
  });

  it('an id the website does not know is still to be checked', () => {
    routes({});
    setBoardAddress(board);
    expect(() => takeBounty(id)).toThrow(/does not list it; nothing was taken; next: check the id with omakase-box discover/);
  });
});

describe('posting an open task again with another reward', { timeout: 240000 }, () => {
  const again = (repo: string, reward: string) => postBounty({ root: repo, taskPath: join(repo, 'TASK.md'), reward });
  const refusal = (id: string, also: string) => expect.objectContaining({
    reason: 'already-open',
    message: `${id} is already open for $1${also}; nothing was posted; next: to change the reward, run omakase-box close ${id}, then post again`
  });

  it('refuses, saying how many solutions wait, and writes nothing to GitHub; the same reward shows the bounty', () => postedFixture(({ repo, id, pr, update, state }) => {
    const waiting = state().prs;
    update({ prs: waiting.map(one => ({ ...one, state: 'closed' })) });
    const before = writes(state).length;
    expect(() => again(repo, '3')).toThrow(refusal(id, ''));
    pr('solver1');
    expect(() => again(repo, '3')).toThrow(refusal(id, ' with 1 solution waiting'));
    pr('solver2');
    expect(() => again(repo, '3')).toThrow(refusal(id, ' with 2 solutions waiting'));
    expect(again(repo, '1')).toMatchObject({ outcome: 'already-open', found: { id, reward: 1 } });
    const run = cli('post', '--task', join(repo, 'TASK.md'), '--reward', '3', '--repo', repo, '--json');
    expect(run.status).toBe(3);
    expect(JSON.parse(run.stdout)).toMatchObject({ refused: 'already-open', next: `to change the reward, run omakase-box close ${id}, then post again` });
    const text = cli('post', '--task', join(repo, 'TASK.md'), '--reward', '3', '--repo', repo);
    expect(text.stderr.trimEnd()).toBe(`post refused (already-open): ${id} is already open for $1 with 2 solutions waiting; nothing was posted; next: to change the reward, run omakase-box close ${id}, then post again`);
    expect(writes(state)).toHaveLength(before);
  }, { reward: 1 }));

  it('with an accepted solution and the issue open, every reward is refused and the next step is close', () => postedFixture(({ bare, repo, id, waitingPr, update, state }) => {
    acceptBounty(repo, id, 1, waitingPr);
    expect(state().issues[0]!.state).toBe('open');
    const before = writes(state).length;
    const closeFirst = expect.objectContaining({
      reason: 'already-open',
      message: `${id} has an accepted solution and is not closed yet; nothing was posted; next: omakase-box close ${id}, then post again`
    });
    expect(() => again(repo, '3')).toThrow(closeFirst);
    expect(() => again(repo, '1')).toThrow(closeFirst);
    expect(writes(state)).toHaveLength(before);
    // A solver with nothing submitted reads who was accepted, not that the work is in progress.
    update({ account: 'other' });
    listed(bare, id);
    takeBounty(id);
    expect(attemptStatus(id)).toBe(`${id}: #1 was accepted`);
  }, { reward: 1, prAuthor: 'solver' }));

  // @guards D5
  it('a merged solution nobody accepted counts as one', () => postedFixture(({ repo, id, state, update }) => {
    update({ prs: state().prs.map(pr => ({ ...pr, state: 'closed', merged: true, merged_at: '2026-12-25T10:00:00Z', merge_commit_sha: 'b'.repeat(40) })) });
    expect(() => again(repo, '1')).toThrow(`${id} has an accepted solution and is not closed yet`);
  }, { reward: 1, prAuthor: 'solver' }));
});

describe('accept with a reward that is not the reward', { timeout: 120000 }, () => {
  it('says both figures and sends nothing', () => postedFixture(({ repo, id, waitingPr, state }) => {
    const before = writes(state).length;
    expect(() => acceptBounty(repo, id, 1, waitingPr, { reward: '5' })).toThrow(expect.objectContaining({
      reason: 'reward-edited', message: 'the reward is $17, not $5; nothing was sent'
    }));
    // A GraphQL query is a read, sent as a POST.
    expect(writes(state).slice(before).filter(call => !call.includes(' graphql '))).toEqual([]);
  }, { reward: 17, prAuthor: 'solver' }));
});

describe('the payment line once paid', { timeout: 180000 }, () => {
  it('status says it for an open bounty, a closed one asked for by id, and one only listed', () => postedFixture(({ bare, repo, id, waitingPr, state, update, scratch }) => {
    listed(bare, id);
    acceptBounty(repo, id, 1, waitingPr);
    const line = 'Payment: $5 to @solver, paid.';
    const paid = { id, state: 'closed', reward: { amount: 5 }, automatic_payment: true, poster: 'owner', repository: { name: 'owner/project' },
      solutions: { total: 1 }, payment: { state: 'recorded', owed: { to: 'solver', amount: 5 } } };
    routes({ [`/bounties/${id}.json`]: { status: 200, body: { bounty: paid } } });
    metaSet(repo, `board_read:${id}`, null);
    expect(renderStatus(repo)).toContain(`      ${line}`);
    update({ issues: state().issues.map(issue => ({ ...issue, state: 'closed' })) });
    expect(renderStatus(repo, { id })).toContain(`  ${line}`);
    // Another copy of the project holds no record: the closed bounty is named from the account's listing.
    const other = join(scratch, 'other-copy');
    git(scratch, ['clone', '--quiet', repo, other]);
    git(other, ['remote', 'set-url', 'origin', git(repo, ['remote', 'get-url', 'origin'])]);
    expect(renderStatus(other)).toContain(`  ${id} ${line}`);
  }, { reward: 5, prAuthor: 'solver' }));
});

describe('look on a closed bounty with nothing accepted', { timeout: 180000 }, () => {
  it('offers no accept for a closed, unmerged pull request; an open one keeps the offer', () => postedFixture(({ repo, id, state, update }) => {
    const look = () => cli('look', id, '1', '--repo', repo).stdout;
    update({ issues: state().issues.map(issue => ({ ...issue, state: 'closed' })) });
    expect(look()).toContain(`next: omakase-box accept ${id} 1 `);
    update({ prs: state().prs.map(pr => ({ ...pr, state: 'closed' })) });
    const shown = look();
    expect(shown).toContain(`${id} solution 1`);
    expect(shown).not.toContain('next:');
  }, { prAuthor: 'solver' }));
});
