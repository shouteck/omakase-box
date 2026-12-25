// Your page's payment card, in a real browser: what is due, the tabs by way of payment, the saved card's tick boxes and
// window, a declined row, a payment on its way. /api/me and /api/b/*/pay-saved are answered by fixtures, so each test
// shows exactly the rows it sets and the requests the card sends are the ones it checks.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type LocalBoard, startLocal } from '../../packages/box-platform/src/local.js';
import { NOW, SCHEMA } from './support.js';
import { pageEvidence } from './page-evidence.js';
const evidence = pageEvidence();

const PACKAGE = fileURLToPath(new URL('../../packages/box-platform/', import.meta.url));
const OUT = join(PACKAGE, 'out');
const since = new Date(NOW - 2 * 86400000).toISOString();
const pay = { set_up: true, solver: { connected: false, ready: false }, card: 'visa ending 1111', saved_paypal: false, automatic: { state: 'on', maximum: 100 } };
const base = { signed_in: true, login: 'example-mara', sponsors_page: 'https://github.com/sponsors/example-mara', methods: [], paypal: { set_up: false, connected: false }, you_owe: [], owed_to_you: [], to_confirm: [], solutions: { list: [], more: false }, pay, bounties: { list: [], more: false } };
const due = (id: string, extra: object = {}) => ({ id, title: `Fix ${id}`, amount: 45, since, to: 'example-quill', from: 'example-mara', ways: [{ way: 'stripe' }], via: 'stripe', charge: null, ...extra });

describe('Your page: the payment card', () => {
  let board: LocalBoard;
  let browser: Browser;

  beforeAll(async () => {
    const built = spawnSync(process.execPath, [join(PACKAGE, 'node_modules/next/dist/bin/next'), 'build'], { cwd: PACKAGE, encoding: 'utf8', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } });
    if (built.status !== 0) throw new Error(`next build failed:\n${built.stdout}\n${built.stderr}`);
    board = await startLocal({ schema: SCHEMA, out: OUT, now: () => NOW, seed: () => undefined });
    await board.refresh();
    browser = await evidence.launch(chromium);
  }, 300000);
  afterAll(async () => { await browser?.close(); await board?.stop(); });

  const openWith = async (me: object, sent: { body: string }[] = []) => {
    const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page: Page = await context.newPage();
    await page.route('**/api/me', route => route.fulfill({ json: me }));
    await page.route('**/api/ways', route => route.fulfill({ json: { by_hand: true, one_click: [], on_merge: false } }));
    await page.route(/\/api\/b\/[^/]+\/payment$/, route => route.fulfill({ json: { payees: [], payment: { charge: null } } }));
    await page.route(/\/api\/b\/[^/]+\/pay-saved$/, async route => {
      sent.push({ body: route.request().postData() ?? '' });
      await route.fulfill({ status: 200, json: { state: 'paid', message: 'Paid.' } });
    });
    await page.goto(`${board.url}/me/`);
    await page.waitForFunction(() => !document.body.innerText.includes('Loading'));
    return { page, close: () => context.close() };
  };

  it('one solver: the header says You owe that solver, with the sum', async () => {
    const { page, close } = await openWith({ ...base, you_owe: [due('bt-aaaaaaaaaaaa')] });
    await expect.poll(() => page.locator('.pc').count()).toBe(1);
    expect(await page.locator('.pc .hd').innerText()).toContain('You owe example-quill');
    expect(await page.locator('.pc .hd .a').innerText()).toBe('$45');
    await close();
  });

  it('several solvers: the header counts solvers and payments', async () => {
    const { page, close } = await openWith({ ...base, you_owe: [due('bt-aaaaaaaaaaaa'), due('bt-bbbbbbbbbbbb', { to: 'example-fern' })] });
    await expect.poll(() => page.locator('.pc').count()).toBe(1);
    expect(await page.locator('.pc .hd').innerText()).toContain('You owe 2 solvers · 2 payments');
    await close();
  });

  it('saved card: Pay is off until a row is ticked, then sends one request per ticked row', async () => {
    const sent: { body: string }[] = [];
    const { page, close } = await openWith({ ...base, you_owe: [due('bt-aaaaaaaaaaaa')] }, sent);
    await expect.poll(() => page.locator('.pc .go').count()).toBe(1);
    expect(await page.locator('.pc .go').isDisabled()).toBe(true);
    await page.locator('.pc .rw1 input[type="checkbox"]').check();
    expect(await page.locator('.pc .go').innerText()).toBe('Pay $45');
    await page.locator('.pc .go').click();
    await expect.poll(() => page.locator('.pc-win').count()).toBe(1);
    expect(await page.locator('.pc-win h3').innerText()).toBe('Pay $45 to 1 solver?');
    await page.locator('.pc-win .yes').click();
    await expect.poll(() => sent.length).toBe(1);
    expect(JSON.parse(sent[0]?.body ?? '{}')).toEqual({ amount: 45 });
    await close();
  });

  it('a declined row shows Declined and Replace, and is not ticked', async () => {
    const { page, close } = await openWith({ ...base, you_owe: [due('bt-aaaaaaaaaaaa', { charge: 'declined' })] });
    await expect.poll(() => page.locator('.pc .rw1.bad').count()).toBe(1);
    expect(await page.locator('.pc').innerText()).toContain('Declined');
    expect(await page.locator('.pc .rw1 input[type="checkbox"]').count()).toBe(0);
    await close();
  });

  it('a payment on its way has no box and no button', async () => {
    const { page, close } = await openWith({ ...base, you_owe: [due('bt-aaaaaaaaaaaa', { charge: 'coming' })] });
    await expect.poll(() => page.locator('.pc .way').count()).toBe(1);
    expect(await page.locator('.pc .way').innerText()).toBe('On its way');
    expect(await page.locator('.pc .rw1 input').count()).toBe(0);
    await close();
  });

  it('a solver with no way to be paid is listed under Other', async () => {
    const { page, close } = await openWith({ ...base, you_owe: [due('bt-aaaaaaaaaaaa', { ways: [], via: null })] });
    await expect.poll(() => page.locator('.pc .tab').count()).toBe(1);
    expect(await page.locator('.pc .tab').first().innerText()).toContain('Other');
    expect(await page.locator('.pc .rw1 .p').innerText()).toBe('$45');
    await close();
  });
});
