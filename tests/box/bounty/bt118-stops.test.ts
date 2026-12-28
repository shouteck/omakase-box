// BT118: a command may be stopped after any outside call, and rerunning the same command finishes it. The built command
// line runs for real and is killed right after its Nth call to GitHub or a remote; the table names every call each command
// makes, so a new one fails here until it has its stop. Nothing is kept once the work is done.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bountyFolder } from '../../../packages/box-bounty/index.js';
import { postedFixture, unpostedFixture } from './github-fixture.js';
import type { GithubFixture } from './github-fixture.js';
import { CLI_DIST, git, runRoot } from './support.js';

// Loaded into the command line only (the stand-in gh is a Node process too).
const PRELOAD = String.raw`
const cp = require('node:child_process'); const fs = require('node:fs'); const path = require('node:path');
if (process.env.BT118_LOG && /cli\.js$/.test(process.argv[1] || '')) {
  let made = 0;
  const call = (file, args) => {
    const program = path.basename(String(file)).replace(/\.exe$/, '');
    if (!Array.isArray(args)) return null;
    if (program === 'gh') {
      if (args[0] !== 'api') return null;
      const method = args.includes('--method') ? args[args.indexOf('--method') + 1] : 'GET';
      return method + ' ' + args[3].replace(/bt-[a-f0-9]{12}/g, ':id').replace(/[a-f0-9]{40}/g, ':sha').replace(/(issues|pulls)\/\d+/g, '$1/:n').replace(/\?.*$/, '');
    }
    const verb = program === 'git' ? args.find(arg => arg === 'push' || arg === 'fetch' || arg === 'ls-remote') : undefined;
    return verb === undefined ? null : 'git ' + verb;
  };
  for (const name of ['spawnSync', 'execFileSync']) {
    const inner = cp[name];
    cp[name] = function (file, args, ...rest) {
      const out = inner.call(this, file, args, ...rest);
      const label = call(file, args);
      if (label !== null) {
        made += 1;
        fs.appendFileSync(process.env.BT118_LOG, label + '\n');
        if (made === Number(process.env.BT118_STOP)) process.kill(process.pid, 'SIGKILL');
      }
      return out;
    };
  }
  require('node:module').syncBuiltinESMExports();
}
`;

const scratch = runRoot('bt118-stops');

// `unaccept` asks the website whether payment has started: a stand-in answers that it has not.
let board: { url: string; stop: () => void };
beforeAll(async () => {
  const folder = runRoot('bt118-board');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'routes.json'), '{}');
  const server = spawn(process.execPath, [join(import.meta.dirname, 'board-standin.cjs'), folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  const url = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
  board = { url, stop: () => server.kill() };
  routes = join(folder, 'routes.json');
});
let routes = '';
afterAll(() => board.stop());
const onBoard = (context: GithubFixture): void => {
  const settings = join(context.scratch, 'settings', 'settings.json');
  writeFileSync(settings, JSON.stringify({ ...JSON.parse(readFileSync(settings, 'utf8')), board: board.url }));
  writeFileSync(routes, JSON.stringify({ [`/bounties/${context.id}.json`]: { status: 200, body: { bounty: { id: context.id, payment: { state: 'owner-decides' } } } } }));
};
const preload = join(scratch, 'preload.cjs');
const log = join(scratch, 'calls.log');
writeFileSync(preload, PRELOAD);

const run = (repo: string, args: readonly string[], stop = 0) => {
  rmSync(log, { force: true });
  const ran = spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args], { cwd: repo, encoding: 'utf8', timeout: 120000,
    env: { ...process.env, NODE_OPTIONS: `${process.env['NODE_OPTIONS'] ?? ''} --require ${JSON.stringify(preload)}`, BT118_LOG: log, BT118_STOP: String(stop) } });
  return { ...ran, calls: existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [] };
};

const kept = (repo: string): string[] => { const folder = bountyFolder(repo); return existsSync(folder) ? readdirSync(folder) : []; };

interface Row {
  readonly command: string;
  /** Builds a world ready for the command, and calls `go` with the command's words. */
  readonly world: (go: (context: GithubFixture, args: readonly string[]) => void) => void;
  readonly done: (context: GithubFixture) => void;
  readonly calls: readonly string[];
  /** A stop after the command's last step leaves nothing to finish: the rerun says so by this name. */
  readonly finished?: { readonly after: number; readonly reason: string };
}

const posted = (ready: (context: GithubFixture & { readonly waitingPr: string }) => readonly string[]) => (go: (context: GithubFixture, args: readonly string[]) => void): void =>
  postedFixture(context => go(context, ready(context)), { prAuthor: 'solver1', reward: 25 });

// One issue, one comment per marker, one merge: whatever was stopped.
const once = (context: GithubFixture): void => {
  const state = context.state();
  expect(state.issues).toHaveLength(1);
  const markers = state.comments.map(comment => /<!-- box-bounty:[^ ]+ -->/.exec(comment.body)?.[0]).filter(Boolean);
  expect(new Set(markers).size, `one comment per marker: ${markers.join(' ')}`).toBe(markers.length);
  expect(git(context.repo, ['log', '--merges', '--format=%H', 'HEAD']).split('\n').filter(Boolean).length).toBeLessThanOrEqual(1);
};

const ROWS: readonly Row[] = [
  {
    command: 'post',
    world: go => unpostedFixture(context => go(context, ['post', '--task', 'TASK.md', '--reward', '5'])),
    done: context => { once(context); expect(context.state().issues[0]!.state).toBe('open'); },
    calls: ['GET repos/owner/project', 'GET user', 'GET repos/owner/project/issues', 'git fetch', 'git ls-remote', 'git push', 'GET repos/owner/project/issues', 'GET repos/owner/project/labels/box-bounty', 'POST repos/owner/project/labels', 'POST repos/owner/project/issues']
  },
  {
    command: 'accept',
    world: posted(context => ['accept', context.id, '1', context.waitingPr]),
    done: context => { once(context); expect(context.state().issues[0]!.state).toBe('closed'); expect(context.state().comments).toHaveLength(1); },
    calls: ['GET user', 'GET repos/owner/project/issues', 'POST graphql', 'GET repos/owner/project/pulls/:n', 'GET repos/owner/project/issues/:n/comments', 'GET repos/owner/project/pulls', 'POST repos/owner/project/issues/:n/comments', 'GET repos/owner/project/issues/:n', 'PATCH repos/owner/project/issues/:n']
  },
  {
    command: 'unaccept',
    world: posted(context => { onBoard(context); expect(run(context.repo, ['accept', context.id, '1', context.waitingPr]).status).toBe(0); return ['unaccept', context.id]; }),
    done: context => { once(context); expect(context.state().issues[0]!.state).toBe('open'); expect(context.state().comments).toHaveLength(2); },
    finished: { after: 9, reason: 'not-accepted' },
    calls: ['GET user', 'GET repos/owner/project/issues', 'POST graphql', 'GET repos/owner/project/issues/:n/comments', 'GET repos/owner/project/pulls/:n', 'GET repos/owner/project/pulls', 'POST repos/owner/project/issues/:n/comments', 'GET repos/owner/project/issues/:n', 'PATCH repos/owner/project/issues/:n']
  },
  {
    command: 'apply',
    world: posted(context => ['apply', context.id, '1', context.waitingPr]),
    done: context => {
      once(context);
      expect(context.state().issues[0]!.state).toBe('closed');
      expect(git(context.repo, ['log', '--merges', '--format=%H', 'HEAD']).split('\n').filter(Boolean)).toHaveLength(1);
    },
    calls: ['GET user', 'GET repos/owner/project/issues', 'POST graphql', 'GET repos/owner/project/issues/:n', 'GET repos/owner/project/pulls/:n', 'GET repos/owner/project/issues/:n/comments', 'GET repos/owner/project/pulls', 'GET repos/owner/project/pulls/:n', 'git fetch', 'git ls-remote', 'POST repos/owner/project/issues/:n/comments', 'GET repos/owner/project/issues/:n', 'PATCH repos/owner/project/issues/:n', 'POST graphql', 'POST repos/owner/project/issues/:n/comments', 'PATCH repos/owner/project/issues/:n', 'POST graphql', 'git ls-remote', 'git push', 'GET repos/owner/project/pulls/:n', 'git push']
  },
  {
    command: 'close',
    world: posted(context => ['close', context.id, '--reason', 'not wanted']),
    done: context => { once(context); expect(context.state().issues[0]!.state).toBe('closed'); },
    calls: ['GET user', 'GET repos/owner/project/issues', 'POST graphql', 'GET repos/owner/project/issues/:n', 'GET repos/owner/project/issues/:n/comments', 'GET repos/owner/project/pulls', 'POST graphql', 'POST repos/owner/project/issues/:n/comments', 'PATCH repos/owner/project/issues/:n', 'git ls-remote', 'git push']
  }
];

describe.each(ROWS)('BT118: $command, stopped after each outside call', row => {
  it('makes exactly the calls the table names, and keeps nothing when done', () => row.world((context, args) => {
    const whole = run(context.repo, args);
    expect(whole.status, whole.stderr).toBe(0);
    expect(whole.calls).toEqual(row.calls);
    expect(kept(context.repo)).toEqual([]);
    row.done(context);
  }), 300_000);

  it.each(row.calls.map((call, index) => [index + 1, call] as const))('stopped after call %i (%s), the rerun finishes it', (stop) => row.world((context, args) => {
    const stopped = run(context.repo, args, stop);
    // Windows has no signals: a process that killed itself there ends with status 1.
    expect(stopped.signal ?? stopped.status).toBe(process.platform === 'win32' ? 1 : 'SIGKILL');
    expect(stopped.calls).toHaveLength(stop);
    const again = run(context.repo, args);
    if (row.finished?.after === stop) expect(`${again.stdout}${again.stderr}`).toContain(row.finished.reason);
    else expect(again.status, `${again.stdout}${again.stderr}`).toBe(0);
    expect(kept(context.repo)).toEqual([]);
    row.done(context);
  }), 300_000);
});
