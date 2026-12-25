// BT108: the context the sandbox runs use, built from the stand-ins: the local board (its real GitHub reads replayed from the
// GitHub stand-in's state file), the Stripe and PayPal stand-ins, and the built tool's CLI with the same gh shim the local rehearsal
// uses. setUp does the four manual steps through the board's own routes (the card, the Stripe connection, the PayPal vault and the
// PayPal connection), as a person does on the page; the script itself only checks them. Nothing here reaches a live service.
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PayPalStandin } from '../platform/paypal-standin.js';
import { StripeStandin } from '../platform/stripe-standin.js';
import { startLocal } from '../../packages/box-platform/src/local.js';
import { manualFactsOf, newSession } from '../../scripts/sandbox-run.mjs';

export type Actor = 'owner' | 'solver';

const ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const CLI = join(ROOT, 'packages', 'box-cli', 'dist', 'cli.js');
const GH_STANDIN = join(ROOT, 'kitchen', 'demo', 'gh-standin.cjs');
const SCHEMA = join(ROOT, 'packages', 'box-platform', 'schema.sql');
const OUT = join(ROOT, 'packages', 'box-platform', 'out');
// The GitHub stand-in assigns ids in order of first sight: the owner first, then the solver.
const AMOUNT_MAX = 100;
export const OWNER = { login: 'owner', id: 1 };
export const SOLVER = { login: 'solver', id: 2 };
const PAYPAL_STATE = '__Host-board_paypal_state';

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
  const tokens: Record<Actor, string> = {
    owner: await newSession(board.env.DB, OWNER.id, OWNER.login, Date.now()),
    solver: await newSession(board.env.DB, SOLVER.id, SOLVER.login, Date.now()),
  };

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

  const boardCall = async (actor: Actor | undefined, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = { connection: 'close', ...(actor === undefined ? {} : { cookie: `__Host-board_session=${tokens[actor]}` }), ...(method === 'POST' ? { origin: board.url, 'content-type': 'application/json' } : {}) };
    const init: RequestInit = { method, headers, redirect: 'error', signal: AbortSignal.timeout(10000), ...(body === undefined ? {} : { body: JSON.stringify(body) }) };
    const response = await fetch(board.url + path, init);
    const text = await response.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: response.status, json };
  };

  /** A board route that answers with a redirect or a cookie: the raw response, redirects not followed. */
  const boardRaw = async (actor: Actor | undefined, path: string, cookies: string[] = []) => {
    const headers: Record<string, string> = { connection: 'close', cookie: [...(actor === undefined ? [] : [`__Host-board_session=${tokens[actor]}`]), ...cookies].join('; ') };
    const response = await fetch(board.url + path, { headers, redirect: 'manual', signal: AbortSignal.timeout(10000) });
    const setCookies = response.headers.getSetCookie();
    await response.text();
    return { status: response.status, location: response.headers.get('location'), setCookies };
  };

  const cell = async <T>(sql: string, ...values: (string | number | null)[]): Promise<T | null> => board.env.DB.prepare(sql).bind(...values).first();

  const ctx = {
    folder: directory,
    stopAfter: undefined as string | undefined,
    tool,
    board: boardCall,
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
      const taken = await tool('solver', 'take', id, '--into', join(solver, `attempt-${id}`), '--json');
      // Each bounty's fix differs from the last, since earlier fixes are already on the default branch.
      writeFileSync(join(taken.workspace, 'app.txt'), `fixed for ${id}\n`);
      git(taken.workspace, 'add', 'app.txt');
      git(taken.workspace, 'commit', '-m', 'Fix the demo app');
      git(taken.workspace, 'push', bare, taken.branch);
      const submitted = await tool('solver', 'submit', id, '--json');
      return { number: submitted.pullRequest.number, sha: git(taken.workspace, 'rev-parse', 'HEAD') };
    },
    // Asked from each provider: every attempt for this bounty's id. A Stripe intent that succeeded or was declined is listed.
    payments: async (provider: string, id: string) => {
      if (provider === 'stripe') return stripe.intents.filter(intent => intent.metadata['bounty'] === id).map(intent => ({ state: intent.status, amount: intent.amount }));
      if (provider === 'paypal') return paypal.orders.filter(order => order.custom_id === id).map(order => ({ state: order.status === 'COMPLETED' ? 'succeeded' : order.status.toLowerCase(), amount: Math.round(Number(order.amount) * 100) }));
      throw new Error(`no provider ${provider}`);
    },
    setRail: async (rail: 'stripe' | 'paypal') => {
      const response = await boardCall('owner', 'POST', '/api/me/payment-rail', { rail, fallback: false });
      if (response.status !== 200) throw new Error(`payment-rail: ${response.status} ${JSON.stringify(response.json)}`);
    },
    cardNow: async () => (await cell<{ payment_method: string }>('SELECT payment_method FROM pay_settings WHERE github_id = ?', OWNER.id))?.payment_method ?? null,
    // The one exception the script makes: the owner's saved card method points at the test card for run 3, and back again.
    setCard: async (method: string) => { await board.env.DB.prepare('UPDATE pay_settings SET payment_method = ? WHERE github_id = ?').bind(method, OWNER.id).run(); },
    attachCard: async (method: string) => {
      const customer = (await cell<{ customer_id: string }>('SELECT customer_id FROM pay_settings WHERE github_id = ?', OWNER.id))!.customer_id;
      const response = await fetch(`${stripeUrl}/v1/payment_methods/${method}/attach`, { method: 'POST', body: new URLSearchParams({ customer }) });
      if (response.status !== 200) throw new Error(`attach ${method}: ${response.status}`);
    },
    solverRows: async () => ({
      stripe: await cell('SELECT * FROM stripe_accounts WHERE github_id = ?', SOLVER.id),
      paypal: await cell('SELECT * FROM paypal_accounts WHERE github_id = ?', SOLVER.id),
    }),
    putSolverRows: async (rows: { stripe: Record<string, unknown> | null; paypal: Record<string, unknown> | null }) => {
      if (rows.stripe !== null) { const r = rows.stripe; await board.env.DB.prepare('INSERT OR REPLACE INTO stripe_accounts (github_id, account_id, ready, ready_at, ready_version) VALUES (?, ?, ?, ?, ?)').bind(r['github_id'] as number, r['account_id'] as string, r['ready'] as number, r['ready_at'] as number, r['ready_version'] as number).run(); }
      if (rows.paypal !== null) { const r = rows.paypal; await board.env.DB.prepare('INSERT OR REPLACE INTO paypal_accounts (github_id, payer_id, at) VALUES (?, ?, ?)').bind(r['github_id'] as number, r['payer_id'] as string, r['at'] as number).run(); }
    },
    removeSolverRows: async () => {
      await board.env.DB.prepare('DELETE FROM stripe_accounts WHERE github_id = ?').bind(SOLVER.id).run();
      await board.env.DB.prepare('DELETE FROM paypal_accounts WHERE github_id = ?').bind(SOLVER.id).run();
    },
    /** The four facts the script checks before any run, read from the local database by the script's own check. */
    manualFacts: () => manualFactsOf(board.env.DB, OWNER.id, SOLVER.id),
  };

  /** The manual steps, done as a person does them on the page. Connection and card steps are fed to the stand-ins as the providers would answer. */
  const setUp = async () => {
    await tool('owner', 'config', 'set', 'board', board.url);
    await tool('solver', 'config', 'set', 'board', board.url);
    await tool('solver', 'config', 'set', 'solving', 'allowed');
    await tool('solver', 'discover', '--from', 'now', '--any-language');
    await tool('owner', 'allow', '--reward', '1');
    // Step 1, owner: save the Stripe test card 4242 4242 4242 4242 through Stripe's page, then return to the board.
    const started = await boardCall('owner', 'POST', '/api/me/card');
    if (started.status !== 200) throw new Error(`card: ${started.status} ${JSON.stringify(started.json)}`);
    const session = new URL(started.json.url).pathname.split('/').pop();
    const saved = await boardCall('owner', 'POST', '/api/me/card/saved', { session, maximum: AMOUNT_MAX });
    if (saved.status !== 200) throw new Error(`card saved: ${saved.status} ${JSON.stringify(saved.json)}`);
    // Step 2, owner: approve PayPal on the PayPal sandbox page, then return to the board.
    const vault = await boardCall('owner', 'POST', '/api/me/paypal/vault');
    if (vault.status !== 200) throw new Error(`paypal vault: ${vault.status} ${JSON.stringify(vault.json)}`);
    const setupId = (await cell<{ setup_id: string }>('SELECT setup_id FROM paypal_vault_setup WHERE github_id = ?', OWNER.id))!.setup_id;
    const vaulted = await boardCall('owner', 'POST', '/api/me/paypal/vault/saved', { setup_token: setupId, maximum: AMOUNT_MAX });
    if (vaulted.status !== 200) throw new Error(`paypal saved: ${vaulted.status} ${JSON.stringify(vaulted.json)}`);
    // Step 3, solver: connect the Stripe test account through the board, then Stripe's page marks it ready.
    const connect = await boardCall('solver', 'POST', '/api/me/stripe/connect', { country: 'US' });
    if (connect.status !== 200) throw new Error(`stripe connect: ${connect.status} ${JSON.stringify(connect.json)}`);
    const account = (await cell<{ account_id: string }>('SELECT account_id FROM stripe_accounts WHERE github_id = ?', SOLVER.id))!.account_id;
    stripe.accounts.get(account)!.charges_enabled = true;
    const read = await boardCall('solver', 'POST', '/api/me/stripe/read', {});
    if (read.status !== 200 || read.json.pay.solver.ready !== true) throw new Error(`stripe read: ${JSON.stringify(read.json)}`);
    // Step 4, solver: connect the PayPal sandbox seller account through PayPal's login page.
    const start = await boardRaw('solver', '/auth/paypal');
    const state = new URL(start.location!).searchParams.get('state')!;
    const stateCookie = start.setCookies.map(line => line.split(';')[0]!).find(line => line.startsWith(`${PAYPAL_STATE}=`))!;
    paypal.logins.set('solver-login', { payer_id: 'SOLVERPAYPAL1' });
    const back = await boardRaw('solver', `/auth/paypal/callback?state=${encodeURIComponent(state)}&code=solver-login`, [stateCookie]);
    if (back.status !== 302) throw new Error(`paypal connect: ${back.status}`);
    // The owner's settings, through the board's own routes, as the page sends them.
    await ctx.setRail('stripe');
    const pay = await boardCall('owner', 'POST', '/api/me/pay', { maximum: AMOUNT_MAX, automatic: true });
    if (pay.status !== 200) throw new Error(`pay: ${pay.status} ${JSON.stringify(pay.json)}`);
  };

  return { ctx, board, stripe, paypal, setUp, stop: async () => { await board.stop(); } };
}

