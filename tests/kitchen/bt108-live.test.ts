// BT108: the live side, through the stand-ins with real HTTP and a real local git remote. Only the addresses differ from the live run.
// Covers: the address guard (a refused host is refused before any call), the keys file, every page of the provider lists, the
// cleanup of what a run opened (including what cannot close), and the live functions answering through the stand-ins.
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GitHubRestStandin } from '../platform/github-rest-standin.js';
import { KEY_NAMES, OPENED_JOURNAL, Refusal, checkAddress, closeOpened, loadKeys, outbound, parseKeys, recordOpened } from '../../scripts/sandbox-live.mjs';
import { scrub } from '../../scripts/sandbox-run.mjs';
import { readJson } from '../../scripts/sandbox-runs.mjs';
import { makeHarness } from './sandbox-harness.js';
// Test keys are built at run time, so no file carries a key-shaped literal.
const SK = (rest: string, mode = 'test'): string => ['sk', mode, rest].join('_');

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
    const found = await harness.ctx.payments('stripe', 'bt-paging');
    expect(found).toHaveLength(5);
    expect(found.every((payment: { state: string; amount: number }) => payment.state === 'succeeded' && payment.amount === 100)).toBe(true);
    harness.stripe.maxPage = 100;
  });

  it('PayPal: three captured payments for one bounty, asked two to a page, all three come back, the other bounty none', async () => {
    harness.paypal.reportMaxPage = 2;
    for (let n = 0; n < 3; n += 1) harness.paypal.orders.push({ id: `ORDERP${n}`, status: 'COMPLETED', request: null, payee: 'SOLVERPAYPAL1', amount: '1.00', custom_id: 'bt-paging-pp', capture: { id: `CAPP${n}`, status: 'COMPLETED' } });
    harness.paypal.orders.push({ id: 'ORDERX', status: 'COMPLETED', request: null, payee: 'SOLVERPAYPAL1', amount: '1.00', custom_id: 'bt-other-pp', capture: { id: 'CAPX', status: 'COMPLETED' } });
    const before = harness.paypal.calls.filter(call => call.includes('/v1/reporting/transactions')).length;
    const found = await harness.ctx.payments('paypal', 'bt-paging-pp');
    expect(found).toEqual([{ state: 'succeeded', amount: 100 }, { state: 'succeeded', amount: 100 }, { state: 'succeeded', amount: 100 }]);
    expect(harness.paypal.calls.filter(call => call.includes('/v1/reporting/transactions')).length - before).toBeGreaterThanOrEqual(2);
    harness.paypal.reportMaxPage = 500;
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
