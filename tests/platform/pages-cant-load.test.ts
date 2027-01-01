// S13: when a page cannot load, in a real browser. A read stops after 15 seconds and a change after 30 (the page clock is
// moved on, so the limits are the real ones, reached at once). A server that never answers, one that answers 500 and one
// that answers 404 are each shown: the board, the bounty page and its payment status, your page, and the windows that send.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium, type Page, type Route } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type LocalBoard, startLocal } from '../../packages/box-platform/src/local.js';
import { seedStates, STATE_IDS } from '../../packages/box-platform/standin/standin.js';
import { NOW, SCHEMA } from './support.js';
import { CARD, TITLE, view } from './pay-window-fixtures.js';
import { pageEvidence } from './page-evidence.js';
import { onStep, stepName } from './pages-steps.js';
const evidence = pageEvidence();

const PACKAGE = fileURLToPath(new URL('../../packages/box-platform/', import.meta.url));
const OUT = join(PACKAGE, 'out');
const DAY = 86400000;
const READ_WAIT = 15_001;
const CHANGE_WAIT = 30_001;
const ID = STATE_IDS.owed;
const never = (_route: Route) => undefined; // the request is held and never answered
const down = (status: number) => (route: Route) => route.fulfill({ status, json: { detail: 'Stopped by the test. Next: nothing.' } });
const UNREACHED = 'No answer. Try again.';
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
const pay = { set_up: false, solver: { connected: false, ready: false } };
const base = { signed_in: true, login: 'example-sam', sponsors_page: 'https://github.com/sponsors/example-sam', methods: [], paypal: { set_up: false, connected: false }, pay, you_owe: [], owed_to_you: [], to_confirm: [], bounties: { list: [], more: false }, solutions: { list: [], more: false } };
const owed = (id: string, from: string, title: string, reward: number, days: number) => ({ id, title, repository: 'example-org/ledger', pull_number: 1, reward, from, stage: 'due', one_of: false, since: ago(days), automatic: false });

describe('when a page cannot load', () => {
  let board: LocalBoard;
  let browser: Browser;

  beforeAll(async () => {
    const built = spawnSync(process.execPath, [join(PACKAGE, 'node_modules/next/dist/bin/next'), 'build'], { cwd: PACKAGE, encoding: 'utf8', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } });
    if (built.status !== 0) throw new Error(`next build failed:\n${built.stdout}\n${built.stderr}`);
    board = await startLocal({ schema: SCHEMA, out: OUT, now: () => NOW, seed: standin => { standin.accountIds.set('example-mara', 7100); seedStates(standin, NOW); } });
    for (let tick = 0; tick < 40; tick++) if ((await board.refresh()).state === 'done') break;
    browser = await evidence.launch(chromium);
  }, 300000);
  afterAll(async () => { await browser?.close(); await board?.stop(); });

  /** A fresh page whose clock is ours: the time limits are reached by moving it on. */
  const fresh = async (width = 1280) => {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page: Page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.clock.install({ time: new Date(NOW) });
    return { page, close: () => context.close() };
  };
  const text = (page: Page, selector = 'main') => page.locator(selector).innerText();

  // ── 2: the board ───────────────────────────────────────────────────────────
  it('the board: a server that never answers shows "Couldn’t load bounties" after 15 seconds, with Try again', async () => {
    const { page, close } = await fresh();
    await page.route(/\/api\/bounties(\?|$)/, never);
    const asked = page.waitForRequest(/\/api\/bounties(\?|$)/);
    await page.goto(`${board.url}/board/`);
    await asked;
    expect(await page.locator('[data-cant-load]').count()).toBe(0);
    await page.clock.runFor(READ_WAIT);
    await expect.poll(() => page.locator('[data-cant-load] [role="status"]').innerText()).toBe('Couldn’t load bounties');
    expect(await page.getByRole('button', { name: 'Try again' }).count()).toBe(1);
    expect(await text(page)).not.toContain('None open right now');
    await close();
  });

  it('the board: a 500 and a 404 both show the same box; the 404 never says "Not on Omakase Box"', async () => {
    for (const status of [500, 404]) {
      const { page, close } = await fresh();
      await page.route(/\/api\/bounties(\?|$)/, down(status));
      await page.goto(`${board.url}/board/`);
      await expect.poll(() => page.locator('[data-cant-load] [role="status"]').innerText()).toBe('Couldn’t load bounties');
      expect(await text(page)).not.toContain('Not on Omakase Box');
      await close();
    }
  });

  it('the board: a search that fails keeps the search above the box; Try again asks the same question and a success shows the list', async () => {
    const { page, close } = await fresh();
    let asks = 0;
    // The first list loads; the search that follows fails once; the next try answers.
    await page.route(/\/api\/bounties(\?|$)/, route => { asks += 1; return asks === 2 ? down(500)(route) : route.continue(); });
    await page.goto(`${board.url}/board/`);
    await expect.poll(() => page.locator('input[type="search"]').count()).toBe(1);
    await page.locator('input[type="search"]').fill('csv');
    await expect.poll(() => page.locator('[data-cant-load]').count()).toBe(1);
    expect(await page.locator('input[type="search"]').inputValue()).toBe('csv');
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => page.locator('[data-cant-load]').count()).toBe(0);
    expect(asks).toBe(3);
    expect(page.url()).toContain('query=csv');
    expect(await page.locator('input[type="search"]').inputValue()).toBe('csv');
    await close();
  });

  // ── 2 and 3: the bounty page ────────────────────────────────────────────────
  it('the bounty page: a server that never answers, a 500, and a 404 (only the 404 says "Not on Omakase Box")', async () => {
    const { page, close } = await fresh();
    await page.route(`**/api/bounties/${ID}`, never);
    const asked = page.waitForRequest(`**/api/bounties/${ID}`);
    await page.goto(`${board.url}/b/${ID}/`);
    await asked;
    await page.clock.runFor(READ_WAIT);
    await expect.poll(() => page.locator('[data-cant-load] [role="status"]').innerText()).toBe('Couldn’t load this bounty');
    await close();
    for (const status of [500]) {
      const next = await fresh();
      await next.page.route(`**/api/bounties/${ID}`, down(status));
      await next.page.goto(`${board.url}/b/${ID}/`);
      await expect.poll(() => next.page.locator('[data-cant-load] [role="status"]').innerText()).toBe('Couldn’t load this bounty');
      expect(await text(next.page)).not.toContain('Not on Omakase Box');
      await next.close();
    }
    const missing = await fresh();
    await missing.page.route(`**/api/bounties/${ID}`, down(404));
    await missing.page.goto(`${board.url}/b/${ID}/`);
    await expect.poll(() => text(missing.page)).toContain('Not on Omakase Box');
    expect(await missing.page.locator('[data-cant-load]').count()).toBe(0);
    await missing.close();
  });

  it('the bounty page: Try again that succeeds shows the bounty', async () => {
    const { page, close } = await fresh();
    let asks = 0;
    await page.route(`**/api/bounties/${ID}`, route => { asks += 1; return asks === 1 ? down(500)(route) : route.continue(); });
    await page.goto(`${board.url}/b/${ID}/`);
    await expect.poll(() => page.locator('[data-cant-load]').count()).toBe(1);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => page.locator('[data-cant-load]').count()).toBe(0);
    await expect.poll(() => page.getByRole('heading', { level: 1 }).count()).toBe(1);
    await close();
  });

  // ── 4: the payment status on the bounty page ───────────────────────────────
  it('the status, not read yet: no sentence, no Try again, the chip and the track keep their place and are not shown', async () => {
    const { page, close } = await fresh();
    await page.route(`**/api/bounties/${ID}/payment`, never);
    const asked = page.waitForRequest(`**/api/bounties/${ID}/payment`);
    await page.goto(`${board.url}/b/${ID}/`);
    await asked;
    await expect.poll(() => page.locator('[data-standing]').count()).toBe(1);
    expect(await text(page, '[data-payment]')).not.toContain('Couldn’t load the status');
    expect(await page.getByRole('button', { name: 'Try again' }).count()).toBe(0);
    expect(await page.locator('.meta .chip').first().isVisible()).toBe(false);
    expect(await page.locator('.track').first().isVisible()).toBe(false);
    expect(await page.locator('[data-issue]').isVisible()).toBe(true);
    await close();
  });

  it('the status, failed: the sentence, Try again and View on GitHub; no label, copy, pay button, Payment fact, chip, track or Accepted', async () => {
    const { page, close } = await fresh();
    await page.route(`**/api/bounties/${ID}/payment`, never);
    const asked = page.waitForRequest(`**/api/bounties/${ID}/payment`);
    await page.goto(`${board.url}/b/${ID}/`);
    await asked;
    await page.clock.runFor(READ_WAIT);
    await expect.poll(() => text(page, '[data-payment]')).toContain('Couldn’t load the status');
    expect(await page.getByRole('button', { name: 'Try again' }).count()).toBe(1);
    expect(await page.locator('[data-issue]').isVisible()).toBe(true);
    expect(await text(page, '.facts')).not.toContain('Payment');
    expect(await text(page)).not.toContain('Copy prompt');
    expect(await page.locator('[data-pay]').count()).toBe(0);
    expect(await page.locator('.meta .chip').first().isVisible()).toBe(false);
    expect(await page.locator('.track').first().isVisible()).toBe(false);
    expect(await text(page, '#solutions')).not.toContain('Accepted');
    expect(await text(page, '.facts')).toContain('Posted by');
    await close();
  });

  it('the status: 500, then Try again is "Loading…" and disabled while asked; a success shows the status', async () => {
    const { page, close } = await fresh();
    let asks = 0;
    let release!: () => void;
    const again = new Promise<void>(resolve => { release = resolve; });
    await page.route(`**/api/bounties/${ID}/payment`, async route => {
      asks += 1;
      if (asks === 1) return down(500)(route);
      if (asks === 2) { await again; return route.fulfill({ status: 500, json: { detail: 'x' } }); }
      return route.continue();
    });
    await page.goto(`${board.url}/b/${ID}/`);
    await expect.poll(() => text(page, '[data-payment]')).toContain('Couldn’t load the status');
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => text(page, '[data-payment]')).toContain('Loading…');
    expect(await page.locator('[data-side]').isDisabled()).toBe(true);
    release();
    await expect.poll(() => text(page, '[data-payment]')).toContain('Couldn’t load the status');
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => text(page, '[data-payment]')).not.toContain('Couldn’t load the status');
    await expect.poll(() => page.locator('.meta .chip').first().isVisible()).toBe(true);
    await close();
  });

  it('a read that fails after a good one keeps what was shown (the window closes, its read fails)', async () => {
    const { page, close } = await fresh();
    const answer = view({ role: 'owner' });
    let fail = false;
    await page.route(`**/api/bounties/${ID}/payment`, route => (fail ? down(500)(route) : route.fulfill({ json: answer })));
    await page.goto(`${board.url}/b/${ID}/#pay`);
    await expect.poll(() => page.locator('[data-pay-window][open]').count()).toBe(1);
    fail = true;
    await page.locator('[data-pay-window] [aria-label=Close]').click();
    await expect.poll(() => page.locator('[data-pay-window][open]').count()).toBe(0);
    await page.waitForTimeout(300);
    expect(await text(page, '[data-payment]')).not.toContain('Couldn’t load the status');
    expect(await page.locator('[data-standing]').isVisible()).toBe(true);
    expect(await page.locator('.meta .chip').first().isVisible()).toBe(true);
    await close();
  });

  // ── 2: your page ───────────────────────────────────────────────────────────
  it('your page: a server that never answers shows "Couldn’t load your page" after 15 seconds, never the signed-out page', async () => {
    const { page, close } = await fresh();
    await page.route('**/api/me', never);
    const asked = page.waitForRequest('**/api/me');
    await page.goto(`${board.url}/me/`);
    await asked;
    await page.clock.runFor(READ_WAIT);
    await expect.poll(() => page.locator('[data-cant-load] [role="status"]').innerText()).toBe('Couldn’t load your page');
    expect(await text(page)).not.toContain('Your bounties, your solutions');
    await close();
  });

  it('your page: a 500 shows the same box, never the signed-out page; Try again that succeeds shows the page', async () => {
    const { page, close } = await fresh();
    let asks = 0;
    await page.route('**/api/me', route => { asks += 1; return asks === 1 ? down(500)(route) : route.fulfill({ json: base }); });
    await page.goto(`${board.url}/me/#methods`);
    await expect.poll(() => page.locator('[data-cant-load] [role="status"]').innerText()).toBe('Couldn’t load your page');
    expect(await text(page)).not.toContain('Your bounties, your solutions');
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => page.locator('[data-cant-load]').count()).toBe(0);
    await expect.poll(() => text(page)).toContain('example-sam');
    await close();
  });

  // ── 6: the windows ─────────────────────────────────────────────────────────
  it('the "I got paid" window: a receipt that never answers is refused in the card after 30 seconds; the window can be closed', async () => {
    const { page, close } = await fresh();
    await page.route('**/api/me', route => route.fulfill({ json: { ...base, solutions: { list: [owed('bt-aaaaaaaaaaaa', 'mara', TITLE, 45, 3)], more: false } } }));
    await page.route(/\/api\/bounties\/[^/]+\/receipt$/, never);
    const asked = page.waitForRequest(/\/receipt$/);
    await page.goto(`${board.url}/me/#methods`);
    await expect.poll(() => page.locator('.pc .go').count()).toBe(1);
    await page.locator('.pc .go').click();
    await page.locator('dialog[open]').getByRole('button', { name: 'Yes, I got paid' }).click();
    await asked;
    await page.clock.runFor(CHANGE_WAIT);
    await expect.poll(() => page.locator('.pc .rw1 [role="alert"]').innerText()).toBe(UNREACHED);
    await page.keyboard.press('Escape');
    await expect.poll(() => page.locator('dialog[open]').count()).toBe(0);
    await close();
  });

  it('the pay window: a saved-card payment that never answers says "No answer" after 30 seconds, and the window can be closed', async () => {
    const { page, close } = await fresh();
    await page.route(`**/api/bounties/${ID}/payment`, route => route.fulfill({ json: view() }));
    await onStep(page, 'pay-saved', never);
    const asked = page.waitForRequest(request => stepName(request) === 'pay-saved');
    await page.goto(`${board.url}/b/${ID}/#pay`);
    const pay = page.locator('[data-pay-window]');
    await expect.poll(() => pay.locator('.go').count()).toBe(1);
    await pay.locator('.go').click();
    await asked;
    await page.clock.runFor(CHANGE_WAIT);
    await expect.poll(() => pay.getByRole('status').innerText()).toBe('No answer. Reload the page to see if it was paid.');
    await expect.poll(() => pay.locator('[aria-label=Close]').isEnabled()).toBe(true);
    await pay.locator('[aria-label=Close]').click();
    await expect.poll(() => page.locator('[data-pay-window][open]').count()).toBe(0);
    await close();
  });

  it('the pay window: a payment that is declined, then a read that fails, keeps what the window showed and says nothing new', async () => {
    const { page, close } = await fresh();
    let fail = false;
    await page.route(`**/api/bounties/${ID}/payment`, route => (fail ? down(500)(route) : route.fulfill({ json: view() })));
    await onStep(page, 'pay-saved', route => { fail = true; return route.fulfill({ json: { state: 'declined', message: 'The card was declined. Next: try another card.' } }); });
    await page.goto(`${board.url}/b/${ID}/#pay`);
    const pay = page.locator('[data-pay-window]');
    await expect.poll(() => pay.locator('.go').count()).toBe(1);
    await pay.locator('.go').click();
    await expect.poll(() => fail).toBe(true);
    await page.waitForTimeout(300);
    expect(await pay.locator('.rw1').count()).toBeGreaterThan(0);
    expect(await text(page, '[data-pay-window]')).not.toContain('Couldn’t load');
    await close();
  });

  it('your page, owner: an answer without a state shows the server\'s own words up to "Next:"; an answer that is not JSON says no answer', async () => {
    const { page, close } = await fresh();
    const due = (id: string, title: string) => ({ id, title, amount: 45, since: ago(2), to: 'example-quill', from: 'example-mara', ways: [{ way: 'stripe' }], via: 'stripe', charge: null });
    const me = { ...base, login: 'example-mara', pay: { set_up: true, solver: { connected: false, ready: false }, card: CARD.label, saved_paypal: false, automatic: { state: 'on', maximum: 100 } }, you_owe: [due('bt-aaaaaaaaaaaa', 'Fix one'), due('bt-bbbbbbbbbbbb', 'Fix two')] };
    await page.route('**/api/me', route => route.fulfill({ json: me }));
    await page.route('**/api/ways', route => route.fulfill({ json: { by_hand: true, one_click: [], on_merge: false } }));
    await onStep(page, 'pay-saved', route => {
      const id = route.request().url().split('/api/bounties/')[1]!.split('/')[0]!;
      if (id === 'bt-aaaaaaaaaaaa') return route.fulfill({ status: 409, json: { detail: 'This card cannot pay this bounty. Next: ask the owner.' } });
      return route.fulfill({ status: 500, contentType: 'text/plain', body: 'upstream exploded' });
    });
    await page.goto(`${board.url}/me/`);
    await page.waitForFunction(() => !document.body.innerText.includes('Loading'));
    await page.locator('.pc .rw1 input[type="checkbox"]').nth(0).check();
    await page.locator('.pc .rw1 input[type="checkbox"]').nth(1).check();
    await page.locator('.pc .go').click();
    await page.locator('dialog[open]').locator('.yes').click();
    await expect.poll(() => text(page, '.pc')).toContain('This card cannot pay this bounty.');
    await expect.poll(() => text(page, '.pc')).toContain('No answer. Reload the page to see if it was paid.');
    expect(await text(page, '.pc')).not.toContain('Next:');
    await close();
  });

  it('your page, owner: a payment that never answers stops its row after 30 seconds; the next row is sent once, and each row is asked once', async () => {
    const { page, close } = await fresh();
    const due = (id: string, title: string) => ({ id, title, amount: 45, since: ago(2), to: 'example-quill', from: 'example-mara', ways: [{ way: 'stripe' }], via: 'stripe', charge: null });
    const me = { ...base, login: 'example-mara', pay: { set_up: true, solver: { connected: false, ready: false }, card: CARD.label, saved_paypal: false, automatic: { state: 'on', maximum: 100 } }, you_owe: [due('bt-aaaaaaaaaaaa', 'Fix one'), due('bt-bbbbbbbbbbbb', 'Fix two')] };
    const asked: Record<string, number> = {};
    await page.route('**/api/me', route => route.fulfill({ json: me }));
    await page.route('**/api/ways', route => route.fulfill({ json: { by_hand: true, one_click: [], on_merge: false } }));
    await onStep(page, 'pay-saved', route => {
      const id = route.request().url().split('/api/bounties/')[1]!.split('/')[0]!;
      asked[id] = (asked[id] ?? 0) + 1;
      if (id === 'bt-aaaaaaaaaaaa') return never(route);
      return route.fulfill({ json: { state: 'paid', message: 'Paid.' } });
    });
    await page.goto(`${board.url}/me/`);
    await page.waitForFunction(() => !document.body.innerText.includes('Loading'));
    await page.locator('.pc .rw1 input[type="checkbox"]').nth(0).check();
    await page.locator('.pc .rw1 input[type="checkbox"]').nth(1).check();
    await page.locator('.pc .go').click();
    await page.locator('dialog[open]').locator('.yes').click();
    await expect.poll(() => asked['bt-aaaaaaaaaaaa'] ?? 0).toBe(1);
    await page.clock.runFor(CHANGE_WAIT);
    await expect.poll(() => asked['bt-bbbbbbbbbbbb'] ?? 0).toBe(1);
    expect(asked).toEqual({ 'bt-aaaaaaaaaaaa': 1, 'bt-bbbbbbbbbbbb': 1 });
    await expect.poll(() => text(page, '.pc')).toContain('No answer. Reload the page to see if it was paid.');
    await close();
  });

  it('your page, owner: a gone bounty is listed as one row with no link; its payment that never answers says "No answer. Reload the page and try again." after 30 seconds', async () => {
    const { page, close } = await fresh();
    const gone = { id: 'bt-cccccccccccc', title: 'Bounty no longer on GitHub', amount: 45, since: ago(2), to: 'example-quill', from: 'example-mara', ways: [{ way: 'stripe' }], via: 'stripe', charge: null, gone: 7 };
    const listed = { id: 'bt-cccccccccccc', title: 'Bounty no longer on GitHub', repository: '', issue_number: 0, created_at: ago(2), reward: 45, solutions: 1, stage: 'due', solver: 'example-quill', note: null, card_failed: false, gone: 7 };
    const me = { ...base, login: 'example-mara', pay: { set_up: true, solver: { connected: false, ready: false }, card: CARD.label, saved_paypal: false, automatic: { state: 'off', maximum: 100 } }, you_owe: [gone], bounties: { list: [listed], more: false } };
    await page.route('**/api/me', route => route.fulfill({ json: me }));
    await page.route('**/api/ways', route => route.fulfill({ json: { by_hand: true, one_click: [], on_merge: false } }));
    await onStep(page, 'pay', never);
    await page.goto(`${board.url}/me/`);
    await page.waitForFunction(() => !document.body.innerText.includes('Loading'));
    const row = page.locator('[data-gone]');
    expect(await row.count()).toBe(1);
    expect(await row.evaluate(node => node.tagName)).toBe('DIV');
    expect(await row.locator('a').count()).toBe(0);
    await page.locator('.pc .rw1 button.cp').first().click();
    await page.clock.runFor(CHANGE_WAIT);
    await expect.poll(() => text(page, '.pc')).toContain('No answer. Reload the page and try again.');
    expect(await text(page, '.pc')).not.toContain('No answer. Reload the page to see if it was paid.');
    await close();
  });
});
