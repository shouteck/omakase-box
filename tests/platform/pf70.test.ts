// The owner and solver pages, the statistics addresses, the old redirects and the setup addresses are gone: each is an
// ordinary 404. A bounty page links a person to GitHub.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { assetsFrom } from '../../packages/box-platform/src/local.js';
import { rig, type Rig } from './support.js';

const ORIGIN = 'http://board.test';
const OUT = fileURLToPath(new URL('../../packages/box-platform/out/', import.meta.url));
const component = (name: string) => readFileSync(fileURLToPath(new URL(`../../packages/box-platform/components/${name}.jsx`, import.meta.url)), 'utf8');

describe('removed addresses', () => {
  let r: Rig;
  beforeAll(async () => { r = await rig('not-a-real-token'); });
  afterAll(() => r.close());

  it.each(['/api/payment-setup/poster', '/api/payment-setup/solver', '/api/ways', '/api/pay-on-merge?repository=a/b', '/api/solver/example-quill', '/api/owner/example-mara',
    '/bounties.schema.json', '/rss.xml', '/numbers.json', '/numbers.schema.json', '/numbers', '/post', '/docs', '/how/', '/agents', '/delegate/', '/earn', '/owner/example-mara', '/solver/example-quill/'])('%s is an ordinary 404', async path => {
    const answer = await handle(new Request(`${ORIGIN}${path}`), { ...r.env, ASSETS: assetsFrom(OUT) });
    expect(answer.status).toBe(404);
    expect(answer.headers.get('location')).toBeNull();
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
