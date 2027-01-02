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
import { STRIPE_COUNTRIES } from '../../packages/box-platform/src/stripe-countries.js';
import { FIXED_HEADERS, inlineScriptHashes, NOT_A_PAGE_POLICY, pagePolicy } from '../../packages/box-platform/src/security-headers.js';
import { seed120, seedStates, STATE_IDS } from '../../packages/box-platform/standin/standin.js';
import { CLI, journeyWorld, wordsOf } from './commands.js';
import { tellAccepts, MINUTE, NOW, SCHEMA } from './support.js';
import { BOUNTY_COMMANDS, SETUP_USAGE } from '../../packages/box-bounty/index.js';
import { pageEvidence } from './page-evidence.js';
import { onStep, stepBody } from './pages-steps.js';
const evidence = pageEvidence();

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
    page.on('response', response => { if (response.status() === 404 && !response.url().includes('/api/bounties/')) notFound.push(response.url()); });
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
    // The sample's accepted solutions: the board is told of each accept comment, as `accept` tells it.
    await tellAccepts(board.env, board.standin);
    browser = await evidence.launch(chromium);
    mkdirSync(SHOTS, { recursive: true });
  }, 300000);
  afterAll(async () => { await browser?.close(); await board?.stop(); });

  const pf40Pages = ['/', '/board/', '/start/', '/me/', '/sign-in/', '/privacy/', '/terms/', '/404/', `/b/${STATE_IDS.open}/`];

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
        expect(await first.innerText(), path).toBe('Omakase Box');
        expect(await first.locator('svg').count(), path).toBe(1);
      }
    } finally { await close(); }
  });

  it('PF40: every bar has exactly one separate Get started action', async () => {
    const { page, close } = await fresh();
    try {
      for (const path of pf40Pages) {
        await visit(page, path);
        const action = page.locator('nav[aria-label="Site"] a[href="/start/"]');
        expect(await action.count(), path).toBe(1);
        expect(await action.innerText()).toBe('Get started');
        expect(await page.locator('nav[aria-label="Site"] [data-primary]').count(), path).toBe(0);
      }
    } finally { await close(); }
  });

  it('PF40: phone navigation exposes all four links but not GitHub', async () => {
    const { page, close } = await fresh({ width: 390 });
    try {
      await visit(page, '/');
      const nav = page.locator('nav[aria-label="Site"]');
      for (const name of ['Bounties', 'Get started', 'Your page']) expect(await nav.getByRole('link', { name, exact: true }).isVisible(), name).toBe(true);
      expect(await nav.getByRole('link', { name: 'GitHub', exact: true }).isVisible()).toBe(false);
    } finally { await close(); }
  });

  it('PF40: front and board fit a 390 pixel phone', async () => {
    const { page, close } = await fresh({ width: 390 });
    try {
      for (const path of ['/', '/board/']) {
        await visit(page, path);
        await page.waitForSelector('main');
        expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(390);
      }
    } finally { await close(); }
  });

  it('PF40: browser titles use the product name', async () => {
    const { page, close } = await fresh();
    try {
      await visit(page, '/');
      expect(await page.title()).toBe('Omakase Box');
      await visit(page, '/start/');
      expect(await page.title()).toMatch(/ · Omakase Box$/);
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
    const card = page.locator('main a.bty').first();
    await expect.poll(() => card.innerText()).toContain('Import fails on a BOM');
    const text = await card.innerText();
    expect(text).toContain('$45');
    expect(text).toContain('example-tidepool/ledger-lite');
    expect(text).toContain('TypeScript');
    expect(text).toContain('4 days ago');
    expect(text).toContain('2 solutions');
    await visit(page, '/board/?repository=example-org/repo-1&query=Add thing 1');
    await expect.poll(() => card.innerText()).toContain('Add thing 1');
    await close();
  });

  it('filters and paging work from the page, and the address keeps them', async () => {
    const { page, close } = await fresh();
    await visit(page, '/board/');
    // S8: the number of open bounties is in the Open tab; the count line appears only with a search.
    await expect.poll(() => page.locator('main nav[aria-label="Bounties"]').innerText()).toMatch(/Open\s*\d+/);
    expect(await page.locator('main [data-count]').count()).toBe(0);
    await page.click('main .pill:has-text("Rust")');
    await page.waitForURL(/language=Rust/);
    await expect.poll(() => page.locator('main [data-clear]').count()).toBe(1);
    expect(await page.locator('main [data-count]').count()).toBe(0);
    expect(await page.locator('main a.bty').count()).toBe(20);
    await page.click('nav[aria-label=Pages] >> text=Next');
    await page.waitForURL(/page=2/);
    await expect.poll(() => page.locator('main a.bty').count()).toBe(10);
    expect(await page.locator('main .pill[aria-pressed=true]').innerText()).toContain('Rust');
    await close();
  });

  it('PF41: with bounties seeded, the board shows no sample and no empty message', async () => {
    const { page, close } = await fresh();
    await visit(page, '/board/');
    await expect.poll(() => page.locator('main a.bty').count(), { timeout: 30000 }).toBe(20);
    expect(await page.locator('[data-example]').count()).toBe(0);
    expect(await page.locator('main').innerText()).not.toContain('None open right now');
    await close();
  });

  it('PF41: filters that match nothing on a board with bounties keep their own message, with no sample', async () => {
    const { page, close } = await fresh();
    await visit(page, '/board/?query=zzz-nothing');
    await expect.poll(() => page.locator('main').innerText()).toContain('No bounty matches. Try fewer filters.');
    expect(await page.locator('main').innerText()).not.toContain('None open right now');
    expect(await page.locator('[data-example]').count()).toBe(0);
    await close();
  });

  it('no match names its next step, and the step works', async () => {
    const { page, close } = await fresh();
    await visit(page, '/board/?query=zzz-nothing');
    await expect.poll(() => page.locator('main').innerText()).toContain('No bounty matches. Try fewer filters.');
    await page.click('main >> text=Clear filters');
    await expect.poll(() => page.locator('main a.bty').count()).toBe(20);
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
    expect(await page.locator('main .task p').innerText()).toContain('<script>window.__pwned=1</script>');
    expect(dialog).toBe(false);
    await close();
  });

  // The side card per role (3c): one page test each for a stranger, the owner and the solver, on the same owed bounty.
  const owedCard = async (role: 'other' | 'owner' | 'payee', payeeReady: boolean, extra: object = {}) => {
    const { page, close } = await fresh();
    const original = await (await fetch(`${board.url}/api/bounties/${STATE_IDS.owed}`)).json() as any;
    const payment = await (await fetch(`${board.url}/api/bounties/${STATE_IDS.owed}/payment`)).json() as any;
    const answer = { ...payment, ...extra, role, payee_ready: payeeReady, viewer: role === 'owner' ? 'example-mara' : role === 'payee' ? 'example-quill' : null, payment: { ...payment.payment, state: 'owed', owed: { to: 'example-quill', amount: 45, since: new Date(NOW).toISOString(), fact: 'pull request #68 merged', source: 'github' }, recorded_paid: null } };
    await page.route(`**/api/bounties/${STATE_IDS.owed}`, r => r.fulfill({ json: original }));
    await page.route(`**/api/bounties/${STATE_IDS.owed}/payment`, r => r.fulfill({ json: answer }));
    await visit(page, `/b/${STATE_IDS.owed}/`);
    await page.waitForSelector('[data-payment]');
    return { page, close, card: page.locator('[data-payment]') };
  };

  it('the owner\'s side card while the payment is on its way: $45 on its way, no Pay, and #pay opens no window', async () => {
    const { page, close, card } = await owedCard('owner', true, { needs: 'coming', declined_by: null, can_pay: false, can_pay_paypal: false });
    await expect.poll(() => card.innerText()).toContain('$45 on its way');
    expect(await page.locator('[data-pay]').count()).toBe(0);
    await page.goto(`${board.url}/b/${STATE_IDS.owed}/#pay`);
    await page.waitForSelector('[data-payment]');
    await page.waitForSelector('[data-on-its-way]');
    expect(await page.locator('dialog[open]').count()).toBe(0);
    expect(await page.getByText('Mark as paid').count()).toBe(0);
    await close();
  });

  it('the side card, a stranger: Owed to the solver, and no action', async () => {
    const { page, close, card } = await owedCard('other', false);
    await expect.poll(() => card.innerText()).toContain('Owed to example-quill');
    expect(await card.innerText()).toContain('Solution #68 was accepted.');
    expect(await page.locator('[data-pay]').count()).toBe(0);
    expect(await page.locator('[data-payment] a[href="/me/#get-paid"]').count()).toBe(0);
    await close();
  });

  it('the side card, the owner: You owe the solver, with Pay', async () => {
    const { page, close, card } = await owedCard('owner', false);
    await expect.poll(() => card.innerText()).toContain('You owe example-quill');
    expect(await page.locator('[data-pay]').innerText()).toContain('Pay $45');
    await close();
  });

  it('the side card, the solver who cannot receive: You\'re owed, Add a way, and Get paid', async () => {
    const { page, close, card } = await owedCard('payee', false);
    await expect.poll(() => card.innerText()).toContain("You're owed");
    expect(await card.innerText()).toContain('Add a way to get paid.');
    expect(await page.locator('[data-payment] a[href="/me/#get-paid"]').innerText()).toContain('Get paid');
    expect(await page.locator('[data-pay]').count()).toBe(0);
    await close();
  });

  // 4b: a mark that fails says so in the design's words. (The Stripe and PayPal failure words are set in PayWindow.jsx; pages-s12-pay-window.test.ts shows them.)
  it.each([
    ['a heading is one bold line of normal size', '# Title here\n\nBody.', async (page: Page) => {
      expect(await page.locator('main .task-body strong').allInnerTexts()).toContain('Title here');
      expect(await page.locator('main .task-body h1, main .task-body h2').count()).toBe(0);
    }],
    ['bold text is bold, and nothing else is', 'A **bold** word and a *slanted* one.', async (page: Page) => {
      expect(await page.locator('main .task-body strong').allInnerTexts()).toEqual(['bold']);
      expect(await page.locator('main .task-body').innerText()).toContain('*slanted*');
    }],
    ['a plain address becomes a link without the full stop after it', 'See https://example.com/a. Then stop.', async (page: Page) => {
      const link = page.locator('main .task-body a');
      expect(await link.getAttribute('href')).toBe('https://example.com/a');
      expect(await link.getAttribute('rel')).toBe('nofollow noopener');
      expect(await page.locator('main .task-body').innerText()).toContain('https://example.com/a. Then stop.');
    }],
    ['task marks show as box characters', '- [ ] open item\n- [x] done item', async (page: Page) => {
      expect(await page.locator('main .task-body li').allInnerTexts()).toEqual(['☐ open item', '☑ done item']);
    }],
    ['lines of one paragraph keep their breaks', 'one line\ntwo line', async (page: Page) => {
      expect(await page.locator('main .task-body p br').count()).toBe(1);
      expect(await page.locator('main .task-body p').innerText()).toBe('one line\ntwo line');
    }]
  ])('markdown: %s', async (_name, task, check) => {
    const { page, close } = await fresh();
    const original = await (await fetch(`${board.url}/api/bounties/${STATE_IDS.open}`)).json() as any;
    await page.route(`**/api/bounties/${STATE_IDS.open}`, r => r.fulfill({ json: { ...original, bounty: { ...original.bounty, task } } }));
    await visit(page, `/b/${STATE_IDS.open}/`);
    await page.waitForSelector('main .task-body');
    await check(page);
    await close();
  });

  it.each([
    // Restated to the design's words (3c): the side card's small line and under-line, and the solutions' rows.
    ['open', STATE_IDS.open, ['Reward', 'For the solution that is accepted.', 'Copy prompt', 'Paste it into your coding agent to solve this.'], 1],
    ['solutions waiting', STATE_IDS.waiting, ['Reward', 'For the solution that is accepted.', '#61', 'by example-fern', '#62', 'by example-quill'], 1],
    ['merged', STATE_IDS.merged, ['Paid to example-quill', 'example-quill confirmed it arrived.', '#63', '#64', 'by example-quill'], 0],
    ['two merged, none accepted', STATE_IDS.moreThanOne, ['Reward', '#65', '#66', 'Closed. Nothing is owed.'], 0],
    ['closed without a merge', STATE_IDS.closed, ['Reward', 'Closed. Nothing is owed.'], 0],
    ['no reward', STATE_IDS.noReward, ['No reward'], 1]
  ])('a bounty page in state: %s', async (_name, id, phrases, open) => {
    const { page, close } = await fresh();
    await visit(page, `/b/${id}/`);
    await page.waitForSelector('[data-payment]');
    // textContent: the solutions and the side card are read as text.
    for (const phrase of phrases) await expect.poll(() => page.locator('main').textContent()).toContain(phrase);
    const text = (await page.locator('main').textContent())!;
    expect(text).toContain('example-mara wrote this');
    // PF31 (owner, 4 November 2026): no bounty-branch button; one outlined way to the issue on every bounty, and How to
    // answer, naming the branch, only while the bounty is open to answers.
    expect(await page.locator('[data-primary]').count()).toBe(0);
    expect(await page.locator('[data-issue]').count()).toBe(1);
    expect(moneyClaims(text)).toEqual([]);
    // Restated (3c): the branch name and How to answer are not on the page any more; the open flag is kept for the state rows.
    expect(text.includes(`box-bounty/${id}`)).toBe(false);
    expect(text.includes('How to answer')).toBe(false);
    expect(typeof open).toBe('number');
    await close();
  });

  // LB1: a solution is Accepted, Open while it and the bounty are, else Closed.
  it.each([
    ['waiting', STATE_IDS.waiting, ['#61 Open', '#62 Open']],
    ['closed with nothing accepted', STATE_IDS.moreThanOne, ['#65 Closed', '#66 Closed']],
    ['paid with no accept, on a closed issue', STATE_IDS.merged, ['#63 Closed', '#64 Closed']],
    ['accepted', STATE_IDS.owed, ['#68 Accepted']],
    ['closed on GitHub', STATE_IDS.closed, ['#67 Closed']]
  ])('the labels of the solutions on a bounty that is %s', async (_name, id, labels) => {
    const { page, close } = await fresh();
    await visit(page, `/b/${id}/`);
    const rows = page.locator('a.ln.go:has(.chip)');
    await expect.poll(async () => await rows.evaluateAll(all => all.map(row => `${row.querySelector('.b')!.textContent} ${row.querySelector('.chip')!.textContent}`))).toEqual(labels);
    expect(await page.locator('main').innerText()).not.toMatch(/merged/i);
    await close();
  });

  it('an owner with no listed or connected way to be paid gets no mark: the window asks the solver on GitHub and records nothing', async () => {
    board.standin.signInAs = { id: 7100, login: 'example-mara' };
    const { page, close } = await fresh();
    try {
      await visit(page, '/me/');
      await page.click('[data-primary]');
      await page.waitForSelector('[role=tablist]');
      await visit(page, `/b/${STATE_IDS.owed}/#pay`);
      const dialog = page.getByRole('dialog', { name: 'Pay example-quill' });
      // Restated (S12): the card's words, and a link that asks the solver on GitHub.
      await expect.poll(() => dialog.innerText()).toContain('No way to be paid yet');
      await expect.poll(() => dialog.getByRole('link', { name: 'Ask ↗' }).count()).toBe(1);
      expect(await dialog.getByRole('tab').count()).toBe(0);
      expect(await dialog.getByRole('button', { name: /Pay|Copy/ }).count()).toBe(0);
      // The window has no mark: the solver's "I got paid" is the record. Closing records nothing.
      expect(await dialog.getByRole('button', { name: /Mark as paid/ }).count()).toBe(0);
      await dialog.locator('[aria-label=Close]').click();
      await expect.poll(() => page.locator('dialog[open]').count()).toBe(0);
      const recorded = await board.env.DB.prepare('SELECT COUNT(*) AS n FROM paid_clicks WHERE bounty_id = ?').bind(STATE_IDS.owed).first<{ n: number }>();
      expect(recorded!.n).toBe(0);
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
    expect(await solver.page.locator('.id h1').innerText()).toBe('example-quill');
    // PF19: adding a way to be paid is a dialog on the solver's side.
    await solver.page.click('button[role=tab]:has-text("Solver")');
    // Restated (4d(ii)): the kinds are buttons in the dialog; its address field is #way-value.
    await solver.page.click('button.addb');
    await solver.page.click('dialog[open] .kinds button:has-text("PayPal.me")');
    await solver.page.waitForSelector('dialog[open] input#way-value');
    // A wrong shape is refused where it was typed, with its next step.
    await solver.page.fill('input[name=value]', 'https://evil.example/paypal');
    await solver.page.click('dialog button[type=submit]');
    await expect.poll(() => solver.page.locator('dialog [role=status]').innerText()).toBe('That is not a PayPal.me. Next: paste a link that starts with https://paypal.me/');
    await solver.page.fill('input[name=value]', 'https://paypal.me/examplequill');
    await solver.page.click('dialog button[type=submit]');
    await expect.poll(() => solver.page.locator('main').innerText()).toMatch(/PayPal\.me\s+paypal\.me\/examplequill\s+Everyone/);
    // Choosing the email preselects "only an owner who owes me".
    await solver.page.click('button.addb');
    await solver.page.click('dialog[open] .kinds button:has-text("Wise")');
    expect(await solver.page.getAttribute('dialog[open] .seg button:has-text("Who owes you")', 'aria-pressed')).toBe('true');
    await solver.page.fill('input[name=value]', secret);
    await solver.page.click('dialog button[type=submit]');
    await expect.poll(() => solver.page.locator('main').innerText()).toContain(secret);

    const bodies: string[] = [];
    const stranger = await fresh();
    stranger.page.on('response', async response => { try { bodies.push(await response.text()); } catch { /* a redirect has no body */ } });
    await visit(stranger.page, `/b/${STATE_IDS.owed}/`);
    // Restated (3c answer 2): a payee's listed ways are not on the bounty page, even for a stranger.
    await expect.poll(() => stranger.page.locator('main').innerText()).toContain('Owed to example-quill');
    expect(await stranger.page.locator('main').innerText()).not.toContain('https://paypal.me/examplequill');
    expect(await stranger.page.locator('main').innerText()).not.toContain('Pay the author directly');
    expect(bodies.join('\n')).not.toContain(secret);
    await stranger.close();

    standin.signInAs = { id: 7100, login: 'example-mara' };
    const owner = await fresh();
    await visit(owner.page, '/me/');
    await owner.page.click('[data-primary]');
    await owner.page.waitForSelector('[role=tablist]');
    await visit(owner.page, `/b/${STATE_IDS.owed}/`);
    // Restated (3c answer 2): the owner sees the listed ways inside the pay window, not on the page.
    await owner.page.click('[data-pay]');
    // Restated (S12): each way has its tab; the email is on Wise's.
    await owner.page.getByRole('tab', { name: 'Wise', exact: true }).click();
    await expect.poll(() => owner.page.locator('[data-pay-window]').innerText()).toContain(secret);
    await owner.page.click('[data-pay-window] [aria-label=Close]');
    // PF70: the owner's and solver's pages are gone; the owner-only method stays off another of their bounties.
    await visit(owner.page, `/b/${STATE_IDS.open}/`);
    expect(await owner.page.locator('main').innerText()).not.toContain(secret);
    expect(await owner.page.locator('main').innerText()).not.toContain('https://paypal.me/examplequill');
    await owner.close();

    // Sign-out from the page: the owner-only method is gone for that browser.
    // Restated (fix 3): Sign out opens a menu; This device is the one for this browser.
    await solver.page.click('.id button:has-text("Sign out")');
    await solver.page.getByRole('menuitem', { name: 'This device', exact: true }).click();
    await expect.poll(() => solver.page.locator('[data-primary]').innerText()).toBe('Sign in with GitHub');
    expect(await solver.page.locator('main').innerText()).not.toContain(secret);
    await solver.close();
  });

  it('an owner\'s window shows the amount to send by hand and records nothing; the payee says they got paid; each word attributed, on the page, to a stranger too', async () => {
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
    // Restated (3c): the side card carries the state's words; the long attribution sentences are in the API and feed.
    const stranger = await fresh();
    await visit(stranger.page, `/b/${STATE_IDS.owed}/`);
    await expect.poll(() => says(stranger)).toContain('Owed to example-quill');
    expect(await says(stranger)).toContain('Solution #68 was accepted.');
    expect(await stranger.page.locator('[data-pay]').count()).toBe(0);

    const payee = await signedIn(7001, 'example-quill');
    await expect.poll(() => says(payee)).toContain("You're owed");
    expect(await payee.page.locator('[data-pay]').count()).toBe(0);
    expect(await payee.page.locator('[data-got-paid]').count()).toBe(1);

    const owner = await signedIn(7100, 'example-mara');
    await owner.page.click('[data-pay]');
    // S5: the owner's window shows what to send and by which way; it has no mark, and it says when the payment shows as paid.
    // Restated (S12): the sum is the card's header; no sentence asks to send it.
    await expect.poll(() => owner.page.locator('[data-pay-window] .hd .a').innerText()).toBe('$45');
    expect(await owner.page.locator('[data-pay-window]').innerText()).toContain('It shows as paid once example-quill confirms.');
    expect(await owner.page.locator('[data-pay-window] button', { hasText: /Mark as paid/ }).count()).toBe(0);
    await owner.page.click('[data-pay-window] [aria-label=Close]');
    await expect.poll(() => owner.page.locator('[data-pay-window][open]').count()).toBe(0);
    await expect.poll(() => says(owner)).toContain('You owe example-quill');
    expect(await says(owner)).not.toContain('Paid by hand');

    await visit(payee.page, `/b/${STATE_IDS.owed}/`);
    await payee.page.click('[data-got-paid]');
    const answer = payee.page.locator('[data-got-paid-window]');
    await expect.poll(() => answer.innerText()).toContain('Did $45 arrive?');
    expect(await answer.innerText()).toContain('example-mara');
    expect(await answer.innerText()).toContain('Duplicate rows after a retry');
    // On the bounty page there is no card around the window: the window still has its own box, centred, with a full-width button.
    const box = await answer.locator('.pc-win').evaluate(node => {
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      const yes = node.querySelector('.yes')!.getBoundingClientRect();
      const inner = rect.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      return { background: style.backgroundColor, centreX: rect.left + rect.width / 2, centreY: rect.top + rect.height / 2, yesWidth: yes.width, inner, width: innerWidth, height: innerHeight };
    });
    expect(box.background).not.toBe('rgba(0, 0, 0, 0)');
    expect(Math.abs(box.centreX - box.width / 2)).toBeLessThanOrEqual(2);
    expect(Math.abs(box.centreY - box.height / 2)).toBeLessThanOrEqual(2);
    expect(Math.abs(box.yesWidth - box.inner)).toBeLessThanOrEqual(1);
    await answer.getByRole('button', { name: 'Yes, I got paid', exact: true }).click();
    await expect.poll(() => says(payee)).toContain('Paid to you');
    expect(await says(payee)).toContain('You confirmed it arrived.');
    await visit(stranger.page, `/b/${STATE_IDS.owed}/`);
    await expect.poll(() => says(stranger)).toContain('example-quill confirmed it arrived.');
    for (const person of [stranger, payee, owner]) await person.close();
  });

  // PF31: one payment window, opened from the bounty's card, from Your page and from its own address; closing it records
  // nothing; the solver confirms from Your page; Stripe's two cases differ.
  it('the payment window opens from the card, Your page and #pay; closing records nothing', async () => {
    const db = board.env.DB;
    await db.prepare('DELETE FROM paid_clicks WHERE bounty_id = ?').bind(STATE_IDS.owed).run();
    await db.prepare('DELETE FROM receipts WHERE bounty_id = ?').bind(STATE_IDS.owed).run();
    // The window shows at most two ways, in position order: this solver's only way is the Sponsors page, so it is the one shown.
    await db.prepare('DELETE FROM methods WHERE github_id = 7001').run();
    await db.prepare("INSERT INTO methods (github_id, login, position, kind, value, chain, visibility) VALUES (7001, 'example-quill', 0, 'github-sponsors', 'https://github.com/sponsors/example-quill', NULL, 'everyone')").run();
    board.standin.signInAs = { id: 7100, login: 'example-mara' };
    const owner = await fresh();
    await visit(owner.page, '/me/');
    await owner.page.click('[data-primary]');
    await owner.page.waitForSelector('[role=tablist]');
    const recordedPaid = async () => (await db.prepare('SELECT COUNT(*) AS n FROM paid_clicks WHERE bounty_id = ? AND withdrawn = 0').bind(STATE_IDS.owed).first<{ n: number }>())!.n;

    // From Your page: the amount is the button; the window names whom and how much; closing records nothing.
    await visit(owner.page, `/b/${STATE_IDS.owed}/#pay`);
    // S5: the window says what is sent and by which way; it has no mark. Restated (S12): the sum is the card's header.
    await expect.poll(() => owner.page.locator('[data-pay-window] .hd .a').innerText()).toBe('$45');
    expect(await owner.page.locator('[data-pay-window]').innerText()).not.toContain('Mark as paid');
    // As approved: the way by its name, then its address short (no scheme) and opening outside; not the long method line.
    // Restated (S12): the way's name is its tab's; the row has the solver, the address without its scheme and "Open ↗".
    expect(await owner.page.locator('[data-pay-window]').getByRole('tab', { selected: true }).getAttribute('aria-label')).toBe('GitHub Sponsors');
    expect(await owner.page.locator('[data-pay-window] .rw1').innerText()).toMatch(/^example-quill\s+github\.com\/sponsors\/example-quill\s+Open ↗$/);
    expect(await owner.page.locator('[data-pay-window]').innerText()).not.toContain('https://');
    await owner.page.click('[data-pay-window] [aria-label=Close]');
    expect(await recordedPaid()).toBe(0);

    // From the bounty's own address: #pay opens it.
    await owner.page.goto(`${board.url}/me/`);
    await owner.page.goto(`${board.url}/b/${STATE_IDS.owed}/#pay`);
    await expect.poll(() => owner.page.locator('[data-pay-window]').isVisible()).toBe(true);
    await owner.page.keyboard.press('Escape');
    expect(await recordedPaid()).toBe(0);
    await owner.close();
  });

  it('PF63, RW1: with an old reward_changed mark, everyone reads the posted reward alone and the owner\'s buttons name no amount', async () => {
    const db = board.env.DB;
    const id = STATE_IDS.owed;
    await db.prepare('DELETE FROM paid_clicks WHERE bounty_id = ?').bind(id).run();
    await db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').bind(`reward_changed/${id}`, '500').run();
    board.standin.signInAs = { id: 7100, login: 'example-mara' };
    const stranger = await fresh();
    const owner = await fresh({ width: 390 });
    try {
      await visit(stranger.page, `/b/${id}/`);
      expect(await stranger.page.locator('[data-standing]').innerText()).toBe('$45');
      expect(await stranger.page.locator('body').innerText()).not.toContain('$500');
      await visit(owner.page, '/me/');
      await owner.page.click('[data-primary]');
      await owner.page.waitForSelector('[role=tablist]');
      // This board has no provider keys, so only the offer is added to the board's own answer; the click stops at the request.
      await owner.page.route(`**/api/bounties/${id}/payment`, async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json() as object, can_pay: true, can_pay_paypal: true } });
      });
      const sent: unknown[] = [];
      await onStep(owner.page, ['pay', 'pay-paypal'], route => { sent.push(stepBody(route.request())); return route.fulfill({ status: 409, json: { detail: 'Stopped by the test.' } }); });
      await visit(owner.page, `/b/${id}/#pay`);
      const pay = owner.page.locator('[data-pay-window]');
      // Restated (S12): each provider is a tab, and its "Pay ↗" sends the click alone: the board holds the amount.
      await expect.poll(() => pay.locator('.hd .a').innerText()).toBe('$45');
      expect(await pay.innerText()).not.toContain('$500');
      await pay.getByRole('tab', { name: 'Stripe', exact: true }).click();
      await pay.getByRole('button', { name: 'Pay ↗', exact: true }).click();
      await expect.poll(() => sent.length).toBe(1);
      await pay.getByRole('tab', { name: 'PayPal', exact: true }).click();
      await pay.getByRole('button', { name: 'Pay ↗', exact: true }).click();
      await expect.poll(() => sent.length).toBe(2);
      expect(sent).toEqual([{}, {}]);
    } finally {
      await db.prepare('DELETE FROM meta WHERE key = ?').bind(`reward_changed/${id}`).run();
      await stranger.close(); await owner.close();
    }
  });

  it('a payment recorded to a solver stays on their page until they confirm it; one answer only; Stripe says on merge or one click', async () => {
    const db = board.env.DB;
    await db.prepare('DELETE FROM receipts WHERE bounty_id = ?').bind(STATE_IDS.owed).run();
    await db.prepare('DELETE FROM paid_clicks WHERE bounty_id = ?').bind(STATE_IDS.owed).run();
    board.standin.signInAs = { id: 7001, login: 'example-quill' };
    const solver = await fresh();
    await visit(solver.page, '/me/');
    await solver.page.click('[data-primary]');
    await solver.page.waitForSelector('[role=tablist]');
    // S5: the payment owed to this solver is a row of Your solutions under Owed to you; the card's "I got paid" button opens the one window.
    await expect.poll(() => solver.page.locator(`[data-solution="${STATE_IDS.owed}"]`).getAttribute('data-stage')).toBe('due');
    await solver.page.click('.pc .go');
    const answer = solver.page.locator('dialog[open]');
    expect(await answer.innerText()).toContain('Did $45 arrive?');
    expect(await answer.innerText()).toContain('example-mara');
    expect(await answer.innerText()).toContain('Duplicate rows after a retry');
    // The close cross is the window's own icon, as in the payment window: its name is its aria-label, not a text.
    expect(await solver.page.locator('dialog[open] button[aria-label="Close"]').count()).toBe(1);
    expect(await solver.page.locator('dialog[open] button').allInnerTexts()).toEqual(['×', 'Yes, I got paid']);
    await solver.page.click('dialog[open] button:has-text("Yes, I got paid")');
    await expect.poll(async () => (await db.prepare('SELECT says FROM receipts WHERE bounty_id = ?').bind(STATE_IDS.owed).first<{ says: string }>())?.says).toBe('received');
    await expect.poll(() => solver.page.locator(`[data-solution="${STATE_IDS.owed}"]`).getAttribute('data-stage')).toBe('paid');
    await expect.poll(() => solver.page.locator('dialog[open]').count()).toBe(0);
    // One answer: the record is made once; a second "I got paid" finds no payment owed and no window.
    expect(await db.prepare('SELECT COUNT(*) AS n FROM paid_clicks WHERE bounty_id = ? AND withdrawn = 0').bind(STATE_IDS.owed).first<{ n: number }>().then(row => row!.n)).toBe(1);
    await solver.close();

    // Stripe's two cases: a charge from the owner's saved card is pay on merge; from Stripe's page, one click.
    await db.prepare('DELETE FROM paid_clicks WHERE bounty_id = ?').bind(STATE_IDS.owed).run();
    await db.prepare('DELETE FROM receipts WHERE bounty_id = ?').bind(STATE_IDS.owed).run();
    await db.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, payment_intent, at, provider) VALUES (?, 'paid', 68, 'example-quill', 'acct_sample', 45, 'pm_saved', 'pi_sample', ?, NULL)`).bind(STATE_IDS.owed, clock).run();
    await db.prepare(`UPDATE charges SET origin = 'merge' WHERE bounty_id = ?`).bind(STATE_IDS.owed).run();
    const beforeIssue = (await db.prepare('SELECT issue_state, closed_at FROM bounties WHERE id = ?').bind(STATE_IDS.owed).first<{ issue_state: string; closed_at: string | null }>())!;
    const beforePull = (await db.prepare('SELECT state FROM pull_requests WHERE bounty_id = ? AND number = 68').bind(STATE_IDS.owed).first<{ state: string }>())!;
    const stranger = await fresh();
    try {
      await visit(stranger.page, `/b/${STATE_IDS.owed}/`);
      // Restated (3c answer 3): "on merge" goes; the card says "Paid to <solver>" and "<day month>, through Stripe.".
      await expect.poll(() => stranger.page.locator('[data-payment]').innerText()).toContain('Paid to example-quill');
      expect(await stranger.page.locator('[data-payment]').innerText()).toMatch(/\d{1,2} \w+, through Stripe\./);
      await db.prepare(`UPDATE charges SET payment_method = NULL, origin = NULL WHERE bounty_id = ?`).bind(STATE_IDS.owed).run();
      await visit(stranger.page, `/b/${STATE_IDS.owed}/`);
      await expect.poll(() => stranger.page.locator('[data-payment]').innerText()).toContain('through Stripe.');
      await db.prepare(`UPDATE bounties SET issue_state = 'open', closed_at = NULL WHERE id = ?`).bind(STATE_IDS.owed).run();
      await db.prepare(`UPDATE pull_requests SET state = 'open' WHERE bounty_id = ? AND number = 68`).bind(STATE_IDS.owed).run();
      for (const provider of [null, 'paypal']) {
        await db.prepare(`UPDATE charges SET origin = 'owner', provider = ? WHERE bounty_id = ?`).bind(provider, STATE_IDS.owed).run();
        await visit(stranger.page, `/b/${STATE_IDS.owed}/`);
        await expect.poll(() => stranger.page.locator('[data-payment]').innerText()).toContain(`through ${provider === 'paypal' ? 'PayPal' : 'Stripe'}.`);
        expect(await stranger.page.locator('[data-payment]').innerText()).not.toContain('on merge');
        expect(await stranger.page.locator('#answer').count()).toBe(0);
        await stranger.page.screenshot({ path: join(SHOTS, `pf52-paid-${provider ?? 'stripe'}.png`), fullPage: true });
        await visit(stranger.page, '/board/');
        expect(await stranger.page.locator(`a[href*="${STATE_IDS.owed}"]`).count()).toBe(0);
      }
      await stranger.page.screenshot({ path: join(SHOTS, 'pf52-paid-open-feed.png'), fullPage: true });
      await db.prepare('DELETE FROM charges WHERE bounty_id = ?').bind(STATE_IDS.owed).run();
      await db.prepare(`INSERT OR REPLACE INTO paid_clicks (bounty_id, by_login, to_login, at, amount, withdrawn) VALUES (?, 'example-quill', 'example-quill', ?, 45, 0)`).bind(STATE_IDS.owed, new Date(clock).toISOString()).run();
      await visit(stranger.page, '/board/');
      expect(await stranger.page.locator(`a[href*="${STATE_IDS.owed}"]`).count()).toBe(0);
      await stranger.page.screenshot({ path: join(SHOTS, 'pf52-recorded-open-feed.png'), fullPage: true });
      await visit(stranger.page, `/b/${STATE_IDS.owed}/`);
      // Only the solver records a payment made without a provider, so the record is their word that it arrived.
      await expect.poll(() => stranger.page.locator('[data-payment]').innerText()).toContain('Paid to example-quill');
      expect(await stranger.page.locator('[data-payment]').innerText()).toContain('example-quill confirmed it arrived.');
      await stranger.page.screenshot({ path: join(SHOTS, 'pf52-recorded-open-detail.png'), fullPage: true });
      // One way to GitHub on every bounty, and no bounty-branch button.
      expect(await stranger.page.locator('[data-issue]').getAttribute('href')).toContain('/issues/');
      expect(await stranger.page.locator('main').innerText()).not.toContain('Open the bounty branch on GitHub');
    } finally {
      // The later tests read this bounty as owed: the charge leaves even when a check above fails.
      await db.prepare('DELETE FROM charges WHERE bounty_id = ?').bind(STATE_IDS.owed).run();
      await db.prepare('DELETE FROM paid_clicks WHERE bounty_id = ?').bind(STATE_IDS.owed).run();
      await db.prepare('UPDATE bounties SET issue_state = ?, closed_at = ? WHERE id = ?').bind(beforeIssue.issue_state, beforeIssue.closed_at, STATE_IDS.owed).run();
      await db.prepare('UPDATE pull_requests SET state = ? WHERE bounty_id = ? AND number = 68').bind(beforePull.state, STATE_IDS.owed).run();
      await stranger.close();
    }
  });

  // PF31b (owner, 4 November 2026): only a payment made by hand asks the solver to confirm; Stripe's or PayPal's word is
  // the record. A by-hand payment still asks (the test above).
  it('a solution merged on GitHub and not accepted: the closed bounty is Closed on Your page, and nothing is owed', async () => {
    const db = board.env.DB;
    const clicks = (await db.prepare('SELECT * FROM paid_clicks WHERE bounty_id = ?').bind(STATE_IDS.owed).all<Record<string, string | number>>()).results;
    const acceptance = (await db.prepare('SELECT * FROM acceptances WHERE bounty_id = ?').bind(STATE_IDS.owed).first<Record<string, string | number>>())!;
    const restore = (table: string, row: Record<string, string | number>) => db.prepare(`INSERT INTO ${table} (${Object.keys(row).join()}) VALUES (${Object.keys(row).map(() => '?').join()})`).bind(...Object.values(row)).run();
    await db.prepare('DELETE FROM paid_clicks WHERE bounty_id = ?').bind(STATE_IDS.owed).run();
    await db.prepare('DELETE FROM acceptances WHERE bounty_id = ?').bind(STATE_IDS.owed).run();
    board.standin.signInAs = { id: 7100, login: 'example-mara' };
    const owner = await fresh();
    try {
      await visit(owner.page, '/me/');
      await owner.page.getByRole('link', { name: 'Sign in with GitHub' }).click();
      await owner.page.waitForURL(/\/me\//);
      const row = owner.page.locator(`[data-bounty="${STATE_IDS.owed}"]`);
      await expect.poll(() => row.getAttribute('data-stage')).toBe('closed');
      expect(await row.innerText()).toContain('Closed');
      expect(await owner.page.locator('main').innerText()).not.toMatch(/merged/i);
      await visit(owner.page, `/b/${STATE_IDS.owed}/`);
      await expect.poll(() => owner.page.locator('main').innerText()).toContain('Closed. Nothing is owed.');
      expect(await owner.page.locator('[data-pay]').count()).toBe(0);
    } finally {
      await owner.close();
      await restore('acceptances', acceptance);
      for (const row of clicks) await restore('paid_clicks', row);
    }
  });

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
      // Restated (3c): the solver reads "Paid to you" and the date with the rail; the long attribution is in the API.
      await expect.poll(() => solver.page.locator('[data-payment]').innerText()).toContain('through Stripe.');
      const card = await solver.page.locator('[data-payment]').innerText();
      expect(card).toContain('Paid to you');
      expect(card).not.toMatch(/confirm/i);
      expect(await solver.page.locator('[data-confirm]').count()).toBe(0);
    } finally {
      await db.prepare('DELETE FROM charges WHERE bounty_id = ?').bind(STATE_IDS.owed).run();
      await solver.close();
    }
  });

  it('KA1: a bounty no longer on GitHub shows its payment alone: no task, no solutions, no project and no link to GitHub', async () => {
    const { page, close } = await fresh({ width: 360 });
    const id = STATE_IDS.owed;
    const real = await (await fetch(`${board.url}/api/bounties/${id}`)).json() as any;
    const gone = { ...real.bounty, gone: true, title: 'Bounty no longer on GitHub', task: '', repository: '', languages: [], links: { issue: null }, solutions: [] };
    await page.route(`**/api/bounties/${id}`, route => route.fulfill({ json: { ...real, bounty: gone } }));
    try {
      await visit(page, `/b/${id}/`);
      await expect.poll(() => page.locator('[data-payment]').innerText()).toContain('Owed to example-quill');
      const text = await page.locator('main').innerText();
      expect(text).toContain('Bounty no longer on GitHub');
      expect(text).toContain('Its payment stays here.');
      expect(text).toContain('example-mara');
      expect(await page.locator('#task, #solutions, [data-issue]').count()).toBe(0);
      expect(await page.locator('main a[href*="github.com"]').count()).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: join(SHOTS, 'ka1-gone.png'), fullPage: true });
    } finally { await close(); }
  });

  it('the front page says it in few words, shows the real product, and leads to the detail', async () => {
    const { page, close } = await fresh();
    await visit(page, '/');
    await expect.poll(() => page.locator('main').innerText()).toContain('can’t finish,');
    const text = await page.locator('main').innerText();
    for (const phrase of ['can’t finish,', 'finished.', 'Pay only for the solution that gets accepted.', 'Only your task and what you commit go public.', 'Omakase Box never runs a solver’s code.', 'We never hold your money.', 'Automatic, one click, or by hand.', 'npx -y omakase-box@latest setup']) expect(text).toContain(phrase);
    expect(await page.locator('main a[href="/start/"]').count()).toBeGreaterThan(0);
    expect(await page.locator('main a[href="/board/"]').count()).toBeGreaterThan(0);
    await close();
  });

  it('PF52: an unready merge says why on the owner\'s card, in one short line, with no setup links', async () => {
    const { page, close } = await fresh();
    const key = `merge_payment_off/${STATE_IDS.owed}`;
    await board.env.DB.prepare(`INSERT INTO meta (key, value) VALUES (?, 'solver-not-ready')`).bind(key).run();
    const original = await (await fetch(`${board.url}/api/bounties/${STATE_IDS.owed}/payment`)).json() as any;
    // Restated (3c): the note is chosen by charge.state; the setup block with its links is removed from the page.
    await page.route(`**/api/bounties/${STATE_IDS.owed}/payment`, r => r.fulfill({ json: { ...original, role: 'owner', payment: { ...original.payment, charge: { state: 'solver-not-ready', words: '', at: new Date(NOW).toISOString() } } } }));
    try {
      await visit(page, `/b/${STATE_IDS.owed}/`);
      await expect.poll(() => page.locator('[data-charge-why]').innerText()).toBe('example-quill can\'t take automatic payments yet.');
      expect(await page.locator('main a[href*="/setup/"]').count()).toBe(0);
      await page.screenshot({ path: join(SHOTS, 'pf52-automatic-charge-off.png'), fullPage: true });
    } finally { await close(); await board.env.DB.prepare('DELETE FROM meta WHERE key = ?').bind(key).run(); }
  });

});