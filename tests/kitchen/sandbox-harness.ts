// BT108: the context the sandbox runs use, built from the stand-ins: the local board (its real GitHub reads replayed from the
// GitHub stand-in's state file), the Stripe and PayPal stand-ins, and the built tool's CLI with the same gh shim the local rehearsal
// uses. The four manual steps (card, PayPal approval, Stripe connection, PayPal connection) are simulated here by writing the rows
// the website writes; the script itself only checks them. Nothing here reaches a live service.
import { execFile, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PayPalStandin } from '../platform/paypal-standin.js';
import { StripeStandin } from '../platform/stripe-standin.js';
import { startLocal } from '../../packages/box-platform/src/local.js';
import { newSession } from '../../scripts/sandbox-run.mjs';

const ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const CLI = join(ROOT, 'packages', 'box-cli', 'dist', 'cli.js');
const GH_STANDIN = join(ROOT, 'kitchen', 'demo', 'gh-standin.cjs');
const SCHEMA = join(ROOT, 'packages', 'box-platform', 'schema.sql');
const OUT = join(ROOT, 'packages', 'box-platform', 'out');
export type Actor = 'owner' | 'solver';
// The GitHub stand-in assigns ids in order of first sight: the owner first, then the solver.
export const OWNER = { login: 'owner', id: 1 };
export const SOLVER = { login: 'solver', id: 2 };

const SHIM = String.raw`
const cp = require('node:child_process');
const original = cp.spawnSync;
cp.spawnSync = function (file, args, options) {
  const base = String(file).split(/[\\/]/).pop().toLowerCase();
  if (/^gh(?:\.exe)?$/.test(base)) return original.call(this, process.execPath, [process.env.REPLAY_GH_STANDIN, ...args], options);
  if (/^git(?:\.exe)?$/.test(base)) args = args.map(arg => arg === process.env.REPLAY_REMOTE_URL ? process.env.REPLAY_BARE : arg);
  return original.call(this, file, args, options);
};
require('node:module').syncBuiltinESMExports();
`;

export async function makeHarness(directory: string) {
  mkdirSync(directory, { recursive: true });
  const home = join(directory, 'home');
  const bin = join(directory, 'bin');
  const bare = join(directory, 'remote.git');
  const poster = join(directory, 'poster');
  const solver = join(directory, 'solver');
  const state = join(directory, 'state.json');
  const shim = join(directory, 'shim.cjs');
  const config = join(directory, 'gitconfig');
  const gitDir = (process.env.PATH ?? '').split(delimiter).find(dir => dir && existsSync(join(dir, 'git')));
  if (gitDir === undefined) throw new Error('Git is not on PATH');
  for (const path of [bin, poster, solver, join(home, 'AppData', 'Roaming'), join(home, 'AppData', 'Local')]) mkdirSync(path, { recursive: true });
  writeFileSync(state, JSON.stringify({ issues: [], comments: [], prs: [], labels: [] }));
  writeFileSync(config, '');
  writeFileSync(shim, SHIM);
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const env = {
    ...Object.fromEntries(['SystemRoot', 'windir', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR'].flatMap(name => process.env[name] === undefined ? [] : [[name, process.env[name]]])),
    PATH: [bin, dirname(process.execPath), gitDir].join(delimiter), HOME: home, USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local'),
    GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file',
    REPLAY_STATE: state, REPLAY_BARE: bare, REPLAY_REMOTE_URL: 'https://github.com/owner/project.git', REPLAY_GH_STANDIN: GH_STANDIN,
  };
  const git = (cwd: string, ...args: string[]): string => {
    const result = spawnSync('git', ['-c', 'user.name=demo', '-c', 'user.email=demo@invalid', ...args], { cwd, env, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  git(directory, 'init', '--bare', '-b', 'main', bare);
  git(poster, 'init', '-b', 'main');
  writeFileSync(join(poster, 'app.txt'), 'broken\n');
  writeFileSync(join(poster, 'TASK.md'), 'Change the word in app.txt from broken to fixed.\n');
  git(poster, 'add', 'app.txt', 'TASK.md');
  git(poster, 'commit', '-m', 'Create the demo project');
  git(poster, 'remote', 'add', 'origin', 'https://github.com/owner/project.git');
  git(poster, 'push', bare, 'main');

  const stripe = new StripeStandin();
  const stripeUrl = await stripe.start();
  const paypal = new PayPalStandin();
  const paypalUrl = await paypal.start();
  const board = await startLocal({
    schema: SCHEMA, out: OUT, replayDir: directory, testing: false,
    providers: { stripe: { api: stripeUrl, key: 'sk_test_standin' }, paypal: { api: paypalUrl, clientId: 'standin', secret: 'standin' } },
  });
  const posted = new Map<string, any>();
  const tokens: Record<Actor, string> = { owner: await newSession(board.env.DB, OWNER.id, OWNER.login, Date.now()), solver: await newSession(board.env.DB, SOLVER.id, SOLVER.login, Date.now()) };

  // Asynchronous on purpose: the board serves in this process, and a blocking call would stop it answering the CLI.
  const tool = async (actor: Actor, ...args: string[]): Promise<any> => {
    const cwd = actor === 'owner' ? poster : solver;
    const result: { status: number; stdout: string; stderr: string } = await new Promise(done => {
      execFile(process.execPath, [CLI, ...args], {
        cwd, encoding: 'utf8', env: { ...env, NODE_OPTIONS: `--require "${shim.replaceAll('\\', '/')}"`, REPLAY_ACTOR: actor, BOX_BOUNTY_SETTINGS_DIR: join(directory, `${actor}-settings`) },
      }, (error, stdout, stderr) => done({ status: error === null ? 0 : (typeof error.code === 'number' ? error.code : 1), stdout: String(stdout), stderr: String(stderr) }));
    });
    if (result.status !== 0) throw new Error(`omakase-box ${args.join(' ')} (${actor}) exited ${result.status}: ${result.stdout}${result.stderr}`);
    const output = result.stdout.trim();
    const parsed = args.includes('--json') ? JSON.parse(output) : output;
    if (actor === 'owner' && args[0] === 'post' && args[1] !== undefined) posted.set(args[1], parsed);
    return parsed;
  };

  const ctx = {
    folder: directory,
    tool,
    board: async (actor: Actor | undefined, method: string, path: string, body?: unknown) => {
      const headers = { connection: 'close', ...(actor === undefined ? {} : { cookie: `__Host-board_session=${tokens[actor]}` }), ...(method === 'POST' ? { origin: board.url, 'content-type': 'application/json' } : {}) };
      const init: RequestInit = { method, headers, redirect: 'error', signal: AbortSignal.timeout(10000), ...(body === undefined ? {} : { body: JSON.stringify(body) }) };
      const response = await fetch(board.url + path, init);
      const text = await response.text();
      let json = null;
      try { json = JSON.parse(text); } catch { json = null; }
      return { status: response.status, json };
    },
    // The owner's default branch reaches GitHub after the merge, as a merge on GitHub would land it (the rehearsal does the same push).
    land: async () => {
      git(poster, 'fetch', '-q', bare, 'main');
      git(poster, 'merge', '-q', '--ff-only', 'FETCH_HEAD');
      git(poster, 'push', bare, 'main');
    },
    refresh: async () => {
      await board.refresh();
      await board.env.DB.prepare("DELETE FROM meta WHERE key LIKE 'budget_%'").run();
    },
    hint: async (id: string, event: string) => {
      const post = posted.get(id);
      const response = await fetch(`${board.url}/api/hint`, { method: 'POST', headers: { connection: 'close' }, body: JSON.stringify({ repository: post.repository, issue: post.issue.number, bounty: id, event }) });
      return response.status;
    },
    solverSubmit: async (id: string) => {
      const found = (await tool('solver', 'discover', '--json')).bounties.find((entry: { id: string }) => entry.id === id);
      if (!found) throw new Error('the solver did not discover the bounty');
      const taken = await tool('solver', 'take', id, '--into', join(solver, 'attempt'), '--json');
      writeFileSync(join(taken.workspace, 'app.txt'), 'fixed\n');
      git(taken.workspace, 'add', 'app.txt');
      git(taken.workspace, 'commit', '-m', 'Fix the demo app');
      git(taken.workspace, 'push', bare, taken.branch);
      const submitted = await tool('solver', 'submit', id, '--json');
      return { number: submitted.pullRequest.number, sha: git(taken.workspace, 'rev-parse', 'HEAD') };
    },
    payments: async (provider: string, id: string) => {
      if (provider !== 'stripe') throw new Error('the PayPal list is not built in this harness');
      return stripe.intents.filter((intent: { metadata: Record<string, string> }) => intent.metadata['bounty'] === id).map((intent: { status: string; amount: number }) => ({ state: intent.status, amount: intent.amount }));
    },
  };

  /** The four manual steps, simulated as the website would leave them: the card, the Stripe connection, the rail and automatic payment. */
  const setUp = async () => {
    await tool('owner', 'config', 'set', 'board', board.url);
    await tool('solver', 'config', 'set', 'board', board.url);
    await tool('solver', 'config', 'set', 'solving', 'allowed');
    await tool('solver', 'discover', '--from', 'now', '--any-language');
    await tool('owner', 'allow', '--reward', '1');
    stripe.accounts.set('acct_standin_solver', { charges_enabled: true });
    await board.env.DB.prepare('INSERT INTO pay_settings (github_id, customer_id, payment_method, card_label) VALUES (?, ?, ?, ?)').bind(OWNER.id, 'cus_standin_owner', 'pm_card_visa', 'visa ending 4242').run();
    await board.env.DB.prepare('INSERT INTO stripe_accounts (github_id, account_id) VALUES (?, ?)').bind(SOLVER.id, 'acct_standin_solver').run();
    await board.env.DB.prepare('UPDATE stripe_accounts SET ready = 1 WHERE github_id = ?').bind(SOLVER.id).run();
    // The owner's settings, through the board's own routes, as the page sends them.
    const rail = await ctx.board('owner', 'POST', '/api/me/payment-rail', { rail: 'stripe', fallback: false });
    if (rail.status !== 200) throw new Error(`payment-rail: ${rail.status} ${JSON.stringify(rail.json)}`);
    const pay = await ctx.board('owner', 'POST', '/api/me/pay', { maximum: 100, automatic: true });
    if (pay.status !== 200) throw new Error(`pay: ${pay.status} ${JSON.stringify(pay.json)}`);
  };

  return { ctx, board, stripe, paypal, setUp, stop: async () => { await board.stop(); } };
}

export { copyFileSync, readFileSync };
