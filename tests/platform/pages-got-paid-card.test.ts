// The solver's card on Your page, in a real browser: what is owed, by poster, the ticks and the sum, the window for one and
// for several posters, a refusal that keeps its row, and the keyboard and screen-reader names. /api/me and the receipt
// request are answered by fixtures, so each test shows exactly the rows it sets and the requests the card sends.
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
const DAY = 86400000;
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
const pay = { set_up: false, solver: { connected: false, ready: false } };
const base = { signed_in: true, login: 'example-sam', sponsors_page: 'https://github.com/sponsors/example-sam', methods: [], paypal: { set_up: false, connected: false }, pay, you_owe: [], owed_to_you: [], to_confirm: [], bounties: { list: [], more: false } };
const owed = (id: string, from: string, title: string, reward: number, days: number, extra: Record<string, unknown> = {}) => ({ id, title, repository: 'example-org/ledger', pull_number: 1, reward, from, stage: 'due', one_of: false, since: ago(days), automatic: false, paid_by: null, paid_at: null, ...extra });

describe('the solver card on Your page', () => {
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

  const openWith = async (list: object[], receipt: (id: string) => { status: number; json: object } = () => ({ status: 200, json: { ok: true } }), width = 1200) => {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page: Page = await context.newPage();
    const sent: string[] = [];
    await page.route(/\/api\/bounties\/[^/]+\/receipt$/, route => {
      const id = route.request().url().split('/api/bounties/')[1]!.split('/')[0]!;
      sent.push(id);
      const answer = receipt(id);
      return route.fulfill({ status: answer.status, json: answer.json });
    });
    await page.route('**/api/me', route => route.fulfill({ json: { ...base, solutions: { list, more: false } } }));
    await page.route('**/api/ways', route => route.fulfill({ json: { by_hand: true, one_click: [], on_merge: false } }));
    await page.goto(`${board.url}/me/#methods`);
    await page.waitForSelector('[data-no-solutions], [data-solution]', { timeout: 60000 });
    return { page, sent, close: () => context.close() };
  };
  const titles = async (page: Page) => page.locator('.pc .rw1 .t:not([role="alert"])').allInnerTexts();

  it('rows: by poster, the poster whose oldest payment is oldest first; within a poster, oldest first', async () => {
    const { page, close } = await openWith([
      owed('bt-aaaaaaaaaaaa', 'tomas', 'Tomas one', 40, 2),
      owed('bt-bbbbbbbbbbbb', 'mara', 'Mara late', 15, 1),
      owed('bt-cccccccccccc', 'mara', 'Mara early', 25, 3),
      owed('bt-dddddddddddd', 'lin', 'Lin one', 30, 5),
    ]);
    await expect.poll(() => page.locator('.pc .rw1').count()).toBe(4);
    expect(await page.locator('.pc .rw1 .n').allInnerTexts()).toEqual(['lin', 'mara', 'mara', 'tomas']);
    expect(await titles(page)).toEqual(['Lin one', 'Mara early', 'Mara late', 'Tomas one']);
    expect(await page.locator('.pc .hd').innerText()).toContain('3 people owe you · 4 payments');
    expect(await page.locator('.pc .hd .a').innerText()).toBe('$110');
    await close();
  });

  it('one poster: "mara owes you" and the sum', async () => {
    const { page, close } = await openWith([owed('bt-aaaaaaaaaaaa', 'mara', 'Recurring transactions', 25, 2), owed('bt-bbbbbbbbbbbb', 'mara', 'Export drops', 20, 1)]);
    await expect.poll(() => page.locator('.pc .hd').count()).toBe(1);
    expect(await page.locator('.pc .hd .soft').innerText()).toBe('mara owes you');
    expect(await page.locator('.pc .hd .a').innerText()).toBe('$45');
    await close();
  });

  it('automatic rows say Automatic and have no tick box; the others tick; Select all is shown', async () => {
    const { page, close } = await openWith([
      owed('bt-aaaaaaaaaaaa', 'mara', 'Recurring transactions', 25, 3),
      owed('bt-bbbbbbbbbbbb', 'lin', 'Search ignores accents', 30, 2, { automatic: true }),
      owed('bt-cccccccccccc', 'tomas', 'CSV import', 40, 1),
    ]);
    await expect.poll(() => page.locator('.pc .rw1').count()).toBe(3);
    expect(await page.locator('.pc .rw1 input[type="checkbox"]').count()).toBe(2);
    expect(await page.locator('.pc .way').innerText()).toBe('Automatic');
    expect(await page.getByRole('button', { name: 'Select all' }).count()).toBe(1);
    await close();
  });

  it('none can be confirmed: no button and no foot; an empty list has no card', async () => {
    const { page, close } = await openWith([owed('bt-aaaaaaaaaaaa', 'lin', 'Search ignores accents', 30, 2, { automatic: true })]);
    await expect.poll(() => page.locator('.pc .rw1').count()).toBe(1);
    expect(await page.locator('.pc .go').count()).toBe(0);
    expect(await page.locator('.pc .ft').count()).toBe(0);
    expect(await page.locator('.pc .rw1 input').count()).toBe(0);
    await close();
    const empty = await openWith([]);
    expect(await empty.page.locator('section[aria-label="Owed to you"]').count()).toBe(0);
    await empty.close();
  });

  it('one that can be confirmed, the others automatic: no tick box, "I got paid" is on', async () => {
    const { page, close } = await openWith([owed('bt-aaaaaaaaaaaa', 'tomas', 'CSV import', 40, 1), owed('bt-bbbbbbbbbbbb', 'lin', 'Search ignores accents', 30, 2, { automatic: true })]);
    await expect.poll(() => page.locator('.pc .go').count()).toBe(1);
    expect(await page.locator('.pc .rw1 input').count()).toBe(0);
    expect(await page.locator('.pc .go').isDisabled()).toBe(false);
    expect(await page.locator('.pc .go').innerText()).toBe('I got paid');
    await close();
  });

  it('ticking and the sum: "I got paid" is off with none ticked, then "I got paid · $60"', async () => {
    const { page, close } = await openWith([owed('bt-aaaaaaaaaaaa', 'mara', 'Recurring transactions', 25, 3), owed('bt-bbbbbbbbbbbb', 'tomas', 'CSV import', 35, 1)]);
    await expect.poll(() => page.locator('.pc .go').count()).toBe(1);
    expect(await page.locator('.pc .go').isDisabled()).toBe(true);
    await page.locator('.pc .rw1 input').nth(0).check();
    expect(await page.locator('.pc .go').innerText()).toBe('I got paid · $25');
    await page.getByRole('button', { name: 'Select all' }).click();
    expect(await page.locator('.pc .go').innerText()).toBe('I got paid · $60');
    await page.getByRole('button', { name: 'Clear' }).click();
    expect(await page.locator('.pc .go').isDisabled()).toBe(true);
    await close();
  });

  it('the window: one line per poster (the title, or "N bounties"), and "Yes, I got paid" sends each row once', async () => {
    const { page, sent, close } = await openWith([owed('bt-aaaaaaaaaaaa', 'mara', 'Recurring transactions', 25, 3), owed('bt-bbbbbbbbbbbb', 'mara', 'Export drops', 20, 2), owed('bt-cccccccccccc', 'tomas', 'CSV import', 40, 1)]);
    await expect.poll(() => page.locator('.pc .rw1 input').count()).toBe(3);
    await page.getByRole('button', { name: 'Select all' }).click();
    await page.locator('.pc .go').click();
    const dialog = page.locator('dialog[open]');
    await expect.poll(() => dialog.innerText()).toContain('Did $85 arrive?');
    expect(await dialog.locator('.ln').count()).toBe(2);
    expect(await dialog.locator('.ln .t').allInnerTexts()).toEqual(['2 bounties', 'CSV import']);
    expect(await dialog.locator('.ln .p').allInnerTexts()).toEqual(['$45', '$40']);
    // The second line is the page's own soft colour, on white and on the dark card alike (not the card's pale one).
    const soft = await page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--color-soft)';
      document.querySelector('.om')!.appendChild(probe);
      const colour = getComputedStyle(probe).color;
      probe.remove();
      return colour;
    });
    expect(await dialog.locator('.ln .t').first().evaluate(node => getComputedStyle(node).color)).toBe(soft);
    await dialog.getByRole('button', { name: 'Yes, I got paid' }).click();
    await expect.poll(() => page.locator('dialog[open]').count()).toBe(0);
    expect(sent.sort()).toEqual(['bt-aaaaaaaaaaaa', 'bt-bbbbbbbbbbbb', 'bt-cccccccccccc']);
    await close();
  });

  it('several confirmed, one refused: the paid rows leave the card; the refused row keeps its message, loses its tick and stays', async () => {
    const { page, close } = await openWith(
      [owed('bt-aaaaaaaaaaaa', 'mara', 'Recurring transactions', 25, 3), owed('bt-bbbbbbbbbbbb', 'tomas', 'CSV import', 40, 1)],
      id => (id === 'bt-bbbbbbbbbbbb' ? { status: 409, json: { detail: 'A payment is on its way. Nothing changed.' } } : { status: 200, json: { ok: true } }),
    );
    await expect.poll(() => page.locator('.pc .rw1 input').count()).toBe(2);
    await page.getByRole('button', { name: 'Select all' }).click();
    await page.locator('.pc .go').click();
    await page.locator('dialog[open]').getByRole('button', { name: 'Yes, I got paid' }).click();
    await expect.poll(() => page.locator('.pc .rw1').count()).toBe(1);
    expect(await titles(page)).toEqual(['CSV import']);
    expect(await page.locator('.pc .rw1 [role="alert"]').innerText()).toBe('A payment is on its way. Nothing changed.');
    expect(await page.locator('.pc .rw1 input').count()).toBe(0); // one row left: no tick box, its button is on
    expect(await page.locator('.pc .go').innerText()).toBe('I got paid');
    await close();
  });

  it('the window: a click outside and Escape close it with nothing sent; focus goes back to the button', async () => {
    const { page, sent, close } = await openWith([owed('bt-aaaaaaaaaaaa', 'tomas', 'CSV import', 40, 1)]);
    await expect.poll(() => page.locator('.pc .go').count()).toBe(1);
    await page.locator('.pc .go').click();
    await expect.poll(() => page.locator('dialog[open]').count()).toBe(1);
    await page.mouse.click(4, 4);
    await expect.poll(() => page.locator('dialog[open]').count()).toBe(0);
    await page.locator('.pc .go').click();
    await expect.poll(() => page.locator('dialog[open]').count()).toBe(1);
    await page.keyboard.press('Escape');
    await expect.poll(() => page.locator('dialog[open]').count()).toBe(0);
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('I got paid');
    expect(sent).toEqual([]);
    await close();
  });

  it('a phone 390 wide: the window is whole on the screen with one row', async () => {
    const { page, close } = await openWith([owed('bt-aaaaaaaaaaaa', 'tomas', 'CSV import of a long title that wraps', 40, 1)], undefined, 390);
    await expect.poll(() => page.locator('.pc .go').count()).toBe(1);
    await page.locator('.pc .go').click();
    const box = await page.locator('dialog[open] .pc-win').boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await close();
  });

  it('the names a screen reader gets: the ticks, the dialog, and the close button', async () => {
    const { page, close } = await openWith([owed('bt-aaaaaaaaaaaa', 'mara', 'Recurring transactions', 25, 3), owed('bt-bbbbbbbbbbbb', 'tomas', 'CSV import', 40, 1)]);
    await expect.poll(() => page.locator('.pc .rw1 input').count()).toBe(2);
    expect(await page.getByRole('checkbox', { name: 'mara, Recurring transactions, $25' }).count()).toBe(1);
    await page.getByRole('checkbox', { name: 'tomas, CSV import, $40' }).check();
    await page.locator('.pc .go').click();
    expect(await page.getByRole('dialog', { name: 'Did $40 arrive?' }).count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Close' }).count()).toBe(1);
    await close();
  });
});
