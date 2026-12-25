// reads: scripts/sandbox-live.mjs, scripts/sandbox-run.mjs, tests/kitchen/sandbox-harness.ts, tests/platform/
// BT108: the live side, through the stand-ins with real HTTP and a real local git remote. Only the addresses differ from the live run.
// Covers: the address guard (a refused host is refused before any call), the keys file, every page of the provider lists, the
// cleanup of what a run opened (including what cannot close), and the live functions answering through the stand-ins.
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GitHubRestStandin } from '../platform/github-rest-standin.js';
import { KEY_NAMES, OPENED_JOURNAL, Refusal, checkAddress, closeOpened, forkExists, gitHelperEnv, loadKeys, outbound, parseKeys, recordOpened } from '../../scripts/sandbox-live.mjs';
import { checkPayPalLater, childEnv, scrub } from '../../scripts/sandbox-run.mjs';
import { STATE_FILE, captureCheck, readJson, writeJson } from '../../scripts/sandbox-runs.mjs';
import { makeHarness } from './sandbox-harness.js';
// Test keys are built at run time, so no file carries a key-shaped literal.
const SK = (rest: string, mode = 'test'): string => ['sk', mode, rest].join('_');

const ROOT_OF_TESTS = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const scratches: string[] = [];
const scratch = (): string => { const dir = mkdtempSync(join(tmpdir(), 'bt108-live-')); scratches.push(dir); return dir; };
afterAll(() => { for (const dir of scratches) rmSync(dir, { recursive: true, force: true }); });

describe('the address guard: every call goes through it, and a refused address is refused before any call', () => {
  it('refuses a host that is not on the list, and names the host only', () => {
    expect(() => checkAddress('https://example.com/secret-path')).toThrow(Refusal);
    try { checkAddress('https://example.com/secret-path'); } catch (error) { expect((error as Error).message).toContain('example.com'); expect((error as Error).message).not.toContain('secret-path'); }
  });

  it('allows the sandbox repository on GitHub and the solver\'s fork only', () => {
    expect(checkAddress('https://api.github.com/repos/shouteck/box-bounty-sandbox/issues/1').hostname).toBe('api.github.com');
    expect(checkAddress('https://github.com/shouteck/box-bounty-sandbox.git').hostname).toBe('github.com');
    expect(checkAddress('https://api.github.com/repos/solver/box-bounty-sandbox/git/refs/heads/x', { solverLogin: 'solver' }).hostname).toBe('api.github.com');
    expect(() => checkAddress('https://api.github.com/repos/someone/else/issues/1')).toThrow(Refusal);
    expect(() => checkAddress('https://api.github.com/repos/other/box-bounty-sandbox/issues/1', { solverLogin: 'solver' })).toThrow(Refusal);
    expect(() => checkAddress('https://api.github.com/user')).toThrow(Refusal);
    expect(() => checkAddress('https://github.com/solver/box-bounty-sandbox.git')).toThrow(Refusal);
  });

  it('allows the Stripe and PayPal sandbox hosts over https, and this computer; refuses the live hosts and plain http', () => {
    expect(checkAddress('https://api.stripe.com/v1/accounts').hostname).toBe('api.stripe.com');
    expect(checkAddress('https://api-m.sandbox.paypal.com/v1/oauth2/token').hostname).toBe('api-m.sandbox.paypal.com');
    expect(checkAddress('http://localhost:4010/v1/x').hostname).toBe('localhost');
    expect(checkAddress('http://127.0.0.1:4010/v1/x').hostname).toBe('127.0.0.1');
    expect(() => checkAddress('http://api.stripe.com/v1/accounts')).toThrow(Refusal);
    expect(() => checkAddress('https://api.paypal.com/v1/oauth2/token')).toThrow(Refusal);
    expect(() => checkAddress('https://api-m.paypal.com/v1/oauth2/token')).toThrow(Refusal);
    expect(() => checkAddress('not an address')).toThrow(Refusal);
  });

  it('outbound refuses a host that is not on the list, before any request is made', async () => {
    await expect(outbound('https://example.com/x')).rejects.toBeInstanceOf(Refusal);
  });
});

describe('the keys file', () => {
  it('is created empty with only the names when missing, readable by this user only', () => {
    const folder = scratch();
    const keys = loadKeys(folder, {});
    expect(keys.created).toBe(true);
    expect(keys.empty).toEqual(KEY_NAMES);
    expect(readFileSync(keys.file, 'utf8')).toBe(KEY_NAMES.map(name => `${name}=\n`).join(''));
    expect(statSync(keys.file).mode & 0o077).toBe(0);
  });

  it('is refused when another user can read it, and the refusal prints no value', () => {
    const folder = scratch();
    const file = join(folder, 'keys.env');
    writeFileSync(file, `STRIPE_SECRET_KEY=${SK('SECRETVALUE9')}\n`);
    chmodSync(file, 0o644);
    try { loadKeys(folder, {}); throw new Error('expected a refusal'); } catch (error) {
      expect(error).toBeInstanceOf(Refusal);
      expect((error as Error).message).not.toContain('SECRETVALUE9');
    }
  });

  it('takes the environment first, then the file, and lists only the names still empty', () => {
    const folder = scratch();
    writeFileSync(join(folder, 'keys.env'), `STRIPE_SECRET_KEY=${SK('FROMFILE1')}\nPAYPAL_CLIENT_ID=FILEID\n`, { mode: 0o600 });
    const keys = loadKeys(folder, { PAYPAL_CLIENT_ID: 'ENVID' });
    expect(keys.created).toBe(false);
    expect(keys.values['PAYPAL_CLIENT_ID']).toBe('ENVID');
    expect(keys.values['STRIPE_SECRET_KEY']).toBe(SK('FROMFILE1'));
    expect(keys.empty).toEqual(['PAYPAL_SECRET', 'SOLVER_GH_CONFIG_DIR']);
  });

  it('parses KEY=value lines, and scrub removes any value from a message', () => {
    expect(parseKeys('# note\nPAYPAL_SECRET = abc123 \nnot a line\n')).toEqual({ PAYPAL_SECRET: 'abc123' });
    expect(scrub(`failed with ${SK('SECRETVALUE9')} in it`, { STRIPE_SECRET_KEY: SK('SECRETVALUE9') })).toBe('failed with <hidden> in it');
  });
});

describe('the provider lists read every page', () => {
  let harness: Awaited<ReturnType<typeof makeHarness>>;
  let dir = '';
  beforeAll(async () => {
    dir = scratch();
    harness = await makeHarness(join(dir, 'run'));
    await harness.setUp();
  }, 300000);
  afterAll(async () => { await harness.stop(); });

  it('Stripe: five payment intents for one bounty, asked two to a page, all five come back', async () => {
    harness.stripe.maxPage = 2;
    const account = (await harness.board.env.DB.prepare('SELECT account_id FROM stripe_accounts WHERE github_id = ?').bind(2).first<{ account_id: string }>())!.account_id;
    for (let n = 0; n < 5; n += 1) harness.stripe.intents.push({ id: `pi_paging_${n}`, account, amount: 100, status: 'succeeded', metadata: { bounty: 'bt-paging' }, application: null });
    harness.stripe.intents.push({ id: 'pi_other', account, amount: 100, status: 'succeeded', metadata: { bounty: 'bt-other' }, application: null });
    const found = await harness.ctx.payments('stripe', 'bt-paging', 0);
    expect(found).toHaveLength(5);
    expect(found.every((payment: { state: string; amount: number }) => payment.state === 'succeeded' && payment.amount === 100)).toBe(true);
    harness.stripe.maxPage = 100;
  });

  it('PayPal: three captured payments for one bounty, asked two to a page, all three come back, the other bounty none', async () => {
    harness.paypal.reportMaxPage = 2;
    for (let n = 0; n < 3; n += 1) harness.paypal.orders.push({ id: `ORDERP${n}`, status: 'COMPLETED', request: null, payee: 'SOLVERPAYPAL1', amount: '1.00', custom_id: 'bt-paging-pp', capture: { id: `CAPP${n}`, status: 'COMPLETED' } });
    harness.paypal.orders.push({ id: 'ORDERX', status: 'COMPLETED', request: null, payee: 'SOLVERPAYPAL1', amount: '1.00', custom_id: 'bt-other-pp', capture: { id: 'CAPX', status: 'COMPLETED' } });
    const before = harness.paypal.calls.filter(call => call.includes('/v1/reporting/transactions')).length;
    const found = await harness.ctx.paypalList('bt-paging-pp');
    expect(found).toEqual([{ state: 'succeeded', amount: 100 }, { state: 'succeeded', amount: 100 }, { state: 'succeeded', amount: 100 }]);
    expect(harness.paypal.calls.filter(call => call.includes('/v1/reporting/transactions')).length - before).toBeGreaterThanOrEqual(2);
    harness.paypal.reportMaxPage = 500;
  });

  it('Stripe: the plain list counts only the intents created since the run started, and only this bounty', async () => {
    const account = (await harness.board.env.DB.prepare('SELECT account_id FROM stripe_accounts WHERE github_id = ?').bind(2).first<{ account_id: string }>())!.account_id;
    const now = Math.floor(Date.now() / 1000);
    harness.stripe.intents.push({ id: 'pi_old_since', account, amount: 100, status: 'succeeded', metadata: { bounty: 'bt-since' }, application: null, created: now - 3600 });
    harness.stripe.intents.push({ id: 'pi_new_since', account, amount: 100, status: 'succeeded', metadata: { bounty: 'bt-since' }, application: null, created: now });
    expect(await harness.ctx.payments('stripe', 'bt-since', (now - 60) * 1000)).toEqual([{ state: 'succeeded', amount: 100 }]);
  });

  it('PayPal: the capture the board recorded is asked from PayPal by its id, and the check reads its state, bounty id and amount', async () => {
    harness.paypal.orders.push({ id: 'ORDERQ', status: 'COMPLETED', request: null, payee: 'SOLVERPAYPAL1', amount: '1.00', custom_id: 'bt-order', capture: { id: 'CAPQ', status: 'COMPLETED' } });
    // As the board keeps it once paid: the charge row holds the capture id (the order id is deleted from the board's record at capture).
    await harness.board.env.DB.prepare('INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, payment_intent, at, provider, origin) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind('bt-order', 'paid', null, 'solver', 'SOLVERPAYPAL1', 1, null, 'CAPQ', Date.now(), 'paypal', 'merge').run();
    expect(await harness.ctx.paypalCapture('bt-order')).toEqual({ status: 'COMPLETED', customId: 'bt-order', amount: '1.00', currency: 'USD' });
    expect(await harness.ctx.paypalCapture('bt-no-order')).toBeNull();
    expect(captureCheck(await harness.ctx.paypalCapture('bt-order'), 'bt-order').ok).toBe(true);
    expect(captureCheck(await harness.ctx.paypalCapture('bt-order'), 'bt-other').ok).toBe(false);
    // Before payment the charge row holds the order id, which PayPal has no capture for: the check fails.
    await harness.board.env.DB.prepare('UPDATE charges SET payment_intent = ? WHERE bounty_id = ?').bind('ORDERQ', 'bt-order').run();
    expect(captureCheck(await harness.ctx.paypalCapture('bt-order'), 'bt-order').ok).toBe(false);
    // The board's record naming some other capture fails the check.
    await harness.board.env.DB.prepare('UPDATE charges SET payment_intent = ? WHERE bounty_id = ?').bind('CAPOTHER', 'bt-order').run();
    expect(captureCheck(await harness.ctx.paypalCapture('bt-order'), 'bt-order').ok).toBe(false);
  });

  it('--check-paypal: run 2 expects exactly one payment on PayPal\'s full list, runs 3 and 4 none; a second payment for run 2 fails', async () => {
    const folder = scratch();
    harness.paypal.orders.push({ id: 'ORDERR', status: 'COMPLETED', request: null, payee: 'SOLVERPAYPAL1', amount: '1.00', custom_id: 'bt-later-2', capture: { id: 'CAPR', status: 'COMPLETED' } });
    writeJson(folder, STATE_FILE, { runs: [
      { run: 2, bounty: 'bt-later-2', step: 'done', pull: 1, sha: 'abc', started: null },
      { run: 3, bounty: 'bt-later-3', step: 'done', pull: null, sha: null, started: null },
      { run: 4, bounty: 'bt-later-4', step: 'done', pull: null, sha: null, started: null },
    ] });
    const args = { api: harness.paypalUrl, clientId: 'standin', secret: 'standin', now: Date.now() };
    const good = await checkPayPalLater(folder, args);
    expect(good.code).toBe(0);
    expect(good.lines).toHaveLength(3);
    expect(good.lines[0]).toContain('pass');
    harness.paypal.orders.push({ id: 'ORDERS', status: 'COMPLETED', request: null, payee: 'SOLVERPAYPAL1', amount: '1.00', custom_id: 'bt-later-2', capture: { id: 'CAPS', status: 'COMPLETED' } });
    const twice = await checkPayPalLater(folder, args);
    expect(twice.code).toBe(1);
    expect(twice.lines[0]).toContain('fail');
    expect((await checkPayPalLater(scratch(), args)).code).toBe(2);
  });

  it('the live functions answer through the stand-ins: the board, the tool, a refresh, a hint', async () => {
    const me = await harness.ctx.board('owner', 'GET', '/api/me');
    expect(me.json).toMatchObject({ signed_in: true, login: 'owner' });
    expect((await harness.ctx.tool('solver', 'discover', '--json')).bounties).toBeDefined();
    await harness.ctx.refresh();
    const created = await harness.ctx.tool('owner', 'create', '--title', 'Live check', '--task', 'TASK.md', '--why', 'Live check', '--reward', '1', '--json');
    await harness.ctx.tool('owner', 'post', created.id, '--json');
    expect(await harness.ctx.hint(created.id, 'posted')).toBe(202);
  }, 300000);
});

describe('the cleanup closes what the run opened, and says what it could not close', () => {
  it('closes issues and pull requests, deletes the fork branch with the solver token, keeps what did not close', async () => {
    const folder = scratch();
    const github = new GitHubRestStandin();
    const api = await github.start();
    try {
      recordOpened(folder, { kind: 'issue', repository: 'owner/project', number: 1, as: 'owner' });
      recordOpened(folder, { kind: 'pull', repository: 'owner/project', number: 1, as: 'solver' });
      recordOpened(folder, { kind: 'branch', repository: 'solver/project', ref: 'feature-x', as: 'solver' });
      recordOpened(folder, { kind: 'issue', repository: 'owner/project', number: 2, as: 'owner' });
      github.refuse.add('/repos/owner/project/issues/2');
      const result = await closeOpened({ folder, api, tokens: { owner: 'OWNER-TOKEN', solver: 'SOLVER-TOKEN' }, solverLogin: 'solver' });
      expect(result.closed).toEqual(['issue 1 on owner/project', 'pull 1 on owner/project', 'branch feature-x on solver/project']);
      expect(result.failed).toEqual([{ label: 'issue 2 on owner/project', why: 'GitHub answered 500' }]);
      expect(github.closed.has('/repos/owner/project/issues/1')).toBe(true);
      expect(github.closed.has('/repos/owner/project/pulls/1')).toBe(true);
      expect(github.deleted.has('solver/project:feature-x')).toBe(true);
      expect(github.calls.find(call => call.method === 'DELETE')?.token).toBe('SOLVER-TOKEN');
      expect(readJson(folder, OPENED_JOURNAL)).toEqual([{ kind: 'issue', repository: 'owner/project', number: 2, as: 'owner' }]);
    } finally {
      await github.stop();
    }
  });

  it('is refused for an address that is not on the list, before any call', async () => {
    const folder = scratch();
    mkdirSync(folder, { recursive: true });
    recordOpened(folder, { kind: 'issue', repository: 'someone/else', number: 9, as: 'owner' });
    const result = await closeOpened({ folder, api: 'https://api.github.com', tokens: { owner: 'T', solver: 'S' }, solverLogin: 'solver' });
    expect(result.closed).toEqual([]);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]!.why).toBe('GitHub did not answer');
  });
});

describe('git signs in as the actor only, and the solver\'s fork is found, never made', () => {
  it('with other helpers saved on this computer (a global and a system one), the solver\'s git gets the solver\'s sign-in, and neither other helper is asked', () => {
    const dir = scratch();
    const bin = join(dir, 'bin');
    mkdirSync(bin, { recursive: true });
    // A fake gh: answers git's `auth git-credential get` with the sign-in of the gh configuration it was given.
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\nif [ "$1" = auth ] && [ "$2" = git-credential ] && [ "$3" = get ]; then echo "username=solver"; echo "password=SIGN-IN-$(basename "$GH_CONFIG_DIR")"; fi\n', { mode: 0o755 });
    // Two other helpers, saved where a person's git keeps them: one for the global configuration, one for the system's.
    writeFileSync(join(dir, 'global-helper'), '#!/bin/sh\necho username=other\necho password=OTHER-HELPER-VALUE\n', { mode: 0o755 });
    writeFileSync(join(dir, 'system-helper'), '#!/bin/sh\necho username=system\necho password=SYSTEM-HELPER-VALUE\n', { mode: 0o755 });
    const config = join(dir, 'gitconfig');
    writeFileSync(config, `[credential]\n\thelper = !${join(dir, 'global-helper')}\n`);
    const system = join(dir, 'system-gitconfig');
    writeFileSync(system, `[credential]\n\thelper = !${join(dir, 'system-helper')}\n`);
    const base = { PATH: `${bin}:${process.env['PATH'] ?? ''}`, HOME: dir, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_SYSTEM: system };
    const fill = (env: Record<string, string>) => spawnSync('git', ['credential', 'fill'], { input: 'protocol=https\nhost=github.com\n\n', env, encoding: 'utf8', cwd: dir });
    // Control: without the script's environment, the saved helpers answer.
    expect(fill(base).stdout).toMatch(/HELPER-VALUE/);
    const solver = fill(childEnv(base, join(dir, 'solver-gh'), join(dir, 'data')));
    expect(solver.stdout).toContain('password=SIGN-IN-solver-gh');
    expect(solver.stdout).not.toContain('OTHER-HELPER-VALUE');
    expect(solver.stdout).not.toContain('SYSTEM-HELPER-VALUE');
    expect(gitHelperEnv()['GIT_CONFIG_VALUE_0']).toBe('');
  });

  it('the fork is found when it exists, reported missing when it does not, and no call makes it', async () => {
    const github = new GitHubRestStandin();
    const api = await github.start();
    try {
      github.forks.add('solver/box-bounty-sandbox');
      expect(await forkExists(api, 'solver', 'SOLVER-TOKEN')).toBe(true);
      expect(await forkExists(api, 'other', 'SOLVER-TOKEN')).toBe(false);
      expect(github.calls.filter(call => call.method !== 'GET')).toHaveLength(0);
    } finally {
      await github.stop();
    }
  });
});

describe('a Ctrl-C reaches the script only: the children finish, and the step saves', () => {
  // A parent that waits for one child. The child writes the ready file as its first act, so the file exists only once the child is
  // running (for the wrapper, once its shell has set the ignore). The test sends the interrupt after that, to the parent's own process
  // group, as a terminal does. The child then sleeps far longer than the test needs, so the result is never a race with the clock.
  const CHILD = 'echo ready > "$1"; sleep 20; echo child-finished';
  const parentSource = (lib: string, mode: string, ready: string) => `
    import { childRun } from '${pathToFileURL(lib).href}';
    import { execFile } from 'node:child_process';
    process.on('SIGINT', () => console.log('interrupt-seen'));
    console.log('started');
    const args = ['-c', ${JSON.stringify(CHILD)}, 'child', ${JSON.stringify(ready)}];
    const run = ${mode === 'plain'
      ? "() => new Promise(done => execFile('sh', args, (error, out) => done({ status: error === null ? 0 : 1, stdout: String(out) })))"
      : "() => childRun('sh', args)"};
    const r = await run();
    console.log('step-done ' + r.status + ' ' + r.stdout.trim());
  `;
  const runWithCtrlC = async (mode: string): Promise<string> => {
    const dir = scratch();
    const file = join(dir, 'parent.mjs');
    const ready = join(dir, 'ready');
    writeFileSync(file, parentSource(join(ROOT_OF_TESTS, 'scripts', 'sandbox-live.mjs'), mode, ready));
    const child = spawn(process.execPath, [file], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', chunk => { output += String(chunk); });
    await new Promise<void>(done => { const look = () => (existsSync(ready) ? done() : setTimeout(look, 20)); look(); });
    process.kill(-child.pid!, 'SIGINT');
    await new Promise(done => child.on('exit', done));
    return output;
  };

  it('the step in progress finishes and reports its result, though the Ctrl-C reached the group (the child ignores Ctrl-C)', async () => {
    const output = await runWithCtrlC('quiet');
    expect(output).toContain('interrupt-seen');
    expect(output).toContain('step-done 0 child-finished');
  }, 60000);

  it('control: a child started without the wrapper dies from the same Ctrl-C, so the step fails', async () => {
    const output = await runWithCtrlC('plain');
    expect(output).toContain('interrupt-seen');
    expect(output).toContain('step-done 1');
    expect(output).not.toContain('child-finished');
  }, 60000);
});
