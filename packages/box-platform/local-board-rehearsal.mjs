// The rehearsal runs its own local board and reads GitHub (the stand-in) itself, by calling refresh: no public route asks
// a board to read. In a terminal the board stays up afterwards, so the printed addresses open.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';

const here = fileURLToPath(new URL('./', import.meta.url));
const root = fileURLToPath(new URL('../../', import.meta.url));
const cli = join(root, 'packages/box-cli/dist/cli.js');
const standin = join(root, 'kitchen/demo/gh-standin.cjs');
const remote = 'https://github.com/owner/project.git';
const squash = process.argv.includes('--squash');
const [scratch, port = '0'] = process.argv.slice(2).filter(arg => arg !== '--squash');
assert(scratch && /^\d{1,5}$/.test(port), 'Usage: node packages/box-platform/local-board-rehearsal.mjs <empty scratch directory> [port] [--squash]');
assert(existsSync(cli), 'Build the CLI first: node scripts/workspace.mjs build');
const directory = resolve(scratch);
const home = join(directory, 'home');
const bin = join(directory, 'bin');
const bare = join(directory, 'remote.git');
const poster = join(directory, 'poster');
const solver = join(directory, 'solver');
const state = join(directory, 'state.json');
const shim = join(directory, 'shim.cjs');
const config = join(directory, 'gitconfig');
const gitDir = (process.env.PATH ?? '').split(delimiter).find(dir => dir && ['', '.exe', '.cmd'].some(ext => existsSync(join(dir, `git${ext}`))));
assert(gitDir, 'Git is not on PATH');
mkdirSync(bin);
for (const path of [poster, solver, join(home, 'AppData', 'Roaming'), join(home, 'AppData', 'Local')]) mkdirSync(path, { recursive: true });
writeFileSync(state, JSON.stringify({ issues: [], comments: [], prs: [], labels: [] }), { flag: 'wx' });
writeFileSync(config, '');
writeFileSync(shim, String.raw`
const cp = require('node:child_process');
const original = cp.spawnSync;
cp.spawnSync = function (file, args, options) {
  const base = String(file).split(/[\\/]/).pop().toLowerCase();
  if (/^gh(?:\.exe)?$/.test(base)) return original.call(this, process.execPath, [process.env.REPLAY_GH_STANDIN, ...args], options);
  if (/^git(?:\.exe)?$/.test(base)) args = args.map(arg => arg === process.env.REPLAY_REMOTE_URL ? process.env.REPLAY_BARE : arg);
  return original.call(this, file, args, options);
};
require('node:module').syncBuiltinESMExports();
`);
if (process.platform === 'win32') copyFileSync(process.execPath, join(bin, 'gh.exe'));
else writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });

const keep = Object.fromEntries(['SystemRoot', 'windir', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR'].flatMap(name => process.env[name] === undefined ? [] : [[name, process.env[name]]]));
const env = {
  ...keep, PATH: [bin, dirname(process.execPath), gitDir].join(delimiter),
  HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local'),
  GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file', BOX_BOARD_DEFAULT: '',
  REPLAY_STATE: state, REPLAY_BARE: bare, REPLAY_REMOTE_URL: remote, REPLAY_GH_STANDIN: standin
};
// Never synchronous: the commands below ask this process's board.
const run = (file, args, cwd, extra = {}) => new Promise((done, fail) => {
  execFile(file, args, { cwd, env: { ...env, ...extra }, encoding: 'utf8', windowsHide: true }, (error, stdout, stderr) => {
    if (error === null) done(stdout.trim());
    else fail(new Error(`${args.join(' ')}\n${stdout}\n${stderr}\n${error}`));
  }).stdin.end();
});
const git = (cwd, ...args) => run('git', ['-c', 'user.name=demo', '-c', 'user.email=demo@invalid', ...args], cwd);
const box = async (actor, cwd, ...args) => {
  console.log(`${actor}> omakase-box ${args.join(' ')}`);
  const output = await run(process.execPath, [cli, ...args], cwd, {
    NODE_OPTIONS: `--require "${shim.replaceAll('\\', '/')}"`,
    REPLAY_ACTOR: actor, BOX_BOARD_DEFAULT: board,
    // Two computers: the solver's work folder is under the solver's home, so the owner's `status` is the poster's view.
    HOME: join(directory, `${actor}-home`), USERPROFILE: join(directory, `${actor}-home`)
  });
  if (args.includes('--json')) return JSON.parse(output);
  console.log(output);
  return output;
};
await build({ root: here, logLevel: 'warn', build: { ssr: 'src/local.ts', outDir: join(directory, 'board'), emptyOutDir: false, sourcemap: false } });
const { startLocal } = await import(pathToFileURL(join(directory, 'board', 'local.js')).href);
const local = await startLocal({ schema: join(here, 'schema.sql'), out: join(here, 'out'), port: Number(port), replayDir: directory });
const board = local.url;
/** What the Worker's run does, without waiting a minute for it. */
const read = async () => {
  await local.env.DB.prepare('UPDATE bounties SET details_read_at = 0').run();
  await local.env.DB.prepare("UPDATE to_do SET due_at = 0 WHERE what = 'read'").run();
  for (let turn = 0; turn < 20; turn++) {
    await local.env.DB.prepare("DELETE FROM meta WHERE key LIKE 'budget_%'").run();
    const { state } = await local.refresh();
    if (state === 'done') return;
    assert.equal(state, 'budget-spent');
  }
  assert.fail('The board did not finish reading');
};
const request = (path, options) => fetch(board + path, {
  ...options, headers: { connection: 'close' }, redirect: 'error', signal: AbortSignal.timeout(5000)
});

await git(directory, 'init', '--bare', '-b', 'main', bare);
await git(poster, 'init', '-b', 'main');
// The poster merges under their own Git identity.
await git(poster, 'config', 'user.name', 'demo');
await git(poster, 'config', 'user.email', 'demo@invalid');
writeFileSync(join(poster, 'app.txt'), 'broken\n');
writeFileSync(join(poster, 'TASK.md'), 'Change the word in app.txt from broken to fixed.\n');
await git(poster, 'add', 'app.txt', 'TASK.md');
await git(poster, 'commit', '-m', 'Create the demo project');
await git(poster, 'remote', 'add', 'origin', remote);
await git(poster, 'push', bare, 'main');

const post = (...args) => box('owner', poster, ...args);
const solve = (...args) => box('solver', solver, ...args);
const posted = await post('post', '--task', 'TASK.md', '--reward', '10', '--json');
assert.equal(posted.outcome, 'posted');
const { id } = posted;
const pathname = `/bounties/${id}.json`;
await read();
const detail = async () => {
  const response = await request(pathname);
  assert.equal(response.status, 200, `${pathname}: ${await response.clone().text()}`);
  return response.json();
};
assert.equal((await detail()).bounty.id, id);
console.log(`Posted on the local board: ${board}${pathname}`);

const found = (await solve('discover', '--json')).bounties.find(entry => entry.id === id);
assert(found, 'The solver did not discover the posted bounty');
const taken = await solve('take', found.id, '--json');
assert.equal(taken.outcome, 'taken');
writeFileSync(join(taken.workspace, 'app.txt'), 'fixed\n');
await git(taken.workspace, 'add', 'app.txt');
await git(taken.workspace, 'commit', '-m', 'Fix the demo app');
await git(taken.workspace, 'push', bare, taken.branch);
const submitted = await solve('submit', id, '--json');
assert.equal(submitted.outcome, 'submitted');
assert(Number.isInteger(submitted.pullRequest.number));

if (squash) {
  assert.match(await post('status', id), /1 solution\(s\) waiting/);
  // GitHub's "Squash and merge": one new commit on the bounty branch, the pull request marked merged with it as merge_commit_sha; the solver's head never reaches the branch.
  const facts = JSON.parse(readFileSync(state, 'utf8'));
  const pr = facts.prs.find(entry => entry.number === submitted.pullRequest.number);
  const squashed = join(directory, 'squash');
  await git(directory, 'clone', '-q', bare, squashed);
  await git(squashed, 'checkout', '-q', pr.base.ref);
  await git(squashed, 'merge', '--squash', pr.head.sha);
  await git(squashed, 'commit', '-q', '-m', `${pr.title} (#${pr.number})`);
  const landing = await git(squashed, 'rev-parse', 'HEAD');
  await git(squashed, 'push', '-q', bare, `HEAD:refs/heads/${pr.base.ref}`);
  const at = new Date().toISOString();
  Object.assign(pr, { merged: true, merged_at: at, updated_at: at, state: 'closed', merge_commit_sha: landing });
  writeFileSync(state, JSON.stringify(facts));
  console.log(`Squash merged pull request #${pr.number} into ${pr.base.ref} as ${landing}`);
  await git(poster, 'fetch', '-q', bare, pr.base.ref);
  await git(poster, 'merge', '-q', '--ff-only', 'FETCH_HEAD');
  assert.match(await post('status', id), /#\d+ by solver, merged;/);
  await post('accept', id, String(submitted.pullRequest.number), pr.head.sha);
  const status = await post('status', id);
  assert.match(status, /accepted: #\d+ by @solver, merged on GitHub/);
  assert.match(status, new RegExp(`next: omakase-box close ${id}`));
  assert.match(await post('close', id), /^Closed: bt-[a-f\d]{12}\.\r?\nAccepted: #\d+ by @solver\./);
  assert.equal(JSON.parse(readFileSync(state, 'utf8')).issues[0].state, 'closed');
} else {
  // The poster merges the solver's pushed head with Git, then accepts it by pull request number and commit.
  const solvedPr = JSON.parse(readFileSync(state, 'utf8')).prs.find(entry => entry.number === submitted.pullRequest.number);
  await git(poster, 'fetch', '-q', bare, taken.branch);
  await git(poster, 'merge', '-q', '--no-edit', solvedPr.head.sha);
  await post('accept', id, String(submitted.pullRequest.number), solvedPr.head.sha);
  // `close` pushes the head the poster merged, so GitHub marks the pull request merged, and removes the branch.
  await post('close', id);
}
assert.equal(readFileSync(join(poster, 'app.txt'), 'utf8'), 'fixed\n');
await git(poster, 'push', bare, 'main');
await read();
const merged = (await detail()).bounty;
assert(merged.solution_list.some(pr => pr.number === submitted.pullRequest.number && pr.author === 'solver' && pr.state === 'merged'), 'The board did not see the solver PR merge');
assert.equal(merged.payment.state, 'owed');
assert.equal(merged.payment.owed.to, 'solver');
const solverStatus = await solve('status', id);
assert.equal(solverStatus, `${id} accepted, @owner owes you $10`);
assert.doesNotMatch(solverStatus, /file\(s\) changed/);

// BT110: marking a bounty as paid is removed; the rehearsal stops at the owed state.
console.log(`Owed on the local board (no money moved): ${board}${pathname}`);
if (process.stdout.isTTY) console.log('The board stays up. Ctrl+C to stop.');
else await local.stop();
