// S8: the Privacy and Terms pages fold their sections into native details, in a real browser on the built export. All sections
// start closed; each opens on its own; keyboard and no-script work; every sentence stays in the HTML; no sideways scroll at 360 px;
// printing shows every section; pictures at 1200 and 390 px, light and dark, closed and with the first section open.
import { mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type LocalBoard, startLocal } from '../../packages/box-platform/src/local.js';
import { NOW, SCHEMA } from './support.js';

const PACKAGE = fileURLToPath(new URL('../../packages/box-platform/', import.meta.url));
const OUT = join(PACKAGE, 'out');
const SHOTS = process.env.S8_SHOTS_DIR ?? join(OUT, 's8-screenshots');
const PAGES = ['/privacy/', '/terms/'] as const;

/** One sentence from each section of each page; each must be in the HTML whatever the state of the details. */
const SENTENCES: Record<string, string[]> = {
  '/privacy/': ['No analytics and no ads', 'your account ID', 'We keep Stripe’s IDs', 'the provider’s IDs'],
  '/terms/': ['never hold your money', 'do not guarantee that anyone pays', 'they handle refunds and disputes', 'with no warranty']
};

describe('Privacy and Terms: the sections fold', () => {
  const violations: string[] = [];
  let board: LocalBoard;
  let browser: Browser;
  const clock = NOW;

  const fresh = async (options: { width?: number; dark?: boolean; js?: boolean } = {}): Promise<{ page: Page; close(): Promise<void> }> => {
    const context = await browser.newContext({
      viewport: { width: options.width ?? 1200, height: 900 },
      colorScheme: options.dark ? 'dark' : 'light',
      javaScriptEnabled: options.js ?? true
    });
    await context.clock.install({ time: new Date(clock) });
    const page = await context.newPage();
    page.on('console', message => { if (message.type() === 'error' && /Content Security Policy|Refused to (execute|load|apply|frame|connect|run)/i.test(message.text())) violations.push(`${page.url()}: ${message.text().slice(0, 240)}`); });
    return { page, close: () => context.close() };
  };
  const visit = async (page: Page, path: string) => {
    await page.goto(`${board.url}${path}`);
    await page.waitForSelector('main .doc details summary h2', { timeout: 10000 });
  };
  const openStates = async (page: Page) => {
    await page.waitForSelector('main .doc details', { state: 'attached' });
    return page.locator('main .doc details').evaluateAll(list => list.map(node => (node as HTMLDetailsElement).open));
  };

  beforeAll(async () => {
    const built = spawnSync(process.execPath, [join(PACKAGE, 'node_modules/next/dist/bin/next'), 'build'], { cwd: PACKAGE, encoding: 'utf8', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } });
    if (built.status !== 0) throw new Error(`next build failed:\n${built.stdout}\n${built.stderr}`);
    board = await startLocal({ schema: SCHEMA, out: OUT, now: () => clock, env: { SAMPLE: false } });
    browser = await chromium.launch();
    mkdirSync(SHOTS, { recursive: true });
  }, 300000);
  afterAll(async () => { await browser?.close(); await board?.stop(); });

  it('every section starts closed, and the sections are native details with a summary heading', async () => {
    for (const path of PAGES) {
      const { page, close } = await fresh();
      try {
        await visit(page, path);
        const states = await openStates(page);
        expect(states.length).toBeGreaterThan(0);
        expect(states.every(open => open === false)).toBe(true);
        expect(await page.locator('main .doc details summary h2').count()).toBe(states.length);
        expect(await page.locator('main .doc section').count()).toBe(0);
      } finally { await close(); }
    }
  });

  it('a click opens one section and leaves the others as they were; Enter does the same from the keyboard', async () => {
    const { page, close } = await fresh();
    try {
      await visit(page, '/privacy/');
      const summaries = page.locator('main .doc details summary');
      await summaries.nth(1).click();
      expect(await openStates(page)).toEqual([false, true, false, false, false, false]);
      await summaries.nth(3).focus();
      await page.keyboard.press('Enter');
      expect(await openStates(page)).toEqual([false, true, false, true, false, false]);
      await summaries.nth(1).click();
      expect(await openStates(page)).toEqual([false, false, false, true, false, false]);
    } finally { await close(); }
  });

  it('the sections have no name attribute, so each opens on its own', async () => {
    const { page, close } = await fresh();
    try {
      await visit(page, '/terms/');
      expect(await page.locator('main .doc details[name]').count()).toBe(0);
    } finally { await close(); }
  });

  it('with JavaScript off the sections still open and every sentence is in the HTML', async () => {
    const { page, close } = await fresh({ js: false });
    try {
      for (const path of PAGES) {
        await page.goto(`${board.url}${path}`);
        const html = await page.content();
        for (const sentence of SENTENCES[path] ?? []) expect(html).toContain(sentence);
        const summaries = page.locator('main .doc details summary');
        expect((await openStates(page)).every(open => open === false)).toBe(true);
        await summaries.nth(0).click();
        const states = await openStates(page);
        expect(states[0]).toBe(true);
        expect(states.slice(1).every(open => open === false)).toBe(true);
      }
    } finally { await close(); }
  });

  it('every sentence of the two pages is in the page text, the sections opened or not', async () => {
    const { page, close } = await fresh();
    try {
      for (const path of PAGES) {
        await visit(page, path);
        const text = await page.locator('main').evaluate(node => node.textContent ?? '');
        for (const sentence of SENTENCES[path] ?? []) expect(text).toContain(sentence);
        expect(text).toContain('Questions?');
      }
    } finally { await close(); }
  });

  it('at 360 px there is no sideways scroll, with the sections closed and open', async () => {
    const { page, close } = await fresh({ width: 360 });
    try {
      for (const path of PAGES) {
        await visit(page, path);
        const scrollsSideways = () => page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
        expect(await scrollsSideways()).toBe(false);
        await page.locator('main .doc details summary').nth(0).click();
        expect(await scrollsSideways()).toBe(false);
      }
    } finally { await close(); }
  });

  it('printing shows every section, closed or not', async () => {
    const { page, close } = await fresh();
    try {
      await visit(page, '/privacy/');
      await page.emulateMedia({ media: 'print' });
      await page.waitForSelector('main .doc details ul', { state: 'attached' });
      const heights = await page.locator('main .doc details ul').evaluateAll(list => list.map(node => (node as HTMLElement).getBoundingClientRect().height));
      expect(heights.length).toBe(6);
      expect(heights.every(height => height > 0)).toBe(true);
    } finally { await close(); }
  });

  it('the questions line stays last, outside the sections', async () => {
    const { page, close } = await fresh();
    try {
      await visit(page, '/terms/');
      await page.waitForSelector('main .doc', { state: 'attached' });
      const lastChild = await page.locator('main .doc').evaluate(node => node.lastElementChild?.tagName.toLowerCase() ?? '');
      expect(lastChild).not.toBe('details');
      const insideDetails = await page.locator('main .doc details').evaluateAll(list => list.some(node => (node.textContent ?? '').includes('Questions?')));
      expect(insideDetails).toBe(false);
    } finally { await close(); }
  });

  it('pictures at 1200 and 390 px, light and dark: closed, then with the first section open', async () => {
    for (const path of PAGES) {
      const name = path.replace(/\//g, '');
      for (const width of [1200, 390]) {
        for (const dark of [false, true]) {
          const { page, close } = await fresh({ width, dark });
          try {
            await visit(page, path);
            const mode = dark ? 'dark' : 'light';
            await page.screenshot({ path: join(SHOTS, `built-fold-${name}-${width}-${mode}-closed.png`), fullPage: true });
            await page.locator('main .doc details summary').nth(0).click();
            await page.screenshot({ path: join(SHOTS, `built-fold-${name}-${width}-${mode}-open.png`), fullPage: true });
          } finally { await close(); }
        }
      }
    }
  });

  it('no check reported a Content Security Policy violation', () => {
    expect(violations).toEqual([]);
  });
});
