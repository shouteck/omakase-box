#!/usr/bin/env node
// BT108: the sandbox runs on this computer. The board is the local board (packages/box-platform/src/local.ts) with a database file
// that survives between runs. GitHub is the real sandbox repository and the solver's fork of it; Stripe and PayPal are their test
// systems. Nothing is deployed and nothing reaches the live site. Payment results are read from the providers, not from the database.
//
// node scripts/sandbox-run.mjs [--fresh] [--data <folder outside the repository>] [--run <1-6>]
// node scripts/sandbox-run.mjs --check-paypal [--data <folder>]   PayPal's full list for runs 2, 3 and 4, later (delayed up to three hours)
// The board's fixed address is http://127.0.0.1:8790; register its PayPal return address exactly as the script prints it.
// Keys: from the environment or from keys.env in the data folder (read by this user only); the script creates it empty when missing.
// Exit 0: every run that was asked for passed. 1: a run failed or the script stopped in a run. 2: refused or stopped before any run.
import { execFile, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as netServer } from 'node:net';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  GITHUB_API, GITHUB_WEB, KEY_NAMES, PAYPAL_SANDBOX_API, PAYPAL_SANDBOX_WEB, Refusal, SANDBOX_REPOSITORY, STRIPE_API, STRIPE_VERSION, buildContext, checkAddress, closeOpened,
  DISCOVER_START, childRun, gitHelperEnv, ghAccount, ghToken, journalOf, loadKeys, paypalPayments, prepareTools, quiet, redacted, writeSettings,
} from './sandbox-live.mjs';
import { PRETEND_SOLVER, startRelay } from './sandbox-relay.mjs';
import { RUN_NAMES, RUNS as RUN_FUNCTIONS, exitCodeFor, finishRun, readRuns, readState, repairAtStart, resultLine } from './sandbox-runs.mjs';

export { Refusal, SANDBOX_REPOSITORY, STRIPE_API, STRIPE_VERSION, PAYPAL_SANDBOX_API, PAYPAL_SANDBOX_WEB };
export const REQUIRED_ENV = KEY_NAMES;
/** The six runs, by name, in order. */
export const RUNS = RUN_NAMES;
/**
 * The board's one fixed port, on 127.0.0.1. PayPal sends the solver back to the return address, which must be registered in the
 * sandbox app exactly, so the port never changes. If it is taken, the script stops and says so.
 */
export const BOARD_PORT = 8790;
export const PAYPAL_RETURN = `http://127.0.0.1:${BOARD_PORT}/auth/paypal/callback`;

/**
 * The words of the board's buttons, read from the built Your page (Chromium, the board on 127.0.0.1): the owner's tab "Owner" and
 * under "How you pay" the buttons "Add Stripe" and "Add PayPal"; the solver's tab "Solver" and under "Straight to your account" the
 * "Connect" buttons of the Stripe and PayPal rows. wave/S1 changes the page: change them here, then run.
 */
export const PAGE_WORDS = {
  tabOwner: 'Owner',
  tabSolver: 'Solver',
  addStripe: 'Add Stripe',
  addPayPal: 'Add PayPal',
  connect: 'Connect',
  continueStripe: 'Continue on Stripe',
};

// The one-time manual steps, in plain words. The script checks each one in the local database (manualFactsOf) and prints only the
// ones still missing. Each step is done once; the database keeps it between runs. Saving the first card also turns automatic payment on.
export const MANUAL_FACTS = ['ownerCard', 'ownerPayPal', 'solverStripe', 'solverPayPal'];
export const MANUAL_STEPS = [
  `1. Owner, the card. In the owner window (the owner link), open the tab "${PAGE_WORDS.tabOwner}" and, under "How you pay", choose "${PAGE_WORDS.addStripe}". On Stripe's page, type the test card number 4242 4242 4242 4242, any date in the future, any three digits and any name, then continue. The board comes back and shows the card under "How you pay".`,
  `2. Owner, PayPal. In the same owner window, under "How you pay", choose "${PAGE_WORDS.addPayPal}". PayPal's sandbox page opens: sign in with the sandbox buyer account and approve. The board comes back and shows "Saved with PayPal".`,
  `3. Solver, Stripe. Open the solver link in a private window of Google Chrome, not Safari (Safari refuses the sign-in cookie the link sets on 127.0.0.1). The page opens signed in. Choose the tab "${PAGE_WORDS.tabSolver}" at the top of "Your page". Under "Straight to your account", in the Stripe row, choose "${PAGE_WORDS.connect}", pick the bank's country in the Connect Stripe window, then "${PAGE_WORDS.continueStripe}" and fill in Stripe's test form. The board comes back and the Stripe row says "Connected".`,
  `4. Solver, PayPal. In the same solver window, under "Straight to your account", in the PayPal row, choose "${PAGE_WORDS.connect}", sign in to the PayPal sandbox with the seller account and approve. The board comes back and the PayPal row says "Connected".`,
];

export function missingEnv(env) {
  return REQUIRED_ENV.filter(name => (env[name] ?? '') === '');
}

/** The four facts, read from the local database: the owner's card, the owner's PayPal vault, the solver's ready Stripe account and the solver's PayPal account. */
export async function manualFactsOf(db, ownerId, solverId) {
  const first = (sql, ...values) => db.prepare(sql).bind(...values).first();
  return {
    ownerCard: (await first('SELECT payment_method FROM pay_settings WHERE github_id = ? AND payment_method IS NOT NULL', ownerId)) !== null,
    ownerPayPal: (await first('SELECT payment_token FROM paypal_vault WHERE github_id = ?', ownerId)) !== null,
    solverStripe: (await first('SELECT ready FROM stripe_accounts WHERE github_id = ? AND ready = 1', solverId)) !== null,
    solverPayPal: (await first('SELECT payer_id FROM paypal_accounts WHERE github_id = ?', solverId)) !== null,
  };
}

/** The manual steps still to do, in order. Only these are printed after the check. */
export function missingSteps(facts) {
  return MANUAL_STEPS.filter((_, index) => facts[MANUAL_FACTS[index]] !== true);
}

export function checkStripeKey(key) {
  if (typeof key !== 'string' || !key.startsWith('sk_test_')) throw new Refusal('STRIPE_SECRET_KEY is not a test-mode key (it must start with sk_test_); nothing was called');
}

export function checkStripeApi(url) {
  if (url !== undefined && url !== STRIPE_API) throw new Refusal(`STRIPE_API must be ${STRIPE_API}; nothing was called`);
}

export function checkPayPalApi(url) {
  if (url !== undefined && url !== PAYPAL_SANDBOX_API) throw new Refusal(`PAYPAL_API must be ${PAYPAL_SANDBOX_API}, the sandbox host; nothing was called`);
}

/** The solver's PayPal sign-in address (PAYPAL_WEB) must be the sandbox site, or the Connect button would open the live site. */
export function checkPayPalWeb(url) {
  if (url !== undefined && url !== PAYPAL_SANDBOX_WEB) throw new Refusal(`PAYPAL_WEB must be ${PAYPAL_SANDBOX_WEB}, the sandbox sign-in site; nothing was called`);
}

/** The one line when Connect is off for the test account (Stripe's Accounts v2 is not enabled). */
export const STRIPE_CONNECT_OFF = 'Stripe Connect is off for this test account. Turn it on: https://dashboard.stripe.com/test/connect';

/**
 * The keys, checked before any link is printed: one GET /v1/account to Stripe, one read-only GET /v2/core/accounts?limit=1 (Connect is on),
 * one PayPal token call and one setup token (as the board's vault setup asks). Returns the one line to print when a key is refused or a provider cannot be reached, or null when all pass.
 * Nothing here prints a value or any of the provider's text. `send` is fetch, or a stand-in in the tests.
 */
export async function checkProviderKeys({ stripeApi, stripeKey, paypalApi, clientId, secret, port = BOARD_PORT }, send = fetch) {
  const call = async (url, init) => {
    try { return await send(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15000) }); } catch { return null; }
  };
  const unreachable = answer => answer === null || answer.status >= 500 || answer.status === 429;
  const stripe = await call(`${stripeApi}/v1/account`, { headers: { authorization: `Bearer ${stripeKey}`, 'stripe-version': STRIPE_VERSION } });
  if (unreachable(stripe)) return 'Stripe could not be reached from this computer.';
  if (stripe.status === 401 || stripe.status === 403) return 'Stripe refused the key.';
  if (stripe.status >= 300) return 'Stripe could not be reached from this computer.';
  // Read only: a list of one connected account. Nothing is created. Connect switched off makes Stripe refuse the v2 accounts API.
  const connect = await call(`${stripeApi}/v2/core/accounts?limit=1`, { headers: { authorization: `Bearer ${stripeKey}`, 'stripe-version': STRIPE_VERSION } });
  if (unreachable(connect)) return 'Stripe could not be reached from this computer.';
  if (connect.status >= 300) {
    let error = {};
    try { error = (await connect.json())?.error ?? {}; } catch { error = {}; }
    const code = typeof error.code === 'string' ? error.code : '';
    const message = typeof error.message === 'string' ? error.message : '';
    if (code === 'accounts_v2_access_blocked' || /accounts v2.*not enabled/i.test(message)) return STRIPE_CONNECT_OFF;
    return /^[a-z_]{1,80}$/.test(code) ? `Stripe answered with error code ${code}.` : `Stripe answered with status ${connect.status}.`;
  }
  const token = await call(`${paypalApi}/v1/oauth2/token`, { method: 'POST', headers: { authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials' });
  if (unreachable(token)) return 'PayPal could not be reached from this computer.';
  const refusedClient = 'PayPal refused the client ID or secret. Use the Sandbox ones of the app, not Live.';
  if (token.status !== 200) return refusedClient;
  let access = null;
  try { access = (await token.json())?.access_token ?? null; } catch { access = null; }
  if (typeof access !== 'string') return refusedClient;
  const setup = await call(`${paypalApi}/v3/vault/setup-tokens`, { method: 'POST', headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' }, body: JSON.stringify({ payment_source: { paypal: { usage_type: 'MERCHANT', customer_type: 'CONSUMER', experience_context: { return_url: `http://127.0.0.1:${port}/me/?vault=return`, cancel_url: `http://127.0.0.1:${port}/me/#pay` } } } }) });
  if (unreachable(setup)) return 'PayPal could not be reached from this computer.';
  if (setup.status === 403) return 'In the PayPal app, switch on saving payment methods (Vault).';
  if (setup.status >= 300) return `PayPal did not start a setup token (answer ${setup.status}).`;
  return null;
}

export function checkRepository(name) {
  if (name !== SANDBOX_REPOSITORY) throw new Refusal(`the repository must be exactly ${SANDBOX_REPOSITORY}; nothing was called`);
}

/** The board address must be this computer: localhost or 127.0.0.1 with a port. */
export function checkLocalAddress(url) {
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d{1,5}$/.test(url)) throw new Refusal('the board address is not on this computer; nothing was called');
}

/** The tool's own board address, read from its settings before any command, must be the local board. */
export function checkToolBoard(toolBoard, localUrl) {
  if (toolBoard !== localUrl) throw new Refusal(`the tool's board address is not the local board; the run stops before any command, so nothing can reach the live site`);
}

/** The board must be given the Stripe and PayPal settings, or it could not save a card or pay anyone. Checked before the board starts. */
export function checkBoardProviders(options) {
  const providers = options?.providers ?? {};
  if (!providers.stripe?.api || !providers.stripe?.key || !providers.paypal?.api || !providers.paypal?.clientId || !providers.paypal?.secret) {
    throw new Refusal('the board was not given the Stripe and PayPal settings, so it could not take a card or a payment; nothing was called');
  }
  if (providers.paypal.web !== PAYPAL_SANDBOX_WEB) throw new Refusal(`the board's PayPal sign-in site must be ${PAYPAL_SANDBOX_WEB}, the sandbox; nothing was called`);
}

/** The board's start options, as the sandbox run gives them: the local database file, the real GitHub, the fixed port, the providers. */
export function boardOptions({ platform, folder, ownerToken, githubApi, stripe, paypal, port = BOARD_PORT }) {
  // The board reads GitHub through the relay's address only: never api.github.com directly.
  if (typeof githubApi !== 'string' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(githubApi)) throw new Refusal('the board must read GitHub through the local relay; nothing was called');
  return {
    schema: join(platform, 'schema.sql'), out: join(platform, 'out'), file: join(folder, 'board.sqlite'), port,
    github: { api: githubApi, web: GITHUB_WEB, token: ownerToken }, testing: false,
    providers: {
      stripe: { api: stripe.api, key: stripe.key },
      paypal: { api: paypal.api, web: PAYPAL_SANDBOX_WEB, clientId: paypal.clientId, secret: paypal.secret },
    },
  };
}

/** Whether a local port is free on 127.0.0.1. */
function portFree(port) {
  return new Promise(done => {
    const probe = netServer();
    probe.once('error', () => done(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => done(true)));
  });
}

/**
 * Starts the board with the given start function (the sandbox run passes the real one). Refuses before starting when the providers are
 * missing, and when the fixed port is taken: a clear stop, never a crash in the middle of a run.
 */
export async function openBoard(options, start) {
  checkBoardProviders(options);
  if (!(await portFree(options.port))) throw new Refusal(`port ${options.port} is taken by another program; close it, then run again; nothing was called`);
  return start(options);
}

/**
 * --check-paypal: PayPal's full list of payments for the bounties of runs 2, 3 and 4, read later (the list is delayed by up to three
 * hours). Run 2 expects exactly one payment; runs 3 and 4 expect none. Returns the result lines and the exit code (0, 1, or 2 when no run is recorded).
 */
export async function checkPayPalLater(folder, { api, clientId, secret, now }) {
  const recorded = readRuns(folder).filter(entry => typeof entry.bounty === 'string' && [2, 3, 4].includes(entry.run)).sort((first, second) => first.run - second.run);
  if (recorded.length === 0) return { lines: ['No run 2, 3 or 4 is recorded with a bounty, so there is nothing to check on PayPal\'s full list.'], code: 2 };
  const lines = [];
  let pass = true;
  for (const entry of recorded) {
    const list = await paypalPayments(api, clientId, secret, entry.bounty, now);
    const succeeded = list.filter(payment => payment.state === 'succeeded').length;
    const ok = entry.run === 2 ? list.length === 1 && succeeded === 1 : list.length === 0;
    pass = pass && ok;
    lines.push(resultLine(entry.run, entry.run === 2 ? 'one PayPal test payment of $1 on PayPal\'s full list for this bounty' : 'no payment attempt on PayPal\'s full list for this bounty', `${list.length} payment(s) on PayPal's full list for this bounty, ${succeeded} succeeded`, ok));
  }
  return { lines, code: pass ? 0 : 1 };
}

const SKIP_IN_SOURCES = new Set(['node_modules', 'out', 'dist', '.next', '.git']);

/** The newest modification time of any file under a folder, leaving out what a build writes. Zero for a missing folder. */
export function newestIn(folder) {
  if (!existsSync(folder)) return 0;
  let newest = 0;
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (SKIP_IN_SOURCES.has(entry.name)) continue;
    const path = join(folder, entry.name);
    newest = Math.max(newest, entry.isDirectory() ? newestIn(path) : statSync(path).mtimeMs);
  }
  return newest;
}

/** A build output is stale when it is missing or older than any file in its sources. */
export function isStale(output, sources) {
  if (!existsSync(output)) return true;
  const at = statSync(output).mtimeMs;
  return sources.some(source => newestIn(source) > at);
}

/** The first line of a build's output that names an error (else its first non-empty line), cut to 200 characters. Empty when there is none. */
export function firstErrorLine(output) {
  const lines = String(output).split(/\r?\n/).map(line => line.trim()).filter(line => line !== '');
  const line = lines.find(text => /error/i.test(text)) ?? lines[0] ?? '';
  return line.length > 200 ? `${line.slice(0, 197)}...` : line;
}

/**
 * Runs one build command with no key in its environment. Returns its exit code and the first error line of its output (kept here
 * for the refusal only; the full output is not printed).
 */
function runBuild(file, args, cwd) {
  const env = { ...process.env };
  for (const name of KEY_NAMES) delete env[name];
  const [command, commandArgs] = quiet(file, args);
  const run = spawnSync(command, commandArgs, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 });
  return { status: run.status ?? 1, line: firstErrorLine(`${run.stdout ?? ''}\n${run.stderr ?? ''}`) };
}

/** A build's answer: its exit code and, when it failed, the first error line. A bare number is an exit code with no line. */
const answerOf = result => typeof result === 'number' ? { status: result, line: '' } : { status: result.status, line: result.line ?? '' };
const withLine = (words, line) => line === '' ? words : `${words} First error line: ${line}`;

/**
 * The build the board's pages and the tool need, with the repository's own commands: the tool (node scripts/workspace.mjs build) and
 * the website (next build in packages/box-platform, as the platform suite runs it). Each is built only when it is missing or older than
 * its sources. A build that fails stops the run before any call. Returns the names of what was built.
 */
export function ensureBuilt(root, run = runBuild) {
  const platform = join(root, 'packages', 'box-platform');
  // A linked node_modules points outside this checkout, and the website build refuses packages from outside it (Next.js): refused by name.
  for (const dependencies of [join(root, 'node_modules'), join(platform, 'node_modules')]) {
    if (existsSync(dependencies) && lstatSync(dependencies).isSymbolicLink()) throw new Refusal('node_modules is linked from another folder, and the website build refuses packages outside this checkout. Run: node scripts/pnpm.mjs install --frozen-lockfile; nothing was called');
  }
  const next = join(platform, 'node_modules', 'next', 'dist', 'bin', 'next');
  if (!existsSync(next)) throw new Refusal('the website dependencies are not installed; run node scripts/pnpm.mjs install --frozen-lockfile once in this checkout, then run the script again; nothing was called');
  const built = [];
  const tool = join(root, 'packages', 'box-cli', 'dist', 'cli.js');
  if (isStale(tool, [join(root, 'packages', 'box-cli', 'src'), join(root, 'packages', 'box-bounty')])) {
    const tool1 = answerOf(run(process.execPath, [join(root, 'scripts', 'workspace.mjs'), 'build'], root));
    if (tool1.status !== 0) throw new Refusal(withLine('the tool did not build (node scripts/workspace.mjs build); nothing was called', tool1.line));
    built.push('the tool');
  }
  if (isStale(join(platform, 'out', 'index.html'), [platform])) {
    const site = answerOf(run(process.execPath, [next, 'build'], platform));
    if (site.status !== 0) throw new Refusal(withLine('the website did not build (next build in packages/box-platform); nothing was called', site.line));
    built.push('the website');
  }
  return built;
}

/** The board keeps the SHA-256 of the cookie token, never the token (account.ts hashOf). */
export function hashOf(token) {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function cookieFor(token) {
  return `__Host-board_session=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${30 * 24 * 60 * 60}`;
}

/** The data folder is outside the repository and readable by this user only. --fresh starts it over. */
export function prepareDataFolder(folder, fresh) {
  const path = resolve(folder);
  const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  if (path === repository || path.startsWith(repository + sep)) throw new Refusal('the data folder must be outside the repository; nothing was called');
  if (!existsSync(path)) mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
  if ((statSync(path).mode & 0o077) !== 0) throw new Refusal('the data folder must be readable by this user only; nothing was called');
  if (fresh) for (const name of ['board.sqlite', 'tool-settings', 'solver-settings', DISCOVER_START]) rmSync(join(path, name), { recursive: true, force: true });
  return path;
}

/** Writes one session for an account, as the board's sign-in does, and returns the cookie token (kept in memory). */
export async function newSession(db, githubId, login, now) {
  const token = randomBytes(32).toString('hex');
  await db.prepare('INSERT INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)').bind(hashOf(token), githubId, login, now + 30 * 24 * 60 * 60 * 1000).run();
  return token;
}

/** Two links on localhost: each sets its account's cookie and then opens the board. Use separate browser windows. */
export function sessionLinkServer(boardUrl, tokens) {
  return createServer((request, response) => {
    const token = request.url === '/owner' ? tokens.owner : request.url === '/solver' ? tokens.solver : null;
    if (token === null) { response.writeHead(404).end(); return; }
    response.writeHead(302, { location: `${boardUrl}/me/`, 'set-cookie': cookieFor(token) }).end();
  });
}

const execute = promisify(execFile);
const say = line => process.stdout.write(`${line}\n`);
const stop = line => process.stderr.write(`${line}\n`);

/** An error's words with every key value removed, so nothing a provider or a tool said can print a secret. */
export function scrub(message, values) {
  let text = String(message);
  for (const value of Object.values(values)) if (value !== '' && value.length >= 4) text = text.split(value).join('<hidden>');
  return text;
}

/**
 * The tool and the runs, from "all four manual steps are done" to the end. main() calls this; so does the kitchen test, so the path that
 * is tested is this one. Prepares what the runs need (prepareTools), puts back what an earlier start left, then runs the numbers in order.
 * A run that does not pass is cleaned up and the list stops there. Returns the results.
 */
export async function runRuns(ctx, { folder, numbers, ownerWorkspace, tidyUp, interrupted = () => false, values = {} }) {
  await prepareTools({ tool: ctx.tool, ownerWorkspace, folder });
  for (const put of await repairAtStart(ctx)) say(`Put back at the start: ${put}.`);
  const results = [];
  for (const number of numbers) {
    const state = readState(folder, number) ?? { run: number, bounty: null, step: null, pull: null, sha: null, started: null };
    let outcome;
    try {
      outcome = await RUN_FUNCTIONS[number](ctx, state);
    } catch (error) {
      // After an interrupt any error ends the run without closing or clearing: the record stays for the next start.
      if (interrupted()) break;
      outcome = { number, expected: RUN_NAMES[number - 1], happened: `the run stopped: ${scrub(error instanceof Error ? error.message : 'an unknown error', values)}`, pass: false };
    }
    say(resultLine(outcome.number, outcome.expected, outcome.happened, outcome.pass));
    results.push(outcome);
    // A run that did not pass is cleaned up now: its items close, its record goes, and the next start makes a new bounty.
    // A run that passed keeps its record, for --check-paypal.
    const ended = await finishRun({ folder, number, pass: outcome.pass, close: tidyUp });
    if (ended.cleared) say(`Run ${number} did not pass: its record is removed, so the next start makes a new bounty.`);
    if (!outcome.pass) break;
  }
  return results;
}

/** The start and the runs. Stops (exit 2) for any refusal or missing key, and waits until the manual steps are done. */
export async function main(argv = process.argv.slice(2), env = process.env, platform = process.platform) {
  // The owner's Mac is the only place this runs. Refused before anything is read or written.
  if (platform === 'win32') { stop('This script runs on macOS and Linux only.'); return 1; }
  const at = argv.indexOf('--data');
  const dataFolder = at >= 0 && argv[at + 1] ? argv[at + 1] : join(homedir(), '.omakase-box-sandbox');
  const runAt = argv.indexOf('--run');
  const only = runAt < 0 ? null : Number(argv[runAt + 1]);
  if (runAt >= 0 && !(Number.isInteger(only) && only >= 1 && only <= RUN_NAMES.length)) { stop('--run takes a number from 1 to 6; nothing was called'); return 2; }
  let values = {};
  let board = null;
  let relay = null;
  let links = null;
  let tidy = null;
  try {
    const folder = prepareDataFolder(dataFolder, argv.includes('--fresh'));
    const keys = loadKeys(folder, env);
    values = keys.values;
    say(`Keys file (names and values are not printed): ${keys.file}`);
    if (keys.created) say('The file was created now, empty, with the names only.');
    if (keys.empty.length > 0) {
      say(`Still empty, in that file or the environment: ${keys.empty.join(', ')}`);
      say('Fill them in, keep the file readable by this user only, and run the script again.');
      return 2;
    }
    checkStripeKey(values.STRIPE_SECRET_KEY);
    checkStripeApi(env.STRIPE_API);
    checkPayPalApi(env.PAYPAL_API);
    checkPayPalWeb(env.PAYPAL_WEB);
    checkRepository(SANDBOX_REPOSITORY);
    const paypalApi = env.PAYPAL_API ?? PAYPAL_SANDBOX_API;
    if (argv.includes('--check-paypal')) {
      // Later than the runs: PayPal's full list is delayed by up to three hours. Needs the PayPal keys only.
      const checked = await checkPayPalLater(folder, { api: paypalApi, clientId: values.PAYPAL_CLIENT_ID, secret: values.PAYPAL_SECRET, now: Date.now() });
      for (const line of checked.lines) say(line);
      return checked.code;
    }
    // The keys are checked before any link is printed or any build runs: a refused key or a provider that cannot be reached stops here.
    const refusedKey = await checkProviderKeys({ stripeApi: env.STRIPE_API ?? STRIPE_API, stripeKey: values.STRIPE_SECRET_KEY, paypalApi, clientId: values.PAYPAL_CLIENT_ID, secret: values.PAYPAL_SECRET });
    if (refusedKey !== null) { stop(refusedKey); return 2; }
    // The tool and the website are built from this checkout before anything is called (a failed build stops here).
    const built = ensureBuilt(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
    say(built.length === 0 ? 'The tool and the website are up to date with this checkout.' : `Built ${built.join(' and ')} from this checkout, because it was missing or older than its sources.`);
    say('Real: GitHub, Stripe test, PayPal sandbox, the tool, the website code. Pretend: the solver\'s GitHub name.');
    say(`One account: the owner's GitHub account posts and submits. The solver is ${PRETEND_SOLVER.login}, which GitHub does not allow as a login, so no real account has it.`);
    const owner = await ghAccount(undefined);
    const ownerToken = await ghToken(undefined);
    const solver = PRETEND_SOLVER;
    // The relay passes the board's reads through unchanged, except this run's own pull requests (see sandbox-relay.mjs).
    relay = await startRelay({ upstream: GITHUB_API, repository: SANDBOX_REPOSITORY, journal: () => journalOf(folder, SANDBOX_REPOSITORY) });
    const stripeApi = env.STRIPE_API ?? STRIPE_API;

    const platform = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'box-platform');
    // The same build the local board uses (packages/box-platform/local.mjs): the board's own code, not a copy of it.
    const { build } = await import('vite');
    await build({ root: platform, logLevel: 'warn', build: { ssr: 'src/local.ts', outDir: 'dist', emptyOutDir: true, sourcemap: false } });
    const { startLocal } = await import(pathToFileURL(join(platform, 'dist', 'local.js')).href);
    board = await openBoard(boardOptions({
      platform, folder, ownerToken, githubApi: relay.url,
      stripe: { api: stripeApi, key: values.STRIPE_SECRET_KEY },
      paypal: { api: paypalApi, clientId: values.PAYPAL_CLIENT_ID, secret: values.PAYPAL_SECRET },
    }), startLocal);
    // The board's address is the fixed one on 127.0.0.1: the solver's PayPal sign-in comes back to it.
    const boardUrl = `http://127.0.0.1:${BOARD_PORT}`;
    checkLocalAddress(boardUrl);
    say(`PayPal return address, to register in the sandbox app exactly as it is: ${PAYPAL_RETURN}`);
    const ownerSettings = join(folder, 'tool-settings');
    const solverSettings = join(folder, 'solver-settings');
    for (const settings of [ownerSettings, solverSettings]) writeSettings(settings, boardUrl);
    checkToolBoard(JSON.parse(readFileSync(join(ownerSettings, 'settings.json'), 'utf8')).board, boardUrl);
    const now = Date.now();
    const sessions = { owner: await newSession(board.env.DB, owner.id, owner.login, now), solver: await newSession(board.env.DB, solver.id, solver.login, now) };
    links = sessionLinkServer(boardUrl, sessions);
    await new Promise(done => links.listen(0, '127.0.0.1', done));
    const port = links.address().port;
    say(`Owner link: http://127.0.0.1:${port}/owner`);
    say(`Solver link: http://127.0.0.1:${port}/solver`);

    // The live context: the same code as the stand-in tests, with the real addresses.
    const workspaces = { owner: join(folder, 'owner-repo'), solver: join(folder, 'solver-repo') };
    if (!existsSync(workspaces.owner)) {
      checkAddress(`${GITHUB_WEB}/${SANDBOX_REPOSITORY}.git`);
      await execute(...quiet('git', ['clone', '-q', `${GITHUB_WEB}/${SANDBOX_REPOSITORY}.git`, workspaces.owner]), { env: childEnv(env, undefined, folder) });
    }
    if (!existsSync(workspaces.solver)) {
      await execute(...quiet('git', ['clone', '-q', `${GITHUB_WEB}/${SANDBOX_REPOSITORY}.git`, workspaces.solver]), { env: childEnv(env, undefined, folder) });
    }
    const ctx = buildContext({
      folder, cli: join(platform, '..', 'box-cli', 'dist', 'cli.js'),
      env: actor => childEnv(env, undefined, folder, actor === 'solver' ? solverSettings : ownerSettings),
      ownerWorkspace: workspaces.owner, solverWorkspace: workspaces.solver, solverRoot: join(folder, 'solver-attempts'),
      repository: SANDBOX_REPOSITORY, solverRepository: SANDBOX_REPOSITORY,
      solverPush: 'origin', land: 'origin',
      board: { url: boardUrl, db: board.env.DB, refresh: () => board.refresh() },
      sessions: { owner: sessions.owner, solver: sessions.solver }, owner, solver,
      stripe: { api: stripeApi, key: values.STRIPE_SECRET_KEY }, paypal: { api: paypalApi, clientId: values.PAYPAL_CLIENT_ID, secret: values.PAYPAL_SECRET },
      now: () => Date.now(), relay,
      stripeAccount: async () => (await board.env.DB.prepare('SELECT account_id FROM stripe_accounts WHERE github_id = ?').bind(solver.id).first())?.account_id ?? null,
    });
    ctx.manualFacts = () => manualFactsOf(board.env.DB, owner.id, solver.id);

    let missing = missingSteps(await ctx.manualFacts());
    while (missing.length > 0) {
      say('Still to do (the rest are done):');
      for (const step of missing) say(step);
      say('Do these in the windows, then press Enter here to check again.');
      await new Promise(done => { const reader = createInterface({ input: process.stdin }); reader.once('line', () => { reader.close(); done(); }); });
      missing = missingSteps(await ctx.manualFacts());
    }
    say('All four manual steps are done.');

    const numbers = only === null ? RUN_NAMES.map((_, index) => index + 1) : [only];
    const results = [];
    // Ctrl-C: the step in progress finishes and saves its record; then the run stops. Nothing is closed and nothing is cleared,
    // so the next start continues the same bounty and the record of what was opened stays in the journal.
    let interrupted = false;
    const onInterrupt = () => {
      if (interrupted) process.exit(130); // a second Ctrl-C: stop now; every record written so far is kept
      interrupted = true;
      stop('Interrupted. The step in progress is saved; the run stops there. Nothing was closed: run the script again to continue. A second Ctrl-C stops at once.');
    };
    process.on('SIGINT', onInterrupt);
    ctx.interrupted = () => interrupted;
    // Closes what the runs opened and says what it could not close. An item that does not close stays in the journal, tried again later.
    const tidyUp = async () => {
      const closing = await closeOpened({ folder, api: GITHUB_API, tokens: { owner: ownerToken, solver: ownerToken }, solverLogin: solver.login });
      say(`Closed the sandbox items this run opened: ${closing.closed.length}.`);
      for (const item of closing.failed) say(`Could not close: ${item.label} (${item.why}). It stays in the record and is tried again at the next run.`);
      return closing;
    };
    try {
      results.push(...await runRuns(ctx, { folder, numbers, ownerWorkspace: workspaces.owner, tidyUp, interrupted: () => interrupted, values }));
    } finally {
      process.off('SIGINT', onInterrupt);
      tidy = interrupted ? null : await tidyUp();
    }
    return results.length === numbers.length && exitCodeFor(results) === 0 ? 0 : 1;
  } catch (error) {
    if (error instanceof Refusal) { stop(`refused: ${scrub(error.message, values)}`); return 2; }
    stop(`sandbox run failed: ${scrub(error instanceof Error ? error.message : 'an unknown error', values)}`);
    return 1;
  } finally {
    links?.close();
    await board?.stop();
    await relay?.stop();
  }
}

/** The environment a child process gets: the key names removed, the actor's gh configuration and tool settings set. */
export function childEnv(env, configDir, folder, settings = join(folder, 'tool-settings')) {
  const next = { ...env };
  for (const name of [...KEY_NAMES, 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_CONFIG_DIR']) delete next[name];
  for (const name of Object.keys(next)) if (name.startsWith('GIT_CONFIG_')) delete next[name];
  if (configDir !== undefined) next.GH_CONFIG_DIR = configDir;
  // Git asks only this actor's gh for github.com (the empty helper first clears any saved by the machine), so the owner's sign-in is never used for the solver.
  Object.assign(next, gitHelperEnv());
  next.BOX_BOUNTY_SETTINGS_DIR = settings;
  return next;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().then(code => process.exit(code), error => { stop(`sandbox run failed: ${error instanceof Error ? error.message : 'unknown error'}`); process.exit(1); });
}
