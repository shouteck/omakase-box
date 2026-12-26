// S12: the pay window on the bounty page, in a real browser. The board serves the page; each test gives the window its
// payment answer and reads the requests the window sends.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type LocalBoard, startLocal } from '../../packages/box-platform/src/local.js';
import { seedStates, STATE_IDS } from '../../packages/box-platform/standin/standin.js';
import { NOW, SCHEMA } from './support.js';
import { CARD, choosing, DECLINED, NO_CARD, PAYPAL, person, SPONSOR, STRIPE_LINK, TITLE, view, WALLET, WALLET2, WISE } from './pay-window-fixtures.js';
import { pageEvidence } from './page-evidence.js';
const evidence = pageEvidence();

const PACKAGE = fileURLToPath(new URL('../../packages/box-platform/', import.meta.url));
const OUT = join(PACKAGE, 'out');
const ID = STATE_IDS.owed;

type Sent = { path: string; body: unknown };
type Answer = { status?: number; json?: object; abort?: boolean; hold?: Promise<void> };

describe('the pay window', () => {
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

  /** The page at the bounty's address. `state.view` is what the next read of the payment answers. */
  const open = async (first: object, options: { width?: number; search?: string; hash?: string; answers?: Record<string, Answer> } = {}) => {
    const context = await browser.newContext({ viewport: { width: options.width ?? 1280, height: 900 } });
    const page: Page = await context.newPage();
    page.setDefaultTimeout(4000);
    const state = { view: first as Record<string, unknown>, answers: options.answers ?? {} as Record<string, Answer>, reads: 0, fail: false };
    const sent: Sent[] = [];
    await page.route(`**/api/b/${ID}/payment`, route => { state.reads += 1; return state.fail ? route.fulfill({ status: 500, json: {} }) : route.fulfill({ json: state.view }); });
    await page.route(/\/api\/(b\/[^/]+\/(pay|pay-paypal|pay-saved|authenticate)|me\/card|me\/card\/saved)$/, async route => {
      const path = new URL(route.request().url()).pathname.replace(`/api/b/${ID}/`, '').replace('/api/', '');
      sent.push({ path, body: route.request().postDataJSON() });
      const answer = state.answers[path] ?? { status: 409, json: { error: 'Stopped by the test. Next: nothing.' } };
      await answer.hold;
      if (answer.abort) return route.abort();
      return route.fulfill({ status: answer.status ?? 200, json: answer.json ?? {} });
    });
    await page.goto(`${board.url}/b/${ID}/${options.search ?? ''}${options.hash ?? '#pay'}`);
    const window_ = page.locator('[data-pay-window]');
    return { page, pay: window_, sent, state, close: () => context.close() };
  };
  type Opened = Awaited<ReturnType<typeof open>>;
  const rowWords = async ({ pay }: Opened) => (await pay.locator('.rw1').allInnerTexts()).map(text => text.replace(/\s+/g, ' ').trim());
  const foot = async ({ pay }: Opened) => (await pay.locator('.ft').count()) === 0 ? null : (await pay.locator('.ft').innerText()).replace(/\s+/g, ' ').trim();
  const head = async ({ pay }: Opened) => (await pay.locator('.hd').innerText()).replace(/\s+/g, ' ').trim();
  const names = ({ pay }: Opened) => pay.getByRole('tab').evaluateAll(tabs => tabs.map(tab => tab.getAttribute('aria-label')));
  const ready = async (opened: Opened) => { await expect.poll(() => opened.pay.locator('.rw1').count()).toBeGreaterThan(0); };
  const tab = (opened: Opened, name: string) => opened.pay.getByRole('tab', { name, exact: true }).click();
  const never = async ({ pay }: Opened) => expect(await pay.innerText()).not.toMatch(/one click|by hand/i);

  it('a saved card: the header, the tabs in order, the box ticked and Pay $5 at the foot', async () => {
    const w = await open(view({ payees: [person('sam', [WISE, SPONSOR, PAYPAL])] }));
    await ready(w);
    expect(await head(w)).toBe('You owe sam $5');
    expect(await names(w)).toEqual(['Stripe', 'PayPal', 'Wise', 'GitHub Sponsors']);
    // Only the selected tab shows its name.
    expect((await w.pay.getByRole('tablist').innerText()).trim()).toBe('Stripe');
    expect(await w.pay.getAttribute('aria-label')).toBe('Pay sam');
    const box = w.pay.getByRole('checkbox', { name: 'Pay sam $5 with the saved card' });
    expect(await box.isChecked()).toBe(true);
    expect(await rowWords(w)).toEqual([`sam ${TITLE}`]);
    expect(await foot(w)).toBe('•••• 4242 Replace Pay $5');
    await box.uncheck();
    expect(await rowWords(w)).toEqual([`sam ${TITLE} Pay ↗`]);
    expect(await foot(w)).toBe('•••• 4242 Replace Pay');
    expect(await w.pay.locator('.go').isDisabled()).toBe(true);
    await never(w);
    await w.close();
  });

  it('a card with no label reads Card saved', async () => {
    const w = await open(view({ card: { ...CARD, label: null } }));
    await ready(w);
    expect(await foot(w)).toBe('Card saved Replace Pay $5');
    await w.close();
  });

  it('no card, a declined card, and nobody accepted: the words at the foot', async () => {
    const none = await open(view({ card: NO_CARD }));
    await ready(none);
    expect(await rowWords(none)).toEqual([`sam ${TITLE} Pay ↗`]);
    expect(await foot(none)).toBe('Add card Or add a card to pay sam here. New ones are then paid automatically.');
    expect(await none.pay.getByRole('checkbox').count()).toBe(0);
    await none.close();
    const declined = await open(view({ card: DECLINED, declined_by: 'card', needs: 'declined' }));
    await ready(declined);
    expect(await rowWords(declined)).toEqual([`sam ${TITLE} Pay ↗`]);
    expect(await foot(declined)).toBe('Declined Replace Nothing was charged. Replace it to pay sam here.');
    expect(await declined.pay.locator('.mc.bad').count()).toBe(1);
    expect(await declined.pay.getByRole('checkbox').count()).toBe(0);
    await declined.close();
    const unaccepted = await open(view({ card: null }));
    await ready(unaccepted);
    expect(await foot(unaccepted)).toBe('You pay on Stripe’s page.');
    expect(await unaccepted.pay.locator('.mc').count()).toBe(0);
    await unaccepted.close();
  });

  it('PayPal with one click, then the ways paid by hand: the address, the action, Copied, and the line at the foot', async () => {
    const w = await open(view({ can_pay: false, can_pay_paypal: true, card: null, payees: [person('sam', [STRIPE_LINK, WISE, SPONSOR, WALLET, WALLET2])] }));
    await ready(w);
    expect(await names(w)).toEqual(['Stripe', 'PayPal', 'Wise', 'GitHub Sponsors', 'Wallet']);
    // A Stripe link with no one click is opened like any address.
    expect(await rowWords(w)).toEqual(['sam buy.stripe.com/sam Open ↗']);
    expect(await foot(w)).toBe('It shows as paid once sam confirms.');
    expect(await w.pay.getByRole('link', { name: 'Open ↗' }).getAttribute('href')).toBe(STRIPE_LINK.value);
    await tab(w, 'PayPal');
    expect(await rowWords(w)).toEqual([`sam ${TITLE} Pay ↗`]);
    expect(await foot(w)).toBe('You approve it on PayPal’s page.');
    await w.page.evaluate(() => {
      const copied: string[] = [];
      (window as unknown as { __copied: string[] }).__copied = copied;
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: (text: string) => { copied.push(text); return Promise.resolve(); } }, configurable: true });
    });
    await tab(w, 'Wise');
    expect(await rowWords(w)).toEqual(['sam sam@example.com Copy email']);
    await w.pay.getByRole('button', { name: 'Copy email for sam' }).click();
    expect(await rowWords(w)).toEqual(['sam sam@example.com Copied']);
    await tab(w, 'GitHub Sponsors');
    expect(await rowWords(w)).toEqual(['sam github.com/sponsors/sam Open ↗']);
    await tab(w, 'Wallet');
    expect(await rowWords(w)).toEqual(['sam Base · 0x3a9f…71c4 Copy address', 'sam Solana · 7Np4rT…a1eG Copy address']);
    await w.pay.getByRole('button', { name: 'Copy address for sam' }).nth(1).click();
    expect(await w.page.evaluate(() => (window as unknown as { __copied: string[] }).__copied)).toEqual([WISE.value, WALLET2.value]);
    expect(await w.pay.innerText()).not.toContain('https://');
    await never(w);
    await w.close();
    const me = await open(view({ can_pay_paypal: false, can_pay: false, card: null, payees: [person('sam', [PAYPAL])] }));
    await ready(me);
    expect(await rowWords(me)).toEqual(['sam paypal.me/sam Open ↗']);
    await me.close();
  });

  it('accept first: on a by-hand tab, and with no tab at all', async () => {
    const accept = 'omakase-box accept bt-000000000001 12 abcdefabcdef';
    const w = await open(view({ can_pay: false, can_pay_paypal: false, card: null, payees: [person('sam', [SPONSOR], { accept })] }));
    await ready(w);
    await w.page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: (text: string) => { (window as unknown as { __copied: string }).__copied = text; return Promise.resolve(); } }, configurable: true });
    });
    expect(await rowWords(w)).toEqual(['sam Accept it first to pay this way. Copy command']);
    expect(await foot(w)).toBeNull();
    await w.pay.getByRole('button', { name: 'Copy command for sam' }).click();
    expect(await rowWords(w)).toEqual(['sam Accept it first to pay this way. Copied']);
    expect(await w.page.evaluate(() => (window as unknown as { __copied: string }).__copied)).toBe(accept);
    expect(await w.pay.innerText()).not.toContain('sponsors');
    await w.close();
    const hidden = await open(view({ can_pay: false, can_pay_paypal: false, card: null, payees: [person('sam', [], { accept })] }));
    await ready(hidden);
    expect(await rowWords(hidden)).toEqual(['sam Accept it first, then pay. Copy command']);
    expect(await hidden.pay.getByRole('tab').count()).toBe(0);
    expect(await foot(hidden)).toBeNull();
    await hidden.close();
  });

  it('no way to be paid: no tabs, Ask, no foot', async () => {
    const w = await open(view({ can_pay: false, can_pay_paypal: false, card: null, payees: [person('sam', [])] }));
    await ready(w);
    expect(await rowWords(w)).toEqual(['sam No way to be paid yet Ask ↗']);
    expect(await w.pay.getByRole('link', { name: 'Ask ↗' }).getAttribute('href')).toBe('https://github.com/acme/app/pull/12');
    expect(await w.pay.getByRole('tab').count()).toBe(0);
    expect(await foot(w)).toBeNull();
    await w.close();
  });

  it('choosing: Who gets the $5?, one row each, and Back after choosing', async () => {
    const w = await open(choosing());
    await ready(w);
    expect(await head(w)).toBe('Who gets the $5?');
    expect(await w.pay.getAttribute('aria-label')).toBe('Who gets the $5?');
    expect(await w.pay.getByRole('tab').count()).toBe(0);
    expect(await rowWords(w)).toEqual(['sam Solution #12, merged Choose', 'kim Solution #14, open Choose']);
    expect(await foot(w)).toBe('One is paid.');
    await w.pay.getByRole('button', { name: 'Choose sam' }).click();
    await expect.poll(() => head(w)).toBe('You owe sam $5 Back');
    expect(await foot(w)).toBe('You pay on Stripe’s page.');
    w.state.answers = { pay: { json: {}, status: 409 } };
    await w.pay.getByRole('button', { name: 'Pay ↗' }).click();
    await expect.poll(() => w.sent).toEqual([{ path: 'pay', body: { to: 'sam' } }]);
    await w.pay.getByRole('button', { name: 'Back' }).click();
    await expect.poll(() => head(w)).toBe('Who gets the $5?');
    await w.close();
  });

  it('a changed reward: the two buttons, the sum follows, and every payment sends it', async () => {
    const w = await open(view({ reward_changed: { promised: 5, issue: 8 } }));
    await ready(w);
    expect(await w.pay.locator('[data-reward-changed] .hint1').innerText()).toBe('The reward was changed. Pay which?');
    await w.pay.getByRole('button', { name: '$8, now' }).click();
    expect(await head(w)).toBe('You owe sam $8');
    expect(await w.pay.getByRole('button', { name: '$8, now' }).getAttribute('aria-pressed')).toBe('true');
    expect(await foot(w)).toBe('•••• 4242 Replace Pay $8');
    await w.pay.getByRole('checkbox').uncheck();
    await w.pay.getByRole('button', { name: 'Pay ↗' }).click();
    await expect.poll(() => w.sent.length).toBe(1);
    await tab(w, 'PayPal');
    await w.pay.getByRole('button', { name: '$5, posted' }).click();
    await w.pay.getByRole('button', { name: 'Pay ↗' }).click();
    await expect.poll(() => w.sent.length).toBe(2);
    await tab(w, 'Stripe');
    await w.pay.getByRole('button', { name: '$8, now' }).click();
    await w.pay.getByRole('checkbox').check();
    await w.pay.getByRole('button', { name: 'Pay $8' }).click();
    await expect.poll(() => w.sent.length).toBe(3);
    expect(w.sent).toEqual([{ path: 'pay', body: { reward: 8 } }, { path: 'pay-paypal', body: { reward: 5 } }, { path: 'pay-saved', body: { amount: 8 } }]);
    await w.close();
  });

  it('a Pay ↗ that fails says so under the second line, until the next try', async () => {
    let release!: () => void;
    const w = await open(view({ card: NO_CARD }));
    await ready(w);
    await w.pay.getByRole('button', { name: 'Pay ↗' }).click();
    await expect.poll(() => w.pay.getByRole('alert').innerText()).toBe("Stripe didn't open. Nothing was charged.");
    await tab(w, 'PayPal');
    expect(await w.pay.getByRole('alert').count()).toBe(0);
    await w.pay.getByRole('button', { name: 'Pay ↗' }).click();
    await expect.poll(() => w.pay.getByRole('alert').innerText()).toBe("PayPal didn't open. Nothing was charged.");
    w.state.answers = { 'pay-paypal': { hold: new Promise<void>(resolve => { release = resolve; }), status: 409 } };
    await w.pay.getByRole('button', { name: 'Pay ↗' }).click();
    await expect.poll(() => w.pay.getByRole('alert').count()).toBe(0);
    expect(await w.pay.getByRole('button', { name: 'Pay ↗' }).isDisabled()).toBe(true);
    release();
    await expect.poll(() => w.pay.getByRole('alert').count()).toBe(1);
    await w.close();
  });

  it('Stripe asks the owner to confirm: the Stripe tab alone, Finish ↗', async () => {
    const w = await open(view({ can_authenticate: true, can_pay: false, needs: 'confirm', card: null }), { answers: { authenticate: { status: 409, json: { error: 'No.' } } } });
    await ready(w);
    expect(await names(w)).toEqual(['Stripe']);
    expect(await rowWords(w)).toEqual([`sam ${TITLE} Finish ↗`]);
    expect(await foot(w)).toBe('Stripe asks you to confirm it.');
    await w.pay.getByRole('button', { name: 'Finish ↗' }).click();
    await expect.poll(() => w.sent.map(one => one.path)).toEqual(['authenticate']);
    await expect.poll(() => w.pay.getByRole('alert').innerText()).toBe("Stripe didn't open. Nothing was charged.");
    await w.close();
  });

  it('PayPal waits for approval: its tab alone, Finish ↗ to PayPal’s address; with nobody named, the sum alone', async () => {
    const url = 'https://www.sandbox.paypal.test/checkoutnow?token=A';
    const w = await open(view({ paypal_action_url: url }));
    await ready(w);
    expect(await names(w)).toEqual(['PayPal']);
    expect(await w.pay.getByRole('link', { name: 'Finish ↗' }).getAttribute('href')).toBe(url);
    expect(await foot(w)).toBe('You approve it on PayPal’s page.');
    await w.close();
    const nobody = await open(choosing({ paypal_action_url: url }));
    await ready(nobody);
    expect(await head(nobody)).toBe('$5');
    expect(await rowWords(nobody)).toEqual([`${TITLE} Finish ↗`]);
    expect(await nobody.pay.locator('.av').count()).toBe(0);
    expect(await nobody.pay.getAttribute('aria-label')).toBe('Pay $5');
    await nobody.close();
  });

  it('while it reads, and when it cannot', async () => {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const w = await open(view(), { hash: '' });
    await expect.poll(() => w.page.locator('[data-pay]').count()).toBe(1);
    await w.page.route(`**/api/b/${ID}/payment`, async route => { await held; await route.fulfill({ status: 500, json: {} }); });
    await w.page.locator('[data-pay]').click();
    await expect.poll(() => w.pay.locator('.pc').getAttribute('aria-busy')).toBe('true');
    expect((await w.pay.locator('.pc').boundingBox())!.height).toBe(372);
    expect(await w.pay.locator('.hd, .rw1, .ft').count()).toBe(0);
    release();
    await expect.poll(() => rowWords(w)).toEqual(['Couldn’t load. Close it and try again.']);
    expect(await w.pay.locator('.pc').getAttribute('aria-busy')).toBe('false');
    await w.close();
  });

  it('Pay $5 is sent once; everything is disabled and the row says On its way; paid closes the window', async () => {
    let release!: () => void;
    const w = await open(view(), { answers: { 'pay-saved': { hold: new Promise<void>(resolve => { release = resolve; }), json: { state: 'paid', message: 'Paid.' } } } });
    await ready(w);
    // Two clicks in the same turn, before the button can be drawn disabled.
    await w.pay.locator('.go').evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
    await expect.poll(() => rowWords(w)).toEqual([`sam ${TITLE} On its way`]);
    expect(await w.pay.locator('button:not(:disabled), input:not(:disabled), a').count()).toBe(0);
    await w.page.keyboard.press('Escape');
    expect(await w.pay.getAttribute('open')).not.toBeNull();
    expect(w.sent).toEqual([{ path: 'pay-saved', body: { amount: 5 } }]);
    const reads = w.state.reads;
    release();
    await expect.poll(() => w.page.locator('[data-pay-window][open]').count()).toBe(0);
    await expect.poll(() => w.state.reads).toBeGreaterThan(reads);
    expect(new URL(w.page.url()).hash).toBe('');
    await w.close();
  });

  it('coming closes the window; confirm goes on to authenticate', async () => {
    const coming = await open(view(), { answers: { 'pay-saved': { json: { state: 'coming', message: 'On its way.' } } } });
    await ready(coming);
    await coming.pay.getByRole('button', { name: 'Pay $5' }).click();
    await expect.poll(() => coming.page.locator('[data-pay-window][open]').count()).toBe(0);
    await coming.close();
    const confirm = await open(view(), { answers: { 'pay-saved': { json: { state: 'confirm', message: 'Finish on Stripe.' } }, authenticate: { json: { url: '/start/?confirm' } } } });
    await ready(confirm);
    await confirm.pay.getByRole('button', { name: 'Pay $5' }).click();
    await confirm.page.waitForURL(/\/start\/\?confirm/);
    expect(confirm.sent.map(one => one.path)).toEqual(['pay-saved', 'authenticate']);
    await confirm.close();
  });

  it('declined reads again and shows the declined card; refused keeps the server’s words up to Next', async () => {
    const declined = await open(view(), { answers: { 'pay-saved': { json: { state: 'declined', message: 'The card was declined. Next: replace it.' } } } });
    await ready(declined);
    declined.state.view = view({ card: DECLINED, needs: 'declined' });
    await declined.pay.getByRole('button', { name: 'Pay $5' }).click();
    await expect.poll(() => foot(declined)).toBe('Declined Replace Nothing was charged. Replace it to pay sam here.');
    expect(await declined.pay.getByRole('status').count()).toBe(0);
    await declined.close();
    const refused = await open(view(), { answers: { 'pay-saved': { status: 409, json: { state: 'refused', message: 'This payment just changed. Nothing was charged. Next: reload the page.' } } } });
    await ready(refused);
    const reads = refused.state.reads;
    await refused.pay.getByRole('button', { name: 'Pay $5' }).click();
    await expect.poll(() => refused.pay.getByRole('status').innerText()).toBe('This payment just changed. Nothing was charged.');
    // The message is a line of the card, whole and in its soft colour: no box of its own.
    expect(await refused.pay.getByRole('status').evaluate(node => [getComputedStyle(node).backgroundColor, getComputedStyle(node).color, node.scrollWidth <= node.clientWidth])).toEqual(['rgba(0, 0, 0, 0)', 'rgb(154, 166, 184)', true]);
    await expect.poll(() => refused.state.reads).toBeGreaterThan(reads);
    await expect.poll(() => refused.pay.locator('.go').isDisabled()).toBe(false);
    await refused.close();
  });

  it.each([['no answer', { abort: true }], ['a 503', { status: 503, json: { error: 'Stripe is down. Nothing was charged.' } }]])('%s: we do not know, and Pay stays off until a reload', async (_name, answer) => {
    const w = await open(view(), { answers: { 'pay-saved': answer } });
    await ready(w);
    await w.pay.getByRole('button', { name: 'Pay $5' }).click();
    await expect.poll(() => w.pay.getByRole('status').innerText()).toBe('No answer. Reload the page to see if it was paid.');
    expect(await w.pay.innerText()).not.toContain('Nothing was charged');
    expect(await w.pay.locator('.go').isDisabled()).toBe(true);
    await w.pay.getByRole('button', { name: 'Close' }).click();
    await w.page.locator('[data-pay]').click();
    await ready(w);
    expect(await w.pay.locator('.go').isDisabled()).toBe(true);
    await w.page.reload();
    await ready(w);
    expect(await w.pay.locator('.go').isDisabled()).toBe(false);
    await w.close();
  });

  it('Add card and Replace post this bounty’s id and go where the answer says', async () => {
    for (const card of [NO_CARD, CARD]) {
      const w = await open(view({ card }), { answers: { 'me/card': { json: { url: '/start/?stripe' } } } });
      await ready(w);
      await w.pay.getByRole('button', { name: card === CARD ? /Replace/ : 'Add card' }).click();
      await w.page.waitForURL(/\/start\/\?stripe/);
      expect(w.sent).toEqual([{ path: 'me/card', body: { bounty: ID } }]);
      await w.close();
    }
  });

  it('back from Stripe with a card: sent once while the window is busy, the address cleaned, then read', async () => {
    let release!: () => void;
    const w = await open(view(), { search: '?card=cs_test_1&x=1', answers: { 'me/card/saved': { hold: new Promise<void>(resolve => { release = resolve; }), json: { pay: {} } } } });
    await expect.poll(() => w.sent).toEqual([{ path: 'me/card/saved', body: { session: 'cs_test_1' } }]);
    await expect.poll(() => w.pay.getAttribute('open')).not.toBeNull();
    expect(await w.pay.locator('.pc').getAttribute('aria-busy')).toBe('true');
    release();
    await ready(w);
    expect(await foot(w)).toBe('•••• 4242 Replace Pay $5');
    const url = new URL(w.page.url());
    expect(url.search + url.hash).toBe('?x=1#pay');
    await w.pay.getByRole('button', { name: 'Close' }).click();
    await w.page.locator('[data-pay]').click();
    await ready(w);
    expect(w.sent.length).toBe(1);
    await w.close();
    const failed = await open(view({ card: NO_CARD }), { search: '?card=cs_test_2', answers: { 'me/card/saved': { status: 409, json: { error: 'Stripe does not show a card saved by you in that session. Nothing changed. Next: save the card again.' } } } });
    await ready(failed);
    expect(await failed.pay.getByRole('status').innerText()).toBe('Stripe does not show a card saved by you in that session. Nothing changed.');
    expect(new URL(failed.page.url()).search).toBe('');
    await failed.close();
    // Cancelled on Stripe's page: back at #pay, nothing sent.
    const cancelled = await open(view({ card: NO_CARD }));
    await ready(cancelled);
    expect(cancelled.sent).toEqual([]);
    await cancelled.close();
  });

  it('keyboard: arrows move between tabs, cross, Escape and a click outside close, and focus goes back to the opener', async () => {
    const w = await open(view(), { hash: '' });
    const opener = w.page.locator('[data-pay]');
    const shut = () => expect.poll(() => w.page.locator('[data-pay-window][open]').count()).toBe(0);
    const focused = () => opener.evaluate(node => node === document.activeElement);
    await opener.click();
    await ready(w);
    await w.pay.getByRole('tab', { name: 'Stripe' }).focus();
    await w.page.keyboard.press('ArrowRight');
    await expect.poll(() => w.pay.getByRole('tab', { selected: true }).getAttribute('aria-label')).toBe('PayPal');
    expect(await w.page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('PayPal');
    await w.page.keyboard.press('ArrowLeft');
    await w.page.keyboard.press('ArrowLeft');
    await expect.poll(() => w.pay.getByRole('tab', { selected: true }).getAttribute('aria-label')).toBe('GitHub Sponsors');
    await w.page.keyboard.press('Escape');
    await shut();
    await expect.poll(focused).toBe(true);
    await opener.click();
    await ready(w);
    // It opens at the first tab, ticked.
    expect(await w.pay.getByRole('tab', { selected: true }).getAttribute('aria-label')).toBe('Stripe');
    await w.pay.getByRole('button', { name: 'Close' }).click();
    await shut();
    await expect.poll(focused).toBe(true);
    await opener.click();
    await ready(w);
    await w.page.mouse.click(10, 10);
    await shut();
    await w.close();
  });

  it('on a 390 wide screen: 12 px from each edge, four tabs whole, nothing scrolls sideways', async () => {
    const w = await open(view({ payees: [person('sam', [WISE, SPONSOR, PAYPAL])] }), { width: 390 });
    await ready(w);
    const box = (await w.pay.locator('.pc').boundingBox())!;
    expect([box.x, box.width]).toEqual([12, 366]);
    for (const one of await w.pay.getByRole('tab').all()) {
      const at = (await one.boundingBox())!;
      expect(at.x).toBeGreaterThanOrEqual(box.x);
      expect(at.x + at.width).toBeLessThanOrEqual(box.x + box.width);
    }
    for (const name of ['Stripe', 'PayPal', 'Wise', 'GitHub Sponsors']) {
      await tab(w, name);
      expect(await w.pay.evaluate(node => [...node.querySelectorAll('*'), node].every(el => !['auto', 'scroll'].includes(getComputedStyle(el).overflowX) || el.scrollWidth <= el.clientWidth))).toBe(true);
    }
    expect(await w.page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await w.close();
    // A phone reads the same words as the drawing, and a sentence is never cut off.
    const accept = 'omakase-box accept bt-000000000001 12 abcdefabcdef';
    const narrow = await open(view({ can_pay: false, can_pay_paypal: false, card: null, payees: [person('sam', [WISE])] }), { width: 390 });
    await ready(narrow);
    expect(await rowWords(narrow)).toEqual(['sam sam@example.com Copy email']);
    await narrow.close();
    for (const methods of [[WISE], []]) {
      const cut = await open(view({ can_pay: false, can_pay_paypal: false, card: null, payees: [person('sam', methods, { accept })] }), { width: 390 });
      await ready(cut);
      expect(await cut.pay.locator('.rw1 .t').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await cut.close();
    }
    const wide = await open(view());
    await ready(wide);
    expect((await wide.pay.locator('.pc').boundingBox())!.width).toBe(480);
    await wide.close();
  });
});
