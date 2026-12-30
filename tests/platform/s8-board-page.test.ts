// S8: the Bounties page's Completed list, in a real browser, on the built export. The rows are the owner's drawing's rows,
// written straight to the store of a local board (no stand-in read), so the page shows what the drawing shows. A second board
// holds only the open rows, for the nothing-completed state.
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
const DAY = 86400000;
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
const SHOTS = process.env.S8_SHOTS_DIR ?? join(OUT, 's8-screenshots');

type Db = { prepare(sql: string): { bind(...values: (string | number | null)[]): { run(): unknown } } };

/** The drawing's completed rows, in its order: newest first. chip: the words the page gives (Paid, Payment due, none). */
const DRAWN_DONE = [
  { id: 'bt-d00000000001', title: 'Dates one day early for users west of UTC', repo: 'fern/calendar', language: 'TypeScript', amount: 5, solver: 'quill', merged: ago(0.2), chip: 'paid' },
  { id: 'bt-d00000000002', title: 'The search query scans the whole table', repo: 'mara/ledger', language: 'SQL', amount: 1, solver: 'rook', merged: ago(1.2), chip: 'due' },
  { id: 'bt-d00000000003', title: 'Retry a failed upload without starting over', repo: 'rook/courier', language: 'Go', amount: 12, solver: 'fern', merged: ago(3.2), chip: 'paid' },
  { id: 'bt-d00000000004', title: 'Spelling mistakes in the setup guide', repo: 'quill/notes', language: 'CSS', amount: 0, solver: 'mara', merged: ago(5.2), chip: 'none' },
  { id: 'bt-d00000000005', title: 'Tests fail when the clock changes', repo: 'fern/calendar', language: 'Python', amount: 3, solver: 'quill', merged: ago(8.2), chip: 'paid' }
] as const;
/** The drawing's open rows, in its order: newest first, with the solutions each has. */
const DRAWN_OPEN = [
  { id: 'bt-e00000000001', title: 'Checkout button hidden on small phones', repo: 'mara/shopfront', language: 'CSS', amount: 5, created: ago(0.2), solutions: [] as string[] },
  { id: 'bt-e00000000002', title: 'Import stops at the first empty row', repo: 'rook/courier', language: 'Go', amount: 2, created: ago(1.2), solutions: ['rook', 'fern'] },
  { id: 'bt-e00000000003', title: 'Config file ignored on Windows', repo: 'fern/calendar', language: 'Rust', amount: 1, created: ago(4.2), solutions: ['quill'] }
];

/** One posted bounty, its repository, and (when it has one) its state. */
function insertBounty(db: Db, row: { id: string; repo: string; language: string; title: string; amount: number; created: string }) {
  db.prepare('INSERT INTO repositories (name, language, default_branch, read_at, languages) VALUES (?, ?, ?, ?, NULL) ON CONFLICT (name) DO NOTHING').bind(row.repo, row.language, 'main', NOW).run();
  db.prepare(`INSERT INTO bounties (id, repository, issue_number, title, task, poster, poster_id, issue_state, closed_at, amount, created_at, work_commit, seen_at, details_read_at)
    VALUES (?, ?, 1, ?, ?, 'example-mara', 900, 'open', NULL, ?, ?, ?, ?, ?)`)
    .bind(row.id, row.repo, row.title, `${row.title}.`, row.amount, row.created, '0'.repeat(40), NOW, NOW).run();
}
/** A merged solution by a solver, accepted at its merge: it is the one the reward goes to. */
const merged = (db: Db, id: string, login: string, at: string) => {
  db.prepare(`INSERT INTO pull_requests (bounty_id, number, author, author_id, state, opened_at, merged_at) VALUES (?, 1, ?, 77, 'merged', ?, ?)`).bind(id, login, ago(20), at).run();
  db.prepare(`INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES (?, 1, ?, 1, ?)`).bind(id, 'a'.repeat(40), at).run();
};
const paid = (db: Db, id: string, login: string, amount: number) =>
  db.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, payment_intent, at, provider, origin) VALUES (?, 'paid', 1, ?, 'acct_s8', ?, 'card', 'pi_s8', ?, NULL, 'merge')`).bind(id, login, amount, NOW).run();

/** The drawing's five completed rows. */
function doneRows(db: Db) {
  for (const row of DRAWN_DONE) {
    insertBounty(db, { id: row.id, repo: row.repo, language: row.language, title: row.title, amount: row.amount, created: ago(20) });
    merged(db, row.id, row.solver, row.merged);
    if (row.chip === 'paid') paid(db, row.id, row.solver, row.amount);
  }
}
/** The drawing's three open rows. */
function openRows(db: Db) {
  for (const row of DRAWN_OPEN) {
    insertBounty(db, { id: row.id, repo: row.repo, language: row.language, title: row.title, amount: row.amount, created: row.created });
    row.solutions.forEach((login, index) => db.prepare(`INSERT INTO pull_requests (bounty_id, number, author, author_id, state, opened_at, merged_at) VALUES (?, ?, ?, 88, 'open', ?, NULL)`).bind(row.id, index + 1, login, ago(0.5)).run());
  }
}

describe('the Bounties page: Open and Completed', () => {
  const violations: string[] = [];
  let board: LocalBoard;
  let empty: LocalBoard;
  let browser: Browser;
  const clock = NOW;

  const fresh = async (options: { width?: number; dark?: boolean; scale?: number } = {}): Promise<{ page: Page; close(): Promise<void> }> => {
    const context = await browser.newContext({ viewport: { width: options.width ?? 1200, height: 900 }, colorScheme: options.dark ? 'dark' : 'light', deviceScaleFactor: options.scale ?? 1 });
    await context.clock.install({ time: new Date(clock) });
    const page = await context.newPage();
    page.on('console', message => { if (message.type() === 'error' && /Content Security Policy|Refused to (execute|load|apply|frame|connect|run)/i.test(message.text())) violations.push(`${page.url()}: ${message.text().slice(0, 240)}`); });
    return { page, close: () => context.close() };
  };
  const visit = async (page: Page, path: string, base: LocalBoard = board) => {
    await page.goto(`${base.url}${path}`);
    await page.waitForFunction(() => !document.body.innerText.includes('Loading'));
    await page.waitForSelector('main nav[aria-label="Bounties"] a sup, main .box, main .btys, main .nores', { timeout: 10000 });
  };

  beforeAll(async () => {
    const built = spawnSync(process.execPath, [join(PACKAGE, 'node_modules/next/dist/bin/next'), 'build'], { cwd: PACKAGE, encoding: 'utf8', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } });
    if (built.status !== 0) throw new Error(`next build failed:\n${built.stdout}\n${built.stderr}`);
    board = await startLocal({ schema: SCHEMA, out: OUT, now: () => clock, env: { SAMPLE: false } });
    doneRows(board.env.DB as unknown as Db);
    openRows(board.env.DB as unknown as Db);
    empty = await startLocal({ schema: SCHEMA, out: OUT, now: () => clock, env: { SAMPLE: false } });
    openRows(empty.env.DB as unknown as Db);
    browser = await chromium.launch();
    mkdirSync(SHOTS, { recursive: true });
  }, 300000);
  afterAll(async () => { await browser?.close(); await board?.stop(); await empty?.stop(); });

  it('B1: Open and Completed are two links with their totals, the current one marked; a hidden heading says Bounties', async () => {
    const { page, close } = await fresh();
    try {
      await visit(page, '/board/');
      const tabs = page.locator('main nav[aria-label="Bounties"] a');
      expect(await tabs.count()).toBe(2);
      await expect.poll(() => page.locator('main nav[aria-label="Bounties"] a sup').first().innerText()).toBe('3');
      expect(await tabs.nth(0).innerText()).toBe('Open3');
      expect(await tabs.nth(1).innerText()).toBe('Completed5');
      expect(await tabs.nth(0).getAttribute('aria-current')).toBe('page');
      expect(await tabs.nth(1).getAttribute('aria-current')).toBeNull();
      expect(await page.locator('main h1').innerText()).toBe('Bounties');
      expect(await page.locator('main h1').evaluate(node => getComputedStyle(node).position)).toBe('absolute');
      expect(await page.locator('main').innerText()).toContain('Solve one on GitHub. If yours is accepted, you earn the reward.');
    } finally { await close(); }
  });

  it('B1: the totals are absent until the answer comes', async () => {
    const { page, close } = await fresh();
    try {
      await page.route('**/api/board*', async route => { await new Promise(resolve => setTimeout(resolve, 800)); await route.continue(); });
      await page.goto(`${board.url}/board/?show=completed`);
      expect(await page.locator('main nav[aria-label="Bounties"] a sup').count()).toBe(0);
      await page.unroute('**/api/board*');
      await expect.poll(() => page.locator('main nav[aria-label="Bounties"] a sup').count()).toBe(2);
    } finally { await close(); }
  });

  it('B2: Completed is /board/?show=completed, its own page title, and the back button works', async () => {
    const { page, close } = await fresh();
    try {
      await visit(page, '/board/');
      await page.click('main nav[aria-label="Bounties"] >> text=Completed');
      await page.waitForURL(/show=completed/);
      await page.waitForSelector('main .btys');
      expect(new URL(page.url()).pathname).toBe('/board/');
      expect(await page.title()).toBe('Completed bounties · Omakase Box');
      expect(await page.locator('main nav[aria-label="Bounties"] a[aria-current="page"]').innerText()).toContain('Completed');
      await page.goBack();
      await page.waitForURL(url => !url.toString().includes('show='));
      expect(await page.title()).toBe('Open bounties · Omakase Box');
    } finally { await close(); }
  });

  it('B2: switching keeps the search words and drops the other filter, the sort and the page', async () => {
    const { page, close } = await fresh();
    try {
      await visit(page, '/board/?query=Import&sort=reward&language=Go&page=2');
      expect(await page.locator('main nav[aria-label="Bounties"] >> text=Completed').getAttribute('href')).toBe('/board/?show=completed&query=Import');
      expect(await page.locator('main nav[aria-label="Bounties"] >> text=Open').getAttribute('href')).toBe('/board/?query=Import');
    } finally { await close(); }
  });

  it('B2: opened directly, the completed address shows the completed list', async () => {
    const { page, close } = await fresh();
    try {
      await visit(page, '/board/?show=completed');
      // The title is set once the page runs; before that the address's page still shows its own title.
      await expect.poll(() => page.title()).toBe('Completed bounties · Omakase Box');
      expect(await page.locator('main a.bty').count()).toBe(5);
      expect(await page.locator('main').innerText()).toContain('Solved by people and agents.');
    } finally { await close(); }
  });

  it('B3: the completed controls are the search and two sorts; no filter buttons; the count line only with a search', async () => {
    const { page, close } = await fresh();
    try {
      await visit(page, '/board/?show=completed');
      expect(await page.locator('main .seg button').allInnerTexts()).toEqual(['Newest', 'Highest reward']);
      expect(await page.locator('main .pills').count()).toBe(0);
      expect(await page.locator('main [data-count]').count()).toBe(0);
      expect(await page.locator('main [data-clear]').count()).toBe(0);
      await page.fill('main input[type=search]', 'Tests');
      await expect.poll(() => page.locator('main [data-count]').innerText()).toBe('1 bounty');
      expect(await page.locator('main [data-clear]').count()).toBe(1);
      await page.click('main [data-clear]');
      await expect.poll(() => page.locator('main a.bty').count()).toBe(5);
    } finally { await close(); }
  });

  it('B3: Newest is by completion, the drawing order; Highest reward sorts by reward', async () => {
    const { page, close } = await fresh();
    try {
      await visit(page, '/board/?show=completed');
      expect(await page.locator('main a.bty .t').allInnerTexts()).toEqual(DRAWN_DONE.map(row => row.title));
      await page.click('main .seg >> text=Highest reward');
      await page.waitForURL(/sort=reward/);
      await expect.poll(async () => (await page.locator('main a.bty .rw').allInnerTexts()).join(',')).toBe('$12,$5,$3,$1');
    } finally { await close(); }
  });

  it('B4: a completed card has no summary line, the solver and chip on the right, the age below, and links to the bounty', async () => {
    const { page, close } = await fresh();
    try {
      await visit(page, '/board/?show=completed');
      const first = page.locator('main a.bty').first();
      expect(await first.locator('p').count()).toBe(0);
      expect(await first.getAttribute('href')).toBe(`/b/${DRAWN_DONE[0].id}/`);
      expect(await first.locator('.by').innerText()).toBe('quill');
      expect(await first.locator('.chip').innerText()).toBe('Paid');
      expect(await first.locator('.ago').innerText()).toBe('today');
      expect(await page.locator('main a.bty').nth(1).locator('.ago').innerText()).toBe('yesterday');
      expect(await page.locator('main a.bty').nth(2).locator('.ago').innerText()).toBe('3 days ago');
    } finally { await close(); }
  });

  it('B4: on a phone the solver, the chip and the age sit in one row', async () => {
    const { page, close } = await fresh({ width: 390 });
    try {
      await visit(page, '/board/?show=completed');
      const card = page.locator('main a.bty').first();
      const tops = await card.evaluate(node => ['.by', '.chip', '.ago'].map(selector => Math.round(node.querySelector(selector)!.getBoundingClientRect().top)));
      expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(4);
    } finally { await close(); }
  });

  it('B5: the chip is Paid (green, with a tick) or Payment due (blue, with a clock); no reward has no chip', async () => {
    const { page, close } = await fresh();
    try {
      await visit(page, '/board/?show=completed');
      const cards = page.locator('main a.bty');
      expect(await cards.nth(0).locator('.chip').getAttribute('class')).toBe('chip green');
      expect(await cards.nth(0).locator('.chip svg').count()).toBe(1);
      expect(await cards.nth(1).locator('.chip').innerText()).toBe('Payment due');
      expect(await cards.nth(1).locator('.chip').getAttribute('class')).toBe('chip blue');
      expect(await cards.nth(3).locator('.chip').count()).toBe(0);
      expect(await cards.nth(3).locator('.nr').innerText()).toBe('No reward');
    } finally { await close(); }
  });

  it('B8: nothing completed shows the box with its words and button, and no search', async () => {
    const { page, close } = await fresh();
    try {
      await visit(page, '/board/?show=completed', empty);
      expect(await page.locator('main').innerText()).toContain('None completed yet');
      expect(await page.locator('main a:has-text("See open bounties")').getAttribute('href')).toBe('/board/');
      expect(await page.locator('main input[type=search]').count()).toBe(0);
      expect(await page.locator('main nav[aria-label="Bounties"] a sup').nth(1).innerText()).toBe('0');
    } finally { await close(); }
  });

  it('B8: a search with no match says so; a failed answer says it can not load', async () => {
    const { page, close } = await fresh();
    try {
      await visit(page, '/board/?show=completed&query=zzz-nothing');
      await expect.poll(() => page.locator('main').innerText()).toContain('No bounty matches. Try fewer filters.');
      await page.route('**/api/board*', route => route.abort());
      await page.goto(`${board.url}/board/?show=completed&query=x`);
      await expect.poll(() => page.locator('main').innerText()).toContain('Couldn’t load bounties');
    } finally { await close(); }
  });

  it('B9: a 39-letter login and a 100-letter repository wrap at 360 pixels without widening the page', async () => {
    const login = 'a'.repeat(39);
    const repo = `${'b'.repeat(39)}/${'c'.repeat(60)}`;
    const id = 'bt-f00000000009';
    const db = board.env.DB as unknown as Db;
    insertBounty(db, { id, repo, language: 'Go', title: 'A long title that goes on and on and on '.repeat(3), amount: 7, created: ago(2) });
    merged(db, id, login, ago(1));
    paid(db, id, login, 7);
    const { page, close } = await fresh({ width: 360 });
    try {
      await visit(page, '/board/?show=completed');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
      const card = page.locator(`main a.bty[href="/b/${id}/"]`);
      const box = await card.boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(360);
      expect(await card.locator('.by').innerText()).toContain(login);
    } finally {
      await close();
      // The long rows are for this test only: the pictures and the other tests read the drawing's rows.
      for (const table of ['charges', 'pull_requests', 'bounties']) await db.prepare(`DELETE FROM ${table} WHERE ${table === 'bounties' ? 'id' : 'bounty_id'} = ?`).bind(id).run();
      await db.prepare('DELETE FROM repositories WHERE name = ?').bind(repo).run();
    }
  });

  it('the Open list keeps its own empty message and its clear button', async () => {
    const { page, close } = await fresh();
    try {
      await visit(page, '/board/?query=zzz-nothing');
      await expect.poll(() => page.locator('main').innerText()).toContain('No bounty matches. Try fewer filters.');
      expect(await page.locator('main [data-clear]').count()).toBe(1);
      expect(await page.locator('main [data-count]').count()).toBe(0);
    } finally { await close(); }
  });

  it('B10: the pictures of the built page, at 1200, 760 and 390 pixels, light and dark', async () => {
    const shots: [string, number, boolean, string, LocalBoard][] = [];
    for (const width of [1200, 760, 390]) for (const dark of [false, true]) {
      shots.push([`completed-1-done-${width}-${dark ? 'dark' : 'light'}`, width, dark, '/board/?show=completed', board]);
    }
    shots.push(['completed-1-open-1200-light', 1200, false, '/board/', board]);
    shots.push(['completed-1-empty-1200-light', 1200, false, '/board/?show=completed', empty]);
    for (const [name, width, dark, path, base] of shots) {
      const { page, close } = await fresh({ width, dark, scale: width === 390 ? 2 : 1.5 });
      try {
        await visit(page, path, base);
        await page.screenshot({ path: join(SHOTS, `built-${name}.png`), fullPage: true });
      } finally { await close(); }
    }
    expect(violations).toEqual([]);
  }, 300000);
});
