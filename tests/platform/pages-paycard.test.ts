// Your page's payment card, in a real browser: what is due, the tabs by way of payment, the saved card's tick boxes and
// window, a declined row, a payment on its way. /api/me and /api/b/*/pay-saved are answered by fixtures, so each test
// shows exactly the rows it sets and the requests the card sends are the ones it checks.
import { spawnSync } from 'node:child_process';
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
const since = new Date(NOW - 2 * 86400000).toISOString();
const pay = { set_up: true, solver: { connected: false, ready: false }, card: 'visa ending 1111', saved_paypal: false, automatic: { state: 'on', maximum: 100 } };
const base = { signed_in: true, login: 'example-mara', sponsors_page: 'https://github.com/sponsors/example-mara', methods: [], paypal: { set_up: false, connected: false }, you_owe: [], owed_to_you: [], to_confirm: [], solutions: { list: [], more: false }, pay, bounties: { list: [], more: false } };
const due = (id: string, extra: object = {}) => ({ id, title: `Fix ${id}`, amount: 45, since, to: 'example-quill', from: 'example-mara', ways: [{ way: 'stripe' }], via: 'stripe', charge: null, ...extra });

describe('Your page: the payment card', () => {
  let board: LocalBoard;
  let browser: Browser;

  beforeAll(async () => {
    const built = spawnSync(process.execPath, [join(PACKAGE, 'node_modules/next/dist/bin/next'), 'build'], { cwd: PACKAGE, encoding: 'utf8', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } });
    if (built.status !== 0) throw new Error(`next build failed:\n${built.stdout}\n${built.stderr}`);
    board = await startLocal({ schema: SCHEMA, out: OUT, now: () => NOW, seed: () => undefined });
    await board.refresh();
    browser = await evidence.launch(chromium);
  }, 300000);
  afterAll(async () => { await browser?.close(); await board?.stop(); });

  const openWith = async (me: object, sent: { body: string }[] = [], answer: object = { payees: [], payment: { charge: null } }) => {
    const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page: Page = await context.newPage();
    await page.route('**/api/me', route => route.fulfill({ json: me }));
    await page.route('**/api/ways', route => route.fulfill({ json: { by_hand: true, one_click: [], on_merge: false } }));
    const calls = { payment: 0 };
    await page.route(/\/api\/b\/[^/]+\/payment$/, route => { calls.payment += 1; return route.fulfill({ json: answer }); });
    await page.route(/\/api\/b\/[^/]+\/pay-saved$/, async route => {
      sent.push({ body: route.request().postData() ?? '' });
      await route.fulfill({ status: 200, json: { state: 'paid', message: 'Paid.' } });
    });
    await page.goto(`${board.url}/me/`);
    await page.waitForFunction(() => !document.body.innerText.includes('Loading'));
    return { page, close: () => context.close(), calls };
  };

  it('one solver: the header says You owe that solver, with the sum', async () => {
    const { page, close } = await openWith({ ...base, you_owe: [due('bt-aaaaaaaaaaaa')] });
    await expect.poll(() => page.locator('.pc').count()).toBe(1);
    expect(await page.locator('.pc .hd').innerText()).toContain('You owe example-quill');
    expect(await page.locator('.pc .hd .a').innerText()).toBe('$45');
    await close();
  });

  it('several solvers: the header counts solvers and payments', async () => {
    const { page, close } = await openWith({ ...base, you_owe: [due('bt-aaaaaaaaaaaa'), due('bt-bbbbbbbbbbbb', { to: 'example-fern' })] });
    await expect.poll(() => page.locator('.pc').count()).toBe(1);
    expect(await page.locator('.pc .hd').innerText()).toContain('You owe 2 solvers · 2 payments');
    await close();
  });

  it('saved card: Pay is off until a row is ticked, then sends one request per ticked row', async () => {
    const sent: { body: string }[] = [];
    const { page, close } = await openWith({ ...base, you_owe: [due('bt-aaaaaaaaaaaa')] }, sent);
    await expect.poll(() => page.locator('.pc .go').count()).toBe(1);
    expect(await page.locator('.pc .go').isDisabled()).toBe(true);
    await page.locator('.pc .rw1 input[type="checkbox"]').check();
    expect(await page.locator('.pc .go').innerText()).toBe('Pay $45');
    await page.locator('.pc .go').click();
    await expect.poll(() => page.locator('.pc-win').count()).toBe(1);
    expect(await page.locator('.pc-win h3').innerText()).toBe('Pay $45 to 1 solver?');
    await page.locator('.pc-win .yes').click();
    await expect.poll(() => sent.length).toBe(1);
    expect(JSON.parse(sent[0]?.body ?? '{}')).toEqual({ amount: 45 });
    await close();
  });

  it('while the card is declined, no row has a tick box and there is no Select all', async () => {
    const { page, close } = await openWith({ ...base, you_owe: [due('bt-aaaaaaaaaaaa', { charge: 'declined' }), due('bt-bbbbbbbbbbbb', { to: 'example-fern' })] });
    await expect.poll(() => page.locator('.pc .mc.bad').count()).toBe(1);
    expect(await page.locator('.pc .rw1 input[type="checkbox"]').count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Select all' }).count()).toBe(0);
    expect(await page.locator('.pc .mc.bad .bot').innerText()).toContain('Declined');
    await close();
  });

  it('a declined row is like any other: Pay ↗, no Replace in the row, no orange bar', async () => {
    const { page, close } = await openWith({ ...base, you_owe: [due('bt-aaaaaaaaaaaa', { charge: 'declined' })] });
    await expect.poll(() => page.locator('.pc .rw1').count()).toBe(1);
    expect(await page.locator('.pc .rw1 a.cp').innerText()).toBe('Pay ↗');
    expect(await page.locator('.pc .rw1 .cp', { hasText: 'Replace' }).count()).toBe(0);
    expect(await page.locator('.pc .rw1.bad').count()).toBe(0);
    await close();
  });

  it('a declined payment stands in every tab its solver takes', async () => {
    const { page, close } = await openWith({ ...base, you_owe: [due('bt-aaaaaaaaaaaa', { charge: 'declined', ways: [{ way: 'stripe' }, { way: 'wise-email' }] })] });
    await expect.poll(() => page.locator('.pc .tab').count()).toBe(2);
    await page.getByRole('tab', { name: 'Wise' }).click();
    expect(await page.locator('.pc .rw1').count()).toBe(1);
    await close();
  });

  it('nothing saved, two payments due: Pay all 2 at once. New ones are paid automatically.', async () => {
    const { page, close } = await openWith({ ...base, pay: { ...pay, card: null }, you_owe: [due('bt-aaaaaaaaaaaa'), due('bt-bbbbbbbbbbbb', { to: 'example-fern' })] });
    await expect.poll(() => page.locator('.pc .hint1').count()).toBe(1);
    expect(await page.locator('.pc .hint1').innerText()).toBe('Pay all 2 at once. New ones are paid automatically.');
    await close();
  });

  it('nothing saved, one payment due: Or add a card to pay the solver here.', async () => {
    const { page, close } = await openWith({ ...base, pay: { ...pay, card: null }, you_owe: [due('bt-aaaaaaaaaaaa')] });
    await expect.poll(() => page.locator('.pc .hint1').count()).toBe(1);
    expect(await page.locator('.pc .hint1').innerText()).toBe('Or add a card to pay example-quill here. New ones are then paid automatically.');
    await close();
  });

  it('declined, two payments due: Replace it to pay all 2 at once.', async () => {
    const { page, close } = await openWith({ ...base, you_owe: [due('bt-aaaaaaaaaaaa', { charge: 'declined' }), due('bt-bbbbbbbbbbbb', { to: 'example-fern' })] });
    await expect.poll(() => page.locator('.pc .hint1').count()).toBe(1);
    expect(await page.locator('.pc .hint1').innerText()).toBe('Replace it to pay all 2 at once.');
    await close();
  });

  it('declined, one payment due: Replace it to pay the solver here.', async () => {
    const { page, close } = await openWith({ ...base, you_owe: [due('bt-aaaaaaaaaaaa', { charge: 'declined' })] });
    await expect.poll(() => page.locator('.pc .hint1').count()).toBe(1);
    expect(await page.locator('.pc .hint1').innerText()).toBe('Replace it to pay example-quill here.');
    await close();
  });

  it('no payment in the tab is waiting to be paid: no sentence at the foot', async () => {
    const { page, close } = await openWith({ ...base, pay: { ...pay, card: null }, you_owe: [due('bt-aaaaaaaaaaaa', { charge: 'coming' })] });
    await expect.poll(() => page.locator('.pc .way').count()).toBe(1);
    expect(await page.locator('.pc .hint1').count()).toBe(0);
    expect(await page.locator('.pc').innerText()).not.toContain('Pay it from here.');
    await close();
  });

  it('the PayPal tab has one line at its foot and its rows pay on PayPal’s page', async () => {
    const { page, close } = await openWith({ ...base, you_owe: [due('bt-aaaaaaaaaaaa', { ways: [{ way: 'paypal' }], via: 'paypal' })] });
    await expect.poll(() => page.locator('.pc .ft').count()).toBe(1);
    expect(await page.locator('.pc .ft').innerText()).toBe('You approve each one on PayPal’s page.');
    expect(await page.locator('.pc .mc').count()).toBe(0);
    expect(await page.locator('.pc .rw1 a.cp').innerText()).toBe('Pay ↗');
    await close();
  });

  it('by hand: the second line is the address (no protocol, wallet shortened), the title while it is missing', async () => {
    const answer = { payees: [
      { login: 'example-quill', methods: [{ kind: 'wallet', value: '0x3a9f4c2b8e1d7f0a9c3b5e6d4a2f1e0b71c4', chain: 'Base' }] },
      { login: 'example-fern', methods: [{ kind: 'wise-email', value: 'fern@example.com' }] },
      { login: 'example-juno', methods: [{ kind: 'github-sponsors', value: 'https://github.com/sponsors/juno' }] },
    ], payment: { charge: null } };
    const { page, close } = await openWith({ ...base, pay: { ...pay, card: null }, you_owe: [due('bt-aaaaaaaaaaaa', { ways: [{ way: 'wallet' }], via: null }), due('bt-bbbbbbbbbbbb', { to: 'example-fern', ways: [{ way: 'wise-email' }], via: null }), due('bt-cccccccccccc', { to: 'example-juno', ways: [{ way: 'github-sponsors' }], via: null })] }, [], answer);
    await page.getByRole('tab', { name: 'Wallet' }).click();
    await expect.poll(() => page.locator('.pc .rw1 .t').first().innerText()).toBe('Base · 0x3a9f…71c4');
    await page.getByRole('tab', { name: 'Wise' }).click();
    await expect.poll(() => page.locator('.pc .rw1 .t').first().innerText()).toBe('fern@example.com');
    await page.getByRole('tab', { name: 'GitHub Sponsors' }).click();
    await expect.poll(() => page.locator('.pc .rw1 .t').first().innerText()).toBe('github.com/sponsors/juno');
    await close();
  });

  it('no solver chosen: the first line is the title and the second Choose who to pay, never a row named Choose', async () => {
    const { page, close } = await openWith({ ...base, you_owe: [due('bt-aaaaaaaaaaaa', { to: null, ways: [], via: null, title: 'Fix the ledger export' })] });
    await expect.poll(() => page.locator('.pc .rw1 .n').count()).toBe(1);
    expect(await page.locator('.pc .rw1 .n').innerText()).toBe('Fix the ledger export');
    expect(await page.locator('.pc .rw1 .t').innerText()).toBe('Choose who to pay');
    expect(await page.locator('.pc').innerText()).not.toContain('Choose\n');
    await close();
  });

  it('the window names the saved card: Stripe •••• 1111', async () => {
    const { page, close } = await openWith({ ...base, you_owe: [due('bt-aaaaaaaaaaaa')] });
    await expect.poll(() => page.locator('.pc .rw1 input[type="checkbox"]').count()).toBe(1);
    await page.locator('.pc .rw1 input[type="checkbox"]').check();
    await page.locator('.pc .go').click();
    await expect.poll(() => page.locator('.pc-win').count()).toBe(1);
    expect(await page.locator('.pc-win .ln .m').innerText()).toBe('Stripe •••• 1111');
    await close();
  });

  it('a payment on its way has no box and no button', async () => {
    const { page, close } = await openWith({ ...base, you_owe: [due('bt-aaaaaaaaaaaa', { charge: 'coming' })] });
    await expect.poll(() => page.locator('.pc .way').count()).toBe(1);
    expect(await page.locator('.pc .way').innerText()).toBe('On its way');
    expect(await page.locator('.pc .rw1 input').count()).toBe(0);
    await close();
  });

  it('a solver with no way to be paid is listed under Other', async () => {
    const { page, close } = await openWith({ ...base, you_owe: [due('bt-aaaaaaaaaaaa', { ways: [], via: null })] });
    await expect.poll(() => page.locator('.pc .tab').count()).toBe(1);
    expect(await page.locator('.pc .tab').first().innerText()).toContain('Other');
    expect(await page.locator('.pc .rw1 .p').innerText()).toBe('$45');
    await close();
  });

  it('one solver who takes Wise and a wallet: each tab shows and copies its own address, and the address is asked for once', async () => {
    const answer = { payees: [{ login: 'example-quill', methods: [{ kind: 'wise-email', value: 'quill@example.com' }, { kind: 'wallet', value: '0x3a9f4c2b8e1d7f0a9c3b5e6d4a2f1e0b71c4', chain: 'Base' }] }], payment: { charge: null } };
    const { page, close, calls } = await openWith({ ...base, pay: { ...pay, card: null }, you_owe: [due('bt-aaaaaaaaaaaa', { ways: [{ way: 'wise-email' }, { way: 'wallet' }], via: null })] }, [], answer);
    await page.evaluate(() => {
      (window as unknown as { __copied: string[] }).__copied = [];
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: (t: string) => { (window as unknown as { __copied: string[] }).__copied.push(t); return Promise.resolve(); } }, configurable: true });
    });
    await expect.poll(() => page.locator('.pc .rw1 .t').first().innerText()).toBe('quill@example.com');
    await page.getByRole('tab', { name: 'Wallet' }).click();
    await expect.poll(() => page.locator('.pc .rw1 .t').first().innerText()).toBe('Base · 0x3a9f…71c4');
    await page.getByRole('button', { name: 'Copy address for example-quill' }).click();
    expect(await page.evaluate(() => (window as unknown as { __copied: string[] }).__copied)).toEqual(['0x3a9f4c2b8e1d7f0a9c3b5e6d4a2f1e0b71c4']);
    await page.getByRole('tab', { name: 'Wise' }).click();
    await expect.poll(() => page.locator('.pc .rw1 .t').first().innerText()).toBe('quill@example.com');
    expect(calls.payment).toBe(1);
    await close();
  });

  it('the last payment is paid: the card disappears, the rest of the page stays, and no error is thrown', async () => {
    const sent: { body: string }[] = [];
    const { page, close } = await openWith({ ...base, you_owe: [due('bt-aaaaaaaaaaaa')] }, sent);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await expect.poll(() => page.locator('.pc .rw1 input[type="checkbox"]').count()).toBe(1);
    await page.route('**/api/me', route => route.fulfill({ json: { ...base, you_owe: [] } }));
    await page.locator('.pc .rw1 input[type="checkbox"]').check();
    await page.locator('.pc .go').click();
    await page.locator('.pc-win .yes').click();
    await expect.poll(() => page.locator('.pc').count()).toBe(0);
    expect(await page.getByText('Your bounties').first().isVisible()).toBe(true);
    expect(errors).toEqual([]);
    await close();
  });
});
