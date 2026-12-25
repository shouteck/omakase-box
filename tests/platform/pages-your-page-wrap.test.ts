// Your page at 360 pixels: a title with a 90-character unbroken word never runs under its amount, and the page never scrolls sideways.
// The board's /api/me is answered by a fixture, so the page shows exactly the rows the test sets.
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
const LONG = 'x'.repeat(90);
const WIDTH = 360;
const since = new Date(NOW - 2 * 86400000).toISOString();
const pay = { set_up: true, solver: { connected: false, ready: false }, card: 'visa ending 1111', saved_paypal: false, automatic: { state: 'on', maximum: 100 } };
const base = { signed_in: true, login: 'example-mara', sponsors_page: 'https://github.com/sponsors/example-mara', methods: [], paypal: { set_up: false, connected: false }, you_owe: [], owed_to_you: [], to_confirm: [], solutions: { list: [], more: false }, pay, bounties: { list: [], more: false } };

describe('Your page at 360 pixels: a long unbroken title wraps, never under the amount', () => {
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

  const openWith = async (me: object) => {
    const context = await browser.newContext({ viewport: { width: WIDTH, height: 900 } });
    const page: Page = await context.newPage();
    await page.route('**/api/me', route => route.fulfill({ json: me }));
    await page.route('**/api/ways', route => route.fulfill({ json: { by_hand: true, one_click: [], on_merge: false } }));
    await page.goto(`${board.url}/me/`);
    await page.waitForFunction(() => !document.body.innerText.includes('Loading'));
    return { page, close: () => context.close() };
  };
  const overlaps = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

  it('the owner\'s due banner: the title wraps inside its column, clear of the amount', async () => {
    const { page, close } = await openWith({ ...base, you_owe: [{ id: 'bt-aaaaaaaaaaaa', title: LONG, amount: 45, since, to: 'example-quill', from: 'example-mara' }] });
    await expect.poll(() => page.locator('[data-banner="due"]').count()).toBe(1);
    const amount = await page.locator('[data-banner="due"] .a').boundingBox();
    const title = await page.locator('[data-banner="due"] .soft.sm').first().boundingBox();
    expect(amount).not.toBeNull(); expect(title).not.toBeNull();
    expect(overlaps(amount!, title!)).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(WIDTH);
    await close();
  });

  it('the solver\'s list: the solution title wraps inside its row, clear of the price', async () => {
    const solution = { id: 'bt-bbbbbbbbbbbb', title: LONG, from: 'example-quill', reward: 45, stage: 'paid', draft: false, one_of: false, repository: 'example-org/ledger', number: 9 };
    const { page, close } = await openWith({ ...base, solutions: { list: [solution], more: false } });
    await expect.poll(() => page.locator('[data-solution]').count()).toBe(1);
    const price = await page.locator('[data-solution] .price').boundingBox();
    const title = await page.locator('[data-solution] .b').boundingBox();
    expect(price).not.toBeNull(); expect(title).not.toBeNull();
    expect(overlaps(price!, title!)).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(WIDTH);
    await close();
  });
});
