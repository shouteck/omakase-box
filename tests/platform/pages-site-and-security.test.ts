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
  it('the front page\'s sections are never blank before they are scrolled to: a full-page capture and a print show them', async () => {
    const { page, close } = await fresh();
    await page.goto(`${board.url}/`);
    const shown = () => page.evaluate(() => [...document.querySelectorAll('.arrive')].map(el => getComputedStyle(el).opacity));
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
    expect(await page.locator('main button[aria-label="Copy branch name"]').getAttribute('data-copy')).toBe(`box-bounty/${STATE_IDS.open}`);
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
    await expect.poll(() => page.locator('main ul').innerText()).toContain('<img src=x onerror=');
    expect(await page.locator('main ul img').count()).toBe(0);
    expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
    await close();
  });

  it('every command on the front page runs with the arguments it prints, in order, through the whole journey', async () => {
    const { page, close } = await fresh();
    await visit(page, '/how/');
    // Text, not what shows: the agent's commands are folded until someone opens them.
    const lines = await page.locator('main code[data-command]').allTextContents();
    await visit(page, '/');
    const posted = await page.locator('main [data-flow-output=post]').innerText();
    const applied = await page.locator('main [data-flow-output=apply]').innerText();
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
      // The picture's output is what the tool prints, its invented id and address aside.
      const printed = run(post, 'posted');
      expect(printed).toContain(posted.replaceAll('bt-4f2a91c07d3e', values['<id>']!).replace(/https:\/\/github\.com\/example-org\/ledger\/issues\/48$/, ''));
      values['<n>'] = String(world.answer(values['<id>']!));
      run(status, values['<id>']!);
      run(look, 'written by the solver');
      for (const line of [look, apply]) {
        const refused = world.box(fill(line.replace('<id> ', ''), values));
        expect(refused.output, line).toContain('name a bounty');
      }
      expect(world.fixed()).toBe(false);
      const merged = run(apply, 'applied');
      expect(merged.replace(/\b[a-f\d]{40}\b/g, '<commit>')).toContain(applied.replaceAll('bt-4f2a91c07d3e', values['<id>']!).replace('attempt 62', `attempt ${values['<n>']}`).replace(/\b[a-f\d]{40}\b/, '<commit>'));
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
    expect(await owner.page.locator('[data-stage-tab][aria-selected=true]').innerText()).toMatch(/^Payment due\s+2\s+\$90$/);
    const owed = owner.page.locator(`tr[data-bounty="${STATE_IDS.owed}"]`);
    expect(await owed.innerText()).toMatch(/Duplicate rows after a retry\s+example-tidepool\/ledger-lite #55 · \d+ days? ago\s+Payment due\s+Merged · example-quill\s+Pay \$45$/);
    expect(await owed.locator(`a[href="/b/${STATE_IDS.owed}/"]`).count()).toBe(1);
    // A row not owed shows its reward as an amount, with its currency sign (PF32 found PF31 had dropped it).
    await owner.page.click('[data-view="all"]');
    expect(await owner.page.locator(`tr[data-bounty="${STATE_IDS.waiting}"] td:last-child`).innerText()).toBe('$45');
    await owner.page.click('[data-stage-tab="due"]');
    // The title is the one way in to the bounty; the Pay button opens the payment window in place (PF31), not a link.
    expect(await owed.locator('a').evaluateAll(links => links.map(link => link.getAttribute('href')))).toEqual([`/b/${STATE_IDS.owed}/`, 'https://github.com/example-quill']);
    const solver = await signedIn(7001, 'example-quill');
    expect(await solver.page.locator('[role=tablist][aria-label="Your role"] [role=tab][aria-selected=true]').innerText()).toContain('Solver');
    // PF31c: what is owed to the solver is a Payment due row of Your solutions, linking to the bounty, owed by its poster.
    const owedRow = solver.page.locator(`[data-solution="${STATE_IDS.owed}"]`);
    expect(await owedRow.getAttribute('data-stage')).toBe('due');
    expect(await owedRow.innerText()).toMatch(/Duplicate rows after a retry[\s\S]*Payment due[\s\S]*owed by example-mara since[\s\S]*\$45/);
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
    expect(stages.map(text => text.replace(/\s+/g, ' ').trim())).toEqual(['Waiting for solutions 3 $90', 'Solutions in 1 $45', 'Payment due 2 $90', 'Paid 1 $45']);
    expect(await page.locator('[data-stage-tab="due"] [data-waiting-dot]').count()).toBe(1);
    const shown = async () => page.locator('tr[data-bounty]').evaluateAll(rows => rows.map(row => `${(row as HTMLElement).dataset['stage']} ${(row.querySelector('a') as HTMLElement).innerText}`));
    await page.click('[data-stage-tab="paid"]');
    expect(await shown()).toEqual(['paid Totals round the wrong way']);
    expect(await page.locator(`tr[data-bounty="${STATE_IDS.merged}"] [data-detail]`).innerText()).toBe('example-quill · Recorded by you');
    expect(await page.locator(`tr[data-bounty="${STATE_IDS.merged}"] [data-detail] a`).getAttribute('href')).toBe('https://github.com/example-quill');
    // The arrow keys move along the stages, as a tab list does.
    await page.focus('[data-stage-tab="paid"]');
    await page.keyboard.press('ArrowLeft');
    expect(await page.locator('[data-stage-tab][aria-selected=true]').getAttribute('data-stage-tab')).toBe('due');
    await page.click('[data-view="all"]');
    const all = await shown();
    expect(all).toHaveLength(8);
    // Every bounty on the page is one example-mara opened; none of the 120 other posters' bounties is.
    expect(all.every(entry => !entry.includes('example-org'))).toBe(true);
    expect(await page.locator('tr[data-bounty]').evaluateAll(rows => rows.every(row => row.querySelectorAll('td').length === 3))).toBe(true);
    await page.click('[data-view="closed"]');
    expect(await shown()).toEqual(['closed Export to a format nobody uses']);
    await close();
    // A person who posted nothing is told how bounties arrive.
    board.standin.signInAs = { id: 7001, login: 'example-quill' };
    const quill = await fresh();
    await visit(quill.page, '/me/');
    await quill.page.click('[data-primary]');
    // Something is owed to them, so the solver's side opens; the owner's side is one click away.
    await quill.page.click('[aria-label="Your role"] [role=tab]:has-text("Owner")');
    await quill.page.waitForSelector('[data-no-bounties]');
    expect(await quill.page.locator('[data-no-bounties]').innerText()).toContain('omakase-box post');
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
    expect(privacy).toContain('It never asks for your email address');
    for (const stored of ['your Stripe account ID', 'customer and card IDs', 'the provider\'s payment IDs', 'your PayPal account ID']) expect(privacy).toContain(stored);
    await close();
  });

  it('the footer names who runs the board and reaches the terms, which say it holds no money', async () => {
    const { page, notFound, close } = await fresh();
    await visit(page, '/board/');
    expect(await page.locator('footer').innerText()).toContain('Run by omakase-box');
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
    expect(text).toContain('private repository (those are never listed)');
    await visit(page, '/board/?query=PRIVATE');
    await expect.poll(() => page.locator('main').innerText()).toContain('No open bounty matches');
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
    await page.click('main ul li a');
    await page.waitForURL(/\/b\/bt-/);
    await expect.poll(() => page.locator('main').innerText()).toContain('Payment details and terms');
    await page.click('nav[aria-label=Site] >> text=How it works');
    await page.waitForURL(/\/how\//);
    await page.click('nav[aria-label=Site] a[href="/board/"]');
    await expect.poll(() => page.locator('main [aria-live]').innerText()).toContain('open bounties');
    expect(notFound).toEqual([]);
    await close();
  });

  it('keyboard: skip link first, then the site name; a visible focus ring', async () => {
    const { page, close } = await fresh();
    await visit(page, '/board/');
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('Skip to content');
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('omakase-box');
    const outline = await page.evaluate(() => { const s = getComputedStyle(document.activeElement!); return [s.outlineStyle, s.outlineWidth]; });
    expect(outline).toEqual(['solid', '2px']);
    await close();
  });

  // Host-only (K50): on macOS the arrow key on a closed select opens its menu instead of changing the value, so the
  // change never reaches the address (the first hosted macOS run: this step, after the Tab and focus-ring steps had
  // passed, timed out at 30 s). Inferred from that timeout, not observed. Windows and Linux run it.
  it.skipIf(process.platform === 'darwin')('keyboard: a select is reachable and the arrow key changes it', async () => {
    const { page, close } = await fresh();
    await visit(page, '/board/');
    await page.focus('select[name=sort]');
    await page.keyboard.press('ArrowDown');
    await page.waitForURL(/sort=reward/);
    await close();
  });

  it('the visual rules, measured on the real pages, both themes and both widths', async () => {
    for (const dark of [false, true]) for (const width of [1280, 390]) {
      const { page, close } = await fresh({ width, dark });
      for (const [name, path] of [['front', '/'], ['board', '/board/'], ['bounty', `/b/${STATE_IDS.waiting}/`]] as const) {
        await visit(page, path);
        await expect.poll(() => page.locator('main').innerText()).toMatch(/three ways|open bounties.|Payment details and terms/);
        const measured = await page.evaluate(() => {
          const sizes = new Set<string>(); const weights = new Set<string>(); const families = new Set<string>();
          for (const element of document.querySelectorAll('body *')) {
            const style = getComputedStyle(element);
            if ([...element.childNodes].some(node => node.nodeType === 3 && node.textContent?.trim())) { sizes.add(style.fontSize); weights.add(style.fontWeight); families.add(style.fontFamily.split(',')[0]!); }
          }
          return { sizes: [...sizes], weights: [...weights], families: [...families], overflow: document.documentElement.scrollWidth > window.innerWidth, primaries: document.querySelectorAll('[data-primary]').length };
        });
        for (const size of measured.sizes) expect(['13px', '14px', '16px', '20px', '28px', '40px', '56px', '80px']).toContain(size);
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
      for (const path of ['/', '/how/', '/board/', `/b/${STATE_IDS.waiting}/`]) {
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
    expect(await page.locator('main').innerText()).toContain('Payment details and terms');
    standin.repositories.get(repository)!.visibility = 'private';
    clock += 6 * MINUTE;
    await visit(page, `/b/${entry.id}/`);
    expect(await page.locator('main').innerText()).toContain('Not on the board');
    await visit(page, `/board/?repository=${repository}`);
    await expect.poll(() => page.locator('main').innerText()).toContain('No open bounty matches');
    await close();
  });

  it('PF52: an unready merge explains stopped automation and offers payout setup on the detail page', async () => {
    const { page, close } = await fresh();
    const key = `merge_payment_off/${STATE_IDS.owed}`;
    await board.env.DB.prepare(`INSERT INTO meta (key, value) VALUES (?, 'solver-not-ready')`).bind(key).run();
    try {
      await visit(page, `/b/${STATE_IDS.owed}/`);
      const stopped = page.locator('[data-automatic-charge-off]');
      await expect.poll(() => stopped.innerText()).toContain('Automatic payment is off for this bounty');
      expect(await stopped.innerText()).toContain('solver had no payout account connected and ready when the solution was accepted or merged');
      expect(await stopped.innerText()).toContain('pay from the bounty page, or record an outside payment');
      expect(await stopped.getByRole('link', { name: 'Connect Stripe payouts' }).getAttribute('href')).toContain(`/setup/stripe-payouts/?bounty=${STATE_IDS.owed}`);
      expect(await stopped.getByRole('link', { name: 'Connect PayPal payouts' }).getAttribute('href')).toContain(`/setup/paypal-payouts/?bounty=${STATE_IDS.owed}`);
      await page.screenshot({ path: join(SHOTS, 'pf52-automatic-charge-off.png'), fullPage: true });
    } finally { await close(); await board.env.DB.prepare('DELETE FROM meta WHERE key = ?').bind(key).run(); }
  });

  it('PF59: a merge the maximum did not cover does not blame the solver on the detail page', async () => {
    const { page, close } = await fresh();
    const key = `merge_payment_off/${STATE_IDS.owed}`;
    await board.env.DB.prepare(`INSERT INTO meta (key, value) VALUES (?, 'before-setup')`).bind(key).run();
    try {
      await visit(page, `/b/${STATE_IDS.owed}/`);
      await expect.poll(() => page.locator('main').innerText()).toContain('Payment details and terms');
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
      await expect.poll(() => page.locator('main').innerText()).toContain('A bounty appears here a few minutes after someone posts one on a public GitHub repository.');
      expect(await page.locator('main a[href="/how/"]').count()).toBe(1);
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
      await expect.poll(() => page.locator('main').innerText()).toContain(`The board could not read GitHub after 12:00 UTC: GitHub's rate limit for this hour is used up. What you see is from 12:00 UTC. Nothing to do: the board tries again every 15 minutes.`);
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

  it('shows "No open bounties yet." and one way in to /how/ and one to /me/, inside main', async () => {
    const { page, close } = await open();
    await expect.poll(() => page.locator('main').innerText()).toContain('No open bounties yet.');
    expect(await page.locator('main a[href="/how/"]', { hasText: 'Post one with your agent' }).count()).toBe(1);
    expect(await page.locator('main a[href="/me/"]', { hasText: 'List an issue you already have' }).count()).toBe(1);
    await close();
  });

  it('the sample says it is an example and links to no bounty', async () => {
    const { page, close } = await open();
    await expect.poll(() => page.locator('main [data-example]').count()).toBe(1);
    const example = page.locator('main [data-example]');
    expect(await example.innerText()).toContain('An example. Every name in it is invented.');
    expect(await example.innerText()).toContain('example-org/ledger');
    expect(await example.locator('a[href^="/b/"]').count()).toBe(0);
    await close();
  });

  it('the empty board sample text meets AA contrast after compositing opacity in both themes', async () => {
    for (const dark of [false, true]) {
      const { page, close } = await open({ dark });
      try {
        const sample = page.locator('main [data-example]');
        await sample.waitFor();
        const pairs = await sample.locator('p').evaluateAll(elements => {
          const rgb = (color: string) => (color.match(/[\d.]+/g) ?? []).map(Number);
          const hex = (color: number[]) => '#' + color.slice(0, 3).map(value => Math.round(value).toString(16).padStart(2, '0')).join('');
          return elements.map(element => {
            const ink = rgb(getComputedStyle(element).color);
            let opacity = 1;
            let ground: number[] = [];
            for (let at: Element | null = element; at; at = at.parentElement) {
              const style = getComputedStyle(at);
              opacity *= Number(style.opacity);
              const background = rgb(style.backgroundColor);
              if (ground.length === 0 && background[3] !== 0) ground = background;
            }
            return { text: element.textContent, ink: hex(ink.map((value, i) => value * opacity + ground[i]! * (1 - opacity))), ground: hex(ground) };
          });
        });
        for (const pair of pairs) expect(ratio(pair.ink, pair.ground), `${dark ? 'dark' : 'light'}: "${pair.text}" ${pair.ink} on ${pair.ground}`).toBeGreaterThanOrEqual(4.5);
      } finally {
        await close();
      }
    }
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
      await expect.poll(() => page.locator('main [data-example]').count()).toBe(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: join(SHOTS, `pf41-board-empty-${width}-${dark ? 'dark' : 'light'}.png`), fullPage: true });
      await close();
    }
  });
});
