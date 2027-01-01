// The solver's Stripe row in a real browser (S7): Checking goes to Connected in place, with no reload and never "Continue on Stripe";
// a form left half done shows "Continue on Stripe" and asks once.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type LocalBoard, startLocal } from '../../packages/box-platform/src/local.js';
import { seed120, seedStates } from '../../packages/box-platform/standin/standin.js';
import { NOW, SCHEMA } from './support.js';
import { StripeStandin } from './stripe-standin.js';

const PACKAGE = fileURLToPath(new URL('../../packages/box-platform/', import.meta.url));
const OUT = join(PACKAGE, 'out');
const SOLVER_ID = 7001;
const SOLVER = 'example-quill';
const ACCOUNT = 'acct_quill';
// The board's clock moves with each answer: Stripe's answers are ordered by time, as in real use.
let clock = NOW;

describe('the solver\'s Stripe row, in the browser', () => {
  let board: LocalBoard;
  let browser: Browser;
  let stripe: StripeStandin;

  beforeAll(async () => {
    const built = spawnSync(process.execPath, [join(PACKAGE, 'node_modules/next/dist/bin/next'), 'build'], { cwd: PACKAGE, encoding: 'utf8', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } });
    if (built.status !== 0) throw new Error(`next build failed:\n${built.stdout}\n${built.stderr}`);
    stripe = new StripeStandin();
    const api = await stripe.start();
    board = await startLocal({ schema: SCHEMA, out: OUT, now: () => clock, seed: standin => { standin.accountIds.set('example-mara', 7100); seedStates(standin, NOW); seed120(standin, NOW); },
      env: { STRIPE_SECRET_KEY: 'standin-key', STRIPE_API: api, STRIPE_WEBHOOK_SECRET: 'standin-webhook-word' } });
    for (let tick = 0; tick < 80; tick++) {
      if ((await board.refresh()).state === 'done') break;
      await board.env.DB.prepare(`DELETE FROM meta WHERE key LIKE 'budget_%'`).run();
    }
    browser = await chromium.launch();
  }, 300000);
  afterAll(async () => { await browser?.close(); await board?.stop(); await stripe?.stop(); });

  /** The solver, connected to Stripe with this account in this state, signed in on the Your page. */
  async function solverOn(facts: { charges_enabled: boolean; details_submitted: boolean; currently_due: string[] }, counter: { asks: number }, onAsk: (asks: number) => void): Promise<{ page: Page; close(): Promise<void> }> {
    stripe.accounts.set(ACCOUNT, { charges_enabled: facts.charges_enabled, details_submitted: facts.details_submitted, requirements: { currently_due: facts.currently_due } });
    await board.env.DB.prepare('DELETE FROM stripe_accounts WHERE github_id = ?').bind(SOLVER_ID).run();
    await board.env.DB.prepare('INSERT INTO stripe_accounts (github_id, account_id, ready, ready_at) VALUES (?, ?, 0, NULL)').bind(SOLVER_ID, ACCOUNT).run();
    board.standin.signInAs = { id: SOLVER_ID, login: SOLVER };
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.clock.install({ time: new Date(clock) });
    const page = await context.newPage();
    // Every answer the row asks for, from the page's first read on arrival.
    await page.route('**/api/me/stripe/refresh', async route => { counter.asks += 1; clock += 10 * 1000; onAsk(counter.asks); await route.continue(); });
    await page.goto(`${board.url}/me/`);
    await page.waitForFunction(() => !document.body.innerText.includes('Loading'));
    // Signing in goes through the sign-in button, as the page tests do.
    await page.locator('[data-primary]').click({ timeout: 60000 });
    await page.waitForSelector('[role=tablist]', { timeout: 60000 });
    await page.waitForSelector('#stripe', { timeout: 60000 });
    return { page, close: () => context.close() };
  }

  it('Checking goes to Connected in place, after the third answer, with no reload and never "Continue on Stripe"', async () => {
    const counter = { asks: 0 };
    const { page, close } = await solverOn({ charges_enabled: false, details_submitted: true, currently_due: [] }, counter, asks => { if (asks === 3) stripe.accounts.get(ACCOUNT)!.charges_enabled = true; });
    try {
      await page.evaluate(() => {
        Object.assign(window, { mark: 'before', sawContinue: false });
        new MutationObserver(() => { if (document.body.innerText.includes('Continue on Stripe')) Object.assign(window, { sawContinue: true }); })
          .observe(document.body, { subtree: true, childList: true, characterData: true });
      });
      await expect.poll(() => page.locator('#stripe').innerText(), { timeout: 60000 }).toContain('Checking');
      await expect.poll(() => page.locator('#stripe').innerText(), { timeout: 60000 }).toContain('Connected');
      expect(counter.asks).toBe(3);
      expect(await page.evaluate(() => (window as unknown as { mark: string }).mark)).toBe('before');
      expect(await page.evaluate(() => (window as unknown as { sawContinue: boolean }).sawContinue)).toBe(false);
      expect(await page.locator('#stripe').innerText()).toContain('Your bank account');
      expect(await page.locator('#stripe [aria-live="polite"]').count()).toBe(1);
    } finally {
      await close();
    }
  }, 120000);

  it('a form left half done: "Continue on Stripe" shows at once, and the row asks once', async () => {
    const counter = { asks: 0 };
    const { page, close } = await solverOn({ charges_enabled: false, details_submitted: false, currently_due: [] }, counter, () => undefined);
    try {
      counter.asks = 0;
      await page.reload();
      await page.waitForFunction(() => !document.body.innerText.includes('Loading'));
      await expect.poll(() => page.locator('#stripe').innerText(), { timeout: 30000 }).toContain('Stripe needs a few more details.');
      await expect.poll(() => page.locator('#stripe button', { hasText: 'Continue on Stripe' }).count(), { timeout: 30000 }).toBe(1);
      await page.waitForTimeout(3500);
      expect(counter.asks).toBe(1);
      expect(await page.locator('#stripe').innerText()).not.toContain('Checking');
    } finally {
      await close();
    }
  }, 120000);
});
