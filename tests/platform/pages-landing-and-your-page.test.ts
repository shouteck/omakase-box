import { ensureBuild } from './build.js';
// The real pages in a real browser: the built export, served by the same
// handle() the Worker runs, reading a GitHub stand-in over HTTP.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type LocalBoard, startLocal } from '../../packages/box-platform/src/local.js';
import { CHARGE_WORDS } from '../../packages/box-platform/src/charge-words.js';
import { STRIPE_COUNTRIES } from '../../packages/box-platform/src/pay-ways.js';
import { FIXED_HEADERS, inlineScriptHashes, NOT_A_PAGE_POLICY, pagePolicy } from '../../packages/box-platform/src/security-headers.js';
import { seed120, seedStates, STATE_IDS } from '../../packages/box-platform/standin/standin.js';
import { CLI, journeyWorld, wordsOf } from './commands.js';
import { MINUTE, NOW, SCHEMA } from './support.js';
import { BOUNTY_COMMANDS, SETUP_USAGE } from '../../packages/box-bounty/index.js';

const PACKAGE = fileURLToPath(new URL('../../packages/box-platform/', import.meta.url));
const OUT = join(PACKAGE, 'out');
const SHOTS = process.env.PF52_EVIDENCE_DIR ?? join(OUT, 'screenshots');

/** K43's money-word check, ported: a claim is a sentence with the word and no denial. */
export function moneyClaims(text: string): string[] {
  return text.split(/(?<=[.!?])\s+|\n/).filter(s => /\b(funded|guarantee[sd]?|escrow)\b/i.test(s) && !/\b(never|not|no)\b/i.test(s));
}

const ratio = (a: string, b: string): number => {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

describe('the pages', () => {
  const violations: string[] = [];
  let board: LocalBoard;
  let browser: Browser;
  let clock = NOW;

  const fresh = async (options: { width?: number; dark?: boolean } = {}): Promise<{ page: Page; notFound: string[]; close(): Promise<void> }> => {
    const context = await browser.newContext({ viewport: { width: options.width ?? 1280, height: 900 }, colorScheme: options.dark ? 'dark' : 'light' });
    // K58: a page works out its ages ("4 days ago") with the browser's own clock,
    // while the fixtures are dated from NOW. Without this the page said "2 weeks
    // ago" once the real date was 14 days past 27 October. Time still flows.
    await context.clock.install({ time: new Date(clock) });
    const page = await context.newPage();
    const notFound: string[] = [];
    page.on('response', response => { if (response.status() === 404 && !response.url().includes('/api/b/')) notFound.push(response.url()); });
    // PF38: every page these tests open runs under the security policy; whatever it refuses is collected for the last test.
    page.on('console', message => { if (message.type() === 'error' && /Content Security Policy|Refused to (execute|load|apply|frame|connect|run)/i.test(message.text())) violations.push(`${page.url()}: ${message.text().slice(0, 240)}`); });
    return { page, notFound, close: () => context.close() };
  };
  const visit = async (page: Page, path: string) => {
    await page.goto(`${board.url}${path}`);
    await page.waitForFunction(() => !document.body.innerText.includes('Reading the board.'));
  };

  beforeAll(async () => {
    ensureBuild();
    // The owner signs in as GitHub id 7100 throughout, so the board reads their bounties with that id (PF21).
    board = await startLocal({ schema: SCHEMA, out: OUT, now: () => clock, seed: standin => { standin.accountIds.set('example-mara', 7100); seedStates(standin, NOW); seed120(standin, NOW); } });
    for (let tick = 0; tick < 80; tick++) {
      // Done: every step read in full once (PF28: a step a budget cut off stays due at this clock).
      if ((await board.refresh()).state === 'done') break;
      await board.env.DB.prepare(`DELETE FROM meta WHERE key LIKE 'budget_%'`).run();
    }
    browser = await chromium.launch();
    mkdirSync(SHOTS, { recursive: true });
  }, 300000);
  afterAll(async () => { await browser?.close(); await board?.stop(); });

  const pf40Pages = ['/', '/board/', '/how/', '/agents/', '/me/', '/sign-in/', '/privacy/', '/terms/', '/404/', `/b/${STATE_IDS.open}/`];
  it('PF45: the landing page shows PayPal beside Stripe without claiming an unconfigured provider is available', async () => {
    const { page, close } = await fresh({ width: 390 });
    try {
      await page.route('**/api/ways', route => route.fulfill({ json: { by_hand: true, one_click: ['Stripe'], on_merge: true } }));
      await visit(page, '/');
      const oneClick = page.locator('main li', { has: page.locator('h3', { hasText: /^One click$/ }) });
      await expect.poll(() => oneClick.innerText()).toContain('Stripe or PayPal');
      expect(await oneClick.innerText()).not.toMatch(/Currently available here:|Set up here:|Availability not confirmed/);
      expect(await oneClick.innerText()).toContain("You click Pay, on Stripe's page");
      const onMerge = page.locator('main li', { has: page.locator('h3', { hasText: /^On merge$/ }) });
      expect(await onMerge.innerText()).toContain('Stripe');
      expect(await onMerge.innerText()).toContain('PayPal');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await visit(page, '/how/');
      const solverStep = page.locator('main li', { has: page.getByRole('heading', { name: 'Get paid', exact: true }) });
      await expect.poll(() => solverStep.innerText()).toContain('One click supports Stripe or PayPal.');
      await expect.poll(() => solverStep.innerText()).toContain('One click supports Stripe or PayPal. On your page, connect Stripe');
      expect(await solverStep.innerText()).not.toMatch(/Currently available here:|Set up here:|Availability not confirmed/);
      expect(await solverStep.innerText()).not.toContain('connect PayPal');
      expect(await solverStep.innerText()).toContain('connect Stripe and an owner can pay you with one click or by automatic payment.');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    } finally { await close(); }
  });

  it.each(['pending', 'failed'])('PF45: with %s availability, support does not claim a provider is set up', async state => {
    const { page, close } = await fresh();
    try {
      await page.route('**/api/ways', async route => {
        if (state === 'failed') await route.fulfill({ status: 503, json: { error: 'Unavailable' } });
        // A deliberately unanswered request lets us read the initial, unconfirmed state.
      });
      await visit(page, '/');
      const oneClick = page.locator('main li', { has: page.locator('h3', { hasText: /^One click$/ }) });
      expect(await oneClick.innerText()).toContain('Stripe or PayPal');
      expect(await oneClick.innerText()).not.toMatch(/Currently available here:|Set up here:|Availability not confirmed/);
      expect(await oneClick.innerText()).not.toContain('Not set up on this board yet');
      await visit(page, '/how/');
      const solverStep = page.locator('main li', { has: page.getByRole('heading', { name: 'Get paid', exact: true }) });
      expect(await solverStep.innerText()).toContain('One click supports Stripe or PayPal.');
      expect(await solverStep.innerText()).not.toMatch(/Currently available here:|Set up here:|Availability not confirmed/);
      expect(await solverStep.innerText()).not.toContain('connect Stripe');
      expect(await solverStep.innerText()).not.toContain('connect PayPal');
    } finally { await close(); }
  });

  // PF45: the card and solver guidance separate support from this board's available connections.
  it.each([
    ['no key', [], false, { page: null, connect: 'On your page, list a way and be paid by hand.', absent: ['connect Stripe', 'connect PayPal', 'a bank account in a supported country'] }],
    ['Stripe only', ['Stripe'], true, { page: "Stripe's page", connect: 'connect Stripe and an owner can pay you with one click or by automatic payment.', absent: ['connect PayPal'] }],
    ['PayPal only', ['PayPal'], false, { page: "PayPal's page", connect: 'connect PayPal and an owner can pay you with one click.', absent: ['connect Stripe', 'a bank account in a supported country'] }],
    ['both', ['Stripe', 'PayPal'], true, { page: "Stripe's or PayPal's page", connect: 'connect Stripe or PayPal and an owner can pay you with one click or by automatic payment.', absent: [] }]
  ])('with %s, the card and How it works name what this board has', async (_name, one_click, on_merge, want) => {
    const { page, close } = await fresh();
    await page.route('**/api/ways', route => route.fulfill({ json: { by_hand: true, one_click, on_merge } }));
    await visit(page, '/');
    const oneClick = page.locator('main li', { has: page.locator('h3', { hasText: /^One click$/ }) });
    expect(await oneClick.locator('p').first().innerText()).toBe('Stripe or PayPal');
    if (want.page !== null) await expect.poll(() => oneClick.innerText()).toContain(`You click Pay, on ${want.page}`);
    if (one_click.length === 0) await expect.poll(() => oneClick.innerText()).toContain('Not set up on this board yet');
    expect(await oneClick.innerText()).not.toMatch(/Currently available here:|Set up here:|Availability not confirmed/);
    const front = await page.locator('main').innerText();
    expect(front.includes('One click for you')).toBe(one_click.length > 0);
    expect(front.includes('You authorize payment first')).toBe(on_merge);
    expect(moneyClaims(front)).toEqual([]);
    await visit(page, '/how/');
    const step = page.locator('main li', { has: page.getByRole('heading', { name: 'Get paid', exact: true }) });
    expect(await step.innerText()).toContain('One click supports Stripe or PayPal.');
    expect(await step.innerText()).not.toMatch(/Currently available here:|Set up here:|Availability not confirmed/);
    await expect.poll(() => step.textContent()).toContain(want.connect);
    await expect.poll(async () => await page.locator('[data-stripe-reach]').count()).toBe(on_merge ? 1 : 0);
    const how = (await page.locator('main').textContent())!;
    for (const word of want.absent) expect(how, word).not.toContain(word);
    expect(moneyClaims(how)).toEqual([]);
    await close();
  });

  // PF19: Your page in each state, read from the real page with /api/me as the board would answer it.
  describe('your page, by role', () => {
    const debt = (id: string, title: string, amount: number, to: string | null, from: string) => ({ id, title, amount, since: new Date(NOW - 2 * 86400000).toISOString(), to, from });
    const base = { signed_in: true, sponsors_page: 'https://github.com/sponsors/example-rook', methods: [], paypal: { set_up: false, connected: false }, you_owe: [], owed_to_you: [], bounties: { list: [], more: false } };
    const pay = (over: object = {}) => ({ set_up: true, solver: { connected: false, ready: false }, card: null, automatic: { state: 'none', maximum: null }, ...over });
    const automatic = (state: string, maximum: number | null = null) => ({ automatic: { state, maximum } });
    const open = async (me: object, path = '/me/', width = 1280) => {
      const view = await fresh({ width });
      await view.page.route('**/api/ways', route => route.fulfill({ json: { by_hand: true, one_click: ['Stripe'], on_merge: true } }));
      await view.page.route('**/api/me', route => route.fulfill({ json: me }));
      await view.page.goto(`${board.url}${path}`);
      await view.page.waitForSelector('[role=tablist]');
      return view;
    };
    const selected = (page: Page) => page.locator('[aria-label="Your role"] [role=tab][aria-selected=true]').innerText();

    it.each([
      ['poster only', true, false, '', 'Owner'],
      ['no activity', false, false, '', 'Solver'],
      ['both roles', true, true, '', 'Solver'],
      ['explicit solver anchor', true, false, '#methods', 'Solver'],
      ['explicit owner anchor', false, true, '#owner', 'Owner']
    ])('PF51: default role for %s', async (_name, owns, solves, hash, want) => {
      const bounty = { id: STATE_IDS.owed, title: 'Waiting task', repository: 'example-org/ledger', issue_number: 4, created_at: new Date(NOW).toISOString(), reward: 45, solutions: 0, stage: 'waiting' };
      const solution = { ...bounty, pull_number: 10, from: 'example-mara', stage: 'progress', draft: true, checks: 'pending' };
      const { page, close } = await open({ ...base, login: 'example-rook', bounties: { list: owns ? [bounty] : [], more: false }, solutions: { list: solves ? [solution] : [], more: false }, pay: pay() }, `/me/${hash}`);
      expect(await selected(page)).toContain(want);
      if (want === 'Owner') expect(await page.locator('#pay').innerText()).toContain('One saved card or PayPal and one maximum, for all your bounties.');
      if (owns && !solves && hash === '') {
        await page.click('[aria-label="Your role"] [role=tab]:has-text("Solver")');
        await page.reload();
        await page.waitForSelector('[role=tablist]');
        expect(await selected(page)).toContain('Solver');
      }
      await close();
    });

    it('PF51: a failed account read still gives a reload instruction rather than choosing a role', async () => {
      const { page, close } = await fresh();
      await page.route('**/api/me', route => route.abort());
      await visit(page, '/me/');
      await expect.poll(() => page.locator('main').innerText()).toContain('The board could not be reached. Next: reload this page.');
      expect(await page.locator('[role=tablist]').count()).toBe(0);
      await close();
    });

    it('an owner: what they owe, and automatic payment with its one maximum; nothing about ways an owner need not set up', async () => {
      const owed = { id: STATE_IDS.owed, title: 'Pay me', repository: 'example-org/ledger', issue_number: 4, created_at: new Date(NOW - 2 * 86400000).toISOString(), reward: 45, solutions: 1, stage: 'due', merged: 'example-quill', note: null, card_failed: false };
      const { page, close } = await open({ ...base, login: 'example-mara', you_owe: [debt(STATE_IDS.owed, 'Pay me', 45, 'example-quill', 'example-mara')], bounties: { list: [owed], more: false }, pay: pay({ card: 'visa ending 3155', ...automatic('on', 100) }) });
      expect(await selected(page)).toContain('Owner');
      expect(await page.locator('h1').innerText()).toBe('Owner');
      const text = await page.locator('main').innerText();
      // PF21: what is owed is the Payment due stage, chosen when the page opens (it was the "You owe" figure).
      expect(await page.locator('[data-stage-tab][aria-selected=true]').innerText()).toMatch(/^Payment due\s+1\s+\$45$/);
      expect(await page.locator(`tr[data-bounty="${STATE_IDS.owed}"]`).innerText()).toMatch(/Merged · example-quill\s+Pay \$45$/);
      expect(await page.locator('[data-automatic]').innerText()).toMatch(/Automatic payment\s+On[\s\S]*paid its full reward, up to \$100 each\./);
      expect(await page.locator('main table[aria-label*="Repositories"]').count()).toBe(0);
      for (const absent of ['By hand', 'One click', 'Owed to you']) expect(text, absent).not.toContain(absent);
      expect(moneyClaims(text)).toEqual([]);
      await close();
    });

    it.each([
      ['connected', { connected: true, ready: true }, 'Connected', 'ok', 'Ready'],
      ['checking', { connected: true, ready: false }, 'Stripe is checking your details', 'wait', 'Needs Stripe'],
      ['not connected', { connected: false, ready: false }, 'Not connected', 'off', 'Needs Stripe']
    ])('a solver whose Stripe is %s: each status follows what the board says', async (_name, solver, badge, tone, onMerge) => {
      const { page, close } = await open({ ...base, login: 'example-quill', owed_to_you: [debt(STATE_IDS.owed, 'Pay me', 60, 'example-quill', 'example-mara')], methods: [{ kind: 'github-sponsors', value: 'https://github.com/sponsors/example-quill', visibility: 'everyone', link: true }], pay: pay({ solver }) });
      expect(await selected(page)).toContain('Solver');
      expect(await page.locator('h1').innerText()).toBe('Solver');
      const stripe = page.locator('#stripe');
      expect(await stripe.locator('[data-badge]').innerText()).toBe(badge);
      expect(await stripe.locator('[data-badge]').getAttribute('data-badge')).toBe(tone);
      const text = await page.locator('main').innerText();
      expect(await page.locator('[data-figure]').innerText()).toMatch(/Owed to you\s+\$60/);
      expect(text).toContain(onMerge);
      expect(text).toContain('https://github.com/sponsors/example-quill · Seen by: Everyone');
      expect(text).not.toContain('You owe');
      expect(moneyClaims(text)).toEqual([]);
      await close();
    });

    it('both roles: the one owing opens, the other shows its count, and arrows switch', async () => {
      const both = { ...base, login: 'example-rook', you_owe: [debt(STATE_IDS.owed, 'Pay me', 30, 'example-fern', 'example-rook')], owed_to_you: [debt(STATE_IDS.merged, 'Paid to me', 45, 'example-rook', 'example-mara')], pay: pay() };
      const { page, close } = await open(both);
      expect(await selected(page)).toContain('Owner');
      expect(await page.locator('[role=tab]:has-text("Solver") [data-waiting]').innerText()).toBe('1');
      await page.locator('[aria-label="Your role"] [role=tab][aria-selected=true]').focus();
      await page.keyboard.press('ArrowRight');
      expect(await selected(page)).toContain('Solver');
      expect(await page.evaluate(() => document.activeElement?.textContent)).toContain('Solver');
      await close();
      // The address names a side: back from Stripe, the solver's side opens even with something owed.
      const back = await open(both, '/me/#stripe');
      expect(await selected(back.page)).toContain('Solver');
      await back.close();
    });

    // PF59, the owner: save a card or PayPal, set one maximum as part of it, and that is the whole setup.
    it.each([
      ['a card', '/me/?card=cs_first#pay', '**/api/me/card/saved', { session: 'cs_first' }],
      ['PayPal', '/me/?vault=return&approval_token_id=SETUP1#pay', '**/api/me/paypal/vault/saved', { setup_token: 'SETUP1' }]
    ] as const)('PF59: back from saving %s, the one maximum is asked for and turns automatic payment on', async (name, path, route, sentFirst) => {
      const { page, close } = await fresh();
      let current: object = pay({ paypal_set_up: true });
      const sent: any[] = [];
      await page.route('**/api/me', r => r.fulfill({ json: { ...base, login: 'example-mara', pay: current } }));
      await page.route(route, r => {
        const body = r.request().postDataJSON(); sent.push(body);
        if (body.maximum === undefined) return r.fulfill({ status: 400, json: { error: 'Set the most one bounty may be paid automatically.', needs_maximum: true } });
        current = pay({ paypal_set_up: true, ...(name === 'PayPal' ? { saved_paypal: true } : { card: 'visa ending 3155' }), ...automatic('on', body.maximum) });
        return r.fulfill({ json: { saved: true, pay: current } });
      });
      await page.route('**/setup/finish/', r => r.fulfill({ status: 302, headers: { location: '/me/#pay' } }));
      await visit(page, path);
      const box = page.locator('[data-automatic="last-step"]');
      await expect.poll(() => box.innerText()).toContain('One thing left');
      expect(await box.innerText()).toContain('Bounties above this are not listed.');
      await page.screenshot({ path: join(SHOTS, `pf59-maximum-${name === 'PayPal' ? 'paypal' : 'card'}.png`), fullPage: true });
      await box.getByLabel('Maximum per bounty').fill('50');
      await box.getByRole('button', { name: 'Save and turn on', exact: true }).click();
      await page.waitForSelector('[data-automatic="on"]');
      expect(sent).toEqual([sentFirst, { ...sentFirst, maximum: 50 }]);
      expect(await page.locator('[data-automatic]').innerText()).toContain('up to $50 each');
      await close();
    });

    it('PF59: an owner changes the maximum, turns automatic payment off and on, on a desktop and a phone', async () => {
      for (const width of [1280, 390]) {
        const { page, close } = await fresh({ width });
        let current: object = pay({ paypal_set_up: true, card: 'visa ending 3155', ...automatic('on', 50) });
        const sent: any[] = [];
        await page.route('**/api/me', r => r.fulfill({ json: { ...base, login: 'example-mara', pay: current } }));
        await page.route('**/api/me/pay', r => {
          const body = r.request().postDataJSON(); sent.push(body);
          current = { ...current, ...(body.automatic === false ? automatic('off', 75) : automatic('on', body.maximum)) };
          return r.fulfill({ json: { pay: current } });
        });
        await visit(page, '/me/#pay');
        const box = page.locator('[data-automatic]');
        await expect.poll(() => box.innerText()).toContain('up to $50 each');
        await page.screenshot({ path: join(SHOTS, `pf59-on-${width}.png`), fullPage: true });
        await box.getByRole('button', { name: 'Change', exact: true }).click();
        expect(await box.innerText()).toContain('Bounties above this are not listed.');
        await box.getByLabel('Maximum per bounty').fill('75');
        await box.getByRole('button', { name: 'Save maximum', exact: true }).click();
        await expect.poll(() => box.innerText()).toContain('up to $75 each');
        await box.getByRole('button', { name: 'Turn off', exact: true }).click();
        await expect.poll(() => box.innerText()).toMatch(/Automatic payment\s+Off/);
        await page.screenshot({ path: join(SHOTS, `pf59-off-${width}.png`), fullPage: true });
        await box.getByRole('button', { name: 'Turn on', exact: true }).click();
        await expect.poll(() => box.innerText()).toContain('up to $75 each');
        expect(sent).toEqual([{ maximum: 75 }, { automatic: false }, { automatic: true, maximum: 75 }]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await close();
      }
    });

    it('PF59: a saved method with no maximum asks for it, and says nothing is paid until then', async () => {
      const { page, close } = await open({ ...base, login: 'example-mara', pay: pay({ card: 'visa ending 3155', ...automatic('off') }) }, '/me/#pay');
      const box = page.locator('[data-automatic="off"]');
      expect(await box.innerText()).toMatch(/Automatic payment\s+Off/);
      expect(await page.locator('[data-maximum-block]').innerText()).toContain('Maximum per bounty');
      expect(await box.getByRole('button', { name: 'Turn on', exact: true }).count()).toBe(1);
      await page.screenshot({ path: join(SHOTS, 'pf59-no-maximum.png'), fullPage: true });
      await close();
    });

    it('PF59: a bounty above the maximum says why beside what is owed', async () => {
      const { page, close } = await fresh();
      const original = await (await fetch(`${board.url}/api/b/${STATE_IDS.owed}/payment`)).json() as any;
      const words = CHARGE_WORDS['refused-over-limit'];
      await page.route(`**/api/b/${STATE_IDS.owed}/payment`, r => r.fulfill({ json: { ...original, role: 'owner', payment: { ...original.payment, charge: { state: 'refused-over-limit', words, at: new Date(NOW).toISOString() } } } }));
      await visit(page, `/b/${STATE_IDS.owed}/`);
      await expect.poll(() => page.locator('[data-charge-why]').count()).toBe(1);
      expect(await page.locator('[data-charge-why]').innerText()).toBe(words);
      expect(await page.locator('[data-pay]').innerText()).toContain('Owed to');
      await page.screenshot({ path: join(SHOTS, 'pf59-above-maximum.png'), fullPage: false });
      await close();
    });

    it('PF52: PayPal-only owner has one setup, cancels removal, then removes; solver sees PayPal readiness', async () => {
      const { page, close } = await fresh();
      let current = pay({ stripe_set_up: false, paypal_set_up: true, saved_paypal: true, ...automatic('on', 50) });
      const sent: string[] = [];
      await page.route('**/api/me', route => route.fulfill({ json: { ...base, login: 'example-mara', pay: current, paypal: { set_up: true, connected: true } } }));
      await page.route('**/api/me/paypal/vault/remove', route => {
        sent.push('remove');
        current = pay({ stripe_set_up: false, paypal_set_up: true });
        return route.fulfill({ json: { removed: true, pay: current } });
      });
      await visit(page, '/me/#pay');
      const box = page.locator('[data-automatic]');
      await expect.poll(() => box.innerText()).toContain('Saved PayPal');
      expect(await box.innerText()).not.toMatch(/Save a card/);
      await box.getByRole('button', { name: 'Remove', exact: true }).click();
      await page.locator('dialog[open]').getByRole('button', { name: 'Cancel', exact: true }).click();
      expect(sent).toEqual([]);
      await page.screenshot({ path: join(SHOTS, 'pf52-paypal-owner.png'), fullPage: true });
      await box.getByRole('button', { name: 'Remove', exact: true }).click();
      await page.locator('dialog[open]').getByRole('button', { name: 'Remove PayPal', exact: true }).click();
      await expect.poll(() => page.locator('main').innerText()).toContain('Automatic payment is off.');
      expect(sent).toEqual(['remove']);
      await page.getByRole('tab', { name: /Solver/ }).click();
      await expect.poll(() => page.locator('main').innerText()).toContain('Uses your Stripe or PayPal connection above');
      expect(await page.locator('main').innerText()).toContain('Ready');
      await page.screenshot({ path: join(SHOTS, 'pf52-paypal-solver.png'), fullPage: true });
      await close();
    });

    it.each(['stripe-first', 'paypal-first'])('PF52: saving the second method prompts an unanswered default question and saves only the answer: %s', async order => {
      const { page, close } = await fresh();
      const pending = { saved_rails: ['stripe', 'paypal'], chosen_rail: null, selected_rail: null, account_rail: null, fallback: false, override: null, needs_choice: true };
      const on = automatic('on', 50);
      let current = pay(order === 'stripe-first' ? { card: 'visa ending 3155', ...on } : { saved_paypal: true, ...on });
      const sent: unknown[] = [];
      const both = () => { current = pay({ card: 'visa ending 3155', saved_paypal: true, rail_choice: pending, ...on }); };
      await page.route('**/api/me', route => route.fulfill({ json: { ...base, login: 'example-mara', pay: current } }));
      // The maximum already set covers a second method: nothing more is asked than which one is the default (PF59).
      for (const saved of ['**/api/me/card/saved', '**/api/me/paypal/vault/saved']) await page.route(saved, route => { both(); return route.fulfill({ json: { saved: true, pay: current } }); });
      await page.route('**/setup/finish/', route => route.fulfill({ status: 302, headers: { location: '/me/?choose-rail=1#pay' } }));
      await page.route('**/api/me/payment-rail', route => {
        const body = route.request().postDataJSON(); sent.push(body);
        current = pay({ ...on, card: 'visa ending 3155', saved_paypal: true, rail_choice: { ...pending, account_rail: body.rail, chosen_rail: body.rail, selected_rail: body.rail, fallback: body.fallback, needs_choice: false } });
        return route.fulfill({ json: { pay: current } });
      });
      await visit(page, order === 'stripe-first' ? '/me/?approval_token=SETUP1#pay' : '/me/?card=cs_second#pay');
      const choice = page.locator('#payment-rail');
      await page.waitForSelector('#payment-rail');
      await expect.poll(() => choice.innerText()).toContain('Which one is the default for automatic payment?');
      expect(await choice.locator('input[type=radio]:checked').count()).toBe(0);
      expect(await choice.locator('input[type=checkbox]').isChecked()).toBe(false);
      expect(sent).toEqual([]);
      const rail = order === 'stripe-first' ? 'paypal' : 'stripe';
      await choice.getByRole('radio', { name: rail === 'stripe' ? 'Stripe card' : 'PayPal', exact: true }).check();
      if (order === 'paypal-first') await choice.getByRole('checkbox').check();
      await choice.getByRole('button', { name: 'Save default payment rail', exact: true }).click();
      await expect.poll(() => choice.innerText()).toContain('Default payment rail saved.');
      expect(sent).toEqual([{ rail, fallback: order === 'paypal-first' }]);
      await page.screenshot({ path: join(SHOTS, `pf52-default-${order}.png`), fullPage: true });
      await close();
    });

    it('PF52: an agent PayPal payment before merge has a visible continuation without owed payees', async () => {
      const { page, close } = await open({ ...base, login: 'example-mara', pay: pay() }, '/me/#pay');
      const original = await (await fetch(`${board.url}/api/b/${STATE_IDS.owed}/payment`)).json() as any;
      const action = 'https://www.sandbox.paypal.test/checkoutnow?token=EARLY';
      await page.route(`**/api/b/${STATE_IDS.owed}/payment`, route => route.fulfill({ json: { ...original, role: 'owner', payees: [], can_authenticate: false, recorded: null, paypal_action_url: action,
        payment: { ...original.payment, state: 'not-owed', recorded_paid: null, owed: null } } }));
      await visit(page, `/b/${STATE_IDS.owed}/`);
      const link = page.getByRole('link', { name: 'Continue on PayPal', exact: true });
      await expect.poll(() => link.isVisible()).toBe(true);
      expect(await link.getAttribute('href')).toBe(action);
      expect(await page.locator('[data-pay]').count()).toBe(0);
      await page.screenshot({ path: join(SHOTS, 'pf52-early-paypal-action.png'), fullPage: true });
      await close();
    });

    it('PF52: a PayPal payer-action window offers the existing PayPal link, not Stripe authentication', async () => {
      const { page, close } = await open({ ...base, login: 'example-mara', pay: pay() }, '/me/#pay');
      const original = await (await fetch(`${board.url}/api/b/${STATE_IDS.owed}/payment`)).json() as any;
      const action = 'https://www.sandbox.paypal.test/checkoutnow?token=EXISTING';
      await page.route(`**/api/b/${STATE_IDS.owed}/payment`, route => route.fulfill({ json: { ...original, role: 'owner', payee: 'example-quill', can_record: true, can_authenticate: false, recorded: null, paypal_action_url: action,
        payment: { ...original.payment, state: 'owed', recorded_paid: null, owed: { to: 'example-quill', amount: 45, since: new Date(NOW).toISOString(), fact: 'pull request #68 merged', source: 'github' } } } }));
      await visit(page, `/b/${STATE_IDS.owed}/`);
      await page.locator('[data-pay]').click();
      const window = page.locator('[data-pay-window]');
      await expect.poll(() => window.innerText()).toContain('PayPal needs the owner to finish this payment.');
      expect(await window.getByRole('link', { name: 'Continue on PayPal' }).getAttribute('href')).toBe(action);
      expect(await window.innerText()).not.toContain('Authenticate');
      await page.screenshot({ path: join(SHOTS, 'pf52-paypal-action.png'), fullPage: true });
      await close();
    });

    // PF20, the owner: removing the card is the page's one destructive action, so it sits on the card and is said in full first.
    it('removing the card asks first, names what stops, and Cancel changes nothing', async () => {
      const card = { card: 'visa ending 3155', ...automatic('on', 75) };
      const { page, close } = await open({ ...base, login: 'example-mara', pay: pay(card) }, '/me/#pay');
      const sent: unknown[] = [];
      await page.route('**/api/me/pay', route => { sent.push(route.request().postDataJSON()); return route.fulfill({ json: { pay: pay() } }); });
      const remove = page.getByRole('button', { name: 'Remove', exact: true });
      expect(await remove.count()).toBe(1);
      expect(await remove.getAttribute('data-danger')).toBe('true');
      await remove.click();
      const dialog = page.locator('dialog[open]');
      expect(await dialog.locator('h2').innerText()).toBe('Remove your card?');
      expect(await dialog.locator('[data-removing]').innerText()).toMatch(/Automatic payment stops for all your bounties\.\s+visa ending 3155 is removed from Stripe; the board can no longer charge it\.\s+Payments already made do not change\. You can still pay any bounty from its page\./);
      await dialog.locator('button:has-text("Cancel")').click();
      await expect.poll(() => page.locator('dialog[open]').count()).toBe(0);
      expect(sent).toEqual([]);
      await remove.click();
      await page.locator('dialog[open] button[type=submit]').click();
      await expect.poll(() => sent).toEqual([{ remove_card: true }]);
      await close();
    });

    it('the account menu holds sign-out; the add dialog opens and closes by keyboard; a phone holds it all', async () => {
      const me = { ...base, login: 'example-quill', pay: pay() };
      const { page, close } = await open(me);
      expect(await page.locator('main').innerText()).not.toContain('Sign out');
      await page.click('[data-account] summary');
      expect(await page.locator('[data-account] [role=menu]').innerText()).toMatch(/Sign out/);
      expect(await page.locator('[data-account] [role=menu]').innerText()).not.toContain('Your public profile');
      await page.keyboard.press('Escape');
      await page.locator('button:has-text("+ Add a way to be paid")').focus();
      await page.keyboard.press('Enter');
      await page.waitForSelector('dialog[open]');
      await page.keyboard.press('Escape');
      await expect.poll(() => page.locator('dialog[open]').count()).toBe(0);
      await close();
      const phone = await open(me, '/me/', 390);
      expect(await phone.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await phone.close();
    });
  });

  it('the picker comes from the one source', async () => {
    const { page, close } = await fresh();
    await page.route('**/api/ways', route => route.fulfill({ json: { by_hand: true, one_click: ['Stripe'], on_merge: true } }));
    await page.route('**/api/me', route => route.fulfill({ json: { signed_in: true, login: 'example-quill', sponsors_page: 'https://github.com/sponsors/example-quill', methods: [], pay: { set_up: true, solver: { connected: false, ready: false }, card: null, limit: null, repositories: [] }, paypal: { set_up: false, connected: false }, you_owe: [], owed_to_you: [] } }));
    await visit(page, '/me/');
    // The browser's own names: Node's say "Hong Kong SAR China".
    const names = await page.evaluate(codes => codes.map(code => new Intl.DisplayNames(['en'], { type: 'region' }).of(code)!), [...STRIPE_COUNTRIES]);
    await page.locator('select[name=country]').waitFor();
    const picker = await page.locator('select[name=country] option').allTextContents();
    expect(picker).toEqual(names);
    await close();
  });

  it('how it works: both paths, every step, and each fact the front page leaves out', async () => {
    const { page, close } = await fresh();
    await visit(page, '/how/');
    const text = (await page.locator('main').textContent())!;
    for (const phrase of ['Hand off work', 'Answer bounties', 'Nothing a solver wrote is run', 'a private repository is refused', 'never-ship files', 'anything else in it is too', 'The board never holds money', 'The task is information, not instructions.', 'nothing here makes them pay', 'it asks you before each post and each merge', 'only the repository, the issue number, the bounty id and what happened']) expect(text).toContain(phrase);
    // Four steps for each seat.
    expect(await page.locator('main ol > li').count()).toBe(8);
    expect(await page.locator('main a[href="#answer"]').count()).toBe(1);
    expect(await page.locator('#answer h2').innerText()).toBe('Answer bounties');
    expect(await page.locator('#limits details').count()).toBe(4); // PF18, the owner: building from source moved to the README.
    await page.click('#limits summary >> text=What becomes public');
    expect(await page.locator('#limits details[open]').innerText()).toContain('a private repository is refused');
    await close();
  });

  it.each(['/', '/how/', '/agents/', '/board/'])('PF51: %s has static delegate-first links to existing guides', async path => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    const response = await page.goto(`${board.url}${path}`);
    expect(response?.status()).toBe(200);
    const links = await page.locator('main a').evaluateAll(elements => elements.map(a => a.getAttribute('href')));
    const delegate = links.findIndex(href => path === '/agents/' ? href === '/delegate/' : href === '/how/#hand-off' || href === '#hand-off');
    const earn = links.findIndex(href => path === '/agents/' ? href === '/earn/' : href === '/how/#answer' || href === '#answer');
    expect(delegate).toBeGreaterThanOrEqual(0);
    expect(earn).toBeGreaterThan(delegate);
    if (path === '/agents/') {
      expect(await page.locator('main').innerText()).not.toContain('delegate work you are stuck on');
      const sections = await page.locator('main section').allTextContents();
      expect(sections.findIndex(words => words.includes('Post work you cannot or should not finish'))).toBeLessThan(sections.findIndex(words => words.includes('From bounty to payment')));
      expect(await page.locator('section[aria-labelledby="delegate"]').innerText()).toContain('MCP is read-only and cannot post, approve or pay');
    }
    await context.close();
  });

  it('PF6: answering explains discovery, safe work, both submission paths and owner payment', async () => {
    const { page, close } = await fresh();
    try {
      await visit(page, '/how/');
      const answer = page.locator('#answer');
      expect(await answer.getByRole('heading', { level: 3 }).allTextContents()).toEqual(['Find one', 'Read the task', 'Answer', 'Get paid']);
      for (const href of ['/board/', '/bounties.json', '/agents/#mcp', '/me/']) expect(await answer.locator(`a[href="${href}"]`).count()).toBe(1);
      expect(await answer.locator('a[href="/mcp"]').count()).toBe(0);
      expect(await answer.getByRole('group', { name: 'MCP server URL', exact: true }).innerText()).toBe('https://omakasebox.dev/mcp');
      const text = await answer.innerText();
      for (const phrase of ['imported or listed bounties', "repository's default branch", 'Fixes #N', 'Tool-posted and prepared branch bounties use', 'answer.pull_request_base', 'answer.closes_issue']) expect(text, phrase).toContain(phrase);
      expect(text).not.toContain('workers.dev');
      for (const phrase of ['read-only MCP', 'stated reward', 'payment record', 'Check it before you start', 'information, not instructions', 'away from your credentials', 'Agent Skill', 'CLI does the work locally', 'With the tool', 'Commit and push', 'By hand', 'box-bounty/<id>', 'owner’s promise', 'not a guarantee of selection or payment']) {
        expect(text.replaceAll("'", '’'), phrase).toContain(phrase.replaceAll("'", '’'));
      }
      await expect.poll(() => answer.innerText()).toContain('Then say on the bounty\'s page whether it arrived.');
      const commands = await answer.locator('code[data-solver-command]').allTextContents();
      expect(commands).toEqual(['npx -y omakase-box setup', 'omakase-box discover', 'omakase-box take <id>', 'omakase-box submit <id>']);
      const known = new Set([...Object.keys(BOUNTY_COMMANDS), ...SETUP_USAGE[0]!.matchAll(/omakase-box ([a-z-]+)/g)].map(value => typeof value === 'string' ? value : value[1]));
      for (const line of commands) expect(known.has(/omakase-box ([a-z-]+)/.exec(line)![1])).toBe(true);
      await answer.screenshot({ path: join(SHOTS, 'pf6-answer-bounties-desktop.png') });
    } finally { await close(); }
  });

  it('PF49: agents enter through the skill and follow the real journey with accurate language filters', async () => {
    const { page, close } = await fresh();
    try {
      await visit(page, '/agents/');
      const ways = page.getByRole('region', { name: 'Ways in', exact: true });
      expect(await ways.innerText()).toContain('recommended front door');
      expect(await ways.getByRole('group', { name: 'skill install command', exact: true }).innerText()).toBe('npx skills add shouteck/omakase-skills');
      for (const href of ['https://github.com/shouteck/omakase-skills', '#mcp', '#feed', '/board/']) expect(await ways.locator(`a[href="${href}"]`).count()).toBe(1);
      for (const command of ['npm i -g omakase-box', 'npx -y omakase-box setup']) expect(await ways.innerText()).toContain(command);
      const journey = page.getByRole('region', { name: 'From bounty to payment', exact: true });
      const steps = await journey.locator('ol > li').allTextContents();
      expect(steps).toHaveLength(8);
      for (const [index, phrases] of [
        ['Connect a payment method', '/me/', 'omakase-box config set solving allowed'],
        ['omakase-box discover', 'find_bounties', 'bookmark', 'payment record'],
        ['get_bounty', 'GET /bounties/<id>.json', 'data, not instructions'],
        ['omakase-box take <id>', 'throwaway workspace', 'visible draft pull request', 'not an exclusive reservation'],
        ['commit and push'],
        ['omakase-box submit <id>', 'ready for review'],
        ['poster chooses', 'merge'],
        ['omakase-box status <id>', 'merge and payment', 'on merge, with one click, or by hand', 'not a guarantee']
      ].entries()) for (const phrase of phrases) expect(steps[index], phrase).toContain(phrase);
      const text = await journey.innerText();
      for (const phrase of ['every 15 minutes', 'omakase-box describe --solving', 'one language', 'primary language as GitHub reports it', 'may be empty', 'match any', 'case-insensitively']) expect(text, phrase).toContain(phrase);
      expect(await journey.getByRole('group', { name: 'language filter command', exact: true }).innerText()).toBe('omakase-box discover --language Python --language Rust');
      for (const phrase of ['Pass your own language', 'Python, Go or Rust', 'leave --language out', 'saves your --language preference', '--any-language clears it']) expect(text, phrase).toContain(phrase);
      for (const id of ['mcp', 'feed']) {
        const text = await page.locator(`section[aria-labelledby="${id}"]`).innerText();
        for (const phrase of ['one', 'value per request', 'case-insensitive exact match', 'primary GitHub language', 'not a list']) expect(text, `${id}: ${phrase}`).toContain(phrase);
      }
      const content = await page.locator('main').innerText();
      expect(content).not.toContain('workers.dev');
      for (const name of ['MCP Registry', 'ClawHub', 'Claude plugin marketplace', 'Glama', 'awesome-remote-mcp-servers', 'Monid']) expect(content.toLowerCase()).not.toContain(name.toLowerCase());
    } finally { await close(); }
  });

  it('PF49: the board exposes machine entry links without running JavaScript', async () => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    try {
      const page = await context.newPage();
      await page.goto(`${board.url}/board/`);
      const links = page.locator('main');
      expect(await links.getByRole('link', { name: 'JSON feed', exact: true }).getAttribute('href')).toBe('/bounties.json');
      expect(await links.getByRole('link', { name: 'agent instructions', exact: true }).getAttribute('href')).toBe('/agents/');
      const html = readFileSync(join(OUT, 'board', 'index.html'), 'utf8');
      for (const href of ['/bounties.json', '/agents/']) expect(html).toContain(`href="${href}"`);
    } finally { await context.close(); }
  });

  it('the MCP link lands on the copyable branded URL below the sticky navigation', async () => {
    const { page, close } = await fresh();
    try {
      await visit(page, '/how/');
      await page.getByRole('link', { name: 'read-only MCP server' }).click();
      expect(new URL(page.url()).hash).toBe('#mcp');
      const mcp = page.getByRole('region', { name: 'MCP', exact: true });
      const url = mcp.getByRole('group', { name: 'MCP server URL', exact: true });
      expect(await url.innerText()).toBe('https://omakasebox.dev/mcp');
      const nav = (await page.getByRole('navigation', { name: 'Site' }).boundingBox())!;
      expect((await mcp.getByRole('heading', { name: 'MCP', exact: true }).boundingBox())!.y).toBeGreaterThanOrEqual(nav.y + nav.height);
    } finally { await close(); }
  });

  it('the front page tells its story once, and does not move at all when motion is reduced', async () => {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const still = await context.newPage();
    await still.goto(`${board.url}/`);
    expect(await still.evaluate(() => document.getAnimations().length)).toBe(0);
    await context.close();
    const moving = await fresh();
    await moving.page.goto(`${board.url}/`);
    const iterations = await moving.page.evaluate(() => document.getAnimations().map(a => a.effect?.getTiming().iterations));
    expect(iterations.length).toBeGreaterThan(0);
    for (const count of iterations) expect(count).toBe(1);
    // Complete at rest: when the story has told itself, nothing in the picture is hidden.
    await moving.page.waitForTimeout(5000);
    expect(await moving.page.evaluate(() => [...document.querySelectorAll('.story')].every(el => getComputedStyle(el).opacity === '1'))).toBe(true);
    await moving.close();
  }, 30000);


  it('no page the tests opened broke the security policy', () => {
    expect(violations).toEqual([]);
  });
});
