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
    await page.waitForFunction(() => !document.body.innerText.includes('Loading'));
  };

  beforeAll(async () => {
    const built = spawnSync(process.execPath, [join(PACKAGE, 'node_modules/next/dist/bin/next'), 'build'], { cwd: PACKAGE, encoding: 'utf8', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } });
    if (built.status !== 0) throw new Error(`next build failed:\n${built.stdout}\n${built.stderr}`);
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

  const pf40Pages = ['/', '/board/', '/start/', '/me/', '/sign-in/', '/privacy/', '/terms/', '/404/', `/b/${STATE_IDS.open}/`];

  // Your page on a phone: the longest GitHub login (39 characters) is cut on one line, nothing passes the right edge, and the switch stays inside the margin.
  it.each([390, 320])('Your page with the longest GitHub login fits %s px: no sideways scroll, the switch inside the margin', async width => {
    const login = `example-${'a'.repeat(31)}`;
    expect(login.length).toBe(39);
    board.standin.accountIds.set(login, 7555);
    board.standin.signInAs = { id: 7555, login };
    const { page, close } = await fresh({ width });
    await visit(page, '/me/');
    await page.click('[data-primary]');
    await page.waitForSelector('[role=tablist]');
    await visit(page, '/me/');
    const layout = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, switchRight: document.querySelector('.om .sw')!.getBoundingClientRect().right }));
    expect(layout.scroll).toBe(width);
    expect(layout.switchRight).toBeLessThanOrEqual(width - 16);
    const halves = await page.locator('.om .top .sw button').evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().width));
    expect(Math.abs(halves[0]! - halves[1]!)).toBeLessThanOrEqual(1);
    await close();
  });

  it.each([390])('Your page at %s px: example-mara is not cut', async width => {
    board.standin.signInAs = { id: 7100, login: 'example-mara' };
    const { page, close } = await fresh({ width });
    await visit(page, '/me/');
    await page.click('[data-primary]');
    await page.waitForSelector('[role=tablist]');
    await visit(page, '/me/');
    const name = await page.locator('.om .top .id h1').evaluate(element => ({ scroll: element.scrollWidth, client: element.clientWidth }));
    expect(name.scroll).toBe(name.client);
    await close();
  });

  // PF19: Your page in each state, read from the real page with /api/me as the board would answer it.
  // 4c(ii): the banner at the top of Your page (design/you*.html). One test per case; the money cases first.
  describe('the banner on Your page', () => {
    const day = (n: number) => new Date(NOW - n * 86400000).toISOString();
    const owed = (over: object = {}) => ({ id: 'bt-due', title: 'Pay me', repository: 'example-org/ledger', issue_number: 4, created_at: day(2), reward: 45, solutions: 1, stage: 'due', merged: 'example-quill', note: null, card_failed: false, ...over });
    const pay = (over: object = {}) => ({ set_up: true, solver: { connected: false, ready: false }, card: 'visa ending 1111', saved_paypal: false, automatic: { state: 'on', maximum: 100 }, ...over });
    const me = (list: object[], over: object = {}) => ({ signed_in: true, login: 'example-mara', sponsors_page: 'https://github.com/sponsors/example-mara', methods: [], paypal: { set_up: false, connected: false }, you_owe: [], owed_to_you: [], to_confirm: [], solutions: { list: [], more: false }, pay: pay(), bounties: { list, more: false }, ...over });
    const payee = (over: object = {}) => ({ login: 'example-quill', number: 4, state: 'merged', methods: [], can_pay: true, can_pay_paypal: false, next: null, url: null, ...over });
    const view = (over: object = {}) => ({ viewer: 'example-mara', role: 'owner', title: 'Pay me', payee: null, payees: [payee()], payment: { state: 'owed', owed: { amount: 45, to: 'example-quill', since: day(2) }, charge: null }, paypal_action_url: null, ...over });
    const at = async (answer: object, answers: object | null, path = '/me/') => {
      const { page, close } = await fresh();
      await page.route('**/api/me', route => route.fulfill({ json: answer }));
      await page.route(/\/api\/b\/[^/]+\/payment$/, route => route.fulfill({ json: answers ?? { payees: [], payment: { charge: null } } }));
      await visit(page, path);
      await page.waitForSelector('[data-stage-tab]');
      return { page, close };
    };

    it('a declined PayPal charge says PayPal declined it, and offers Replace PayPal', async () => {
      const { page, close } = await at(me([owed({ card_failed: true })], { pay: pay({ card: null, saved_paypal: true }) }), view({ payment: { state: 'owed', owed: { amount: 45, to: 'example-quill', since: day(2) }, charge: { state: 'declined', provider: 'paypal', words: 'PayPal declined the payment. Nothing was charged.' } } }));
      const banner = page.locator('[data-banner]');
      expect(await banner.innerText()).toContain('PayPal declined it.');
      expect(await banner.innerText()).not.toContain('card was declined');
      expect(await banner.getByRole('link', { name: 'Replace PayPal' }).count()).toBe(1);
      await close();
    });

    it('a running charge says Payment on its way, and no Pay button is on the page', async () => {
      const { page, close } = await at(me([owed()]), view({ payment: { state: 'owed', owed: { amount: 45, to: 'example-quill', since: day(2) }, charge: { state: 'charging', words: 'A charge has been started and has not finished.' } } }));
      expect(await page.locator('[data-banner]').innerText()).toContain('Payment on its way.');
      expect(await page.locator('[data-banner] a.btn').count()).toBe(0);
      expect(await page.getByRole('link', { name: /^Pay \$/ }).count()).toBe(0);
      await close();
    });

    it('a bank that wants the owner to authenticate offers Finish on Stripe', async () => {
      const { page, close } = await at(me([owed()]), view({ payment: { state: 'owed', owed: { amount: 45, to: 'example-quill', since: day(2) }, charge: { state: 'owner-must-authenticate', words: 'The card asks its owner to authenticate. Nothing has been charged.' } } }));
      expect(await page.locator('[data-banner]').innerText()).not.toContain('declined');
      expect(await page.getByRole('link', { name: 'Finish on Stripe' }).count()).toBe(1);
      await close();
    });

    it('a PayPal approval still to finish offers Continue on PayPal', async () => {
      const { page, close } = await at(me([owed()]), view({ paypal_action_url: 'https://www.paypal.com/checkoutnow?token=EXAMPLE' }));
      expect(await page.getByRole('link', { name: 'Continue on PayPal' }).getAttribute('href')).toBe('https://www.paypal.com/checkoutnow?token=EXAMPLE');
      await close();
    });

    it('with both saved and the solver taking neither, the line names both', async () => {
      const { page, close } = await at(me([owed()], { pay: pay({ saved_paypal: true }) }), view({ payees: [payee({ can_pay: false, can_pay_paypal: false })] }));
      // The line comes from the payment view, which loads after the page: wait for it rather than read too early.
      await page.locator('[data-banner] [data-line]').waitFor();
      expect(await page.locator('[data-banner]').innerText()).toContain('Not automatic: example-quill can’t take Stripe or PayPal.');
      await close();
    });

    it('with both saved and the solver taking one, there is no such line', async () => {
      const { page, close } = await at(me([owed()], { pay: pay({ saved_paypal: true }) }), view({ payees: [payee({ can_pay: false, can_pay_paypal: true })] }));
      expect(await page.locator('[data-banner]').innerText()).not.toContain('Not automatic');
      await close();
    });

    it('several to choose from: You owe one solver, and Choose', async () => {
      const { page, close } = await at(me([owed({ merged: null, merged_one_of: ['example-quill', 'example-fern'] })]), view({ payees: [] }));
      expect(await page.locator('[data-banner]').innerText()).toContain('You owe one solver');
      expect(await page.getByRole('link', { name: 'Choose' }).count()).toBe(1);
      await close();
    });

    it('more payments due below start on their own line', async () => {
      const { page, close } = await at(me([owed(), owed({ id: 'bt-due-2', created_at: day(1) }), owed({ id: 'bt-due-3', created_at: day(0.5) })]), view());
      const line = page.locator('[data-banner] [data-line]');
      expect(await line.innerText()).toBe('2 more payments due below.');
      expect(await line.evaluate(element => getComputedStyle(element).display)).toBe('block');
      await close();
    });

    it('a payment on its way: the banner says so and has no button', async () => {
      const { page, close } = await at(me([owed({ needs: 'coming' })]), view({ needs: 'coming', payment: { state: 'owed', owed: { amount: 45, to: 'example-quill', since: day(2) }, charge: { state: 'charging', words: 'Payment on its way.' } } }));
      await page.locator('[data-banner] [data-line]').waitFor();
      expect(await page.locator('[data-banner] [data-line]').innerText()).toBe('Payment on its way.');
      expect(await page.locator('[data-banner] .btn').count()).toBe(0);
      await close();
    });

    it('an empty stage shows $0 greyed, with None under it', async () => {
      const { page, close } = await at(me([]), null, '/me/#pay');
      const stage = page.locator('[data-stage-tab="due"]');
      expect(await stage.locator('.v').innerText()).toBe('$0');
      expect(await stage.locator('.v').evaluate(element => element.closest('.stage')!.classList.contains('z'))).toBe(true);
      expect(await stage.locator('.c').innerText()).toBe('None');
      await close();
    });

  });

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
      if (want === 'Owner') expect(await page.locator('#pay').innerText()).toContain('How you pay');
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
      await expect.poll(() => page.locator('main').innerText()).toContain('Omakase Box could not be reached. Next: reload this page.');
      expect(await page.locator('[role=tablist]').count()).toBe(0);
      await close();
    });

    it('an owner: what they owe, and automatic payment with its one maximum; nothing about ways an owner need not set up', async () => {
      const owed = { id: STATE_IDS.owed, title: 'Pay me', repository: 'example-org/ledger', issue_number: 4, created_at: new Date(NOW - 2 * 86400000).toISOString(), reward: 45, solutions: 1, stage: 'due', merged: 'example-quill', note: null, card_failed: false };
      const { page, close } = await open({ ...base, login: 'example-mara', you_owe: [debt(STATE_IDS.owed, 'Pay me', 45, 'example-quill', 'example-mara')], bounties: { list: [owed], more: false }, pay: pay({ card: 'visa ending 3155', ...automatic('on', 100) }) });
      expect(await selected(page)).toContain('Owner');
      expect(await page.locator('.id h1').innerText()).toBe('example-mara');
      const text = await page.locator('main').innerText();
      // PF21: what is owed is the Payment due stage, chosen when the page opens (it was the "You owe" figure).
      expect(await page.locator('[data-stage-tab][aria-pressed=true]').count()).toBe(0);
      expect(await page.locator(`[data-bounty="${STATE_IDS.owed}"]`).innerText()).toMatch(/Solved by example-quill[\s\S]*Payment due[\s\S]*\$45$/);
      expect(await page.locator('[data-wallet]').innerText()).toMatch(/Automatic payment[\s\S]*Only to solvers who take Stripe\./);
      expect(await page.locator('[data-max]').inputValue()).toBe('100');
      expect(await page.locator('main table[aria-label*="Repositories"]').count()).toBe(0);
      for (const absent of ['By hand', 'One click', 'Owed to you']) expect(text, absent).not.toContain(absent);
      expect(moneyClaims(text)).toEqual([]);
      await close();
    });

    it.each([
      ['connected', { connected: true, ready: true }, 'Connected'],
      ['checking', { connected: true, ready: false }, 'Checking'],
      ['needs more details', { connected: true, ready: false, needs: true }, 'Continue on Stripe'],
      ['not connected', { connected: false, ready: false }, 'Connect']
    ])('a solver whose Stripe is %s: each status follows what the board says', async (_name, solver, status) => {
      const { page, close } = await open({ ...base, login: 'example-quill', owed_to_you: [debt(STATE_IDS.owed, 'Pay me', 60, 'example-quill', 'example-mara')], solutions: { list: [{ id: STATE_IDS.owed, title: 'Pay me', repository: 'example-org/ledger', pull_number: 5, reward: 60, from: 'example-mara', stage: 'due', one_of: false }] }, methods: [{ kind: 'github-sponsors', value: 'https://github.com/sponsors/example-quill', visibility: 'everyone', link: true }], pay: pay({ solver }) });
      expect(await selected(page)).toContain('Solver');
      expect(await page.locator('.id h1').innerText()).toBe('example-quill');
      const stripe = page.locator('#stripe');
      // S7: connected is the green chip; while Stripe is checking the row says so and shows the neutral Checking chip, with no button;
      // when Stripe needs something the line says so with Continue on Stripe; nothing connected has Connect.
      if (status === 'Connected') expect(await stripe.locator('.chip.green').innerText()).toBe('Connected');
      else if (status === 'Checking') {
        expect(await stripe.innerText()).toContain('Stripe is checking your details.');
        expect(await stripe.locator('.chip', { hasText: 'Checking' }).count()).toBe(1);
        expect(await stripe.getByRole('button', { name: 'Continue on Stripe', exact: true }).count()).toBe(0);
      } else if (status === 'Continue on Stripe') {
        expect(await stripe.innerText()).toContain('Stripe needs a few more details.');
        expect(await stripe.getByRole('button', { name: 'Continue on Stripe', exact: true }).count()).toBe(1);
      } else expect(await stripe.getByRole('button', { name: 'Connect', exact: true }).count()).toBe(1);
      const text = await page.locator('main').innerText();
      expect(await page.locator('[data-solution-tab="due"]').innerText()).toMatch(/Owed to you\s+\$60/);
      expect(text).toMatch(/GitHub Sponsors\s+github\.com\/sponsors\/example-quill\s+Everyone/);
      expect(text).not.toContain('You owe');
      expect(moneyClaims(text)).toEqual([]);
      await close();
    });

    // 4d(i): the solver's banner, first that applies, and the Stripe disconnect window as drawn.
    const yesterday = new Date(Date.now() - 86400000).toISOString();
    const arrivedRow = { id: STATE_IDS.merged, title: 'Import fails on a BOM', amount: 45, from: 'example-rook', at: yesterday, by: 'example-rook', not_arrived: false, number: 10 };
    const paidRow = { id: STATE_IDS.merged, title: 'Import fails on a BOM', repository: 'example-rook/importer', pull_number: 10, reward: 45, from: 'example-rook', stage: 'paid', needs_confirm: true, paid_by: 'by hand', paid_at: yesterday };

    it('4d(i): "I got paid" opens one window: "Yes, I got paid" records it and the row reads Paid; "Not yet" only closes', async () => {
      const owedRow = { id: STATE_IDS.merged, title: 'Import fails on a BOM', repository: 'example-rook/importer', pull_number: 10, reward: 45, from: 'example-rook', stage: 'due', one_of: false, paid_by: null, paid_at: null };
      for (const [button, sends] of [['Not yet', false], ['Yes, I got paid', true]] as const) {
        const sent: any[] = [];
        const { page, close } = await open({ ...base, login: 'example-mara', solutions: { list: [owedRow] }, pay: pay(), paypal: { set_up: false, connected: false } }, '/me/#methods');
        await page.route(`**/api/b/${STATE_IDS.merged}/receipt`, route => { sent.push(route.request().postDataJSON()); return route.fulfill({ json: { ok: true } }); });
        await page.click(`[data-got-paid="${STATE_IDS.merged}"]`);
        const dialog = page.getByRole('dialog', { name: 'Did $45 arrive?' });
        await expect.poll(() => dialog.innerText()).toContain('From example-rook, for Import fails on a BOM.');
        await dialog.getByRole('button', { name: button, exact: true }).click();
        if (sends) {
          await expect.poll(() => page.locator(`[data-solution="${STATE_IDS.merged}"]`).getAttribute('data-stage')).toBe('paid');
          expect(sent).toEqual([{ says: 'received' }]);
        } else {
          await expect.poll(() => page.locator('dialog[open]').count()).toBe(0);
          expect(sent).toEqual([]);
          expect(await page.locator(`[data-got-paid="${STATE_IDS.merged}"]`).count()).toBe(1);
        }
        await close();
      }
    });

    it('4d(i): a solver owed money with no way to receive it is told to add one; with a way listed, no banner', async () => {
      const owed = debt(STATE_IDS.owed, 'Pay me', 20, 'example-mara', 'example-quill');
      const { page, close } = await open({ ...base, login: 'example-mara', owed_to_you: [owed], pay: pay({ solver: { connected: false, ready: false } }), paypal: { set_up: false, connected: false }, methods: [] }, '/me/#methods');
      expect(await page.locator('[data-banner="connect"]').innerText()).toMatch(/example-quill owes you[\s\S]*\$20[\s\S]*Add a way to get paid\./);
      await close();
      const listed = await open({ ...base, login: 'example-mara', owed_to_you: [owed], pay: pay({ solver: { connected: false, ready: false } }), paypal: { set_up: false, connected: false }, methods: [{ kind: 'github-sponsors', value: 'https://github.com/sponsors/example-mara', visibility: 'everyone', link: true }] }, '/me/#methods');
      expect(await listed.page.locator('[data-banner="connect"]').count()).toBe(0);
      await listed.close();
    });

    it('4d(i): disconnecting Stripe asks first, names what stops, and Keep changes nothing', async () => {
      const sent: string[] = [];
      const { page, close } = await open({ ...base, login: 'example-mara', pay: pay({ solver: { connected: true, ready: true } }), paypal: { set_up: false, connected: false } }, '/me/#methods');
      await page.route('**/api/me/stripe/disconnect', route => { sent.push('disconnect'); return route.fulfill({ json: { pay: pay({ solver: { connected: false, ready: false } }) } }); });
      await page.getByRole('button', { name: 'More for Stripe' }).click();
      await page.locator('#stripe').getByRole('button', { name: 'Disconnect', exact: true }).click();
      const window = page.getByRole('dialog', { name: 'Disconnect Stripe?' });
      expect(await window.innerText()).toContain('Automatic payments can’t reach you there.');
      await window.getByRole('button', { name: 'Keep', exact: true }).click();
      expect(sent).toEqual([]);
      await page.locator('#stripe').getByRole('button', { name: 'Disconnect', exact: true }).click();
      await page.getByRole('dialog', { name: 'Disconnect Stripe?' }).getByRole('button', { name: 'Disconnect', exact: true }).click();
      await expect.poll(() => page.locator('#stripe').getByRole('button', { name: 'Connect', exact: true }).count()).toBe(1);
      expect(sent).toEqual(['disconnect']);
      await close();
    });

    it('both roles: the one owing opens, the other shows its count, and arrows switch', async () => {
      const both = { ...base, login: 'example-rook', you_owe: [debt(STATE_IDS.owed, 'Pay me', 30, 'example-fern', 'example-rook')], owed_to_you: [debt(STATE_IDS.merged, 'Paid to me', 45, 'example-rook', 'example-mara')], pay: pay() };
      const { page, close } = await open(both);
      expect(await selected(page)).toContain('Owner');
      expect(await page.locator('[data-waiting]').count()).toBe(0);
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
    ] as const)('PF59: back from saving %s, the page says Saving… and then the wallet, with automatic payment on at the maximum in force', async (name, path, route, sentFirst) => {
      const { page, close } = await fresh();
      let current: object = pay({ paypal_set_up: true });
      const sent: any[] = [];
      let release = () => {};
      const held = new Promise<void>(resolve => { release = resolve; });
      await page.route('**/api/me', r => r.fulfill({ json: { ...base, login: 'example-mara', pay: current } }));
      // Restated (return flow): nothing is asked on return; the board keeps the maximum in force and turns automatic payment on.
      await page.route(route, async r => {
        sent.push(r.request().postDataJSON());
        await held;
        current = pay({ paypal_set_up: true, ...(name === 'PayPal' ? { saved_paypal: true } : { card: 'visa ending 3155' }), ...automatic('on', 100000) });
        return r.fulfill({ json: { saved: true, pay: current } });
      });
      await visit(page, path);
      await expect.poll(() => page.getByText('Saving…', { exact: true }).count()).toBe(1);
      release();
      await expect.poll(() => page.locator('[data-tog]').getAttribute('aria-checked')).toBe('true');
      expect(sent).toEqual([sentFirst]);
      expect(await page.getByText('One thing left', { exact: false }).count()).toBe(0);
      expect(await page.locator('[data-max]').inputValue()).toBe('100000');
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
        const box = page.locator('[data-wallet]');
        await expect.poll(() => page.locator('[data-max]').inputValue()).toBe('50');
        await page.screenshot({ path: join(SHOTS, `pf59-on-${width}.png`), fullPage: true });
        await page.locator('[data-max]').fill('75');
        expect(await box.innerText()).toContain('Above this, not listed.');
        await box.getByRole('button', { name: 'Save', exact: true }).click();
        await expect.poll(() => page.locator('[data-max]').inputValue()).toBe('75');
        await box.getByRole('switch', { name: 'Automatic payment' }).click();
        await expect.poll(() => box.locator('[data-tog]').getAttribute('aria-checked')).toBe('false');
        await page.screenshot({ path: join(SHOTS, `pf59-off-${width}.png`), fullPage: true });
        await box.getByRole('switch', { name: 'Automatic payment' }).click();
        await expect.poll(() => box.locator('[data-tog]').getAttribute('aria-checked')).toBe('true');
        expect(sent).toEqual([{ maximum: 75 }, { automatic: false }, { automatic: true, maximum: 75 }]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await close();
      }
    });


    it('PF59: a saved method that is off shows the maximum in force, and says you pay each time', async () => {
      const { page, close } = await open({ ...base, login: 'example-mara', pay: pay({ card: 'visa ending 3155', ...automatic('off', 100000) }) }, '/me/#pay');
      const box = page.locator('[data-wallet][data-saved="1"]');
      expect(await box.locator('[data-tog]').getAttribute('aria-checked')).toBe('false');
      expect(await box.locator('[data-max]').inputValue()).toBe('100000');
      expect(await box.innerText()).toContain('You pay each time.');
      await page.screenshot({ path: join(SHOTS, 'pf59-off-saved.png'), fullPage: true });
      await close();
    });

    it('How you pay: the maximum is never empty, types digits only, and Escape or an empty field puts the saved number back', async () => {
      const { page, close } = await open({ ...base, login: 'example-mara', pay: pay({ card: 'visa ending 3155', ...automatic('on', 50) }) }, '/me/#pay');
      const field = page.locator('[data-wallet] [data-max]');
      await field.click();
      expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('50');
      await field.pressSequentially('0a7');
      expect(await field.inputValue()).toBe('7');
      await field.press('Escape');
      expect(await field.inputValue()).toBe('50');
      await field.fill('');
      await field.blur();
      expect(await field.inputValue()).toBe('50');
      await close();
    });

    it('How you pay: a card shows its brand, a card with no label says only Saved with Stripe, and a provider with no keys is not shown', async () => {
      const first = await open({ ...base, login: 'example-mara', pay: pay({ card: 'visa ending 4242', ...automatic('on', 50) }) }, '/me/#pay');
      expect(await first.page.locator('[data-wallet]').innerText()).toContain('Visa, saved with Stripe');
      expect(await first.page.locator('[data-wallet]').innerText()).toContain('•••• 4242');
      await first.close();
      const bare = await open({ ...base, login: 'example-mara', pay: pay({ card: 'a saved card', ...automatic('on', 50) }) }, '/me/#pay');
      expect(await bare.page.locator('[data-wallet]').innerText()).toContain('Saved with Stripe');
      expect(await bare.page.locator('[data-wallet]').innerText()).not.toContain(', saved with Stripe');
      await bare.close();
      const none = await open({ ...base, login: 'example-mara', pay: pay({ stripe_set_up: false, paypal_set_up: false, ...automatic('none', 100000) }) }, '/me/#pay');
      const wallet = none.page.locator('[data-wallet]');
      expect(await wallet.locator('[data-add]').count()).toBe(0);
      expect(await wallet.getByRole('button', { name: /Add (Stripe|PayPal)/ }).count()).toBe(0);
      expect(await wallet.innerText()).not.toContain('No backup');
      await none.close();
    });

    it('How you pay: with both saved, the card behind is a button that makes it the one in use', async () => {
      const both = { card: 'visa ending 3155', saved_paypal: true, ...automatic('on', 50) };
      const { page, close } = await open({ ...base, login: 'example-mara', pay: pay({ ...both, rail_choice: { account_rail: 'stripe', fallback: true, saved_rails: ['stripe', 'paypal'] } }) }, '/me/#pay');
      const sent: any[] = [];
      await page.route('**/api/me/payment-rail', r => { sent.push(r.request().postDataJSON()); return r.fulfill({ json: { pay: pay({ ...both, rail_choice: { account_rail: 'paypal', fallback: true, saved_rails: ['stripe', 'paypal'] } }) } }); });
      // The card behind peeks out above the front one: the click is on that strip, as a person makes it.
      await page.getByRole('button', { name: 'Use PayPal', exact: true }).click({ position: { x: 60, y: 12 } });
      await expect.poll(() => sent.length).toBe(1);
      expect(sent[0]).toEqual({ rail: 'paypal', fallback: true });
      await close();
    });

    it('PF59: a bounty above the maximum says why beside what is owed', async () => {
      const { page, close } = await fresh();
      const original = await (await fetch(`${board.url}/api/b/${STATE_IDS.owed}/payment`)).json() as any;
      const words = CHARGE_WORDS['refused-over-limit'];
      await page.route(`**/api/b/${STATE_IDS.owed}/payment`, r => r.fulfill({ json: { ...original, role: 'owner', payment: { ...original.payment, charge: { state: 'refused-over-limit', words, at: new Date(NOW).toISOString() } } } }));
      await visit(page, `/b/${STATE_IDS.owed}/`);
      await expect.poll(() => page.locator('[data-charge-why]').count()).toBe(1);
      // Restated (3c): the note is chosen by charge.state, short ("Above your maximum."); charge.words is no longer shown.
      expect(await page.locator('[data-charge-why]').innerText()).toBe('Above your maximum.');
      expect(await page.locator('[data-payment]').innerText()).toContain('You owe');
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
      const box = page.locator('[data-wallet]');
      await expect.poll(() => box.innerText()).toContain('Saved with PayPal');
      expect(await box.innerText()).not.toMatch(/Save a card/);
      await box.getByRole('button', { name: 'Remove', exact: true }).click();
      await page.locator('dialog[open]').getByRole('button', { name: 'Keep', exact: true }).click();
      expect(sent).toEqual([]);
      await page.screenshot({ path: join(SHOTS, 'pf52-paypal-owner.png'), fullPage: true });
      await box.getByRole('button', { name: 'Remove', exact: true }).click();
      await page.locator('dialog[open]').getByRole('button', { name: 'Remove', exact: true }).click();
      await expect.poll(() => page.locator('main').innerText()).toContain('Add a way to pay first.');
      expect(sent).toEqual(['remove']);
      await page.getByRole('tab', { name: /Solver/ }).click();
      // Restated (4d(i)): the solver's PayPal line shows the connection; the On merge sentence is gone.
      await expect.poll(() => page.locator('#paypal').innerText()).toContain('Connected');
      await page.screenshot({ path: join(SHOTS, 'pf52-paypal-solver.png'), fullPage: true });
      await close();
    });

    it.each(['stripe-first', 'paypal-first'])('PF52: with both saved, Pay with picks the default rail by one click: %s', async order => {
      const { page, close } = await fresh();
      const on = automatic('on', 50);
      let current = pay(order === 'stripe-first' ? { card: 'visa ending 3155', ...on } : { saved_paypal: true, ...on });
      const sent: unknown[] = [];
      const both = () => { current = pay({ card: 'visa ending 3155', saved_paypal: true, ...on, rail_choice: { saved_rails: ['stripe', 'paypal'], account_rail: order === 'stripe-first' ? 'stripe' : 'paypal', fallback: false } }); };
      await page.route('**/api/me', route => route.fulfill({ json: { ...base, login: 'example-mara', pay: current } }));
      // The maximum already set covers a second method: nothing more is asked (PF59).
      for (const saved of ['**/api/me/card/saved', '**/api/me/paypal/vault/saved']) await page.route(saved, route => { both(); return route.fulfill({ json: { saved: true, pay: current } }); });
      await page.route('**/setup/finish/', route => route.fulfill({ status: 302, headers: { location: '/me/#pay' } }));
      await page.route('**/api/me/payment-rail', route => { sent.push(route.request().postDataJSON()); return route.fulfill({ json: { pay: current } }); });
      await visit(page, order === 'stripe-first' ? '/me/?approval_token=SETUP1#pay' : '/me/?card=cs_second#pay');
      await page.waitForSelector('[data-wallet][data-saved="12"]');
      expect(await page.locator('[data-pwt]').innerText()).toContain('if the solver can’t take');
      expect(sent).toEqual([]);
      const rail = order === 'stripe-first' ? 'paypal' : 'stripe';
      await page.locator(`[data-pw="${rail === 'stripe' ? 1 : 2}"]`).click();
      await expect.poll(() => sent).toEqual([{ rail, fallback: false }]);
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
      // Restated (4b): the drawn window has the solver, the amount, the title and one dark button; no sentence.
      await expect.poll(() => window.getByRole('link', { name: 'Continue on PayPal' }).count()).toBe(1);
      expect(await window.getByRole('link', { name: 'Continue on PayPal' }).getAttribute('href')).toBe(action);
      expect(await window.innerText()).not.toContain('Authenticate');
      await page.screenshot({ path: join(SHOTS, 'pf52-paypal-action.png'), fullPage: true });
      await close();
    });

    // PF20, the owner: removing the card is the page's one destructive action, so it sits on the card and is said in full first.
    it('removing the card asks first, names what stops, and Keep changes nothing', async () => {
      const card = { card: 'visa ending 3155', ...automatic('on', 75) };
      const { page, close } = await open({ ...base, login: 'example-mara', pay: pay(card) }, '/me/#pay');
      const sent: unknown[] = [];
      await page.route('**/api/me/pay', route => { sent.push(route.request().postDataJSON()); return route.fulfill({ json: { pay: pay() } }); });
      const remove = page.locator('[data-rm]');
      expect(await remove.count()).toBe(1);
      await remove.click();
      const dialog = page.locator('dialog[open]');
      expect(await dialog.getAttribute('aria-label')).toBe('Remove Stripe?');
      expect(await dialog.innerText()).toMatch(/Remove Stripe\?[\s\S]*Automatic payment stops\./);
      await dialog.getByRole('button', { name: 'Keep', exact: true }).click();
      await expect.poll(() => page.locator('dialog[open]').count()).toBe(0);
      expect(sent).toEqual([]);
      await remove.click();
      await page.locator('dialog[open]').getByRole('button', { name: 'Remove', exact: true }).click();
      await expect.poll(() => sent).toEqual([{ remove_card: true }]);
      await close();
    });

    it('4d(ii): Other ways are drawn: the kind icon, the address without https://, who sees it; with none, only the Add a way button', async () => {
      const { page, close } = await open({ ...base, login: 'example-mara', pay: pay(), paypal: { set_up: false, connected: false }, methods: [{ kind: 'github-sponsors', value: 'https://github.com/sponsors/example-mara', visibility: 'everyone', link: true }] }, '/me/#methods');
      expect(await page.locator('#other-ways .ln').first().innerText()).toMatch(/GitHub Sponsors\s+github\.com\/sponsors\/example-mara\s+Everyone/);
      expect(await page.locator('#other-ways').innerText()).not.toContain('No links yet');
      expect(await page.locator('#other-ways button.addb').innerText()).toBe('Add a way');
      await close();
      const none = await open({ ...base, login: 'example-mara', pay: pay(), paypal: { set_up: false, connected: false }, methods: [] }, '/me/#methods');
      expect(await none.page.locator('#other-ways').innerText()).not.toContain('No links yet');
      expect(await none.page.locator('#other-ways .ln').count()).toBe(0);
      await none.close();
    });

    it('4d(ii): one dialog adds or edits a way; editing shows its address and who sees it, and Remove sits under Save', async () => {
      const { page, close } = await open({ ...base, login: 'example-mara', pay: pay(), paypal: { set_up: false, connected: false }, methods: [{ kind: 'wise-email', value: 'mara@example.com', visibility: 'owner-only', link: false }] }, '/me/#methods');
      await page.locator('#other-ways button[aria-label="Edit Wise"]').click();
      const dialog = page.locator('dialog[open]');
      expect(await dialog.getByRole('heading', { name: 'Edit a way to be paid' }).count()).toBe(1);
      expect(await dialog.locator('#way-value').inputValue()).toBe('mara@example.com');
      expect(await dialog.locator('.seg button[aria-pressed="true"]').innerText()).toBe('Only who owes you');
      expect(await dialog.getByRole('button', { name: 'Remove', exact: true }).count()).toBe(1);
      await page.keyboard.press('Escape');
      await page.locator('#other-ways button.addb').click();
      expect(await page.locator('dialog[open] h2').innerText()).toBe('Add a way to be paid');
      expect(await page.locator('dialog[open] button[aria-pressed="true"]:has-text("Wise")').count()).toBe(1);
      expect(await page.locator('dialog[open] button:has-text("Remove")').count()).toBe(0);
      await close();
    });

    it('4d(ii): Connect asks the country in its own window; an empty solver page is one card with Browse bounties and no count', async () => {
      const { page, close } = await open({ ...base, login: 'example-mara', pay: pay({ solver: { connected: false, ready: false } }), paypal: { set_up: false, connected: false }, methods: [] }, '/me/#methods');
      await page.locator('#stripe').getByRole('button', { name: 'Connect', exact: true }).click();
      const window = page.getByRole('dialog', { name: 'Connect Stripe' });
      expect(await window.innerText()).toContain('Country of your bank account');
      expect(await window.getByRole('button', { name: 'Continue to Stripe', exact: true }).count()).toBe(1);
      expect(await window.getByRole('button', { name: 'Not in the list? Use another way.', exact: true }).count()).toBe(1);
      await window.getByRole('button', { name: 'Close', exact: true }).click();
      expect(await page.locator('[data-no-solutions]').innerText()).toMatch(/No solutions yet\s+Browse bounties/);
      expect(await page.locator('[data-no-solutions]').innerText()).not.toContain('When you open');
      expect(await page.locator('#owed-to-you .n').count()).toBe(0);
      await close();
    });

    it('the account menu holds sign-out; the add dialog opens and closes by keyboard; a phone holds it all', async () => {
      const me = { ...base, login: 'example-quill', pay: pay() };
      const { page, close } = await open(me);
      expect(await page.locator('.id').innerText()).toMatch(/Sign out/);
      // Restated (fix 3): Sign out opens a menu with This device and All devices.
      await page.getByRole('button', { name: 'Sign out', exact: true }).click();
      expect(await page.getByRole('menuitem', { name: 'All devices', exact: true }).count()).toBe(1);
      await page.locator('button.addb').focus();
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
    // Restated (4d(ii)): the country is asked in the Connect Stripe window.
    await page.locator('#stripe').getByRole('button', { name: 'Connect', exact: true }).click();
    await page.locator('dialog[open] select[name=country]').waitFor();
    const picker = await page.locator('dialog[open] select[name=country] option').allTextContents();
    expect(picker).toEqual(names);
    await close();
  });

  it('PF51: / without scripts links to /start/ and /board/', async () => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    const response = await page.goto(`${board.url}/`);
    expect(response?.status()).toBe(200);
    const links = await page.locator('main a').evaluateAll(elements => elements.map(a => a.getAttribute('href')));
    expect(links).toContain('/start/');
    expect(links).toContain('/board/');
    await context.close();
  });

  it('PF49: the board exposes its JSON feed in the head, without running JavaScript', async () => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    try {
      const page = await context.newPage();
      await page.goto(`${board.url}/board/`);
      expect(await page.locator('head link[rel="alternate"][type="application/json"]').getAttribute('href')).toBe('/bounties.json');
      const html = readFileSync(join(OUT, 'board', 'index.html'), 'utf8');
      expect(html).toMatch(/<link[^>]*rel="alternate"[^>]*type="application\/json"[^>]*href="\/bounties\.json"/);
    } finally { await context.close(); }
  });

  it('the front page does not move at all when motion is reduced', async () => {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const still = await context.newPage();
    await still.goto(`${board.url}/`);
    expect(await still.evaluate(() => document.getAnimations().length)).toBe(0);
    // The final frame of the scene: all three solvers answered, one accepted and paid.
    expect(await still.locator('.scene').getAttribute('class')).toContain('s5');
    expect(await still.locator('.scene').getByText('Accepted').isVisible()).toBe(true);
    expect(await still.locator('.scene').getByText('+$45').isVisible()).toBe(true);
    await context.close();
    const moving = await fresh();
    await moving.page.goto(`${board.url}/`);
    const iterations = await moving.page.evaluate(() => document.getAnimations().map(a => a.effect?.getTiming().iterations));
    expect(iterations.length).toBeGreaterThan(0);
    await moving.close();
  }, 30000);

  // Host-only (K50): on macOS the arrow key on a closed select opens its menu instead of changing the value, so the
  // change never reaches the address (the first hosted macOS run: this step, after the Tab and focus-ring steps had
  // passed, timed out at 30 s). Inferred from that timeout, not observed. Windows and Linux run it.
  it('keyboard: a sort button is reachable and Enter changes the sort', async () => {
    const { page, close } = await fresh();
    await visit(page, '/board/');
    await page.getByRole('group', { name: 'Sort' }).getByRole('button', { name: 'Highest reward' }).focus();
    await page.keyboard.press('Enter');
    await page.waitForURL(/sort=reward/);
    await close();
  });

  it('no page the tests opened broke the security policy', () => {
    expect(violations).toEqual([]);
  });
});