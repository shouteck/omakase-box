import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { assetsFrom } from '../../packages/box-platform/src/local.js';
import { rig, type Rig } from './support.js';

const ORIGIN = 'https://board.test';
const OUT = fileURLToPath(new URL('../../packages/box-platform/out/', import.meta.url));
// Restated (3a): /how/, /agents/, /delegate/ and /earn/ are redirects now, so the public pages are these.
const PUBLIC = ['/', '/start/', '/board/', '/privacy/', '/terms/'];

describe('intent entry points', () => {
  let r: Rig;
  const ask = (path: string, method = 'GET') => handle(new Request(`${ORIGIN}${path}`, { method }), { ...r.env, ASSETS: assetsFrom(OUT) });
  beforeAll(async () => { r = await rig('not-a-real-token'); });
  afterAll(() => r.close());

  // Moved (3a): the posting and solving commands are Get started's now; the order they are given in is kept there.
  it('shows the posting and solving commands in order on Get started', async () => {
    const start = await (await ask('/start/')).text();
    const order = (commands: string[]) => {
      let previous = -1;
      for (const command of commands) {
        const at = start.indexOf(command);
        expect(at, command).toBeGreaterThan(previous);
        previous = at;
      }
    };
    order(['omakase-box post', 'omakase-box status', 'omakase-box apply']);
    order(['omakase-box discover', 'omakase-box take', 'omakase-box submit']);
  });

  it('PF62: public copy explains issue-comment payments without promising success', async () => {
    for (const path of PUBLIC) {
      const html = await (await ask(path)).text();
      expect(html).not.toMatch(/Monid|[Hh]uman approves rewards and pays manually|[Hh]uman approves each reward and pays manually/);
    }
    const privacy = await (await ask('/privacy/')).text();
    // Restated (privacy as drawn): the PayPal line keeps its ID and a label; the maximum is the one in force.
    expect(privacy).toContain('We keep its ID and a label');
    expect(privacy).toContain('Your maximum');
    const terms = await (await ask('/terms/')).text();
    // Restated (terms as drawn): payments follow their providers' terms; automatic payment charges the saved method.
    expect(terms).toContain('Stripe and PayPal payments follow their terms');
    expect(terms).toContain('charge your saved method');
  });

  it('PF62: frontend workflow copy names the payment record sources and the sign-in words', () => {
    const component = (name: string) => readFileSync(fileURLToPath(new URL(`../../packages/box-platform/components/${name}.jsx`, import.meta.url)), 'utf8');
    const payment = component('PayWindow');
    // Restated (4b, the drawings): the window says "Mark as paid"; the command words are the agent's text in llms.txt.
    expect(payment).toContain('Mark as paid');
    expect(readFileSync(fileURLToPath(new URL('../../packages/box-platform/src/llms.ts', import.meta.url)), 'utf8')).toContain('omakase paid <id>');
    // Restated (4b): a recorded payment closes the window, so the record's source words are on the page: "By hand" in the
    // payment fact, and the solver's confirmation in the side card.
    expect(component('PaymentPanel')).toContain("'By hand'");
    expect(readFileSync(fileURLToPath(new URL('../../packages/box-platform/components/side-state.js', import.meta.url)), 'utf8')).toContain('confirmed it arrived.');
    // Restated (last fixes, coordinator): the sign-in page is the signed-out Your page, with one soft privacy line under its button.
    expect(component('SignIn')).toContain('We only read your public profile.');
    expect(component('SignIn')).toContain('SignInButton');
    // The owner's pages never say Stripe is preferred, and the default rail is not explained on them. The payment rules
    // themselves are proved by the pay-on-merge behaviour tests, not by copy.
    for (const name of ['MeView', 'HowYouPay']) expect(component(name)).not.toMatch(/Stripe is preferred|Stripe pays rewards on merge/);
    // Restated (4d(ii)): the wallet no longer carries this sentence.
    expect(component('HowYouPay')).not.toContain('This default applies to eligible automatic and agent-requested payments.');
  });

  it('lists exactly the public canonical pages in XML, including on an empty board', async () => {
    const answer = await ask('/sitemap.xml');
    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-type')).toBe('application/xml; charset=utf-8');
    const xml = await answer.text();
    expect(xml).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?>/);
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect([...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map(match => match[1])).toEqual(PUBLIC.map(path => `https://omakasebox.dev${path}`));
    for (const path of PUBLIC) expect((await ask(path)).status, path).toBe(200);
    expect(xml).not.toMatch(/sign-in|\/me\/|\/b\/|\/auth\/|\/post\/|\/docs\//);
  });

  // Restated (3a): the four pages are redirects now, and the old /post and /docs addresses too.
  it.each([['/post', '/start/'], ['/post/', '/start/'], ['/docs', '/start/'], ['/docs/', '/start/'], ['/how', '/start/'], ['/how/', '/start/'], ['/agents', '/start/'], ['/agents/', '/start/'], ['/delegate', '/start/'], ['/delegate/', '/start/'], ['/earn', '/start/#solve'], ['/earn/', '/start/#solve']])('permanently redirects %s to %s without fetching a missing asset', async (path, target) => {
    for (const method of ['GET', 'HEAD']) {
      const answer = await ask(path, method);
      expect(answer.status).toBe(308);
      expect(answer.headers.get('location')).toBe(`${ORIGIN}${target}`);
    }
  });

  it('refuses writes and leaves unknown pages as 404s', async () => {
    for (const path of ['/sitemap.xml', '/post', '/docs']) expect((await ask(path, 'POST')).status).toBe(405);
    expect((await ask('/no-intent-page/')).status).toBe(404);
  });
});
