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
    await expect.poll(() => page.locator('main').innerText()).toMatch(/\d+ bounties/);
    await page.click('main .pill:has-text("Rust")');
    await page.waitForURL(/language=Rust/);
    await expect.poll(() => page.locator('main [data-count]').innerText()).toMatch(/^\d+ bounties$/);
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
    await expect.poll(() => page.locator('main a.bty').count()).toBe(20);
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
  const owedCard = async (role: 'other' | 'owner' | 'payee', payeeReady: boolean) => {
    const { page, close } = await fresh();
    const original = await (await fetch(`${board.url}/api/b/${STATE_IDS.owed}`)).json() as any;
    const payment = await (await fetch(`${board.url}/api/b/${STATE_IDS.owed}/payment`)).json() as any;
    const answer = { ...payment, role, payee_ready: payeeReady, viewer: role === 'owner' ? 'example-mara' : role === 'payee' ? 'example-quill' : null, payment: { ...payment.payment, state: 'owed', owed: { to: 'example-quill', amount: 45, since: new Date(NOW).toISOString(), fact: 'pull request #68 merged', source: 'github' }, recorded_paid: null } };
    await page.route(`**/api/b/${STATE_IDS.owed}`, r => r.fulfill({ json: original }));
    await page.route(`**/api/b/${STATE_IDS.owed}/payment`, r => r.fulfill({ json: answer }));
    await visit(page, `/b/${STATE_IDS.owed}/`);
    await page.waitForSelector('[data-payment]');
    return { page, close, card: page.locator('[data-payment]') };
  };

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

  // 4b: a mark that fails says so in the design's words. (The Stripe and PayPal failure words are set in PayWindow.jsx; no fixture here shows their button yet.)
  it('the pay window: a mark that fails says Couldn\'t mark it. Try again.', async () => {
    board.standin.signInAs = { id: 7100, login: 'example-mara' };
    const { page, close } = await fresh();
    await visit(page, '/me/');
    await page.click('[data-primary]');
    await page.waitForSelector('[role=tablist]');
    await visit(page, `/b/${STATE_IDS.owed}/`);
    await page.route(`**/api/b/${STATE_IDS.owed}/paid`, route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'x' }) }));
    await page.click('[data-pay]');
    // Restated (4b): with no way to pay yet, the design's words are "Already paid? Mark as paid"; the mark is the same request.
    await page.locator('[data-pay-window] button', { hasText: /Mark as paid/ }).first().click();
    await expect.poll(() => page.locator('[data-pay-window] [role=alert]').innerText()).toBe("Couldn't mark it. Try again.");
    await close();
  });

  // Markdown (3c follow-up): GitHub's common forms read as they do there, and everything else stays text.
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
    const original = await (await fetch(`${board.url}/api/b/${STATE_IDS.open}`)).json() as any;
    await page.route(`**/api/b/${STATE_IDS.open}`, r => r.fulfill({ json: { ...original, bounty: { ...original.bounty, task } } }));
    await visit(page, `/b/${STATE_IDS.open}/`);
    await page.waitForSelector('main .task-body');
    await check(page);
    await close();
  });

  it.each([
    // Restated to the design's words (3c): the side card's small line and under-line, and the solutions' rows.
    ['open', STATE_IDS.open, ['Reward', 'Paid when a solution is accepted.', 'Copy prompt', 'Paste it into your coding agent to solve this.'], 1],
    ['solutions waiting', STATE_IDS.waiting, ['Reward', 'Paid when a solution is accepted.', '#61', 'by example-fern', '#62', 'by example-quill'], 1],
    ['merged', STATE_IDS.merged, ['Marked as paid', 'example-quill hasn\'t confirmed it yet.', '#63', '#64', 'by example-quill'], 0],
    ['more than one merged', STATE_IDS.moreThanOne, ['Owed to one solver', 'example-mara chooses between #65 and #66.'], 0],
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

  it('an owner can record an off-board payment from Your page when the solver has no listed or connected way to be paid', async () => {
    board.standin.signInAs = { id: 7100, login: 'example-mara' };
    const { page, close } = await fresh();
    try {
      await visit(page, '/me/');
      await page.click('[data-primary]');
      await page.waitForSelector('[role=tablist]');
      await visit(page, `/b/${STATE_IDS.owed}/#pay`);
      const dialog = page.getByRole('dialog', { name: 'Pay example-quill' });
      // Restated (4b): the design's words, and a link that asks the solver on GitHub.
      await expect.poll(() => dialog.innerText()).toContain('No way to pay yet');
      await expect.poll(() => dialog.getByRole('link', { name: /Ask .* on GitHub/ }).count()).toBe(1);
      expect(await dialog.locator('[data-way]').count()).toBe(0);
      expect(await dialog.getByRole('button', { name: /with (Stripe|PayPal)/ }).count()).toBe(0);

      const [recorded] = await Promise.all([
        page.waitForResponse(response => response.request().method() === 'POST' && response.url() === `${board.url}/api/b/${STATE_IDS.owed}/paid`),
        dialog.getByRole('button', { name: /Mark as paid/ }).click({ timeout: 2000 })
      ]);
      expect(recorded.status()).toBe(200);
      // Restated (4b): a mark closes the window; the page shows the marked state.
      await expect.poll(() => page.locator('dialog[open]').count()).toBe(0);
      await visit(page, '/me/');
      await page.waitForSelector('[data-stage-tab="paid"]');
      await page.locator('[data-stage-tab="paid"]').click();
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
    // Restated (3c): the side card carries the state's words; the long attribution sentences are in the API and feed.
    const stranger = await fresh();
    await visit(stranger.page, `/b/${STATE_IDS.owed}/`);
    await expect.poll(() => says(stranger)).toContain('Owed to example-quill');
    expect(await says(stranger)).toContain('Solution #68 was accepted.');
    expect(await stranger.page.locator('[data-pay]').count()).toBe(0);

    const payee = await signedIn(7001, 'example-quill');
    await expect.poll(() => says(payee)).toContain("You're owed");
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
    await owner.page.click('[data-pay-window] button:has-text("Mark as paid")');
    expect((await recorded).status()).toBe(200);
    // Restated (4b): a mark closes the window.
    await expect.poll(() => owner.page.locator('[data-pay-window][open]').count()).toBe(0);
    await expect.poll(() => says(owner)).toContain('Marked as paid');
    expect(await says(owner)).toContain('Waiting for example-quill to confirm it arrived.');

    await visit(payee.page, `/b/${STATE_IDS.owed}/`);
    await expect.poll(() => says(payee)).toContain('Did it arrive?');
    expect(await says(payee)).not.toContain('You said it hasn\'t arrived.');
    await payee.page.click('[data-confirm]');
    await expect.poll(() => says(payee)).toContain('Paid to you');
    await visit(stranger.page, `/b/${STATE_IDS.owed}/`);
    await expect.poll(() => says(stranger)).toContain('example-quill confirmed it arrived.');

    await visit(owner.page, `/b/${STATE_IDS.owed}/`);
    await owner.page.click('text=Undo');
    await expect.poll(() => says(owner)).toContain('You owe example-quill');
    expect(await says(owner)).not.toContain('confirmed it arrived.');
    for (const person of [stranger, payee, owner]) await person.close();
  });

  // PF31: one payment window, opened from the bounty's card, from Your page and from its own address; closing it records
  // nothing; more than one merged solution asks whom first; the solver confirms from Your page; Stripe's two cases differ.
  it('the payment window opens from the card, Your page and #pay; closing records nothing; whom first when two merged', async () => {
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
    // Restated (4b): the drawing's hand view says what is sent to whom, and marks with "Mark as paid".
    await expect.poll(() => owner.page.locator('[data-pay-window]').innerText()).toContain('Send $45 to example-quill');
    expect(await owner.page.locator('[data-pay-window]').innerText()).toContain('Mark as paid');
    // As approved: the way by its name, then its address short (no scheme) and opening outside; not the long method line.
    const byHand = await owner.page.locator('[data-pay-window] [data-way]').filter({ hasText: 'GitHub Sponsors' }).innerText();
    // Restated (4b): a link is opened with "Open" (was an arrow).
    expect(byHand).toMatch(/^GitHub Sponsors\s+sponsors\/example-quill\s+Open$/);
    expect(await owner.page.locator('[data-pay-window]').innerText()).not.toContain('https://');
    await owner.page.click('[data-pay-window] [aria-label=Close]');
    expect(await recordedPaid()).toBe(0);

    // From the bounty's own address: #pay opens it.
    await owner.page.goto(`${board.url}/me/`);
    await owner.page.goto(`${board.url}/b/${STATE_IDS.owed}/#pay`);
    await expect.poll(() => owner.page.locator('[data-pay-window]').isVisible()).toBe(true);
    await owner.page.keyboard.press('Escape');
    expect(await recordedPaid()).toBe(0);

    // Two merged solutions: whom first, only the people; then that person's ways.
    await visit(owner.page, `/b/${STATE_IDS.moreThanOne}/`);
    await owner.page.click('[data-pay]');
    // Restated (4b): the design's title and line; a tap on a person goes straight on (no radio, no Continue).
    await expect.poll(() => owner.page.locator('[data-pay-window]').innerText()).toContain('Who gets the $');
    const choose = await owner.page.locator('[data-pay-window]').innerText();
    expect(choose).toContain('Two solutions were merged. One is paid.');
    expect(choose).toContain('example-fern');
    expect(choose).toContain('example-rook');
    expect(choose).not.toContain("I've paid");
    await owner.page.click('[data-pay-window] button:has-text("example-rook")');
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
      // Restated (3c): the reward-changed line is the design's ("The issue now says $X. <poster> decides which to pay.").
      expect(card).toContain('The issue now says $500.');
      expect(card).toContain('example-mara decides which to pay.');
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
      // Restated (4b): the window asks which reward is paid ("$45, posted" / "$500, now"); the big amount is the picked one,
      // and each provider button pays the amount picked when it is tapped.
      await expect.poll(() => pay.innerText()).toContain('The reward was changed. Pay which?');
      await owner.page.screenshot({ path: join(SHOTS, 'pf63-owner-phone.png'), fullPage: true });
      await pay.getByRole('button', { name: '$500, now' }).click();
      await expect.poll(() => pay.innerText()).toMatch(/\$500\n/);
      await pay.getByRole('button', { name: 'Pay with Stripe', exact: true }).click();
      await expect.poll(() => sent.length).toBe(1);
      await pay.getByRole('button', { name: '$45, posted' }).click();
      await expect.poll(() => pay.innerText()).toMatch(/\$45\n/);
      await pay.getByRole('button', { name: 'Pay with PayPal', exact: true }).click();
      await expect.poll(() => sent.length).toBe(2);
      expect(sent).toEqual([{ reward: 500 }, { reward: 45 }]);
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
      // Restated (3c answer 3): "on merge" goes; the card says "Paid to <solver>" and "<day month>, through Stripe.".
      await expect.poll(() => stranger.page.locator('[data-payment]').innerText()).toContain('Paid to example-quill');
      expect(await stranger.page.locator('[data-payment]').innerText()).toMatch(/\d{1,2} \w+, through Stripe\./);
      await db.prepare(`UPDATE charges SET payment_method = NULL, origin = NULL WHERE bounty_id = ?`).bind(STATE_IDS.owed).run();
      await visit(stranger.page, `/b/${STATE_IDS.owed}/`);
      await expect.poll(() => stranger.page.locator('[data-payment]').innerText()).toContain('through Stripe.');
      await db.prepare(`UPDATE bounties SET issue_state = 'open', closed_at = NULL WHERE id = ?`).bind(STATE_IDS.owed).run();
      await db.prepare(`UPDATE pull_requests SET state = 'open', merged_at = NULL, on_default = NULL, landing_sha = NULL WHERE bounty_id = ? AND number = 68`).bind(STATE_IDS.owed).run();
      for (const provider of [null, 'paypal']) {
        await db.prepare(`UPDATE charges SET origin = 'agent', provider = ? WHERE bounty_id = ?`).bind(provider, STATE_IDS.owed).run();
        await visit(stranger.page, `/b/${STATE_IDS.owed}/`);
        await expect.poll(() => stranger.page.locator('[data-payment]').innerText()).toContain(`through ${provider === 'paypal' ? 'PayPal' : 'Stripe'}.`);
        expect(await stranger.page.locator('[data-payment]').innerText()).not.toContain('on merge');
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
      // Restated (3c): a payment recorded by hand is "Marked as paid" until the solver confirms it, never "Paid".
      await expect.poll(() => stranger.page.locator('[data-payment]').innerText()).toContain('Marked as paid');
      expect(await stranger.page.locator('[data-payment]').innerText()).toContain('example-quill hasn\'t confirmed it yet.');
      expect(await stranger.page.locator('[data-payment]').innerText()).not.toMatch(/Paid to/);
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

  it('the front page says it in few words, shows the real product, and leads to the detail', async () => {
    const { page, close } = await fresh();
    await visit(page, '/');
    await expect.poll(() => page.locator('main').innerText()).toContain('can’t finish,');
    const text = await page.locator('main').innerText();
    for (const phrase of ['can’t finish,', 'finished.', 'Pay only for the solution that gets accepted.', 'Files like .env stay out.', 'Omakase Box never runs a solver’s code.', 'We never hold your money.', 'Automatic, one click, or by hand.', 'npx -y omakase-box setup']) expect(text).toContain(phrase);
    expect(await page.locator('main a[href="/start/"]').count()).toBeGreaterThan(0);
    expect(await page.locator('main a[href="/board/"]').count()).toBeGreaterThan(0);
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
    await close();
  });

  // PF45: support is visible even on the live Stripe-only board; availability still comes from the board.
  it('PF45: the landing page shows PayPal beside Stripe without claiming an unconfigured provider is available', async () => {
    const { page, close } = await fresh({ width: 390 });
    try {
      await page.route('**/api/ways', route => route.fulfill({ json: { by_hand: true, one_click: ['Stripe'], on_merge: true } }));
      await visit(page, '/');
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

    it('an empty stage shows $0 greyed, with None under it', async () => {
      const { page, close } = await at(me([]), null, '/me/#pay');
      const stage = page.locator('[data-stage-tab="due"]');
      expect(await stage.locator('.v').innerText()).toBe('$0');
      expect(await stage.locator('.v').evaluate(element => element.closest('.stage')!.classList.contains('z'))).toBe(true);
      expect(await stage.locator('.c').innerText()).toBe('None');
      await close();
    });

    it('a solver who says it has not arrived is Not arrived in yellow, not Paid', async () => {
      const { page, close } = await at(me([{ id: 'bt-na', title: 'Stuck payment', repository: 'example-org/ledger', issue_number: 9, created_at: day(4), reward: 45, solutions: 1, stage: 'paid', merged: 'example-quill', paid_by: 'Recorded by you', not_arrived: true, note: 'The solver says it has not arrived.', card_failed: false }]), null);
      const chip = page.locator('[data-bounty="bt-na"] .chip');
      expect(await chip.innerText()).toBe('Not arrived');
      expect(await chip.evaluate(element => element.classList.contains('amber'))).toBe(true);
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
      await expect.poll(() => page.locator('main').innerText()).toContain('The board could not be reached. Next: reload this page.');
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
      ['checking', { connected: true, ready: false }, 'Not ready yet.'],
      ['not connected', { connected: false, ready: false }, 'Connect']
    ])('a solver whose Stripe is %s: each status follows what the board says', async (_name, solver, status) => {
      const { page, close } = await open({ ...base, login: 'example-quill', owed_to_you: [debt(STATE_IDS.owed, 'Pay me', 60, 'example-quill', 'example-mara')], solutions: { list: [{ id: STATE_IDS.owed, title: 'Pay me', repository: 'example-org/ledger', pull_number: 5, reward: 60, from: 'example-mara', stage: 'due', one_of: false }] }, methods: [{ kind: 'github-sponsors', value: 'https://github.com/sponsors/example-quill', visibility: 'everyone', link: true }], pay: pay({ solver }) });
      expect(await selected(page)).toContain('Solver');
      expect(await page.locator('.id h1').innerText()).toBe('example-quill');
      const stripe = page.locator('#stripe');
      // Restated (4d(ii)): connected is the green chip; not ready says so in the line with Continue on Stripe; nothing connected has Connect.
      if (status === 'Connected') expect(await stripe.locator('.chip.green').innerText()).toBe('Connected');
      else if (status === 'Not ready yet.') {
        expect(await stripe.innerText()).toContain('Not ready yet.');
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

    it('4d(i): "Yes, it arrived" clears the banner; "Not yet" is sent as not-received and the row reads Not arrived', async () => {
      for (const [says, button] of [['received', 'Yes, it arrived'], ['not-received', 'Not yet']] as const) {
        const sent: any[] = [];
        const { page, close } = await open({ ...base, login: 'example-mara', to_confirm: [arrivedRow], solutions: { list: [paidRow] }, pay: pay(), paypal: { set_up: false, connected: false } }, '/me/#methods');
        await page.route(`**/api/b/${STATE_IDS.merged}/receipt`, route => { sent.push(route.request().postDataJSON()); return route.fulfill({ json: { ok: true } }); });
        const banner = page.locator('[data-banner="arrive"]');
        expect(await banner.innerText()).toMatch(/example-rook says you were paid[\s\S]*\$45/);
        await banner.getByRole('button', { name: button, exact: true }).click();
        await expect.poll(() => page.locator('[data-banner="arrive"]').count()).toBe(0);
        expect(sent).toEqual([{ says }]);
        if (says === 'not-received') expect(await page.locator(`[data-solution="${STATE_IDS.merged}"] .chip`).innerText()).toBe('Not arrived');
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

  it.each(['/how/', '/agents/'])('PF51: %s has static delegate-first links to existing guides', async path => {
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

  it('the front page\'s sections are never blank before they are scrolled to: a full-page capture and a print show them', async () => {
    const { page, close } = await fresh();
    await page.goto(`${board.url}/`);
    const shown = () => page.evaluate(() => [...document.querySelectorAll('.rv')].map(el => getComputedStyle(el).opacity));
    const arriving = await shown();
    expect(arriving.length).toBeGreaterThan(0);
    // Unscrolled, these sections sit below the fold; motion may move them but never hides them.
    expect(arriving.every(opacity => opacity === '1')).toBe(true);
    await page.emulateMedia({ media: 'print' });
    expect((await shown()).every(opacity => opacity === '1')).toBe(true);
    await close();
  });

  it('a copy button copies exactly the words beside it, and says so', async () => {
    const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await context.newPage();
    await page.goto(`${board.url}/how/`);
    await page.click('#hand-off details summary');
    const block = page.locator('main button[aria-label="Copy commands"]');
    await block.click();
    await expect.poll(() => block.innerText()).toBe('Copied');
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    for (const line of ['# Packs and posts', 'omakase-box allow <owner>/<repository>', 'omakase-box apply <id> <n>']) expect(copied).toContain(line);
    await page.locator('main button[aria-label="Copy install line"]').click();
    const install = await page.locator('main code[data-install]').allInnerTexts();
    // Windows' clipboard hands back \r\n for the \n the page wrote.
    await expect.poll(async () => (await page.evaluate(() => navigator.clipboard.readText())).split(/\r?\n/)).toEqual(install);
    await context.close();
  });

  it('a bounty page: the breadcrumb goes to the board, and the branch can be copied', async () => {
    const { page, close } = await fresh();
    await visit(page, `/b/${STATE_IDS.open}/`);
    await page.waitForSelector('nav[aria-label=Breadcrumb]');
    expect(await page.locator('nav[aria-label=Breadcrumb] a').getAttribute('href')).toBe('/board/');
    expect(await page.locator('main button', { hasText: 'Copy prompt' }).count()).toBe(1);
    await close();
  });

  it('a poster\'s HTML in the list renders as text, never executed', async () => {
    const { page, close } = await fresh();
    await page.route('**/api/board', async route => {
      const response = await route.fetch();
      const body = await response.json() as { bounties: { title: string }[] };
      body.bounties[0]!.title = '<img src=x onerror=window.__pwned=1>';
      await route.fulfill({ response, json: body });
    });
    await visit(page, '/board/');
    await expect.poll(() => page.locator('main .btys').innerText()).toContain('<img src=x onerror=');
    expect(await page.locator('main .btys img').count()).toBe(0);
    expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
    await close();
  });

  it('every command on How it works runs with the arguments it prints, in order, through the whole journey', async () => {
    const { page, close } = await fresh();
    await visit(page, '/how/');
    // Text, not what shows: the agent's commands are folded until someone opens them.
    const lines = await page.locator('main code[data-command]').allTextContents();
    await close();
    // The page's own list: a command added, dropped or reworded fails here.
    expect(lines).toEqual([
      'omakase-box allow <owner>/<repository> --reward <reward>',
      'omakase-box create --task TASK.md --why "beyond what this agent can do"',
      'omakase-box post <id> --preview',
      'omakase-box post <id>',
      'omakase-box status <id>',
      'omakase-box look <id> <n>',
      'omakase-box apply <id> <n>'
    ]);
    const world = journeyWorld();
    try {
      const fill = (line: string, values: Record<string, string>): string[] => {
        const words = wordsOf(line);
        expect(words.slice(0, 1)).toEqual(['omakase-box']); // BT63: the site shows the new command; the words after it are the bounty commands
        return words.slice(1).map(word => Object.entries(values).reduce((out, [key, value]) => out.replaceAll(key, value), word));
      };
      const values: Record<string, string> = { '<owner>': 'owner', '<repository>': 'project', '<reward>': '10', '<limit>': '50' };
      const run = (line: string, expected: string) => {
        const { status, output } = world.box(fill(line, values));
        expect(status, `${line}\n${output}`).toBe(0);
        expect(output, line).not.toMatch(/^usage:/m);
        expect(output, line).toContain(expected);
        return output;
      };
      const [allow, create, preview, post, status, look, apply] = lines as [string, string, string, string, string, string, string];
      const paid = 'omakase-box config set paid <id>'; // Off the page, since paying is on the bounty's page; the tool still prints it.
      run(allow, 'owner/project');
      values['<id>'] = /bt-[a-f\d]{12}/.exec(run(create, 'bt-'))![0];
      // A second open bounty: from here a command with no id has to say which one.
      expect(world.box(['bounty', 'create', '--task', 'OTHER.md', '--why', 'another handoff']).status).toBe(0);
      run(preview, 'preview only');
      run(post, 'posted');
      values['<n>'] = String(world.answer(values['<id>']!));
      run(status, values['<id>']!);
      run(look, 'written by the solver');
      for (const line of [look, apply]) {
        const refused = world.box(fill(line.replace('<id> ', ''), values));
        expect(refused.output, line).toContain('name a bounty');
      }
      expect(world.fixed()).toBe(false);
      run(apply, 'applied');
      expect(world.fixed()).toBe(true);
      run(paid, values['<id>']!);
      // Each usage line's arguments are on the page: `look <n>` alone would fail here.
      for (const [line, command, names] of [[post, 'post', ['<id>']], [status, 'status', ['<id>']], [look, 'look', ['<id>', '<n>']], [apply, 'apply', ['<id>', '<n>']]] as const) {
        const usage = /^usage: (.*)$/m.exec(world.box(['bounty', command, '--help']).output)![1]!;
        for (const name of names) {
          expect(usage).toContain(name);
          expect(line, usage).toContain(name);
        }
      }
    } finally {
      world.close();
    }
  }, 180000);

  it('the install line names what the release attaches, and the source lines give a real box', async () => {
    const { page, close } = await fresh();
    await visit(page, '/how/');
    const install = await page.locator('main code[data-install]').allInnerTexts();
    await close();
    const clone = join(PACKAGE, '../..');
    const lines = /## Build\r?\n[\s\S]*?```bash\r?\n([\s\S]*?)```/.exec(readFileSync(join(clone, 'CONTRIBUTING.md'), 'utf8'))![1]!.trim().split(/\r?\n/);
    // The page, the release job and the guide inside the package name one address.
    expect(install).toEqual(['npx -y omakase-box setup']);
    expect(readFileSync(join(clone, 'FIRST-FIVE-MINUTES.md'), 'utf8')).toContain(install[0]!);
    expect(lines).toHaveLength(7);
    expect(lines[0]).toBe('git clone https://github.com/shouteck/omakase-box');
    expect(lines[1]).toBe('cd omakase-box');
    expect(lines[6]).toBe('omakase-box setup');
    for (const script of ['scripts/pnpm.mjs', 'scripts/tooling/package.json']) expect(existsSync(join(clone, script)), script).toBe(true);
    // The printed install line, into a throwaway prefix: it makes a real `box`, and this machine's own commands are untouched.
    const prefix = mkdtempSync(join(tmpdir(), 'kitchen-PF15-prefix-'));
    const env = { ...process.env, npm_config_prefix: prefix, PATH: [prefix, join(prefix, 'bin'), process.env['PATH']].join(delimiter) };
    const run = (line: string, cwd: string) => spawnSync(line, { cwd, env, shell: true, encoding: 'utf8', timeout: 120000 });
    try {
      expect(lines[5]).toBe('npm install -g ./packages/box-cli');
      const installed = run(`${lines[5]!} --no-audit --no-fund`, clone);
      expect(installed.status, installed.stderr).toBe(0);
      const box = run('omakase-box help', prefix);
      expect(box.status, box.stderr).toBe(0);
      expect(box.stdout).toContain('the journey');
    } finally {
      // npm removes its own link first, so deleting the folder cannot follow it into the clone (BT46).
      run('npm uninstall -g @private-task/box-cli --no-audit --no-fund', clone);
      rmSync(prefix, { recursive: true, force: true });
    }
  }, 180000);

  it('your page: an owner sees what they owe and the solver what is owed to them, and each links to the bounty', async () => {
    const signedIn = async (id: number, login: string) => {
      board.standin.signInAs = { id, login };
      const person = await fresh();
      await visit(person.page, '/me/');
      await person.page.click('[data-primary]');
      await person.page.waitForSelector('[role=tablist]');
      return person;
    };
    // PF21: the owner's side opens on the stage waiting on them, Payment due, where what they owe is paid from.
    const owner = await signedIn(7100, 'example-mara');
    expect(await owner.page.locator('[role=tablist][aria-label="Your role"] [role=tab][aria-selected=true]').innerText()).toContain('Owner');
    expect(await owner.page.locator('[data-stage-tab][aria-pressed=true]').count()).toBe(0);
    const owed = owner.page.locator(`[data-bounty="${STATE_IDS.owed}"]`);
    expect(await owed.innerText()).toMatch(/Duplicate rows after a retry[\s\S]*Solved by example-quill[\s\S]*Payment due[\s\S]*\$45$/);
    expect(await owed.getAttribute('href')).toBe(`/b/${STATE_IDS.owed}/`);
    // A row not owed shows its reward as an amount, with its currency sign (PF32 found PF31 had dropped it).
    expect(await owner.page.locator(`[data-bounty="${STATE_IDS.waiting}"] .price`).innerText()).toBe('$45');
    await owner.page.click('[data-stage-tab="due"]');
    // The title is the one way in to the bounty; the Pay button opens the payment window in place (PF31), not a link.
    expect(await owed.getAttribute('href')).toBe(`/b/${STATE_IDS.owed}/`);
    const solver = await signedIn(7001, 'example-quill');
    expect(await solver.page.locator('[role=tablist][aria-label="Your role"] [role=tab][aria-selected=true]').innerText()).toContain('Solver');
    // PF31c: what is owed to the solver is a Payment due row of Your solutions, linking to the bounty, owed by its poster.
    const owedRow = solver.page.locator(`[data-solution="${STATE_IDS.owed}"]`);
    expect(await owedRow.getAttribute('data-stage')).toBe('due');
    // Restated (4d(i)): the chip names who owes, in place of the stage's "Payment due" and the "owed by … since" line.
    expect(await owedRow.innerText()).toMatch(/Duplicate rows after a retry[\s\S]*example-mara owes you[\s\S]*\$45/);
    expect(await owedRow.locator(`a[href="/b/${STATE_IDS.owed}/"]`).count()).toBe(1);
    for (const person of [owner, solver]) await person.close();
  });

  it('your bounties: the stages choose the list, every row has the same shape, and only the owner\'s own bounties are there', async () => {
    board.standin.signInAs = { id: 7100, login: 'example-mara' };
    const { page, close } = await fresh();
    await visit(page, '/me/');
    await page.click('[data-primary]');
    await page.waitForSelector('[data-stage-tab]');
    const stages = await page.locator('[data-stage-tab]').allInnerTexts();
    expect(stages.map(text => text.replace(/\s+/g, ' ').trim())).toEqual(['Waiting $90 3 bounties', 'Solutions in $45 1 bounty', 'Payment due $90 2 bounties', 'Paid $45 1 bounty']);
    const shown = async () => page.locator('[data-bounty]').evaluateAll(rows => rows.map(row => `${(row as HTMLElement).dataset['stage']} ${(row.querySelector('.b') as HTMLElement).innerText}`));
    await page.click('[data-stage-tab="paid"]');
    expect(await shown()).toEqual(['paid Totals round the wrong way']);
    expect(await page.locator(`[data-bounty="${STATE_IDS.merged}"] .meta`).innerText()).toMatch(/Solved by example-quill[\s\S]*Paid by hand/);
    expect(await page.locator(`[data-bounty="${STATE_IDS.merged}"]`).getAttribute('href')).toBe(`/b/${STATE_IDS.merged}/`);
    // The arrow keys move along the stages, as a tab list does.
    await page.focus('[data-stage-tab="paid"]');
    await page.keyboard.press('Enter');
    expect(await page.locator('[data-stage-tab][aria-pressed=true]').count()).toBe(0);
    const all = await shown();
    expect(all).toHaveLength(8);
    // Every bounty on the page is one example-mara opened; none of the 120 other posters' bounties is.
    expect(all.every(entry => !entry.includes('example-org'))).toBe(true);
    expect(all.at(-1)).toBe('closed Export to a format nobody uses');
    await close();
    // A person who posted nothing is told how bounties arrive.
    board.standin.signInAs = { id: 7001, login: 'example-quill' };
    const quill = await fresh();
    await visit(quill.page, '/me/');
    await quill.page.click('[data-primary]');
    // Something is owed to them, so the solver's side opens; the owner's side is one click away.
    await quill.page.click('[aria-label="Your role"] [role=tab]:has-text("Owner")');
    await quill.page.waitForSelector('[data-no-bounties]');
    expect(await quill.page.locator('[data-no-bounties]').innerText()).toContain('No bounties yet');
    await quill.close();
  });

  it('the sign-in page says what it asks for, and an error code in the address shows fixed words only', async () => {
    const { page, close } = await fresh();
    await page.goto(`${board.url}/sign-in/?error=<script>window.__pwned=1</script>`);
    await page.waitForSelector('[data-primary]');
    const plain = await page.locator('main').innerText();
    expect(plain).toContain('public profile only');
    expect(plain).not.toContain('script');
    await page.goto(`${board.url}/sign-in/?error=try-again`);
    await expect.poll(() => page.locator('main [role=alert]').innerText()).toContain('Next: sign in again.');
    await visit(page, '/privacy/');
    const privacy = await page.locator('main').innerText();
    // Restated (privacy as drawn): no analytics, and the stored facts in the drawing's words.
    expect(privacy).toContain('No analytics and no ads');
    for (const stored of ['your account ID', 'We keep Stripe’s IDs', 'the provider’s IDs']) expect(privacy).toContain(stored);
    await close();
  });

  it('the footer names who runs the board and reaches the terms, which say it holds no money', async () => {
    const { page, notFound, close } = await fresh();
    await visit(page, '/board/');
    expect(await page.locator('footer').innerText()).toContain('Free and open source.');
    await page.click('footer >> text=Terms');
    await page.waitForURL(/\/terms\//);
    const terms = await page.locator('main').innerText();
    for (const phrase of ['run by omakase-box', 'never holds money', 'does not guarantee that anyone pays', 'Refunds, disputes and reversals', 'no warranty']) expect(terms).toContain(phrase);
    expect(notFound).toEqual([]);
    await close();
  });

  // @guards BD1
  it('a private repository: not listed, not rendered by direct URL, no bytes in any answer', async () => {
    const { page, close } = await fresh();
    const bodies: string[] = [];
    page.on('response', async response => { try { bodies.push(await response.text()); } catch { /* a redirect has no body */ } });
    await visit(page, `/b/${STATE_IDS.private}/`);
    const text = await page.locator('main').innerText();
    expect(text).toContain('Not on the board');
    // Restated (3c): the server's error line is not shown; the page says what it may be, as designed.
    expect(text).toContain('It may be closed, private or above its owner\'s maximum.');
    await visit(page, '/board/?query=PRIVATE');
    await expect.poll(() => page.locator('main').innerText()).toContain('No bounty matches');
    await visit(page, '/');
    await page.waitForTimeout(200);
    const all = bodies.join('\n');
    for (const secret of ['example-hidden', 'PRIVATE SAMPLE', STATE_IDS.private.slice(3) + '"']) expect(all).not.toContain(secret);
    await close();
  });

  it('no deployed file carries a stranger\'s or a private byte: every file, not only pages', () => {
    const files: string[] = [];
    const walk = (dir: string) => { for (const name of readdirSync(dir)) { const path = join(dir, name); if (path === SHOTS) continue; if (statSync(path).isDirectory()) walk(path); else files.push(path); } };
    walk(OUT);
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      const text = readFileSync(file).toString('latin1');
      for (const secret of ['example-hidden', 'PRIVATE SAMPLE', 'example-mara', 'bt-0d7e4a3c8b65', 'browser-sentinel@example.com']) expect(text.includes(secret), `${file} holds ${secret}`).toBe(false);
    }
  });

  it('every page\'s words stay clear of a money claim', async () => {
    const { page, close } = await fresh();
    for (const path of ['/', '/board/', '/how/', '/agents/', '/me/', '/sign-in/', '/privacy/', '/terms/', `/b/${STATE_IDS.merged}/`]) {
      await visit(page, path);
      expect(moneyClaims(await page.locator('body').innerText()), path).toEqual([]);
    }
    expect(moneyClaims('This bounty is funded and paid out by the board.')).toHaveLength(1);
    await close();
  });

  it('clicks through two pages with nothing answering 404', async () => {
    const { page, notFound, close } = await fresh();
    await visit(page, '/board/');
    await page.click('main a.bty');
    await page.waitForURL(/\/b\/bt-/);
    await expect.poll(() => page.locator('main').innerText()).toContain('Copy prompt');
    await page.click('nav[aria-label=Site] >> text=Get started');
    await page.waitForURL(/\/start\//);
    await page.click('nav[aria-label=Site] a[href="/board/"]');
    await expect.poll(() => page.locator('main [data-count]').innerText()).toContain('bounties');
    expect(notFound).toEqual([]);
    await close();
  });

  it('keyboard: skip link first, then the site name; a visible focus ring', async () => {
    const { page, close } = await fresh();
    await visit(page, '/board/');
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('Skip to content');
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('Omakase Box');
    const outline = await page.evaluate(() => { const s = getComputedStyle(document.activeElement!); return [s.outlineStyle, s.outlineWidth]; });
    expect(outline).toEqual(['solid', '2px']);
    await close();
  });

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

  it('the visual rules, measured on the real pages, both themes and both widths', async () => {
    for (const dark of [false, true]) for (const width of [1280, 390]) {
      const { page, close } = await fresh({ width, dark });
      for (const [name, path] of [['front', '/'], ['start', '/start/'], ['board', '/board/'], ['bounty', `/b/${STATE_IDS.waiting}/`]] as const) {
        await visit(page, path);
        await expect.poll(() => page.locator('main').innerText()).toMatch(/three ways|Set up once|Solve one on GitHub|Browse bounties|Copy prompt/);
        const measured = await page.evaluate(() => {
          const sizes = new Set<string>(); const weights = new Set<string>(); const families = new Set<string>();
          for (const element of document.querySelectorAll('body *')) {
            const style = getComputedStyle(element);
            if ([...element.childNodes].some(node => node.nodeType === 3 && node.textContent?.trim())) { sizes.add(style.fontSize); weights.add(style.fontWeight); families.add(style.fontFamily.split(',')[0]!); }
          }
          return { sizes: [...sizes], weights: [...weights], families: [...families], overflow: document.documentElement.scrollWidth > window.innerWidth, primaries: document.querySelectorAll('[data-primary]').length };
        });
        for (const size of measured.sizes) expect(['12.5px', '13px', '14px', '15px', '16px', '18px', '20px', '22px', '24px', '28px', '30px', '32px', '38px', '40px', '44px', '46px', '56px', '64px', '80px', '92px']).toContain(size);
        for (const weight of measured.weights) expect(['400', '500', '600']).toContain(weight);
        for (const family of measured.families) expect(['"Geist Sans"', '"Geist Mono"']).toContain(family);
        expect(measured.families).toContain('"Geist Sans"');
        expect(measured.overflow).toBe(false);
        expect(measured.primaries).toBeLessThanOrEqual(1);
        await page.screenshot({ path: join(SHOTS, `${name}-${dark ? 'dark' : 'light'}-${width === 390 ? 'phone' : 'desktop'}.png`), fullPage: false });
      }
      await close();
    }
  }, 120000);

  it('How it works makes the solver steps level-three headings under Answer bounties', async () => {
    const { page, close } = await fresh();
    try {
      await visit(page, '/how/');
      const answer = page.getByRole('region', { name: 'Answer bounties' });
      expect(await answer.getByRole('heading', { level: 2 }).allTextContents()).toEqual(['Answer bounties']);
      expect(await answer.getByRole('heading', { level: 3 }).allTextContents()).toEqual([
        'Find one', 'Read the task', 'Answer', 'Get paid'
      ]);
    } finally {
      await close();
    }
  });

  it('every piece of text is readable on what is actually behind it, in both themes', async () => {
    for (const colorScheme of ['light', 'dark'] as const) {
      const context = await browser.newContext({ colorScheme, reducedMotion: 'reduce', viewport: { width: 1280, height: 900 } });
      const page = await context.newPage();
      for (const path of ['/', '/start/', '/how/', '/board/', `/b/${STATE_IDS.waiting}/`]) {
        await visit(page, path);
        const pairs = await page.evaluate(() => {
          const parse = (value: string) => /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/.exec(value)?.slice(1).map(part => part === undefined ? 1 : Number(part));
          const hex = (rgb: number[]) => `#${rgb.slice(0, 3).map(part => Math.round(part).toString(16).padStart(2, '0')).join('')}`;
          const found: { text: string; ink: string; ground: string }[] = [];
          for (const element of document.querySelectorAll('main *')) {
            if (![...element.childNodes].some(node => node.nodeType === 3 && node.textContent?.trim())) continue;
            const ink = parse(getComputedStyle(element).color);
            let at: Element | null = element;
            let ground: number[] | undefined;
            while (at !== null && (ground === undefined || ground[3] === 0)) { ground = parse(getComputedStyle(at).backgroundColor); at = at.parentElement; }
            if (ink !== undefined && ground !== undefined && ground[3] !== 0) found.push({ text: element.textContent!.trim().slice(0, 40), ink: hex(ink), ground: hex(ground) });
          }
          return found;
        });
        expect(pairs.length, path).toBeGreaterThan(5);
        for (const pair of pairs) expect(ratio(pair.ink, pair.ground), `${colorScheme} ${path}: "${pair.text}" ${pair.ink} on ${pair.ground}`).toBeGreaterThanOrEqual(4.5);
      }
      await context.close();
    }
  }, 60000);

  it('contrast meets WCAG 2.2 AA for every text and control colour, computed from the stylesheet', () => {
    const css = readFileSync(join(PACKAGE, 'app/globals.css'), 'utf8');
    const [light, dark] = [css.slice(0, css.indexOf('@media')), css.slice(css.indexOf('@media'))];
    const token = (block: string, name: string) => new RegExp(`--color-${name}: (#[0-9a-f]{6})`).exec(block)![1]!;
    for (const block of [light, dark]) {
      const paper = token(block, 'paper');
      for (const name of ['ink', 'soft', 'accent']) expect(ratio(token(block, name), paper), name).toBeGreaterThanOrEqual(4.5);
      for (const ground of ['surface', 'card']) for (const name of ['ink', 'soft', 'accent']) expect(ratio(token(block, name), token(block, ground)), `${name} on ${ground}`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(token(block, 'button-ink'), token(block, 'button')), 'the button').toBeGreaterThanOrEqual(4.5);
      for (const name of ['code-ink', 'code-soft']) expect(ratio(token(block, name), token(block, 'code')), `${name} on code`).toBeGreaterThanOrEqual(4.5);
    }
    expect(ratio('#ffffff', '#000000')).toBeCloseTo(21, 5);
  });

  // @guards BD1
  it('a repository that turns private after listing is gone from the page at render, in the browser', async () => {
    const standin = board.standin;
    const repository = 'example-org/repo-1';
    const { page, close } = await fresh();
    const entry = standin.issues.find(issue => issue.repository === repository)!;
    await visit(page, `/b/${entry.id}/`);
    expect(await page.locator('main').innerText()).toContain('Copy prompt');
    standin.repositories.get(repository)!.visibility = 'private';
    clock += 6 * MINUTE;
    await visit(page, `/b/${entry.id}/`);
    expect(await page.locator('main').innerText()).toContain('Not on the board');
    await visit(page, `/board/?repository=${repository}`);
    await expect.poll(() => page.locator('main').innerText()).toContain('No bounty matches');
    await close();
  });

  it('PF52: an unready merge says why on the owner\'s card, in one short line, with no setup links', async () => {
    const { page, close } = await fresh();
    const key = `merge_payment_off/${STATE_IDS.owed}`;
    await board.env.DB.prepare(`INSERT INTO meta (key, value) VALUES (?, 'solver-not-ready')`).bind(key).run();
    const original = await (await fetch(`${board.url}/api/b/${STATE_IDS.owed}/payment`)).json() as any;
    // Restated (3c): the note is chosen by charge.state; the setup block with its links is removed from the page.
    await page.route(`**/api/b/${STATE_IDS.owed}/payment`, r => r.fulfill({ json: { ...original, role: 'owner', payment: { ...original.payment, charge: { state: 'solver-not-ready', words: '', at: new Date(NOW).toISOString() } } } }));
    try {
      await visit(page, `/b/${STATE_IDS.owed}/`);
      await expect.poll(() => page.locator('[data-charge-why]').innerText()).toBe('example-quill can\'t take automatic payments yet.');
      expect(await page.locator('main a[href*="/setup/"]').count()).toBe(0);
      await page.screenshot({ path: join(SHOTS, 'pf52-automatic-charge-off.png'), fullPage: true });
    } finally { await close(); await board.env.DB.prepare('DELETE FROM meta WHERE key = ?').bind(key).run(); }
  });

  it('PF59: a merge the maximum did not cover does not blame the solver on the detail page', async () => {
    const { page, close } = await fresh();
    const key = `merge_payment_off/${STATE_IDS.owed}`;
    await board.env.DB.prepare(`INSERT INTO meta (key, value) VALUES (?, 'before-setup')`).bind(key).run();
    try {
      await visit(page, `/b/${STATE_IDS.owed}/`);
      await expect.poll(() => page.locator('main').innerText()).toContain('Owed to example-quill');
      expect(await page.locator('main').innerText()).not.toContain('the solver had no payout account connected');
    } finally { await close(); await board.env.DB.prepare('DELETE FROM meta WHERE key = ?').bind(key).run(); }
  });

  it('PF52: the payout country form can navigate to exactly the supported provider hosts under CSP', async () => {
    const previous = board.env.STRIPE_SECRET_KEY;
    Object.assign(board.env, { STRIPE_SECRET_KEY: 'standin' });
    const { page, close } = await fresh();
    const hosts = ['https://connect.stripe.com', 'https://checkout.stripe.com', 'https://www.paypal.com', 'https://www.sandbox.paypal.com'];
    try {
      board.standin.signInAs = { id: 7100, login: 'example-mara' };
      await page.goto(`${board.url}/auth/github`);
      await page.waitForURL(`${board.url}/me/`);
      for (const host of hosts) {
        const target = `${host}/pf52-csp-proof`;
        await page.route(target, route => route.fulfill({ contentType: 'text/html', body: '<h1>Provider continuation reached</h1>' }));
        const response = await page.goto(`${board.url}/setup/stripe-payouts/`);
        const policy = response!.headers()['content-security-policy']!;
        expect(policy.split('; ').find(part => part.startsWith('form-action'))).toBe(`form-action 'self' ${hosts.join(' ')}`);
        expect(policy).toContain("connect-src 'self'");
        expect(policy).not.toContain('*.');
        await page.getByLabel('Bank account country').selectOption('US');
        await page.locator('form').evaluate((form, action) => { form.setAttribute('action', action); }, target);
        await Promise.all([page.waitForURL(target), page.getByRole('button', { name: 'Continue to Stripe' }).click()]);
        expect(await page.locator('h1').innerText()).toBe('Provider continuation reached');
      }
    } finally { await close(); Object.assign(board.env, { STRIPE_SECRET_KEY: previous }); }
  });

  // PF38: the standard security headers, on every kind of answer the board gives.
  const NEXT_FILE = (): string => {
    const find = (dir: string): string | null => {
      for (const name of readdirSync(dir)) { const full = join(dir, name); if (statSync(full).isDirectory()) { const hit = find(full); if (hit !== null) return hit; } else if (name.endsWith('.js')) return full; }
      return null;
    };
    return `/${find(join(OUT, '_next'))!.slice(OUT.length + 1).replaceAll('\\', '/')}`;
  };

  it('every answer carries the security headers: pages, the JSON, a 404, a redirect and Next\'s own files', async () => {
    const paths = ['/', '/board/', '/how/', '/agents/', '/me/', '/b/x/', '/bounties.json', '/api/board', '/no-such-page/', '/auth/github', NEXT_FILE()];
    for (const path of paths) {
      const answer = await fetch(`${board.url}${path}`, { redirect: 'manual' });
      for (const [name, value] of Object.entries(FIXED_HEADERS)) expect(answer.headers.get(name), `${path} ${name}`).toBe(value);
      const policy = answer.headers.get('content-security-policy');
      const page = (answer.headers.get('content-type') ?? '').startsWith('text/html');
      expect(policy, `${path} policy`).toBe(page ? pagePolicy(await inlineScriptHashes(await answer.text())) : NOT_A_PAGE_POLICY);
      if (page) expect(policy, path).toContain("frame-ancestors 'none'");
    }
    expect((await fetch(`${board.url}/auth/github`, { redirect: 'manual' })).status, 'the redirect is a redirect').toBe(302);
  });

  it('every inline script of every built page is allowed by its hash, and nothing else is', async () => {
    const pages: string[] = [];
    const walk = (dir: string) => { for (const name of readdirSync(dir)) { const full = join(dir, name); if (statSync(full).isDirectory()) walk(full); else if (name.endsWith('.html')) pages.push(full); } };
    walk(OUT);
    expect(pages.length).toBeGreaterThan(5);
    for (const file of pages) {
      const html = readFileSync(file, 'utf8');
      const hashes = await inlineScriptHashes(html);
      const inline = [...html.matchAll(/<script\b(?![^>]*\bsrc\s*=)[^>]*>/gi)].length;
      expect(hashes.length, `${file}: one hash per distinct inline script`).toBeLessThanOrEqual(inline);
      if (inline > 0) expect(hashes.length, file).toBeGreaterThan(0);
      expect(pagePolicy(hashes)).not.toContain("'unsafe-inline' 'self'");
      expect(pagePolicy(hashes).split('; ').find(part => part.startsWith('script-src'))).not.toContain('unsafe-inline');
    }
  });

  it('the files Cloudflare serves without the Worker get the same fixed set, from public/_headers, and every other address runs the Worker first', () => {
    const rules = readFileSync(join(PACKAGE, 'public', '_headers'), 'utf8');
    expect(readFileSync(join(OUT, '_headers'), 'utf8'), 'the build copies it').toBe(rules);
    const lines = rules.split('\n').filter(Boolean);
    expect(lines[0]).toBe('/_next/*');
    const set = Object.fromEntries(lines.slice(1).map(line => { const at = line.indexOf(':'); return [line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim()]; }));
    expect(set).toEqual({ ...FIXED_HEADERS, 'content-security-policy': NOT_A_PAGE_POLICY });
    expect(/^run_worker_first = (.*)$/m.exec(readFileSync(join(PACKAGE, 'wrangler.toml'), 'utf8'))?.[1]).toBe('["/*", "!/_next/*"]');
    const html: string[] = [];
    const walk = (dir: string) => { for (const name of readdirSync(dir)) { const full = join(dir, name); if (statSync(full).isDirectory()) walk(full); else if (name.endsWith('.html')) html.push(full); } };
    walk(join(OUT, '_next'));
    expect(html, 'no page sits where the Worker does not run').toEqual([]);
  });

  it('a page that frames the board is refused, even the board\'s own', async () => {
    // frame-ancestors 'none' refuses every framer, the board's own origin included, and a frame of the board's own origin
    // can be read when it does load: so the board frames one of its pages and reads what arrived.
    const { page, close } = await fresh();
    await visit(page, '/how/');
    const arrived = await page.evaluate(async () => {
      const frame = document.createElement('iframe');
      frame.src = '/board/';
      document.body.append(frame);
      await new Promise(done => { frame.onload = done; setTimeout(done, 3000); });
      try { return frame.contentDocument?.body?.innerText ?? ''; } catch { return ''; }
    });
    expect(arrived, 'the board did not render inside a frame').toBe('');
    await close();
    violations.splice(0, violations.length, ...violations.filter(line => !line.includes('frame')));
  });

  it('the policy stops what an injected part of a page would try: an inline handler, an image from another host, a form to another site', async () => {
    const { page, close } = await fresh();
    await visit(page, '/how/');
    const before = violations.length;
    const tried = await page.evaluate(async () => {
      const seen: string[] = [];
      document.addEventListener('securitypolicyviolation', event => seen.push(event.violatedDirective));
      (window as unknown as { ranHandler?: boolean }).ranHandler = false;
      document.body.insertAdjacentHTML('beforeend', '<img src="/no-such.png" onerror="window.ranHandler = true">');
      const image = document.createElement('img');
      image.src = 'https://example.invalid/pixel.png';
      document.body.append(image);
      const form = document.createElement('form');
      form.action = 'https://example.invalid/collect';
      form.method = 'post';
      form.target = 'pf38-sink';
      const sink = document.createElement('iframe');
      sink.name = 'pf38-sink';
      document.body.append(sink, form);
      form.submit();
      await new Promise(done => setTimeout(done, 1500));
      return { ranHandler: (window as unknown as { ranHandler?: boolean }).ranHandler, seen };
    });
    expect(tried.ranHandler, 'an injected inline handler did not run').toBe(false);
    expect(tried.seen).toEqual(expect.arrayContaining(['script-src-attr', 'img-src', 'form-action']));
    await close();
    // These refusals were the point of this test; any other stays for the last one.
    violations.splice(before);
  });

  it('no page the tests opened broke the security policy', () => {
    expect(violations).toEqual([]);
  });
});

describe('an empty board and a board that cannot read GitHub', () => {
  it('each names its next step', async () => {
    let clock = NOW;
    const board = await startLocal({ schema: SCHEMA, out: OUT, now: () => clock, seed: () => undefined });
    const browser = await chromium.launch();
    try {
      await board.refresh();
      const page = await browser.newPage();
      await page.goto(`${board.url}/board/`);
      await expect.poll(() => page.locator('main').innerText()).toContain('None open right now');
      expect(await page.locator('main a[href="/start/"]').count()).toBe(1);
      // No filter panel over nothing.
      expect(await page.locator('main form[role=search]').count()).toBe(0);
      // The front page simply leaves the list out.
      await page.goto(`${board.url}/`);
      await page.waitForLoadState('networkidle');
      expect(await page.locator('main').innerText()).not.toContain('Newest bounties');
      board.standin.rateLimitAfter = 0;
      board.standin.resetAt = Math.floor((clock + 30 * MINUTE) / 1000);
      clock += 15 * MINUTE;
      await board.refresh();
      await page.goto(`${board.url}/board/`);
      await expect.poll(() => page.locator('main').innerText()).toContain("GitHub can't be reached. Shown as of 12:00 UTC.");
      // The reason is not on the page; the board's answer carries it.
      const answer = await (await fetch(`${board.url}/api/board`)).json() as { stale: string | null };
      expect(answer.stale).toContain("GitHub's rate limit for this hour is used up");
    } finally {
      await browser.close();
      await board.stop();
    }
  });
});

describe('PF41: the empty board says what will be here and how one gets here', () => {
  let board: LocalBoard;
  let browser: Browser;
  beforeAll(async () => {
    board = await startLocal({ schema: SCHEMA, out: OUT, now: () => NOW, seed: () => undefined });
    await board.refresh();
    browser = await chromium.launch();
    mkdirSync(SHOTS, { recursive: true });
  }, 120000);
  afterAll(async () => { await browser?.close(); await board?.stop(); });

  const open = async (options: { width?: number; dark?: boolean } = {}) => {
    const context = await browser.newContext({ viewport: { width: options.width ?? 1440, height: 900 }, colorScheme: options.dark ? 'dark' : 'light' });
    const page = await context.newPage();
    await page.goto(`${board.url}/board/`);
    await page.waitForFunction(() => !document.body.innerText.includes('Reading the board.'));
    return { page, close: () => context.close() };
  };

  it('shows "None open right now" and one way in to /start/, inside main', async () => {
    const { page, close } = await open();
    await expect.poll(() => page.locator('main').innerText()).toContain('None open right now');
    expect(await page.locator('main a[href="/start/"]', { hasText: 'Post a bounty' }).count()).toBe(1);
    await close();
  });

  it('the empty board shows no example bounty', async () => {
    const { page, close } = await open();
    await expect.poll(() => page.locator('main .empty').count()).toBe(1);
    expect(await page.locator('main [data-example]').count()).toBe(0);
    await close();
  });

  it('the sample never reaches the feed or MCP', async () => {
    const mcp = await fetch(`${board.url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'find_bounties', arguments: { limit: 25 } } }) });
    expect(mcp.status).toBe(200);
    const answers = [...await Promise.all(['/bounties.json', '/api/board'].map(async path => {
      const response = await fetch(`${board.url}${path}`);
      expect(response.status, path).toBe(200);
      return response.text();
    })), await mcp.text()];
    for (const text of answers) {
      expect(text).not.toContain('example-org/ledger');
      expect(text).not.toContain('Recurring transactions skip the 31st');
    }
  });

  it('fits a 390-pixel phone, light and dark, and at 1440', async () => {
    for (const [width, dark] of [[390, false], [390, true], [1440, false], [1440, true]] as const) {
      const { page, close } = await open({ width, dark });
      await expect.poll(() => page.locator('main .empty').count()).toBe(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: join(SHOTS, `pf41-board-empty-${width}-${dark ? 'dark' : 'light'}.png`), fullPage: true });
      await close();
    }
  });

  // The get started page (/start/), built from the approved design.
  const startVisit = async (page: Page, path: string) => {
    await page.goto(`${board.url}${path}`);
    // Clicks count only once React has attached its handlers to the page.
    await page.waitForFunction(() => { const b = document.querySelector('.sw button'); return b !== null && Object.keys(b).some(key => key.startsWith('__reactProps')); });
  };
  const startContext = async (options: { width?: number; reduce?: boolean; javaScript?: boolean } = {}) => {
    const context = await browser.newContext({
      viewport: { width: options.width ?? 1200, height: 900 },
      reducedMotion: options.reduce ? 'reduce' : 'no-preference',
      javaScriptEnabled: options.javaScript ?? true,
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    return { page: await context.newPage(), close: () => context.close() };
  };
  const activeStep = (page: Page) => page.locator('.flow.show .steps button[aria-pressed="true"] b').innerText();

  it('START: the three setup steps are named, and Post is the side that opens first', async () => {
    const { page, close } = await startContext();
    try {
      await startVisit(page, '/start/');
      expect(await page.locator('main h2').allInnerTexts()).toEqual(expect.arrayContaining(['Have these three', 'Run one command', 'Say how money moves']));
      expect(await page.getByRole('button', { name: 'Post a bounty' }).getAttribute('aria-pressed')).toBe('true');
      expect(await page.locator('.flow.show .bar .p').innerText()).toBe('Post this bug as a $1 bounty with Omakase Box.');
    } finally { await close(); }
  });

  it('START: the command and both prompts copy exactly, and say Copied for a moment', async () => {
    const { page, close } = await startContext();
    try {
      await startVisit(page, '/start/');
      const command = page.locator('.cmdl button');
      await command.click();
      await expect.poll(() => command.innerText()).toBe('Copied');
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('npx -y omakase-box setup');
      await expect.poll(() => command.innerText(), { timeout: 3000 }).toBe('Copy');

      const prompt = page.locator('.flow.show .bar button');
      await prompt.click();
      await expect.poll(() => prompt.innerText()).toBe('Copied');
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Post this bug as a $1 bounty with Omakase Box.');

      await page.getByRole('button', { name: 'Solve a bounty' }).dispatchEvent('click');
      await prompt.click();
      await expect.poll(() => prompt.innerText()).toBe('Copied');
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Find a bounty to solve with Omakase Box.');
    } finally { await close(); }
  });

  it('START: Post and Solve switch in place, /start/#solve opens Solve, and the page does not scroll', async () => {
    const { page, close } = await startContext();
    try {
      await startVisit(page, '/start/');
      await page.evaluate(() => window.scrollTo(0, 400));
      const before = await page.evaluate(() => window.scrollY);
      await page.getByRole('button', { name: 'Solve a bounty' }).dispatchEvent('click');
      expect(new URL(page.url()).hash).toBe('#solve');
      expect(await page.evaluate(() => window.scrollY)).toBe(before);
      await expect.poll(() => page.locator('.flow.show .bar .p').innerText()).toBe('Find a bounty to solve with Omakase Box.');
      await page.getByRole('button', { name: 'Post a bounty' }).dispatchEvent('click');
      expect(new URL(page.url()).hash).toBe('');
    } finally { await close(); }
    // A fresh visit to /start/#solve opens Solve.
    const arriving = await startContext();
    try {
      await startVisit(arriving.page, '/start/#solve');
      await expect.poll(() => arriving.page.locator('.flow.show .bar .p').innerText()).toBe('Find a bounty to solve with Omakase Box.');
    } finally { await arriving.close(); }
  });

  it('START: the steps play every three seconds, a click holds that panel, and reduced motion shows step one and never plays', async () => {
    const moving = await startContext();
    try {
      await startVisit(moving.page, '/start/');
      expect(await activeStep(moving.page)).toBe('Ask');
      await expect.poll(() => activeStep(moving.page), { timeout: 5000 }).toBe('Wait');
      await moving.page.locator('.flow.show .steps button').nth(2).dispatchEvent('click');
      await moving.page.waitForTimeout(3500);
      expect(await activeStep(moving.page)).toBe('Choose');
    } finally { await moving.close(); }
    const still = await startContext({ reduce: true });
    try {
      await startVisit(still.page, '/start/');
      await still.page.waitForTimeout(6500);
      expect(await activeStep(still.page)).toBe('Ask');
    } finally { await still.close(); }
  }, 60000);

  it('START: without scripts the page shows Post, step one and all its words', async () => {
    const { page, close } = await startContext({ javaScript: false });
    try {
      await page.goto(`${board.url}/start/`);
      const text = await page.locator('main').innerText();
      for (const words of ['Have these three', 'Say how money moves', 'Set your maximum. Add Stripe or PayPal to pay automatically.', 'Default maximum per bounty: $1. Change it and set up automatic payment: omakasebox.dev/me/#pay', 'Post this bug as a $1 bounty with Omakase Box.']) expect(text, words).toContain(words);
      expect(await page.locator('.flow').nth(0).isVisible()).toBe(true);
      expect(await page.locator('.flow').nth(1).isVisible()).toBe(false);
      expect(await page.locator('.flow.show .steps button[aria-pressed="true"] b').innerText()).toBe('Ask');
    } finally { await close(); }
  });

  it('HOME: the subline and both buttons are the topmost element at their own centres, at 1200 and 390 pixels', async () => {
    for (const width of [1200, 390]) {
      const { page, close } = await startContext({ width, reduce: true });
      try {
        await page.goto(`${board.url}/`, { waitUntil: 'networkidle' });
        const hits = await page.evaluate(() => {
          // The painting is pointer-events:none, which elementFromPoint skips; switch it on so the test sees what paints on top.
          const painting = document.querySelector<HTMLElement>('.home .aur');
          if (painting) painting.style.pointerEvents = 'auto';
          const find = (label: string) => [...document.querySelectorAll<HTMLElement>('.home a, .home p')].find(el => el.textContent?.trim() === label || (label === 'subline' && el.matches('.hero .sub')));
          return ['subline', 'Get started', 'Browse bounties'].map(label => {
            const el = find(label);
            if (!el) return `${label}: not found`;
            const box = el.getBoundingClientRect();
            const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            return top !== null && (el === top || el.contains(top)) ? 'ok' : `${label}: covered by ${top?.tagName.toLowerCase()}.${top?.className}`;
          });
        });
        expect(hits, `${width} pixels`).toEqual(['ok', 'ok', 'ok']);
      } finally { await close(); }
    }
  });

  it('START: no sideways scroll at 320 and 1200 pixels', async () => {
    for (const width of [320, 1200]) {
      const { page, close } = await startContext({ width });
      try {
        await startVisit(page, '/start/');
        expect(await page.evaluate(() => document.documentElement.scrollWidth), String(width)).toBeLessThanOrEqual(width);
      } finally { await close(); }
    }
  });
});
