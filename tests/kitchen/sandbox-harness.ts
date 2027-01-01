// BT108: the stand-in context for the sandbox runs. The context is the live one (scripts/sandbox-live.mjs buildContext); only the
// addresses differ: the local board, the Stripe, PayPal and GitHub stand-ins on localhost, the built CLI with the gh shim, and a real
// local git remote. setUp does the three manual steps through the board's own routes, as a person does on the page.
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PayPalStandin } from '../platform/paypal-standin.js';
import { StripeStandin } from '../platform/stripe-standin.js';
import { GitHubRestStandin } from '../platform/github-rest-standin.js';
import { startLocal } from '../../packages/box-platform/src/local.js';
import { newSession, manualFactsOf } from '../../scripts/sandbox-run.mjs';
import { buildContext, prepareTools } from '../../scripts/sandbox-live.mjs';

export type Actor = 'owner' | 'solver';

const ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const CLI = join(ROOT, 'packages', 'box-cli', 'dist', 'cli.js');
const GH_STANDIN = join(ROOT, 'kitchen', 'demo', 'gh-standin.cjs');
const SCHEMA = join(ROOT, 'packages', 'box-platform', 'schema.sql');
const OUT = join(ROOT, 'packages', 'box-platform', 'out');
const AMOUNT_MAX = 100;
// The GitHub stand-in assigns ids in order of first sight: the owner first, then the solver.
export const OWNER = { login: 'owner', id: 1 };
export const SOLVER = { login: 'solver', id: 2 };
export const TOKENS = { owner: 'owner-standin-token', solver: 'solver-standin-token' };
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
  const gitDir = (process.env.PATH ?? '').split(delimiter).find(dir => dir && (existsSync(join(dir, 'git')) || existsSync(join(dir, 'git.exe'))));
  if (gitDir === undefined) throw new Error('Git is not on PATH');
  for (const path of [bin, poster, solver, join(home, 'AppData', 'Roaming'), join(home, 'AppData', 'Local')]) mkdirSync(path, { recursive: true });
  writeFileSync(state, JSON.stringify({ issues: [], comments: [], prs: [], labels: [] }));
  writeFileSync(config, '[user]\n\tname = demo\n\temail = demo@invalid\n');
  writeFileSync(shim, SHIM);
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const baseEnv = {
    ...Object.fromEntries(['SystemRoot', 'windir', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR'].flatMap(name => process.env[name] === undefined ? [] : [[name, process.env[name]]])),
    PATH: [bin, dirname(process.execPath), gitDir].join(delimiter), HOME: home, USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local'),
    GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file', BOX_BOARD_DEFAULT: '',
    REPLAY_STATE: state, REPLAY_BARE: bare, REPLAY_REMOTE_URL: 'https://github.com/owner/project.git', REPLAY_GH_STANDIN: GH_STANDIN,
  };
  const env = (actor: Actor) => ({ ...baseEnv, NODE_OPTIONS: `--require "${shim.replaceAll('\\', '/')}"`, REPLAY_ACTOR: actor, BOX_BOARD_DEFAULT: board.url });
  const git = (cwd: string, ...args: string[]): string => {
    const result = spawnSync('git', ['-c', 'user.name=demo', '-c', 'user.email=demo@invalid', ...args], { cwd, env: baseEnv, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  git(directory, 'init', '--bare', '-b', 'main', bare);
  git(poster, 'init', '-b', 'main');
  writeFileSync(join(poster, 'README.md'), '# Demo project\n');
  git(poster, 'add', 'README.md');
  git(poster, 'commit', '-m', 'Create the demo project');
  git(poster, 'remote', 'add', 'origin', 'https://github.com/owner/project.git');
  git(poster, 'push', bare, 'main');

  const stripe = new StripeStandin();
  // The sandbox script's check lists every attempt for the bounty, not only the succeeded ones.
  stripe.listAll = true;
  const stripeUrl = await stripe.start();
  const paypal = new PayPalStandin();
  const paypalUrl = await paypal.start();
  const github = new GitHubRestStandin();
  const githubUrl = await github.start();
  const board = await startLocal({
    schema: SCHEMA, out: OUT, replayDir: directory, testing: false,
    providers: { stripe: { api: stripeUrl, key: 'sk_test_standin' }, paypal: { api: paypalUrl, clientId: 'standin', secret: 'standin' } },
  });
  const sessions: Record<Actor, string> = {
    owner: await newSession(board.env.DB, OWNER.id, OWNER.login, Date.now()),
    solver: await newSession(board.env.DB, SOLVER.id, SOLVER.login, Date.now()),
  };
  const ctx: Record<string, any> = buildContext({
    folder: directory, cli: CLI, env,
    ownerWorkspace: poster, solverWorkspace: solver,
    repository: 'owner/project', solverRepository: 'solver/project', solverPush: bare, land: bare,
    board: { url: board.url, db: board.env.DB, refresh: async () => { const result = await board.refresh(); await board.settle(); return result; } },
    sessions, owner: OWNER, solver: SOLVER,
    stripe: { api: stripeUrl, key: 'sk_test_standin' }, paypal: { api: paypalUrl, clientId: 'standin', secret: 'standin' },
    now: () => Date.now(),
    announce: (line: string) => announced.push(line),
    // Run 2 waits for the owner to pay on the bounty page. The first wait is the owner's payment: the owner pays with PayPal and approves it.
    sleep: async () => { const id = lastPage(); if (!paidByOwner && id !== null) { paidByOwner = true; await ownerPaysWithPayPal(id); } },
    stripeAccount: async () => (await board.env.DB.prepare('SELECT account_id FROM stripe_accounts WHERE github_id = ?').bind(SOLVER.id).first<{ account_id: string }>())?.account_id ?? null,
  });
  const boardCall = ctx.board;
  /** What the script printed for the owner (run 2's bounty page), and whether the owner has paid yet. */
  const announced: string[] = [];
  let paidByOwner = false;
  const lastPage = (): string | null => { const line = announced.findLast(entry => entry.startsWith('Bounty page: ')); return line === undefined ? null : (/\/b\/(bt-[a-f\d]{12})\//.exec(line)?.[1] ?? null); };
  /** The owner's PayPal payment, as the bounty page makes it: the order is approved on PayPal's page, then the board reads it and records the capture. */
  const ownerPaysWithPayPal = async (id: string) => {
    const started = await boardCall('owner', 'POST', `/api/bounties/${id}/payment`, { method: 'paypal', reward: 1 }); // As the page: it names a solver only when the poster has to choose.
    if (started.status !== 200) throw new Error(`paypal: ${started.status} ${JSON.stringify(started.json)}`);
    paypal.approve(new URL(started.json.url).searchParams.get('token')!);
    const seen = await boardCall('owner', 'GET', `/api/bounties/${id}/payment`);
    if (seen.status !== 200) throw new Error(`payment read: ${seen.status}`);
  };

  /** A board route that answers with a redirect or a cookie: the raw response, redirects not followed. */
  const boardRaw = async (actor: Actor | undefined, path: string, cookies: string[] = []) => {
    const headers: Record<string, string> = { connection: 'close', cookie: [...(actor === undefined ? [] : [`__Host-board_session=${sessions[actor]}`]), ...cookies].join('; ') };
    const response = await fetch(board.url + path, { headers, redirect: 'manual', signal: AbortSignal.timeout(10000) });
    const setCookies = response.headers.getSetCookie();
    await response.text();
    return { status: response.status, location: response.headers.get('location'), setCookies };
  };

  const cell = async <T>(sql: string, ...values: (string | number | null)[]): Promise<T | null> => board.env.DB.prepare(sql).bind(...values).first();

  /** The facts the script checks, read by the script's own check. */
  const manualFacts = () => manualFactsOf(board.env.DB, OWNER.id, SOLVER.id);

  /** The three manual steps, done as a person does them on the page. The provider answers are the stand-ins'. */
  const manualSteps = async () => {
    // Step 1, owner: save the Stripe test card 4242 4242 4242 4242 through Stripe's page, then return to the board.
    const started = await boardCall('owner', 'POST', '/api/me/card');
    if (started.status !== 200) throw new Error(`card: ${started.status} ${JSON.stringify(started.json)}`);
    const session = new URL(started.json.url).pathname.split('/').pop();
    const saved = await boardCall('owner', 'PUT', '/api/me/card', { session, maximum: AMOUNT_MAX });
    if (saved.status !== 200) throw new Error(`card saved: ${saved.status} ${JSON.stringify(saved.json)}`);
    // Step 2, solver: connect the Stripe test account through the board, then Stripe's page marks it ready.
    const connect = await boardCall('solver', 'POST', '/api/me/stripe', { country: 'US' });
    if (connect.status !== 200) throw new Error(`stripe connect: ${connect.status} ${JSON.stringify(connect.json)}`);
    const account = (await cell<{ account_id: string }>('SELECT account_id FROM stripe_accounts WHERE github_id = ?', SOLVER.id))!.account_id;
    stripe.accounts.get(account)!.charges_enabled = true;
    const read = await boardCall('solver', 'POST', '/api/me/stripe/refresh', {});
    if (read.status !== 200 || read.json.pay.solver.ready !== true) throw new Error(`stripe read: ${JSON.stringify(read.json)}`);
    // Step 3, solver: connect the PayPal sandbox seller account through PayPal's login page (run 2 needs it).
    const start = await boardRaw('solver', '/auth/paypal');
    const state = new URL(start.location!).searchParams.get('state')!;
    const stateCookie = start.setCookies.map(line => line.split(';')[0]!).find(line => line.startsWith(`${PAYPAL_STATE}=`))!;
    paypal.logins.set('solver-login', { payer_id: 'SOLVERPAYPAL1' });
    const back = await boardRaw('solver', `/auth/paypal/callback?state=${encodeURIComponent(state)}&code=solver-login`, [stateCookie]);
    if (back.status !== 302) throw new Error(`paypal connect: ${back.status}`);
    const pay = await boardCall('owner', 'PATCH', '/api/me/payment-settings', { maximum: AMOUNT_MAX, automatic: true });
    if (pay.status !== 200) throw new Error(`pay: ${pay.status} ${JSON.stringify(pay.json)}`);
  };
  // The website takes five `posted` calls a minute. A real board's runs are minutes apart; here they are not.
  const tool = ctx.tool as (actor: Actor, ...args: string[]) => Promise<unknown>;
  ctx.tool = async (actor: Actor, ...args: string[]) => {
    if (args[0] === 'post') await board.env.DB.prepare("DELETE FROM meta WHERE key = 'post_calls'").run();
    return tool(actor, ...args);
  };
  /** The three steps, then the tool's preparation: the same function the script calls before run 1. */
  const setUp = async () => {
    await manualSteps();
    await prepareTools({ tool: ctx.tool, ownerWorkspace: poster, folder: directory });
  };

  return {
    ctx: { ...ctx, manualFacts } as Record<string, any>, board, stripe, paypal, github, githubUrl, stripeUrl, paypalUrl, tokens: TOKENS, poster, solver, manualSteps, setUp, announced,
    stop: async () => { await board.stop(); await github.stop(); },
  };
}
