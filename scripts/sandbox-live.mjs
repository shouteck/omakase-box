// BT108: the live side of the sandbox runs. Every call the script makes to GitHub, Stripe or PayPal goes through outbound(), which
// refuses any address that is not on the list. The keys come from the environment or from keys.env beside the data folder (read by
// this user only). The context the six runs use is built here, with the same code in the stand-in tests and in the live script:
// only the addresses differ. Provider errors are reported by status only; no value is ever printed.
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { readJson, removeJson, writeJson } from './sandbox-runs.mjs';

const execute = promisify(execFile);

export const SANDBOX_REPOSITORY = 'shouteck/box-bounty-sandbox';
export const FORK_NAME = 'box-bounty-sandbox';
export const STRIPE_API = 'https://api.stripe.com';
/** The Stripe-Version every Stripe call of the sandbox names (the board's STRIPE_VERSION, stripe.ts): the same version, so the check asks what the board asks. */
export const STRIPE_VERSION = '2026-10-28.endive';
export const PAYPAL_SANDBOX_API = 'https://api-m.sandbox.paypal.com';
/** PayPal's sandbox sign-in site: the solver's "Connect" button leads here (loginAddress in packages/box-platform/src/paypal.ts). */
export const PAYPAL_SANDBOX_WEB = 'https://www.sandbox.paypal.com';
export const GITHUB_API = 'https://api.github.com';
export const GITHUB_WEB = 'https://github.com';
export const KEY_NAMES = ['STRIPE_SECRET_KEY', 'PAYPAL_CLIENT_ID', 'PAYPAL_SECRET'];
export const KEYS_FILE = 'keys.env';
export const OPENED_JOURNAL = 'opened.json';
/** How far back the PayPal list of payments looks. Sandbox bounties are created the same day. */
export const LOOKBACK_DAYS = 30;

/**
 * Every child the script starts (gh, git, the tool, the build) ignores Ctrl-C. A shell sets SIGINT to ignored and then runs the child
 * with exec, and an ignored signal survives exec. So a Ctrl-C at the terminal reaches only this script, which lets the step in progress
 * finish and save its record. (Starting the child detached was tried first: on this Node it stayed in the script's process group.)
 * Windows has no such signal here: the command is run as it is.
 */
export function quiet(file, args) {
  if (process.platform === 'win32') return [file, args];
  return ['/bin/sh', ['-c', 'trap "" INT; exec "$0" "$@"', file, ...args]];
}

/** One child, run to its end: its status (0, or its exit code, or 1 when it could not start) and its output. Never throws. */
export function childRun(file, args, options = {}) {
  const [command, commandArgs] = quiet(file, args);
  return new Promise(done => {
    execFile(command, commandArgs, { ...options, encoding: 'utf8' }, (error, stdout, stderr) => {
      done({ status: error === null ? 0 : typeof error.code === 'number' ? error.code : 1, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

export class Refusal extends Error {
  constructor(message) { super(message); this.name = 'Refusal'; }
}

const THIS_COMPUTER = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The address guard. This computer is always allowed. Otherwise: https only, and one of
 *   api.github.com or github.com for the sandbox repository or the solver's fork of it only,
 *   api.stripe.com, api-m.sandbox.paypal.com.
 * Anything else is refused before any call. The refusal names the host only, never the address.
 */
export function checkAddress(address, { solverLogin = null } = {}) {
  let url;
  try { url = new URL(address); } catch { throw new Refusal('an address is not a web address; nothing was called'); }
  if (THIS_COMPUTER.has(url.hostname)) return url;
  if (url.protocol !== 'https:') throw new Refusal(`${url.hostname} is not reached over https; nothing was called`);
  if (url.hostname === 'api.github.com' || url.hostname === 'github.com') {
    const parts = url.pathname.split('/').filter(Boolean);
    const named = (url.hostname === 'api.github.com' ? (parts[0] === 'repos' ? parts.slice(1, 3).join('/') : '') : parts.slice(0, 2).join('/')).replace(/\.git$/, '');
    const allowed = [SANDBOX_REPOSITORY, solverLogin === null ? null : `${solverLogin}/${FORK_NAME}`].filter(name => name !== null).map(name => name.toLowerCase());
    if (!allowed.includes(named.toLowerCase())) throw new Refusal(`${url.hostname} is only used for the sandbox repository and the solver's fork; this address is not one of them; nothing was called`);
    return url;
  }
  if (url.hostname === 'api.stripe.com' || url.hostname === 'api-m.sandbox.paypal.com') return url;
  throw new Refusal(`${url.hostname} is not on the list of hosts the script may call; nothing was called`);
}

/** The one function every call the script makes goes through. */
export async function outbound(address, init = {}, options = {}) {
  checkAddress(address, options);
  return fetch(address, { ...init, redirect: 'error', signal: AbortSignal.timeout(60000) });
}

/** The keys file: names and values in plain KEY=value lines. Parsed here, never printed. */
export function parseKeys(text) {
  const values = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (match) values[match[1]] = match[2];
  }
  return values;
}

/**
 * The keys the script needs: the environment first, then keys.env in the data folder. The file is created empty (names only) when
 * missing, and refused when any other user can read it. Returns the names still empty; never a value.
 */
export function loadKeys(folder, env = process.env) {
  const file = join(folder, KEYS_FILE);
  let created = false;
  if (!existsSync(file)) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(file, KEY_NAMES.map(name => `${name}=\n`).join(''), { mode: 0o600 });
    created = true;
  }
  if ((statSync(file).mode & 0o077) !== 0) throw new Refusal(`${KEYS_FILE} can be read by other users; make it readable by this user only; nothing was called`);
  const fromFile = parseKeys(readFileSync(file, 'utf8'));
  const values = Object.fromEntries(KEY_NAMES.map(name => [name, (env[name] ?? '') !== '' ? env[name] : (fromFile[name] ?? '')]));
  return { file, created, values, empty: KEY_NAMES.filter(name => values[name] === '') };
}

/** The signed-in login and id of one gh configuration, and its token. Values are returned to the caller only. */
export async function ghAccount(configDir) {
  const env = { ...process.env };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  if (configDir === undefined) delete env.GH_CONFIG_DIR; else env.GH_CONFIG_DIR = configDir;
  const { stdout } = await execute(...quiet('gh', ['api', 'user']), { env, encoding: 'utf8' });
  const user = JSON.parse(stdout);
  return { login: String(user.login), id: Number(user.id) };
}

export async function ghToken(configDir) {
  const env = { ...process.env };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  if (configDir === undefined) delete env.GH_CONFIG_DIR; else env.GH_CONFIG_DIR = configDir;
  const { stdout } = await execute(...quiet('gh', ['auth', 'token']), { env, encoding: 'utf8' });
  return stdout.trim();
}

/** A GitHub item the run opened: a bounty's issue, a pull request, or a branch on the solver's fork. */
/** What this run opened in one repository, from the journal: its branches (known from take, before any pull request exists) and its pull request numbers. */
export function journalOf(folder, repository) {
  const list = readJson(folder, OPENED_JOURNAL) ?? [];
  const here = list.filter(entry => entry.repository === repository);
  return {
    branches: here.filter(entry => entry.kind === 'branch').map(entry => String(entry.ref)),
    pulls: here.filter(entry => entry.kind === 'pull').map(entry => Number(entry.number)),
  };
}

export function recordOpened(folder, item) {
  const list = readJson(folder, OPENED_JOURNAL) ?? [];
  if (!list.some(entry => entry.kind === item.kind && entry.repository === item.repository && String(entry.number ?? entry.ref) === String(item.number ?? item.ref))) list.push(item);
  writeJson(folder, OPENED_JOURNAL, list);
}

/**
 * Closes what the run opened: issues and pull requests are closed, branches deleted. Each item that closes leaves the journal; an
 * item that does not close stays, and is listed by what GitHub answered (the status, never a value).
 */
export async function closeOpened({ folder, api, tokens, solverLogin }) {
  const list = readJson(folder, OPENED_JOURNAL) ?? [];
  const closed = [];
  const failed = [];
  for (const item of list) {
    const token = tokens[item.as];
    const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' };
    let method = 'PATCH';
    let path = `/repos/${item.repository}/${item.kind === 'pull' ? 'pulls' : 'issues'}/${item.number}`;
    let body = JSON.stringify({ state: 'closed' });
    if (item.kind === 'branch') { method = 'DELETE'; path = `/repos/${item.repository}/git/refs/heads/${item.ref}`; body = undefined; }
    const label = item.kind === 'branch' ? `branch ${item.ref} on ${item.repository}` : `${item.kind} ${item.number} on ${item.repository}`;
    try {
      const response = await outbound(`${api}${path}`, { method, headers, body }, { solverLogin });
      if (response.status === 200 || response.status === 204 || (item.kind === 'branch' && response.status === 404)) closed.push(label);
      else failed.push({ label, why: `GitHub answered ${response.status}`, item });
    } catch {
      failed.push({ label, why: 'GitHub did not answer', item });
    }
  }
  writeJson(folder, OPENED_JOURNAL, failed.map(entry => entry.item));
  return { closed, failed: failed.map(({ label, why }) => ({ label, why })) };
}

/** The app's access token at PayPal (client credentials). Its value is returned to the caller only. */
export async function paypalToken(api, clientId, secret) {
  const tokenResponse = await outbound(`${api}/v1/oauth2/token`, {
    method: 'POST', headers: { authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials',
  });
  if (tokenResponse.status !== 200) throw new Error(`PayPal answered ${tokenResponse.status} for the token; the payments could not be asked`);
  return (await tokenResponse.json()).access_token;
}

/**
 * One PayPal capture, asked by the capture id the board recorded when the payment completed. The board keeps no order id after a payment
 * (it deletes its payment action record at capture), so the check starts from the capture. null when PayPal has no such capture.
 */
export async function paypalCapture(api, clientId, secret, captureId) {
  const token = await paypalToken(api, clientId, secret);
  const response = await outbound(`${api}/v2/payments/captures/${encodeURIComponent(captureId)}`, { headers: { authorization: `Bearer ${token}` } });
  if (response.status === 404) return null;
  const body = response.status === 200 ? await response.json() : null;
  if (body === null || typeof body.status !== 'string') throw new Error(`PayPal answered ${response.status} for the capture; the payment could not be asked`);
  return {
    status: body.status,
    customId: typeof body.custom_id === 'string' ? body.custom_id : null,
    amount: typeof body.amount?.value === 'string' ? body.amount.value : null,
    currency: typeof body.amount?.currency_code === 'string' ? body.amount.currency_code : null,
  };
}

/**
 * The PayPal reporting list of payments for one bounty: every page, from one request per 30-day window. The list is delayed by up to
 * three hours, so it is checked later (--check-paypal), never right after a payment.
 */
export async function paypalPayments(api, clientId, secret, bountyId, now) {
  const token = await paypalToken(api, clientId, secret);
  const seen = new Map();
  const start = now - LOOKBACK_DAYS * 86400000;
  for (let from = start; from < now; from += 30 * 86400000) {
    const to = Math.min(from + 30 * 86400000, now);
    let page = 1;
    let totalPages = 1;
    do {
      const url = new URL('/v1/reporting/transactions', api);
      url.searchParams.set('start_date', new Date(from).toISOString());
      url.searchParams.set('end_date', new Date(to).toISOString());
      url.searchParams.set('fields', 'transaction_info');
      url.searchParams.set('page_size', '500');
      url.searchParams.set('page', String(page));
      const response = await outbound(url.href, { headers: { authorization: `Bearer ${token}` } });
      const body = response.status === 200 ? await response.json() : null;
      if (body === null || !Array.isArray(body.transaction_details)) throw new Error(`PayPal answered ${response.status} for the list; the payments could not be asked`);
      for (const detail of body.transaction_details) {
        const info = detail.transaction_info ?? {};
        if (info.custom_field !== bountyId || typeof info.transaction_id !== 'string') continue;
        seen.set(info.transaction_id, { state: info.transaction_status === 'S' ? 'succeeded' : String(info.transaction_status ?? 'unknown').toLowerCase(), amount: Math.round(Number(info.transaction_amount?.value ?? 0) * 100) });
      }
      totalPages = Number(body.total_pages ?? 1);
      page += 1;
    } while (page <= totalPages);
  }
  return [...seen.values()];
}

/**
 * Stripe's plain list of payment intents on the solver's connected account, every page, created since `since` (milliseconds).
 * Search is documented as near-immediate but can lag, so the list is used; the bounty is matched on its metadata here.
 */
export async function stripeIntents(api, key, account, since) {
  const found = [];
  let after = null;
  do {
    const url = new URL('/v1/payment_intents', api);
    url.searchParams.set('limit', '100');
    url.searchParams.set('created[gte]', String(Math.floor(since / 1000)));
    if (after !== null) url.searchParams.set('starting_after', after);
    const response = await outbound(url.href, { headers: { authorization: `Bearer ${key}`, 'stripe-version': STRIPE_VERSION, ...(account === null ? {} : { 'stripe-account': account }) } });
    const body = response.status === 200 ? await response.json() : null;
    if (body === null || !Array.isArray(body.data)) throw new Error(`Stripe answered ${response.status} for the list; the payments could not be asked`);
    found.push(...body.data);
    if (body.has_more === true && (body.data.length === 0 || typeof body.data.at(-1)?.id !== 'string')) throw new Error('Stripe listed more payments without a last id; the payments could not be asked');
    after = body.has_more === true ? body.data.at(-1).id : null;
  } while (after !== null);
  return found;
}

/** The solver's Stripe payments for one bounty: every intent created since the run started, matched on the bounty in its metadata. */
async function stripePayments(api, key, account, bountyId, since) {
  return (await stripeIntents(api, key, account, since)).filter(intent => intent.metadata?.bounty === bountyId).map(intent => ({ state: intent.status, amount: intent.amount }));
}

/** Git's sign-in for one actor: only that actor's gh is a credential helper for github.com (the empty helper first clears the others). */
export function gitHelperEnv() {
  return {
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'credential.https://github.com.helper', GIT_CONFIG_VALUE_0: '',
    GIT_CONFIG_KEY_1: 'credential.https://github.com.helper', GIT_CONFIG_VALUE_1: '!gh auth git-credential',
    GIT_TERMINAL_PROMPT: '0',
  };
}

/**
 * The context the six runs use. `o` holds the addresses and the workspaces; the stand-in tests pass local addresses and the live
 * script passes the real ones. Calls: tool (the built CLI as owner or solver), board (the board's own routes with a session), hint,
 * solverSubmit (take, commit, push, submit), payments (Stripe's list, every page), paypalCapture (PayPal's capture by the id the board recorded), paypalList
 * (PayPal's reporting list, every page; --check-paypal only), land, refresh, and the card and
 * connection rows the script itself may change.
 */
// The local board's per-minute hint count and its per-bounty gap are cleared before each owner call and each hint, so a run
// is never refused for the count of the runs before it. A test turns this off (setClearsLimits(false)) to see the refusal.
let clearsLimits = true;
export function setClearsLimits(on) { clearsLimits = on === true; }

export function buildContext(o) {
  const record = (item) => recordOpened(o.folder, item);
  const posted = new Map();
  const gitRun = (cwd, env, ...args) => execFileSyncGit(cwd, env, args);
  // The relay stops the run at its first problem: an answer it could not rewrite with certainty is never used.
  const relayCheck = () => {
    if (o.relay !== undefined && o.relay.problems.length > 0) throw new Error(`the relay stopped the run: ${o.relay.problems[0]}`);
  };
  const clearLimits = async () => {
    if (!clearsLimits) return;
    await o.board.db.prepare("DELETE FROM meta WHERE key LIKE 'budget_%' OR key IN ('hint_minute', 'hint_count')").run();
    await o.board.db.prepare('DELETE FROM hints').run();
  };
  const ctx = {
    folder: o.folder,
    stopAfter: undefined,
    now: o.now,
    tool: async (actor, ...args) => {
      const cwd = actor === 'owner' ? o.ownerWorkspace : o.solverWorkspace;
      if (actor === 'owner') await clearLimits();
      relayCheck();
      const result = await childRun(process.execPath, [o.cli, ...args], { cwd, env: o.env(actor) });
      relayCheck();
      if (result.status !== 0) {
        // The tool's refusal document (stdout, JSON): its reason, its message and its next words. Cut at 300 characters, keys removed.
        let refusal = {};
        try { refusal = JSON.parse(result.stdout) ?? {}; } catch { refusal = {}; }
        const words = [refusal.refused, refusal.message, refusal.next].filter(part => typeof part === 'string' && part !== '').join(' ') || String(result.stderr ?? '').trim();
        const shown = redacted(words, [o.stripe?.key, o.paypal?.secret]).slice(0, 300);
        throw new Error(`omakase-box ${args[0]} (${actor}) exited ${result.status}${shown === '' ? '' : `: ${shown}`}`);
      }
      const output = result.stdout.trim();
      const parsed = args.includes('--json') ? JSON.parse(output) : output;
      if (actor === 'owner' && args[0] === 'post' && args[1] !== undefined) posted.set(args[1], parsed);
      if (actor === 'owner' && args[0] === 'post' && typeof parsed?.issue?.number === 'number') record({ kind: 'issue', repository: o.repository, number: parsed.issue.number, as: 'owner' });
      return parsed;
    },
    board: async (actor, method, path, body) => {
      const headers = { connection: 'close', ...(actor === undefined ? {} : { cookie: `__Host-board_session=${o.sessions[actor]}` }), ...(method === 'POST' ? { origin: o.board.url, 'content-type': 'application/json' } : {}) };
      const init = { method, headers, redirect: 'error', signal: AbortSignal.timeout(10000), ...(body === undefined ? {} : { body: JSON.stringify(body) }) };
      const response = await fetch(o.board.url + path, init);
      const text = await response.text();
      let json = null;
      try { json = JSON.parse(text); } catch { json = null; }
      return { status: response.status, json };
    },
    hint: async (id, event) => {
      await clearLimits();
      const post = posted.get(id);
      const response = await fetch(`${o.board.url}/api/hint`, { method: 'POST', headers: { connection: 'close' }, body: JSON.stringify({ repository: post.repository, issue: post.issue.number, bounty: id, event }) });
      const text = await response.text();
      // hint.ts answers 202 when it took the hint; anything else is a refusal the run must not go past.
      if (response.status !== 202) throw new Error(`the board refused the ${event} hint for ${id} with status ${response.status}: ${text.slice(0, 300)}`);
      return response.status;
    },
    solverSubmit: async (id) => {
      const listed = await ctx.tool('solver', 'discover', '--json');
      const found = listed.bounties.find(entry => entry.id === id);
      if (!found) {
        const said = `discover said: ${JSON.stringify({ began: listed.began, more: listed.more, bounties: listed.bounties.map(entry => entry.id), skipped: listed.skipped, unreadable: listed.unreadable }).slice(0, 1500)}`;
        console.error(`the solver did not discover the bounty ${id}; ${said}`);
        throw new Error(`the solver did not discover the bounty ${id}; ${said}`);
      }
      const taken = await ctx.tool('solver', 'take', id, '--into', join(o.solverRoot, `attempt-${id}`), '--json');
      // Each fix differs from the last one, since earlier fixes are already on the default branch.
      writeFileSync(join(taken.workspace, 'app.txt'), `fixed for ${id}\n`);
      gitRun(taken.workspace, o.env('solver'), 'add', 'app.txt');
      gitRun(taken.workspace, o.env('solver'), 'commit', '-m', 'Fix the demo app');
      record({ kind: 'branch', repository: o.solverRepository, ref: taken.branch, as: 'solver' });
      gitRun(taken.workspace, o.env('solver'), 'push', o.solverPush, taken.branch);
      const submitted = await ctx.tool('solver', 'submit', id, '--json');
      record({ kind: 'pull', repository: o.repository, number: submitted.pullRequest.number, as: 'solver' });
      return { number: submitted.pullRequest.number, sha: gitRun(taken.workspace, o.env('solver'), 'rev-parse', 'HEAD') };
    },
    payments: async (provider, id, since = 0) => {
      if (provider !== 'stripe') throw new Error(`no provider ${provider}: PayPal is asked by paypalCapture or paypalList`);
      const account = await o.stripeAccount();
      return stripePayments(o.stripe.api, o.stripe.key, account, id, since);
    },
    /** The PayPal payment the board recorded for the bounty (its charge row holds the capture id once paid), asked from PayPal by that id; null when none. */
    paypalCapture: async (id) => {
      const row = await o.board.db.prepare('SELECT provider, payment_intent FROM charges WHERE bounty_id = ?').bind(id).first();
      if (!row || row.provider !== 'paypal' || typeof row.payment_intent !== 'string') return null;
      return paypalCapture(o.paypal.api, o.paypal.clientId, o.paypal.secret, row.payment_intent);
    },
    /** PayPal's reporting list for the bounty: every page. Delayed by up to three hours; used by --check-paypal. */
    paypalList: (id) => paypalPayments(o.paypal.api, o.paypal.clientId, o.paypal.secret, id, o.now()),
    land: async () => {
      gitRun(o.ownerWorkspace, o.env('owner'), 'fetch', '-q', o.land, 'main');
      gitRun(o.ownerWorkspace, o.env('owner'), 'merge', '-q', '--ff-only', 'FETCH_HEAD');
      gitRun(o.ownerWorkspace, o.env('owner'), 'push', o.land, 'main');
    },
    refresh: async () => {
      relayCheck();
      await o.board.refresh();
      relayCheck();
      await o.board.db.prepare("DELETE FROM meta WHERE key LIKE 'budget_%'").run();
    },
    /** The owner's automatic payment, as the board's Your page reads it: 'none', 'off' or 'on', and its maximum. */
    automaticNow: async () => {
      const response = await ctx.board('owner', 'GET', '/api/me');
      const automatic = response.json?.pay?.automatic;
      if (response.status !== 200 || typeof automatic?.state !== 'string') throw new Error(`the board's Your page answered ${response.status} without automatic payment`);
      return { state: automatic.state, maximum: automatic.maximum };
    },
    /** Automatic payment on or off, through the board's own pay route. Turning it on sends the maximum back; it never reaches back to a bounty. */
    setAutomatic: async (on, maximum) => {
      const response = await ctx.board('owner', 'POST', '/api/me/pay', on ? { automatic: true, maximum } : { automatic: false });
      if (response.status !== 200) throw new Error(`pay answered ${response.status}`);
    },
    bountyPage: id => `${o.board.url}/b/${id}/`,
    announce: o.announce ?? (line => process.stdout.write(`${line}\n`)),
    sleep: o.sleep ?? (ms => new Promise(done => setTimeout(done, ms))),
    cardNow: async () => (await o.board.db.prepare('SELECT payment_method FROM pay_settings WHERE github_id = ?').bind(o.owner.id).first())?.payment_method ?? null,
    setCard: async (method) => { await o.board.db.prepare('UPDATE pay_settings SET payment_method = ? WHERE github_id = ?').bind(method, o.owner.id).run(); },
    attachCard: async (method) => {
      const customer = (await o.board.db.prepare('SELECT customer_id FROM pay_settings WHERE github_id = ?').bind(o.owner.id).first())?.customer_id;
      if (typeof customer !== 'string') throw new Error('the owner has no saved card to attach to');
      const response = await outbound(`${o.stripe.api}/v1/payment_methods/${method}/attach`, { method: 'POST', headers: { authorization: `Bearer ${o.stripe.key}`, 'stripe-version': STRIPE_VERSION, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ customer }).toString() }, { solverLogin: o.solver.login });
      if (response.status !== 200) throw new Error(`attach answered ${response.status}`);
      // Stripe answers with the card's own id: that is the card the owner has saved, and the one the website must charge.
      const answer = await response.json();
      const id = answer?.id;
      // Names the status and the keys of the answer only: no value, since the answer describes the owner's card.
      if (typeof id !== 'string' || id === method) throw new Error(`attach gave no card id (answer ${response.status}, keys ${Object.keys(answer ?? {}).join(',') || 'none'})`);
      return id;
    },
    solverRows: async () => ({
      stripe: await o.board.db.prepare('SELECT * FROM stripe_accounts WHERE github_id = ?').bind(o.solver.id).first(),
      paypal: await o.board.db.prepare('SELECT * FROM paypal_accounts WHERE github_id = ?').bind(o.solver.id).first(),
    }),
    putSolverRows: async (rows) => {
      if (rows.stripe !== null && rows.stripe !== undefined) { const r = rows.stripe; await o.board.db.prepare('INSERT OR REPLACE INTO stripe_accounts (github_id, account_id, ready, ready_at, ready_version) VALUES (?, ?, ?, ?, ?)').bind(r.github_id, r.account_id, r.ready, r.ready_at, r.ready_version).run(); }
      if (rows.paypal !== null && rows.paypal !== undefined) { const r = rows.paypal; await o.board.db.prepare('INSERT OR REPLACE INTO paypal_accounts (github_id, payer_id, at) VALUES (?, ?, ?)').bind(r.github_id, r.payer_id, r.at).run(); }
    },
    removeSolverRows: async () => {
      await o.board.db.prepare('DELETE FROM stripe_accounts WHERE github_id = ?').bind(o.solver.id).run();
      await o.board.db.prepare('DELETE FROM paypal_accounts WHERE github_id = ?').bind(o.solver.id).run();
    },
  };
  return ctx;
}

/** Runs git with the given environment, and returns its trimmed output. A failure throws with the command name only. */
function execFileSyncGit(cwd, env, args) {
  const [command, commandArgs] = quiet('git', ['-c', 'user.name=box-sandbox', '-c', 'user.email=box-sandbox@invalid', ...args]);
  const result = spawnSync(command, commandArgs, { cwd, env, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed (exit ${result.status})`);
  return result.stdout.trim();
}

// ---- What the six runs need from the tool, prepared once before run 1 (BT108) ----------------------------------------------------------

/** The task text the runs give `create --task TASK.md`. Written into the owner's clone and excluded from git: nothing is committed to the sandbox repository. */
export const TASK_TEXT = 'Change app.txt so it says fixed.\n';
const TASK_FILE = 'TASK.md';
/** Written once, when the discover start is set: a restarted run keeps the same start, so it still finds the bounty it posted. */
export const DISCOVER_START = 'discover-start.json';

/** The values in a text, removed. Short values are not secrets and are left alone. */
export function redacted(text, values) {
  let out = String(text);
  for (const value of values) if (typeof value === 'string' && value.length >= 4) out = out.split(value).join('<hidden>');
  return out;
}

/** One settings folder: the board address changes; everything a tool command or an earlier start saved stays. */
export function writeSettings(directory, board) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, 'settings.json');
  let saved = {};
  if (existsSync(file)) { try { saved = JSON.parse(readFileSync(file, 'utf8')) ?? {}; } catch { saved = {}; } }
  writeFileSync(file, JSON.stringify({ kind: 'box-owner-settings', repositories: {}, ...saved, board }));
}

/** Adds one pattern to a clone's .git/info/exclude (once), so git ignores it without a commit. */
export function excludeFromGit(workspace, pattern) {
  const info = join(workspace, '.git', 'info');
  mkdirSync(info, { recursive: true });
  const file = join(info, 'exclude');
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (text.split(/\r?\n/).includes(pattern)) return;
  writeFileSync(file, `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}${pattern}\n`);
}

/**
 * Everything the six runs need from the tool and the workspaces, before run 1. The sandbox script (runRuns in sandbox-run.mjs) and the
 * kitchen harness both call this one function: nothing a run needs is prepared anywhere else.
 */
export async function prepareTools({ tool, ownerWorkspace, folder }) {
  writeFileSync(join(ownerWorkspace, TASK_FILE), TASK_TEXT);
  excludeFromGit(ownerWorkspace, `/${TASK_FILE}`);
  await tool('solver', 'config', 'set', 'solving', 'allowed');
  if (!existsSync(join(folder, DISCOVER_START))) {
    await tool('solver', 'discover', '--from', 'now', '--any-language');
    writeFileSync(join(folder, DISCOVER_START), JSON.stringify({ at: Date.now() }));
  }
  await tool('owner', 'allow', '--reward', '1');
}
