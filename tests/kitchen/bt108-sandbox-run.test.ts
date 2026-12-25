// reads: scripts/sandbox-run.mjs, scripts/sandbox-live.mjs, scripts/workspace.mjs, packages/box-platform/src/local.ts
// BT108: the sandbox run's hard stops, its settings names, its data folder and its sessions, tested with the stand-ins only.
// Nothing here calls GitHub, Stripe or PayPal: the script is run with no gh on its path, so any call it makes fails.
import { PRETEND_SOLVER } from '../../scripts/sandbox-relay.mjs';
import { spawnSync } from 'node:child_process';
import { createServer as netServer } from 'node:net';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { startLocal } from '../../packages/box-platform/src/local.js';
import {
  BOARD_PORT, MANUAL_STEPS, PAYPAL_RETURN, Refusal, RUNS, SANDBOX_REPOSITORY, boardOptions, checkLocalAddress, checkPayPalApi, checkRepository,
  checkStripeKey, checkToolBoard, cookieFor, ensureBuilt, hashOf, isStale, main, missingEnv, newSession, openBoard, prepareDataFolder, sessionLinkServer,
} from '../../scripts/sandbox-run.mjs';
import { existsSync, mkdirSync, utimesSync } from 'node:fs';
// Test keys are built at run time, so no file carries a key-shaped literal.
const SK = (rest: string, mode = 'test'): string => ['sk', mode, rest].join('_');

const ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const SCRIPT = join(ROOT, 'scripts', 'sandbox-run.mjs');
const PLATFORM = join(ROOT, 'packages', 'box-platform');
const scratches: string[] = [];
const scratch = (): string => { const dir = mkdtempSync(join(tmpdir(), 'bt108-')); scratches.push(dir); return dir; };
afterAll(() => { for (const dir of scratches) rmSync(dir, { recursive: true, force: true }); });

/** Runs the script with only the given environment and no gh on its path: a call to GitHub would fail, not succeed. */
const run = (env: Record<string, string>) => spawnSync(process.execPath, [SCRIPT, '--data', scratch()], { env: { PATH: '', ...env }, encoding: 'utf8', timeout: 60000 });
// On Windows the tests that start the script, its helpers or its data folder are skipped: the script runs on macOS and Linux only.
const WIN = process.platform === 'win32';
const fake = { STRIPE_SECRET_KEY: SK('FAKEVALUE0001'), PAYPAL_CLIENT_ID: 'FAKEID', PAYPAL_SECRET: 'FAKESECRET' };
const RELAY = 'http://127.0.0.1:9';

describe('BT108 settings and hard stops', () => {
  // Skipped on Windows: the script runs on macOS and Linux only.
  it.skipIf(WIN)('names the missing settings, and never prints a value that is set', () => {
    const result = run({ STRIPE_SECRET_KEY: SK('FAKEVALUE0001') });
    expect(result.status).toBe(2);
    expect(result.stdout).toContain('Still empty, in that file or the environment: PAYPAL_CLIENT_ID, PAYPAL_SECRET');
    expect(result.stdout + result.stderr).not.toContain('FAKEVALUE0001');
    expect(missingEnv({ ...fake, PAYPAL_SECRET: '' })).toEqual(['PAYPAL_SECRET']);
  });

  // Skipped on Windows: the script runs on macOS and Linux only.
  it.skipIf(WIN)('first says where the keys file is and which names are empty, then names the six runs; the steps follow only when the keys are there', () => {
    expect(MANUAL_STEPS.length).toBeLessThanOrEqual(6);
    expect(RUNS).toHaveLength(6);
    const result = run({});
    const lines = result.stdout.split('\n');
    expect(lines[0]).toMatch(/^Keys file \(names and values are not printed\): .*keys\.env$/);
    expect(lines).toContain('Still empty, in that file or the environment: STRIPE_SECRET_KEY, PAYPAL_CLIENT_ID, PAYPAL_SECRET');
    expect(result.stdout).not.toContain('Owner, the card.');
  });

  // Skipped on Windows: the script runs on macOS and Linux only.
  it.skipIf(WIN)('refuses a live Stripe key before any call, and names the test-mode prefix', () => {
    const result = run({ ...fake, STRIPE_SECRET_KEY: SK('FAKEVALUE0002', 'live') });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('sk_test_');
    expect(result.stdout + result.stderr).not.toContain('FAKEVALUE0002');
  });

  // Skipped on Windows: the script runs on macOS and Linux only.
  it.skipIf(WIN)('refuses a PayPal host that is not the sandbox host, before any call', () => {
    expect(() => checkPayPalApi('https://api-m.paypal.com')).toThrow('api-m.sandbox.paypal.com');
    expect(() => checkPayPalApi('https://api-m.sandbox.paypal.com')).not.toThrow();
    const result = run({ ...fake, PAYPAL_API: 'https://api-m.paypal.com' });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('sandbox host');
  });

  it('refuses any repository but the sandbox one', () => {
    expect(() => checkRepository('owner/project')).toThrow(SANDBOX_REPOSITORY);
    expect(() => checkRepository(`${SANDBOX_REPOSITORY}-copy`)).toThrow();
    expect(() => checkRepository(SANDBOX_REPOSITORY)).not.toThrow();
  });

  it('refuses a board address that is not on this computer', () => {
    expect(() => checkLocalAddress('https://omakasebox.dev')).toThrow('not on this computer');
    expect(() => checkLocalAddress('http://localhost:4320')).not.toThrow();
    expect(() => checkLocalAddress('http://127.0.0.1:9')).not.toThrow();
  });

  it('refuses when the tool board address is not the local board, before any command', () => {
    expect(() => checkToolBoard('https://omakasebox.dev', 'http://localhost:4320')).toThrow('not the local board');
    expect(() => checkToolBoard(undefined, 'http://localhost:4320')).toThrow('not the local board');
    expect(() => checkToolBoard('http://localhost:4320', 'http://localhost:4320')).not.toThrow();
  });

  it('the pretend solver is a login GitHub does not allow, so no real account can have it', () => {
    // GitHub allows single hyphens only, and none at either end.
    expect(PRETEND_SOLVER.login).toMatch(/--/);
    expect(PRETEND_SOLVER.login).not.toMatch(/^[A-Za-z\d]+(-[A-Za-z\d]+)*$/);
  });

  it('checks a Stripe key by its prefix only', () => {
    expect(() => checkStripeKey('sk_live_x')).toThrow('sk_test_');
    expect(() => checkStripeKey(undefined)).toThrow('sk_test_');
    expect(() => checkStripeKey('sk_test_x')).not.toThrow();
  });
});

// Skipped on Windows: the script runs on macOS and Linux only (the data folder is read by this user only, as a file mode).
describe.skipIf(WIN)('BT108 data folder', () => {
  it('refuses a folder inside the repository, and makes a new one readable by this user only', () => {
    expect(() => prepareDataFolder(join(ROOT, 'scripts'), false)).toThrow('outside the repository');
    const folder = prepareDataFolder(join(scratch(), 'sandbox'), false);
    expect(statSync(folder).mode & 0o077).toBe(0);
  });

  it('--fresh removes the database and the tool settings; without it both are kept', () => {
    const folder = scratch();
    prepareDataFolder(folder, false);
    writeFileSync(join(folder, 'board.sqlite'), 'x');
    prepareDataFolder(folder, false);
    expect(statSync(join(folder, 'board.sqlite')).size).toBe(1);
    prepareDataFolder(folder, true);
    expect(() => statSync(join(folder, 'board.sqlite'))).toThrow();
  });
});

describe('BT108 board and sessions, on the local board with the stand-ins', () => {
  it('the session the script writes is the one the board reads as the same account', async () => {
    const dir = scratch();
    const board = await startLocal({ schema: join(PLATFORM, 'schema.sql'), out: join(PLATFORM, 'out'), file: join(dir, 'board.sqlite'), testing: false });
    try {
      const token = await newSession(board.env.DB, 4242, 'owner-login', Date.now());
      const links = sessionLinkServer(board.url, { owner: token, solver: 'unused' });
      await new Promise<void>(done => links.listen(0, '127.0.0.1', done));
      const port = (links.address() as { port: number }).port;
      const link = await fetch(`http://localhost:${port}/owner`, { redirect: 'manual' });
      expect(link.status).toBe(302);
      expect(link.headers.get('set-cookie')).toBe(cookieFor(token));
      const me = await fetch(`${board.url}/api/me`, { headers: { cookie: `__Host-board_session=${token}` } });
      expect(await me.json()).toMatchObject({ signed_in: true, login: 'owner-login' });
      const stored = await board.env.DB.prepare('SELECT token_hash FROM sessions WHERE github_id = ?').bind(4242).first<{ token_hash: string }>();
      expect(stored?.token_hash).toBe(hashOf(token));
      expect(stored?.token_hash).not.toBe(token);
      await new Promise(done => links.close(done));
    } finally {
      await board.stop();
    }
  }, 60000);

  it('the database file survives a restart; the same session is there the next run', async () => {
    const file = join(scratch(), 'board.sqlite');
    const first = await startLocal({ schema: join(PLATFORM, 'schema.sql'), out: join(PLATFORM, 'out'), file, testing: false });
    const token = await newSession(first.env.DB, 7, 'kept', Date.now());
    await first.stop();
    const second = await startLocal({ schema: join(PLATFORM, 'schema.sql'), out: join(PLATFORM, 'out'), file, testing: false });
    try {
      const me = await fetch(`${second.url}/api/me`, { headers: { cookie: `__Host-board_session=${token}` } });
      expect(await me.json()).toMatchObject({ signed_in: true, login: 'kept' });
    } finally {
      await second.stop();
    }
  }, 60000);

  it('without the testing allowances, a real-GitHub board has no zero-reward or default-maximum allowance', async () => {
    const real = await startLocal({ schema: join(PLATFORM, 'schema.sql'), out: join(PLATFORM, 'out'), github: { api: 'https://api.github.com', web: 'https://github.com', token: 'FAKETOKEN' }, testing: false });
    try {
      expect(real.env.GITHUB_API).toBe('https://api.github.com');
      expect(real.env.GITHUB_TOKEN).toBe('FAKETOKEN');
      expect(real.env.ALLOW_ZERO_FOR_TESTING).toBeUndefined();
      expect(real.env.DEFAULT_MAXIMUM_FOR_TESTING).toBeUndefined();
    } finally {
      await real.stop();
    }
    const testing = await startLocal({ schema: join(PLATFORM, 'schema.sql'), out: join(PLATFORM, 'out') });
    try {
      expect(testing.env.ALLOW_ZERO_FOR_TESTING).toBe('1');
    } finally {
      await testing.stop();
    }
  }, 60000);
});

describe('BT108 call-free checks', () => {
  // Skipped on Windows: the script runs on macOS and Linux only (this test starts it).
  it.skipIf(WIN)('the script itself runs with no gh on its path and reaches no provider when a hard stop fires', () => {
    const result = run({ ...fake, STRIPE_SECRET_KEY: 'sk_live_X' });
    expect(result.status).toBe(2);
    expect(result.stderr).not.toContain('gh');
  });
});

describe('BT108 the board as the run starts it: the providers and the fixed port', () => {
  const stripe = { api: 'https://api.stripe.com', key: SK('FAKEVALUE0003') };
  const paypal = { api: 'https://api-m.sandbox.paypal.com', clientId: 'FAKEID', secret: 'FAKESECRET' };

  it('the board reads GitHub through the local relay only, never api.github.com', () => {
    expect(() => boardOptions({ platform: PLATFORM, folder: scratch(), ownerToken: 'T', githubApi: 'https://api.github.com', stripe, paypal })).toThrow(Refusal);
    expect(boardOptions({ platform: PLATFORM, folder: scratch(), ownerToken: 'T', githubApi: RELAY, stripe, paypal }).github.api).toBe(RELAY);
  });

  it('the port is fixed, and the PayPal return address is the one the script prints', () => {
    expect(BOARD_PORT).toBe(8790);
    expect(PAYPAL_RETURN).toBe('http://127.0.0.1:8790/auth/paypal/callback');
    expect(boardOptions({ platform: PLATFORM, folder: scratch(), ownerToken: 'T', githubApi: RELAY, stripe, paypal }).port).toBe(BOARD_PORT);
  });

  it('the board is not started without the Stripe and PayPal settings, and says so', async () => {
    let started = false;
    const start = async () => { started = true; return null; };
    const options = boardOptions({ platform: PLATFORM, folder: scratch(), ownerToken: 'T', githubApi: RELAY, stripe: { ...stripe, key: '' }, paypal, port: 0 });
    await expect(openBoard(options, start)).rejects.toBeInstanceOf(Refusal);
    expect(started).toBe(false);
  });

  it('the board the run starts has the Stripe and PayPal settings', async () => {
    const board = await openBoard(boardOptions({ platform: PLATFORM, folder: scratch(), ownerToken: 'T', githubApi: RELAY, stripe, paypal, port: 0 }), startLocal);
    try {
      expect(board.env.STRIPE_API).toBe('https://api.stripe.com');
      expect(board.env.STRIPE_SECRET_KEY).toBe(SK('FAKEVALUE0003'));
      expect(board.env.PAYPAL_API).toBe('https://api-m.sandbox.paypal.com');
      expect(board.env.PAYPAL_CLIENT_ID).toBe('FAKEID');
      expect(board.env.PAYPAL_SECRET).toBe('FAKESECRET');
    } finally {
      await board.stop();
    }
  }, 60000);

  it('a taken fixed port stops the run with a refusal that says so, before the board starts', async () => {
    const holder = netServer();
    await new Promise<void>(done => holder.listen(0, '127.0.0.1', done));
    const port = (holder.address() as { port: number }).port;
    try {
      const attempt = openBoard(boardOptions({ platform: PLATFORM, folder: scratch(), ownerToken: 'T', githubApi: RELAY, stripe, paypal, port }), startLocal);
      await expect(attempt).rejects.toBeInstanceOf(Refusal);
      await expect(attempt).rejects.toThrow(`port ${port} is taken`);
    } finally {
      await new Promise(done => holder.close(done));
    }
  }, 60000);
});

describe('the build before any call: missing or older outputs are built, and a failed build stops the run', () => {
  /** A checkout in miniature: the sources, the outputs and the website's dependency, with the times set by hand. */
  const checkout = (outputsAt: number, sourcesAt: number, dependency = true) => {
    const root = scratch();
    const write = (path: string, at: number) => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), 'x'); utimesSync(join(root, path), at, at); };
    if (dependency) write('packages/box-platform/node_modules/next/dist/bin/next', sourcesAt);
    write('packages/box-cli/src/cli.ts', sourcesAt);
    write('packages/box-bounty/answer.ts', sourcesAt);
    write('packages/box-cli/dist/cli.js', outputsAt);
    write('packages/box-platform/out/index.html', outputsAt);
    write('packages/box-platform/app/page.tsx', sourcesAt);
    return root;
  };
  const past = new Date('2026-01-01T00:00:00Z').getTime() / 1000;
  const later = past + 3600;

  it('a fresh checkout builds nothing; an output older than its source is built again, and only that one', () => {
    const fresh = checkout(later, past);
    const calls: string[][] = [];
    expect(ensureBuilt(fresh, (_file, args) => { calls.push(args); return 0; })).toEqual([]);
    expect(calls).toEqual([]);
    const stale = checkout(past, later);
    const built: string[][] = [];
    expect(ensureBuilt(stale, (_file, args) => { built.push(args); return 0; })).toEqual(['the tool', 'the website']);
    expect(built.map(args => args.slice(-1)[0])).toEqual(['build', 'build']);
    expect(isStale(join(stale, 'packages/box-cli/dist/cli.js'), [join(stale, 'packages/box-cli/src')])).toBe(true);
  });

  it('a failed tool build stops before the website is built, and says so by name', () => {
    const stale = checkout(past, later);
    const calls: string[][] = [];
    expect(() => ensureBuilt(stale, (_file, args) => { calls.push(args); return 1; })).toThrow(Refusal);
    expect(() => ensureBuilt(stale, () => 1)).toThrow('the tool did not build');
    expect(calls).toHaveLength(1);
  });

  it('without the website dependencies, it stops and names the install command, and builds nothing', () => {
    const none = checkout(past, later, false);
    const calls: string[][] = [];
    expect(() => ensureBuilt(none, (_file, args) => { calls.push(args); return 0; })).toThrow('node scripts/pnpm.mjs install --frozen-lockfile');
    expect(calls).toEqual([]);
  });
});

describe('BT108 the script refuses on Windows as its first act (this runs on every platform)', () => {
  it('main on win32 prints the one line, returns 1, and reads or writes nothing: no data folder is made', async () => {
    const data = join(scratch(), 'not-yet');
    const lines: string[] = [];
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: any) => { lines.push(String(chunk)); return true; });
    try {
      expect(await main(['--data', data], {}, 'win32')).toBe(1);
    } finally {
      spy.mockRestore();
    }
    expect(lines.join('')).toContain('This script runs on macOS and Linux only.');
    expect(existsSync(data)).toBe(false);
  });
});
