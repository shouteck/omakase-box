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

  it('terms repository links are URLs in the server-rendered HTML, not client functions', () => {
    const html = readFileSync(join(OUT, 'terms/index.html'), 'utf8');
    expect(html).toContain('href="https://github.com/shouteck/omakase-box/issues"');
    expect(html).toContain('href="https://github.com/shouteck/omakase-box/blob/master/LICENSE"');
    expect(html).not.toMatch(/href="[^"]*function\s*\(/);
    expect(html).toMatch(/<footer\b[\s\S]*?href="https:\/\/github\.com\/shouteck\/omakase-box"/);
  });

  it('PF40: every built page carries the mark and one product name', async () => {
    const { page, close } = await fresh();
    try {
      for (const path of pf40Pages) {
        await visit(page, path);
        const first = page.locator('nav[aria-label="Site"] a').first();
        expect(await first.innerText(), path).toBe('omakase-box');
        expect(await first.locator('svg').count(), path).toBe(1);
      }
    } finally { await close(); }
  });

  it('PF40: every bar has exactly one separate Get started action', async () => {
    const { page, close } = await fresh();
    try {
      for (const path of pf40Pages) {
        await visit(page, path);
        const action = page.locator('nav[aria-label="Site"] [data-nav-action]');
        expect(await action.count(), path).toBe(1);
        expect(await action.getAttribute('href')).toBe('/how/');
        expect(await action.innerText()).toBe('Get started');
        expect(await action.getAttribute('data-primary')).toBeNull();
      }
    } finally { await close(); }
  });

  it('PF40: phone navigation exposes all four links but not GitHub', async () => {
    const { page, close } = await fresh({ width: 390 });
    try {
      await visit(page, '/');
      const nav = page.locator('nav[aria-label="Site"]');
      for (const name of ['Board', 'How it works', 'For agents', 'Your page']) expect(await nav.getByRole('link', { name, exact: true }).isVisible(), name).toBe(true);
      expect(await nav.getByRole('link', { name: 'GitHub', exact: true }).isVisible()).toBe(false);
    } finally { await close(); }
  });

  it('PF40: front and board fit a 390 pixel phone', async () => {
    const { page, close } = await fresh({ width: 390 });
    try {
      for (const path of ['/', '/board/']) {
        await visit(page, path);
        expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(390);
      }
    } finally { await close(); }
  });

  it('PF40: browser titles use the product name', async () => {
    const { page, close } = await fresh();
    try {
      await visit(page, '/');
      expect(await page.title()).toBe('omakase-box');
      await visit(page, '/how/');
      expect(await page.title()).toMatch(/, omakase-box$/);
    } finally { await close(); }
  });

  it('PF40: no built HTML carries the exact former capitalized name', () => {
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const file = join(dir, name);
        if (statSync(file).isDirectory()) walk(file);
        else if (name.endsWith('.html')) expect(readFileSync(file, 'utf8').includes('Open bounty board'), file).toBe(false);
      }
    };
    walk(OUT);
  });

  it('the board lists the seeded bounties with their card facts, and says whose words the titles are', async () => {
    const { page, close } = await fresh();
    await visit(page, '/board/?repository=example-tidepool/ledger-lite&query=Import');
    const card = page.locator('main ul li').first();
    await expect.poll(() => card.innerText()).toContain('Import fails on a BOM');
    const text = await card.innerText();
    expect(text).toContain('$45');
    expect(text).toContain('example-tidepool/ledger-lite · TypeScript · 4 days old · 2 solutions waiting');
    expect(text).toContain('example-mara: ');
    expect(text).toMatch(/\d merged · \d paid, the owner or provider's word · \d received, the solvers' word/);
    expect(await page.locator('main').innerText()).toContain(`Titles are the posters' own words.`);
    await visit(page, '/board/?repository=example-org/repo-1&query=Add thing 1');
    await expect.poll(() => card.innerText()).toContain('poster-1: no payment history yet.');
    await close();
  });

  it('filters and paging work from the page, and the address keeps them', async () => {
    const { page, close } = await fresh();
    await visit(page, '/board/');
    await expect.poll(() => page.locator('main').innerText()).toContain('open bounties.');
    await page.selectOption('select[name=language]', 'Rust');
    await page.waitForURL(/language=Rust/);
    await expect.poll(() => page.locator('main [aria-live]').innerText()).toMatch(/^30 of \d+ open bounties match\./);
    expect(await page.locator('main ul li').count()).toBe(20);
    await page.click('text=Next page');
    await page.waitForURL(/page=2/);
    await expect.poll(() => page.locator('main ul li').count()).toBe(10);
    expect(await page.inputValue('select[name=language]')).toBe('Rust');
    await close();
  });

  it('PF41: with bounties seeded, the board shows no sample and no empty message', async () => {
    const { page, close } = await fresh();
    await visit(page, '/board/');
    await expect.poll(() => page.locator('main ul li').count()).toBe(20);
    expect(await page.locator('[data-example]').count()).toBe(0);
    expect(await page.locator('main').innerText()).not.toContain('No open bounties yet.');
    await close();
  });

  it('PF41: filters that match nothing on a board with bounties keep their own message, with no sample', async () => {
    const { page, close } = await fresh();
    await visit(page, '/board/?query=zzz-nothing');
    await expect.poll(() => page.locator('main').innerText()).toContain('No open bounty matches these filters.');
    expect(await page.locator('main').innerText()).not.toContain('No open bounties yet.');
    expect(await page.locator('[data-example]').count()).toBe(0);
    await close();
  });

  it('no match names its next step, and the step works', async () => {
    const { page, close } = await fresh();
    await visit(page, '/board/?query=zzz-nothing');
    await expect.poll(() => page.locator('main').innerText()).toContain('No open bounty matches these filters.');
    await page.click('main >> text=clear the filters');
    await expect.poll(() => page.locator('main ul li').count()).toBe(20);
    await close();
  });

  it('renders the poster\'s HTML and script as text, never executed', async () => {
    const { page, close } = await fresh();
    let dialog = false;
    page.on('dialog', d => { dialog = true; void d.dismiss(); });
    for (const path of ['/board/?query=Hostile', `/b/${STATE_IDS.hostile}/`]) {
      await visit(page, path);
      await expect.poll(() => page.locator('main').innerText()).toContain('<img src=x onerror=');
      expect(await page.locator('main img').count()).toBe(0);
      expect(await page.locator('main script').count()).toBe(0);
      expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
    }
    expect(await page.locator('blockquote').innerText()).toContain('<script>window.__pwned=1</script>');
    expect(dialog).toBe(false);
    await close();
  });

  it.each([
    ['open', STATE_IDS.open, ['Open. No solution yet.', 'How to answer', 'When a solution is merged, its author is owed $45 by the owner, paid directly.', 'The owner said yes to this bounty before it was posted.', 'Source: the project\'s record on GitHub.'], 1],
    ['solutions waiting', STATE_IDS.waiting, ['Open. Solutions are waiting for the owner.', 'Pull request #61 by example-fern: open', 'Pull request #62 by example-quill: open', 'it does not judge or rank them'], 1],
    ['merged', STATE_IDS.merged, ['Merged: pull request #64 by example-quill', 'Pull request #63 by example-fern: open', 'Pull request #64 by example-quill: merged', 'recorded paid: $45 (the owner\'s word)'], 0],
    ['more than one merged', STATE_IDS.moreThanOne, ['GitHub marks more than one pull request merged: #65 by example-fern and #66 by example-rook.', 'the owner decides whom to pay'], 0],
    ['closed without a merge', STATE_IDS.closed, ['Closed without a merge on', 'Nothing is owed.', 'closed without a merge. Source: GitHub.'], 0],
    ['no reward', STATE_IDS.noReward, ['No reward is stated, so nothing is owed.'], 1]
  ])('a bounty page in state: %s', async (_name, id, phrases, open) => {
    const { page, close } = await fresh();
    await visit(page, `/b/${id}/`);
    await page.waitForSelector('#history');
    // textContent: terms and history wait behind a disclosure, and are still on the page.
    for (const phrase of phrases) await expect.poll(() => page.locator('main').textContent()).toContain(phrase);
    const text = (await page.locator('main').textContent())!;
    expect(text).toContain('The poster\'s words (example-mara), from the GitHub issue');
    // PF31 (owner, 4 November 2026): no bounty-branch button; one outlined way to the issue on every bounty, and How to
    // answer, naming the branch, only while the bounty is open to answers.
    expect(await page.locator('[data-primary]').count()).toBe(0);
    expect(await page.locator('[data-issue]').count()).toBe(1);
    expect(moneyClaims(text)).toEqual([]);
    expect(text.includes(`box-bounty/${id}`)).toBe(true);
    expect(text.includes('How to answer')).toBe(open === 1);
    await close();
  });

  it('an owner can record an off-board payment from Your page when the solver has no listed or connected way to be paid', async () => {
    board.standin.signInAs = { id: 7100, login: 'example-mara' };
    const { page, close } = await fresh();
    try {
      await visit(page, '/me/');
      await page.click('[data-primary]');
      await page.waitForSelector('[role=tablist]');
      await page.click(`[data-pay-row="${STATE_IDS.owed}"]:visible`);
      const dialog = page.getByRole('dialog', { name: 'Pay example-quill' });
      await expect.poll(() => dialog.innerText()).toContain('has not connected an account or listed a way to be paid');
      expect(await dialog.locator('[data-way]').count()).toBe(0);
      expect(await dialog.getByRole('button', { name: /with (Stripe|PayPal)/ }).count()).toBe(0);

      const [recorded] = await Promise.all([
        page.waitForResponse(response => response.request().method() === 'POST' && response.url() === `${board.url}/api/b/${STATE_IDS.owed}/paid`),
        dialog.getByRole('button', { name: "I've paid $45", exact: true }).click({ timeout: 2000 })
      ]);
      expect(recorded.status()).toBe(200);
      await expect.poll(() => dialog.innerText()).toContain('Recorded: you paid example-quill $45');
      await dialog.getByRole('button', { name: 'Done' }).click();
      await page.getByRole('tab', { name: /^Paid/ }).click();
      await expect.poll(() => page.getByRole('link', { name: 'Duplicate rows after a retry' }).isVisible()).toBe(true);
    } finally {
      await close();
      await board.env.DB.prepare('DELETE FROM paid_clicks WHERE bounty_id = ?').bind(STATE_IDS.owed).run();
    }
  });

  it('a solver signs in and lists a method in two steps, an owner-only one reaches only the owner it is owed by, and a page never holds it signed out', async () => {
    const secret = 'browser-sentinel@example.com';
    const standin = board.standin;
    standin.signInAs = { id: 7001, login: 'example-quill' };
    const solver = await fresh();
    await visit(solver.page, '/me/');
    await solver.page.click('[data-primary]');
    await solver.page.waitForSelector('[role=tablist]');
    expect(await solver.page.locator('[data-account] summary').getAttribute('aria-label')).toBe('Account: example-quill');
    // PF19: adding a way to be paid is a dialog on the solver's side.
    await solver.page.click('button[role=tab]:has-text("Solver")');
    await solver.page.click('text=+ Add a way to be paid');
    await solver.page.waitForSelector('dialog[open] input[name=kind]');
    // A wrong shape is refused where it was typed, with its next step.
    await solver.page.fill('input[name=value]', 'https://evil.example/paypal');
    await solver.page.click('dialog button[type=submit]');
    await expect.poll(() => solver.page.locator('dialog [role=status]').innerText()).toBe('That is not a PayPal.me. Next: paste a link that starts with https://paypal.me/');
    await solver.page.fill('input[name=value]', 'https://paypal.me/examplequill');
    await solver.page.click('dialog button[type=submit]');
    await expect.poll(() => solver.page.locator('main').innerText()).toContain('https://paypal.me/examplequill · Seen by: Everyone');
    // Choosing the email preselects "only an owner who owes me".
    await solver.page.click('text=+ Add a way to be paid');
    await solver.page.check('dialog[open] input[name=kind][value=wise-email]');
    expect(await solver.page.isChecked('input[value=owner-only]')).toBe(true);
    await solver.page.fill('input[name=value]', secret);
    await solver.page.click('dialog button[type=submit]');
    await expect.poll(() => solver.page.locator('main').innerText()).toContain(secret);

    const bodies: string[] = [];
    const stranger = await fresh();
    stranger.page.on('response', async response => { try { bodies.push(await response.text()); } catch { /* a redirect has no body */ } });
    await visit(stranger.page, `/b/${STATE_IDS.owed}/`);
    await stranger.page.click('[data-payment-details] summary');
    await expect.poll(() => stranger.page.locator('main').innerText()).toContain('https://paypal.me/examplequill');
    expect(await stranger.page.locator('main').innerText()).not.toContain('Pay the author directly');
    expect(await stranger.page.locator('main a[href="https://paypal.me/examplequill"]').getAttribute('rel')).toContain('nofollow');
    expect(bodies.join('\n')).not.toContain(secret);
    await stranger.close();

    standin.signInAs = { id: 7100, login: 'example-mara' };
    const owner = await fresh();
    await visit(owner.page, '/me/');
    await owner.page.click('[data-primary]');
    await owner.page.waitForSelector('[role=tablist]');
    await visit(owner.page, `/b/${STATE_IDS.owed}/`);
    await owner.page.click('[data-payment-details] summary');
    await expect.poll(() => owner.page.locator('main').innerText()).toContain(secret);
    expect(await owner.page.locator('main').innerText()).toContain('Pay the author directly, by a method they listed.');
    // PF70: the owner's and solver's pages are gone; the owner-only method stays off another of their bounties.
    await visit(owner.page, `/b/${STATE_IDS.open}/`);
    expect(await owner.page.locator('main').innerText()).not.toContain(secret);
    await owner.close();

    // Sign-out from the page: the owner-only method is gone for that browser.
    await solver.page.click('[data-account] summary');
    await solver.page.click('text=Sign out');
    await expect.poll(() => solver.page.locator('[data-primary]').innerText()).toBe('Sign in with GitHub');
    expect(await solver.page.locator('main').innerText()).not.toContain(secret);
    await solver.close();
  });

  it('an owner records a payment in the window, the payee confirms it: each word attributed, on the page, to a stranger too', async () => {
    const signedIn = async (id: number, login: string) => {
      board.standin.signInAs = { id, login };
      const person = await fresh();
      await visit(person.page, '/me/');
      await person.page.click('[data-primary]');
      await person.page.waitForSelector('[role=tablist]');
      await visit(person.page, `/b/${STATE_IDS.owed}/`);
      return person;
    };
    const says = (person: { page: Page }) => person.page.locator('main').innerText();
    const details = async (person: { page: Page }) => { await person.page.click('[data-payment-details] summary'); };
    const stranger = await fresh();
    await visit(stranger.page, `/b/${STATE_IDS.owed}/`);
    await expect.poll(() => says(stranger)).toContain('Owed to example-quill since');
    await details(stranger);
    expect(await says(stranger)).toContain('Owed to example-quill: $45, since');
    expect(await says(stranger)).toContain('Source: GitHub records pull request #68 merged.');
    expect(await says(stranger)).toContain('Not recorded paid by example-mara.');
    expect(await stranger.page.locator('[data-pay]').count()).toBe(0);

    const payee = await signedIn(7001, 'example-quill');
    await expect.poll(() => says(payee)).toContain('Owed to example-quill');
    expect(await payee.page.locator('[data-pay]').count()).toBe(0);

    const owner = await signedIn(7100, 'example-mara');
    // Delay one successful write past expect.poll's 1 s budget: the test must wait for the POST, not race it.
    await owner.page.route('**/paid', async route => {
      const response = await route.fetch();
      await new Promise(resolve => setTimeout(resolve, 1200));
      await route.fulfill({ response });
    }, { times: 1 });
    await owner.page.click('[data-pay]');
    const recorded = owner.page.waitForResponse(response => response.request().method() === 'POST' && response.url() === `${board.url}/api/b/${STATE_IDS.owed}/paid`);
    await owner.page.click('[data-pay-window] [data-window-action]:has-text("I\'ve paid $45")');
    expect((await recorded).status()).toBe(200);
    await expect.poll(() => owner.page.locator('[data-pay-window]').innerText()).toContain('Recorded: you paid example-quill $45');
    await owner.page.click('[data-pay-window] [aria-label=Close]');
    await expect.poll(() => says(owner)).toContain('Recorded paid by you');
    await details(owner);
    expect(await says(owner)).toContain('The owner\'s word, from their click on the board. Recording moves no money.');
    expect(await says(owner)).toContain('Earned by example-quill: $45');

    await visit(payee.page, `/b/${STATE_IDS.owed}/`);
    await expect.poll(() => says(payee)).toContain('example-mara recorded paying you');
    expect(await says(payee)).not.toContain('It has not arrived');
    await payee.page.click('[data-confirm]');
    await expect.poll(() => says(payee)).toContain('You confirmed it was received.');
    await visit(stranger.page, `/b/${STATE_IDS.owed}/`);
    await expect.poll(() => says(stranger)).toContain('example-quill confirmed it was received.');

    await visit(owner.page, `/b/${STATE_IDS.owed}/`);
    await details(owner);
    await owner.page.click('text=Withdraw this record');
    await expect.poll(() => says(owner)).toContain('Owed to example-quill');
    expect(await says(owner)).not.toContain('says it was received');
    for (const person of [stranger, payee, owner]) await person.close();
  });

  // PF31: one payment window, opened from the bounty's card, from Your page and from its own address; closing it records
  // nothing; more than one merged solution asks whom first; the solver confirms from Your page; Stripe's two cases differ.
  it('the payment window opens from the card, Your page and #pay; closing records nothing; whom first when two merged', async () => {
    const db = board.env.DB;
    await db.prepare('DELETE FROM paid_clicks WHERE bounty_id = ?').bind(STATE_IDS.owed).run();
    await db.prepare('DELETE FROM receipts WHERE bounty_id = ?').bind(STATE_IDS.owed).run();
    await db.prepare("INSERT OR IGNORE INTO methods (github_id, login, position, kind, value, chain, visibility) VALUES (7001, 'example-quill', 9, 'github-sponsors', 'https://github.com/sponsors/example-quill', NULL, 'everyone')").run();
    board.standin.signInAs = { id: 7100, login: 'example-mara' };
    const owner = await fresh();
    await visit(owner.page, '/me/');
    await owner.page.click('[data-primary]');
    await owner.page.waitForSelector('[role=tablist]');
    const recordedPaid = async () => (await db.prepare('SELECT COUNT(*) AS n FROM paid_clicks WHERE bounty_id = ? AND withdrawn = 0').bind(STATE_IDS.owed).first<{ n: number }>())!.n;

    // From Your page: the amount is the button; the window names whom and how much; closing records nothing.
    await owner.page.click(`[data-pay-row="${STATE_IDS.owed}"]:visible`);
    await expect.poll(() => owner.page.locator('[data-pay-window]').innerText()).toContain('to example-quill · pull request #68');
    expect(await owner.page.locator('[data-pay-window]').innerText()).toContain("I've paid $45");
    // As approved: the way by its name, then its address short (no scheme) and opening outside; not the long method line.
    const byHand = await owner.page.locator('[data-pay-window] [data-way]').filter({ hasText: 'GitHub Sponsors' }).innerText();
    expect(byHand).toMatch(/^GitHub Sponsors\s+github\.com\/sponsors\/example-quill ↗$/);
    expect(await owner.page.locator('[data-pay-window]').innerText()).not.toContain('https://');
    await owner.page.click('[data-pay-window] [aria-label=Close]');
    expect(await recordedPaid()).toBe(0);

    // From the bounty's own address: #pay opens it.
    await owner.page.goto(`${board.url}/b/${STATE_IDS.owed}/#pay`);
    await expect.poll(() => owner.page.locator('[data-pay-window]').isVisible()).toBe(true);
    await owner.page.keyboard.press('Escape');
    expect(await recordedPaid()).toBe(0);

    // Two merged solutions: whom first, only the people; then that person's ways.
    await visit(owner.page, `/b/${STATE_IDS.moreThanOne}/`);
    await owner.page.click('[data-pay]');
    await expect.poll(() => owner.page.locator('[data-pay-window]').innerText()).toContain('Whom are you paying?');
    const choose = await owner.page.locator('[data-pay-window]').innerText();
    expect(choose).toContain('example-fern');
    expect(choose).toContain('example-rook');
    expect(choose).not.toContain("I've paid");
    await owner.page.check('[data-pay-window] input[value=example-rook]');
    await owner.page.click('[data-pay-window] [data-window-action]:has-text("Continue")');
    await expect.poll(() => owner.page.locator('[data-pay-window]').innerText()).toContain('Pay example-rook');
    await owner.page.click('[data-pay-window] [aria-label=Close]');
    await owner.close();
  });

  it('PF63: when the issue says another reward, everyone reads both amounts and each of the owner\'s buttons names the one it pays', async () => {
    const db = board.env.DB;
    const id = STATE_IDS.owed;
    await db.prepare('DELETE FROM paid_clicks WHERE bounty_id = ?').bind(id).run();
    await db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').bind(`reward_changed/${id}`, '500').run();
    board.standin.signInAs = { id: 7100, login: 'example-mara' };
    const stranger = await fresh();
    const owner = await fresh({ width: 390 });
    try {
      await visit(stranger.page, `/b/${id}/`);
      const card = await stranger.page.locator('[data-reward-changed]').innerText();
      expect(card).toContain('listed at $45');
      expect(card).toContain('now says $500');
      await stranger.page.screenshot({ path: join(SHOTS, 'pf63-stranger.png'), fullPage: true });
      await visit(owner.page, '/me/');
      await owner.page.click('[data-primary]');
      await owner.page.waitForSelector('[role=tablist]');
      // This board has no provider keys, so only the offer is added to the board's own answer; the click stops at the request.
      await owner.page.route(`**/api/b/${id}/payment`, async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json() as object, can_pay: true, can_pay_paypal: true } });
      });
      const sent: unknown[] = [];
      await owner.page.route(/\/api\/b\/[^/]+\/pay(-paypal)?$/, route => { sent.push(route.request().postDataJSON()); return route.fulfill({ status: 409, json: { error: 'Stopped by the test.' } }); });
      await visit(owner.page, `/b/${id}/#pay`);
      const pay = owner.page.locator('[data-pay-window]');
      await expect.poll(() => pay.innerText()).toContain('its issue now says $500');
      await owner.page.screenshot({ path: join(SHOTS, 'pf63-owner-phone.png'), fullPage: true });
      for (const words of ['Pay $45 with Stripe', 'Pay $500 with Stripe', 'Pay $45 with PayPal', 'Pay $500 with PayPal']) {
        const before = sent.length;
        await pay.getByRole('button', { name: words, exact: true }).click();
        await expect.poll(() => sent.length).toBe(before + 1);
      }
      expect(sent).toEqual([{ reward: 45 }, { reward: 500 }, { reward: 45 }, { reward: 500 }]);
    } finally {
      await db.prepare('DELETE FROM meta WHERE key = ?').bind(`reward_changed/${id}`).run();
      await stranger.close(); await owner.close();
    }
  });

  it('a payment recorded to a solver stays on their page until they confirm it; one answer only; Stripe says on merge or one click', async () => {
    const db = board.env.DB;
    await db.prepare('DELETE FROM receipts WHERE bounty_id = ?').bind(STATE_IDS.owed).run();
    await db.prepare(`INSERT INTO paid_clicks (bounty_id, by_login, to_login, amount, withdrawn, at) VALUES (?, 'example-mara', 'example-quill', 45, 0, ?)
      ON CONFLICT (bounty_id) DO UPDATE SET to_login = excluded.to_login, amount = 45, withdrawn = 0, at = excluded.at`).bind(STATE_IDS.owed, new Date(clock).toISOString()).run();
    board.standin.signInAs = { id: 7001, login: 'example-quill' };
    const solver = await fresh();
    await visit(solver.page, '/me/');
    await solver.page.click('[data-primary]');
    await solver.page.waitForSelector('[role=tablist]');
    // PF31c: the payment to confirm is a row of Your solutions, in Paid, whose amount is the Confirm button.
    await expect.poll(() => solver.page.locator(`[data-solution="${STATE_IDS.owed}"]`).getAttribute('data-stage')).toBe('paid');
    await solver.page.click(`[data-confirm-row="${STATE_IDS.owed}"]:visible`);
    const window = await solver.page.locator('dialog[open]').innerText();
    expect(window).toContain('Yes, I received $45');
    expect(window).toContain('from example-mara · for pull request #68');
    expect(await solver.page.locator('dialog[open] button').allInnerTexts()).toEqual(['✕', 'Yes, I received $45']);
    expect(window).not.toMatch(/not arrived|not been received/);
    await solver.page.click('dialog[open] button[type=submit]');
    await expect.poll(async () => (await db.prepare('SELECT says FROM receipts WHERE bounty_id = ?').bind(STATE_IDS.owed).first<{ says: string }>())?.says).toBe('received');
    await expect.poll(() => solver.page.locator(`[data-confirm-row="${STATE_IDS.owed}"]`).count()).toBe(0);
    await solver.close();

    // Stripe's two cases: a charge from the owner's saved card is pay on merge; from Stripe's page, one click.
    await db.prepare('DELETE FROM paid_clicks WHERE bounty_id = ?').bind(STATE_IDS.owed).run();
    await db.prepare('DELETE FROM receipts WHERE bounty_id = ?').bind(STATE_IDS.owed).run();
    await db.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, payment_intent, at, provider) VALUES (?, 'paid', 68, 'example-quill', 'acct_sample', 45, 'pm_saved', 'pi_sample', ?, NULL)`).bind(STATE_IDS.owed, clock).run();
    await db.prepare(`UPDATE charges SET origin = 'merge' WHERE bounty_id = ?`).bind(STATE_IDS.owed).run();
    const beforeIssue = (await db.prepare('SELECT issue_state, closed_at FROM bounties WHERE id = ?').bind(STATE_IDS.owed).first<{ issue_state: string; closed_at: string | null }>())!;
    const beforePull = (await db.prepare('SELECT state, merged_at, on_default, landing_sha FROM pull_requests WHERE bounty_id = ? AND number = 68').bind(STATE_IDS.owed).first<{ state: string; merged_at: string | null; on_default: number | null; landing_sha: string | null }>())!;
    const stranger = await fresh();
    try {
      await visit(stranger.page, `/b/${STATE_IDS.owed}/`);
      await expect.poll(() => stranger.page.locator('[data-standing]').innerText()).toContain('Paid on merge through Stripe');
      await db.prepare(`UPDATE charges SET payment_method = NULL, origin = NULL WHERE bounty_id = ?`).bind(STATE_IDS.owed).run();
      await visit(stranger.page, `/b/${STATE_IDS.owed}/`);
      await expect.poll(() => stranger.page.locator('[data-standing]').innerText()).toMatch(/^Paid through Stripe/);
      await db.prepare(`UPDATE bounties SET issue_state = 'open', closed_at = NULL WHERE id = ?`).bind(STATE_IDS.owed).run();
      await db.prepare(`UPDATE pull_requests SET state = 'open', merged_at = NULL, on_default = NULL, landing_sha = NULL WHERE bounty_id = ? AND number = 68`).bind(STATE_IDS.owed).run();
      for (const provider of [null, 'paypal']) {
        await db.prepare(`UPDATE charges SET origin = 'agent', provider = ? WHERE bounty_id = ?`).bind(provider, STATE_IDS.owed).run();
        await visit(stranger.page, `/b/${STATE_IDS.owed}/`);
        await expect.poll(() => stranger.page.locator('[data-standing]').innerText()).toContain(`Paid by agent command through ${provider === 'paypal' ? 'PayPal' : 'Stripe'}`);
        expect(await stranger.page.locator('[data-standing]').innerText()).not.toContain('on merge');
        expect(await stranger.page.getByRole('complementary', { name: 'Summary' }).innerText()).toContain(`PR target branch\nbox-bounty/${STATE_IDS.owed}`);
        expect(await stranger.page.locator('#answer').count()).toBe(0);
        await stranger.page.screenshot({ path: join(SHOTS, `pf52-agent-paid-${provider ?? 'stripe'}.png`), fullPage: true });
        await visit(stranger.page, '/board/');
        expect(await stranger.page.locator(`a[href*="${STATE_IDS.owed}"]`).count()).toBe(0);
      }
      await stranger.page.screenshot({ path: join(SHOTS, 'pf52-paid-open-feed.png'), fullPage: true });
      await db.prepare('DELETE FROM charges WHERE bounty_id = ?').bind(STATE_IDS.owed).run();
      await db.prepare(`INSERT OR REPLACE INTO paid_clicks (bounty_id, by_login, to_login, at, amount, withdrawn) VALUES (?, 'example-mara', 'example-quill', ?, 45, 0)`).bind(STATE_IDS.owed, new Date(clock).toISOString()).run();
      await visit(stranger.page, '/board/');
      expect(await stranger.page.locator(`a[href*="${STATE_IDS.owed}"]`).count()).toBe(0);
      await stranger.page.screenshot({ path: join(SHOTS, 'pf52-recorded-open-feed.png'), fullPage: true });
      await visit(stranger.page, `/b/${STATE_IDS.owed}/`);
      await expect.poll(() => stranger.page.locator('[data-standing]').innerText()).toContain('Recorded paid by example-mara');
      await stranger.page.screenshot({ path: join(SHOTS, 'pf52-recorded-open-detail.png'), fullPage: true });
      // One way to GitHub on every bounty, and no bounty-branch button.
      expect(await stranger.page.locator('[data-issue]').getAttribute('href')).toContain('/issues/');
      expect(await stranger.page.locator('main').innerText()).not.toContain('Open the bounty branch on GitHub');
    } finally {
      // The later tests read this bounty as owed: the charge leaves even when a check above fails.
      await db.prepare('DELETE FROM charges WHERE bounty_id = ?').bind(STATE_IDS.owed).run();
      await db.prepare('DELETE FROM paid_clicks WHERE bounty_id = ?').bind(STATE_IDS.owed).run();
      await db.prepare('UPDATE bounties SET issue_state = ?, closed_at = ? WHERE id = ?').bind(beforeIssue.issue_state, beforeIssue.closed_at, STATE_IDS.owed).run();
      await db.prepare('UPDATE pull_requests SET state = ?, merged_at = ?, on_default = ?, landing_sha = ? WHERE bounty_id = ? AND number = 68').bind(beforePull.state, beforePull.merged_at, beforePull.on_default, beforePull.landing_sha, STATE_IDS.owed).run();
      await stranger.close();
    }
  });

  // PF31b (owner, 4 November 2026): only a payment made by hand asks the solver to confirm; Stripe's or PayPal's word is
  // the record. A by-hand payment still asks (the test above).
  it('a payment through Stripe asks the solver nothing: no Confirm on the bounty, nothing to confirm on their page', async () => {
    const db = board.env.DB;
    await db.prepare('DELETE FROM paid_clicks WHERE bounty_id = ?').bind(STATE_IDS.owed).run();
    await db.prepare('DELETE FROM receipts WHERE bounty_id = ?').bind(STATE_IDS.owed).run();
    await db.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, payment_intent, at, provider) VALUES (?, 'paid', 68, 'example-quill', 'acct_sample', 45, NULL, 'pi_sample', ?, NULL)`).bind(STATE_IDS.owed, clock).run();
    board.standin.signInAs = { id: 7001, login: 'example-quill' };
    const solver = await fresh();
    try {
      await visit(solver.page, '/me/');
      await solver.page.click('[data-primary]');
      await solver.page.waitForSelector('[role=tablist]');
      expect(await solver.page.locator(`[data-confirm-row="${STATE_IDS.owed}"]`).count()).toBe(0);
      await visit(solver.page, `/b/${STATE_IDS.owed}/`);
      await expect.poll(() => solver.page.locator('[data-standing]').innerText()).toMatch(/^Paid through Stripe/);
      const card = await solver.page.locator('[data-payment]').innerText();
      expect(card).toContain('Stripe\'s word: paid to example-quill\'s own account.');
      expect(card).not.toMatch(/confirm/i);
      expect(await solver.page.locator('[data-confirm]').count()).toBe(0);
      await solver.page.click('[data-payment-details] summary');
      expect(await solver.page.locator('[data-payment-details]').innerText()).not.toContain('Not confirmed received');
    } finally {
      await db.prepare('DELETE FROM charges WHERE bounty_id = ?').bind(STATE_IDS.owed).run();
      await solver.close();
    }
  });

  it('the front page says it in few words, shows the real product, and leads to the detail', async () => {
    const { page, close } = await fresh();
    await visit(page, '/');
    await expect.poll(() => page.locator('main').innerText()).toContain('Not set up on this board yet.');
    const text = await page.locator('main').innerText();
    for (const phrase of ['Work your agent can\'t finish, finished.', 'goes out as a GitHub issue', 'come back as pull requests', 'never ships', 'Nothing a solver wrote is run', 'Post a private repository.', 'The board never holds money', 'By hand', 'One click', 'On merge', 'You pay through a link they listed', 'POST /mcp', 'GET /bounties.json']) expect(text).toContain(phrase);
    expect(text).not.toContain('Newest bounties');
    // No key on this board: the two ways that need one say so, and by hand does not.
    expect(text.match(/Not set up on this board yet./g)).toHaveLength(2);
    expect(text).toContain('You pay yourself'); // PF18, the owner: the cards show your part, not a button's words.
    expect(text).not.toContain('One click for you');
    // How it works says the ways in its steps, once, and which this board does not have.
    await visit(page, '/how/');
    await expect.poll(() => page.locator('main').textContent()).toContain('One click and on merge are not set up on this board yet.');
    const how = await page.locator('main').textContent();
    expect(how).not.toContain('Three ways to pay');
    expect(how).not.toContain('You pay yourself');
    expect(how).toContain('On your page, list a way and be paid by hand.'); // This board has no key. PF18: the words follow what it has.
    // A person only installs: every other command is folded away.
    expect(await page.locator('#hand-off ol > li').count()).toBe(4);
    expect(how).toContain('Save a Stripe card or PayPal Vault method, once');
    expect(how).toContain('merges it locally and prints the git push command for you to run');
    expect(how).toContain('Only imported issues need the GitHub comment omakase approve <id> $<reward>');
    expect(how).toContain('There is no separate per-listing approval under that permission');
    expect(how).toContain('omakase approve <id> $N');
    expect(how).toContain('The listing stays pending until that approval is read');
    expect(how).not.toContain('After that it can post without asking you');
    expect(how).toContain('apply never pushes');
    expect(how).toContain('The solver is credited when the merge reaches the repository\'s default branch on GitHub');
    // One window: each command sits under a comment naming the card it belongs to.
    const groups = await page.locator('#hand-off details [data-group]').evaluateAll(elements => elements.map(element => ({
      title: element.querySelector('[data-comment]')?.textContent,
      commands: [...element.querySelectorAll('code[data-command]')].map(code => code.textContent!.split(' ').slice(0, 2).join(' '))
    })));
    expect(groups).toEqual([
      { title: '# Asks you a few things', commands: ['omakase-box allow'] },
      { title: '# Packs and posts', commands: ['omakase-box create', 'omakase-box post', 'omakase-box post'] },
      { title: '# Reads the solutions', commands: ['omakase-box status', 'omakase-box look'] },
      { title: '# Merges one', commands: ['omakase-box apply'] }
    ]);
    const cards = await page.locator('#hand-off ol > li p.font-medium').allTextContents();
    expect(groups.map(group => group.title)).toEqual(cards.map(card => `# ${card}`));
    // A person gets on with the page: the only links in the owner's and solver's sections skip between them.
    expect(await page.locator('#hand-off a').count()).toBe(1);
    expect(await page.locator('#hand-off a').getAttribute('href')).toBe('/agents/#http');
    expect(await page.locator('#answer a').count()).toBe(4);
    expect(how).toContain('/bounties.json');
    expect(await page.locator('#hand-off details code[data-command]').count()).toBe(7);
    expect(await page.locator('#hand-off code[data-command]').count()).toBe(7);
    expect(await page.locator('#hand-off details').evaluate(element => (element as HTMLDetailsElement).open)).toBe(false);
    await visit(page, '/');
    // The picture is the real product in real text, and says it is an example.
    expect(await page.locator('main figure').innerText()).toContain('An example. Every name in it is invented');
    expect(await page.locator('[data-primary]').getAttribute('href')).toBe('/how/');
    expect(await page.locator('main a[href="/board/"]').count()).toBeGreaterThan(0);
    expect(await page.locator('main a[href^="/how/#"]').evaluateAll(elements => elements.map(a => a.getAttribute('href')))).toEqual(['/how/#hand-off', '/how/#answer']);
    await close();
  });

  // PF45: support is visible even on the live Stripe-only board; availability still comes from the board.

  it('no page the tests opened broke the security policy', () => {
    expect(violations).toEqual([]);
  });
});
