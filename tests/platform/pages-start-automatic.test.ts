// The Get started page's Pay picture, both sides: the Automatic tab is Stripe only (PayPal is never automatic);
// One click keeps both marks; By hand has two steps and no word about marking. A real browser on the built export.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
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
const SHOTS = process.env.PF52_EVIDENCE_DIR ?? join(OUT, 'screenshots');

describe('Get started: the Pay picture, Automatic is Stripe only, By hand has two steps', () => {
  let board: LocalBoard;
  let browser: Browser;

  beforeAll(async () => {
    const built = spawnSync(process.execPath, [join(PACKAGE, 'node_modules/next/dist/bin/next'), 'build'], { cwd: PACKAGE, encoding: 'utf8', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } });
    if (built.status !== 0) throw new Error(`next build failed:\n${built.stdout}\n${built.stderr}`);
    board = await startLocal({ schema: SCHEMA, out: OUT, now: () => NOW, seed: () => undefined });
    await board.refresh();
    browser = await evidence.launch(chromium);
    mkdirSync(SHOTS, { recursive: true });
  }, 300000);
  afterAll(async () => { await browser?.close(); await board?.stop(); });

  /** The page, with one side's Pay step open: Post ('to quill') at /start/, Solve ('from mara') at /start/#solve. */
  const openSide = async (width: number, side: 'to quill' | 'from mara') => {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage();
    await page.goto(`${board.url}${side === 'to quill' ? '/start/' : '/start/#solve'}`);
    await page.waitForFunction(() => !document.body.innerText.includes('Loading'));
    await page.locator('.flow.show .steps button').nth(3).click();
    return { page, close: () => context.close() };
  };
  /** One side's picture. */
  const pictureOf = (page: Page, side: 'to quill' | 'from mara') => page.locator('.pic', { hasText: side });
  /** The tab shown in that picture. */
  const shown = (picture: ReturnType<typeof pictureOf>) => picture.locator('.wayp.on');

  it.each(['to quill', 'from mara'] as const)('%s: Automatic shows only the Stripe mark and says Stripe, and One click keeps both', async side => {
    const { page, close } = await openSide(1200, side);
    const picture = pictureOf(page, side);
    await picture.getByRole('button', { name: 'Automatic', exact: true }).click();
    const automatic = shown(picture);
    expect(await automatic.locator('.ic.s.stripe').count()).toBe(1);
    expect(await automatic.locator('.ic.s.pp').count()).toBe(0);
    expect(await automatic.innerText()).toContain('Stripe');
    expect(await automatic.innerText()).not.toContain('PayPal');
    await picture.getByRole('button', { name: 'One click', exact: true }).click();
    const oneClick = shown(picture);
    expect(await oneClick.locator('.ic.s.pp').count()).toBe(1);
    expect(await oneClick.innerText()).toContain('Stripe or PayPal');
    await close();
  });

  it('to quill: By hand shows two steps, and no step says marking', async () => {
    const { page, close } = await openSide(1200, 'to quill');
    const picture = pictureOf(page, 'to quill');
    await picture.getByRole('button', { name: 'By hand', exact: true }).click();
    const byHand = shown(picture);
    expect(await byHand.locator('ol.wt li').allInnerTexts()).toEqual(['You send it', 'quill confirms']);
    expect(await byHand.innerText()).not.toMatch(/mark/i);
    await close();
  });

  it.each([[1200], [390]])('takes the Automatic and By hand pictures at %i pixels, both sides', async width => {
    for (const side of ['to quill', 'from mara'] as const) {
      const { page, close } = await openSide(width, side);
      const picture = pictureOf(page, side);
      await picture.getByRole('button', { name: 'Automatic', exact: true }).click();
      await picture.screenshot({ path: join(SHOTS, `start-automatic-${side.replace(' ', '-')}-${width}.png`) });
      await picture.getByRole('button', { name: 'By hand', exact: true }).click();
      await picture.screenshot({ path: join(SHOTS, `start-by-hand-${side.replace(' ', '-')}-${width}.png`) });
      await close();
    }
  });
});
