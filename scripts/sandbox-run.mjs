#!/usr/bin/env node
// BT108: one sandbox run of the whole path, on this computer. The board is the local board (packages/box-platform/src/local.ts)
// with a database file that survives between runs. GitHub is the real sandbox repository; Stripe and PayPal are their test
// systems. Nothing is deployed and nothing reaches the live site. No webhook is needed: payment results are read from the provider.
//
// node scripts/sandbox-run.mjs [--fresh] [--data <folder outside the repository>]
// Settings (names are printed, values never): STRIPE_SECRET_KEY (must start with sk_test_), PAYPAL_CLIENT_ID, PAYPAL_SECRET,
// SOLVER_GH_CONFIG_DIR (a gh config folder signed in as the solver's own account). Optional: PAYPAL_API (the sandbox host only),
// STRIPE_API (https://api.stripe.com only).
// Exit 0: every run passed. 1: a run failed or the script crashed. 2: refused before any call, or stopped by a missing setting.
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

export const SANDBOX_REPOSITORY = 'shouteck/box-bounty-sandbox';
export const PAYPAL_SANDBOX_API = 'https://api-m.sandbox.paypal.com';
export const STRIPE_API = 'https://api.stripe.com';
export const REQUIRED_ENV = ['STRIPE_SECRET_KEY', 'PAYPAL_CLIENT_ID', 'PAYPAL_SECRET', 'SOLVER_GH_CONFIG_DIR'];
export const RUNS = [
  'Stripe, automatic',
  'PayPal, automatic',
  'declined, then nothing charged through the other method',
  'solver not connected, then unaccept, then the bounty is open again',
  'accept, then merge: one payment, never two',
  'merge without accept: owed and paid once',
];
// The one-time manual steps, printed first, in plain words. The script checks each one in the local database (manualFactsOf) and
// prints only the ones still missing before any run. Each step is done once; the database keeps it between runs.
export const MANUAL_FACTS = ['ownerCard', 'ownerPayPal', 'solverStripe', 'solverPayPal'];
export const MANUAL_STEPS = [
  '1. Owner, the card. In the owner window (the owner link), choose "Save a card". On Stripe\'s page, type the test card number 4242 4242 4242 4242, any date in the future, any three digits and any name, then continue. The board comes back and shows a card as saved.',
  '2. Owner, PayPal. In the same owner window, choose "Save PayPal". PayPal\'s sandbox page opens: sign in with the sandbox buyer account and approve. The board comes back and shows PayPal as saved.',
  '3. Solver, Stripe. Open the solver link in a second, private browser window, signed in to GitHub as the solver account. Choose "Connect Stripe" and fill in Stripe\'s test form. The board comes back and shows Stripe connected.',
  '4. Solver, PayPal. In the same solver window, choose "Connect PayPal", sign in to the PayPal sandbox with the seller account and approve. The board comes back and shows PayPal connected.',
];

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

export class Refusal extends Error {
  constructor(message) { super(message); this.name = 'Refusal'; }
}

/** The required names that are unset or empty. Only names are returned. */
export function missingEnv(env) {
  return REQUIRED_ENV.filter(name => (env[name] ?? '') === '');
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

/** The owner and the solver must be two different accounts. */
export function checkDistinctLogins(owner, solver) {
  if (typeof owner !== 'string' || typeof solver !== 'string' || owner === '' || solver === '') throw new Refusal('could not read both GitHub accounts; nothing was called');
  if (owner.toLowerCase() === solver.toLowerCase()) throw new Refusal('SOLVER_GH_CONFIG_DIR signs in as the owner account; the solver must be a second real account; nothing was called');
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
  if (fresh) for (const name of ['board.sqlite', 'tool-settings']) rmSync(join(path, name), { recursive: true, force: true });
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

/** The signed-in login and id of one gh configuration. The default gh sign-in is used for the owner; a separate folder for the solver. */
async function ghAccount(configDir) {
  const env = { ...process.env };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  if (configDir === undefined) delete env.GH_CONFIG_DIR; else env.GH_CONFIG_DIR = configDir;
  const { stdout } = await execute('gh', ['api', 'user'], { env, encoding: 'utf8' });
  const user = JSON.parse(stdout);
  return { login: String(user.login), id: Number(user.id) };
}

async function ownerToken() {
  const env = { ...process.env };
  delete env.GH_CONFIG_DIR;
  const { stdout } = await execute('gh', ['auth', 'token'], { env, encoding: 'utf8' });
  return stdout.trim();
}

const say = line => process.stdout.write(`${line}\n`);
const stop = line => process.stderr.write(`${line}\n`);

/** The full start: checks, board, tool settings, sessions and links. The six runs are listed but not yet written. */
export async function main(argv = process.argv.slice(2), env = process.env) {
  const at = argv.indexOf('--data');
  const dataFolder = at >= 0 && argv[at + 1] ? argv[at + 1] : join(homedir(), '.omakase-box-sandbox');
  say('Do once by hand, in this order:');
  for (const step of MANUAL_STEPS) say(step);
  const missing = missingEnv(env);
  if (missing.length > 0) { stop(`missing settings: ${missing.join(', ')}; nothing was called`); return 2; }
  try {
    checkStripeKey(env.STRIPE_SECRET_KEY);
    checkStripeApi(env.STRIPE_API);
    checkPayPalApi(env.PAYPAL_API);
    checkRepository(SANDBOX_REPOSITORY);
    const folder = prepareDataFolder(dataFolder, argv.includes('--fresh'));
    const owner = await ghAccount(undefined);
    const solver = await ghAccount(env.SOLVER_GH_CONFIG_DIR);
    checkDistinctLogins(owner.login, solver.login);
    const platform = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'box-platform');
    // The same build the local board uses (packages/box-platform/local.mjs): the board's own code, not a copy of it.
    const { build } = await import('vite');
    await build({ root: platform, logLevel: 'warn', build: { ssr: 'src/local.ts', outDir: 'dist', emptyOutDir: true, sourcemap: false } });
    const { startLocal } = await import(pathToFileURL(join(platform, 'dist', 'local.js')).href);
    const board = await startLocal({
      schema: join(platform, 'schema.sql'), out: join(platform, 'out'), file: join(folder, 'board.sqlite'),
      github: { api: 'https://api.github.com', web: 'https://github.com', token: await ownerToken() }, testing: false,
    });
    try {
      checkLocalAddress(board.url);
      const settings = join(folder, 'tool-settings');
      mkdirSync(settings, { recursive: true, mode: 0o700 });
      writeFileSync(join(settings, 'settings.json'), JSON.stringify({ kind: 'box-owner-settings', repositories: {}, board: board.url }));
      checkToolBoard(JSON.parse(readFileSync(join(settings, 'settings.json'), 'utf8')).board, board.url);
      const now = Date.now();
      const tokens = { owner: await newSession(board.env.DB, owner.id, owner.login, now), solver: await newSession(board.env.DB, solver.id, solver.login, now) };
      const links = sessionLinkServer(board.url, tokens);
      await new Promise(done => links.listen(0, '127.0.0.1', done));
      const port = links.address().port;
      say(`Owner link: http://localhost:${port}/owner`);
      say(`Solver link: http://localhost:${port}/solver`);
      let missing = missingSteps(await manualFactsOf(board.env.DB, owner.id, solver.id));
      while (missing.length > 0) {
        say('Still to do (the rest are done):');
        for (const step of missing) say(step);
        say('Do these in the windows, then press Enter here to check again.');
        await new Promise(done => { const reader = createInterface({ input: process.stdin }); reader.once('line', () => { reader.close(); done(); }); });
        missing = missingSteps(await manualFactsOf(board.env.DB, owner.id, solver.id));
      }
      say('All four manual steps are done. The six runs are not wired to the live services yet, so nothing was run.');
      await new Promise(done => links.close(done));
      return 2;
    } finally {
      await board.stop();
    }
  } catch (error) {
    if (error instanceof Refusal) { stop(`refused: ${error.message}`); return 2; }
    throw error;
  }
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().then(code => process.exit(code), error => { stop(`sandbox run failed: ${error instanceof Error ? error.message : 'unknown error'}`); process.exit(1); });
}
