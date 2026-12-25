// PF70 (coordinator, 24 December 2026): the track-record pages of owners and solvers, and their
// /api addresses, are withdrawn. Solvers can work these out from the public bounty feed. An old page
// address goes to the person's GitHub page only when the login has GitHub's form; anything else goes
// to the board. The target host never comes from the address.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { rig, type Rig } from './support.js';

const ORIGIN = 'http://board.test';
const component = (name: string) => readFileSync(fileURLToPath(new URL(`../../packages/box-platform/components/${name}.jsx`, import.meta.url)), 'utf8');

describe('the withdrawn track-record addresses', () => {
  let r: Rig;
  beforeAll(async () => { r = await rig('not-a-real-token'); });
  afterAll(() => r.close());

  const old = (path: string) => handle(new Request(`${ORIGIN}${path}`, { redirect: 'manual' }), r.env);

  it.each([
    ['/owner/example-mara', 'https://github.com/example-mara'],
    ['/owner/example-mara/', 'https://github.com/example-mara'],
    ['/solver/example-quill', 'https://github.com/example-quill'],
    ['/solver/example-quill/', 'https://github.com/example-quill'],
    ['/owner/a-b-c-1', 'https://github.com/a-b-c-1'],
    ['/solver/' + 'a'.repeat(39), 'https://github.com/' + 'a'.repeat(39)],
  ])('%s goes to its GitHub page with 308', async (path, target) => {
    const answer = await old(path);
    expect(answer.status, path).toBe(308);
    expect(answer.headers.get('location'), path).toBe(target);
  });

  it.each([
    ['//evil.example', '/owner///evil.example'],
    ['a double slash under /owner/', '/owner//evil.example'],
    ['a/b', '/solver/a/b'],
    ['sixty letters', '/owner/' + 'a'.repeat(60)],
    ['..%2f', '/owner/..%2f'],
    ['a leading hyphen', '/solver/-example'],
    ['a trailing hyphen', '/owner/example-'],
    ['a double hyphen', '/solver/example--quill'],
    ['a bare /owner', '/owner'],
    ['a bare /solver/', '/solver/'],
  ])('a hostile login (%s) goes to the board with 308, never to another host', async (_label, path) => {
    const answer = await old(path);
    expect(answer.status, path).toBe(308);
    const location = new URL(answer.headers.get('location')!, ORIGIN);
    expect(location.origin, path).toBe(ORIGIN);
    expect(location.pathname, path).toBe('/board/');
  });

  it('a login with a dot is not GitHub\'s form, so it goes to the board and never to the dotted host', async () => {
    const answer = await old('/owner/evil.example');
    expect(new URL(answer.headers.get('location')!, ORIGIN).origin).toBe(ORIGIN);
  });

  it('the API addresses answer 410 with the same body as the other removed addresses', async () => {
    for (const path of ['/api/solver/example-quill', '/api/owner/example-mara', '/api/solver/example-nobody']) {
      const answer = await handle(new Request(`${ORIGIN}${path}`), r.env);
      expect(answer.status, path).toBe(410);
      expect(await answer.json(), path).toEqual({ error: 'Removed. Next: /bounties.json.' });
    }
  });

  it('a malformed login in the old API address is refused by name, and a malformed payment address stays 404', async () => {
    for (const bad of ['a%2Fb', '%3Cscript%3E', '-x', '%E0%A4%A']) expect((await handle(new Request(`${ORIGIN}/api/solver/${bad}`), r.env)).status, bad).toBe(410);
    expect((await handle(new Request(`${ORIGIN}/api/b/%E0%A4%A/payment`), r.env)).status).toBe(404);
  });

  it('the public feed is still served', async () => {
    expect((await handle(new Request(`${ORIGIN}/bounties.json`), r.env)).status).toBe(200);
  });
});

describe('the bounty page links a person to GitHub, not to a board page', () => {
  it.each(['Bounties', 'BountyView', 'PaymentPanel', 'Solutions'])('%s has no link to a withdrawn page', name => {
    expect(component(name)).not.toMatch(/\/(owner|solver)\/\$\{/);
  });

  // Restated (4c(iii), 4d(i)): the owner list and the solver list no longer name a person as a link, so they are not checked here.
  it.each(['BountyView'])('%s links a person to github.com with nofollow', name => {
    // Restated (3c): a bounty page links to its issue from the answer (b.links.issue), still nofollow.
    expect(component(name)).toMatch(/href=\{[^}]*(github\.com|links\.issue)[^}]*\}[^>]*rel="nofollow noopener"/);
  });

  it('the menu has no public-profile entry', () => {
    expect(component('MeView')).not.toContain('Your public profile');
  });
});
