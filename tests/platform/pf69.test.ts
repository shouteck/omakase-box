// PF69 (owner, 24 December 2026): the RSS feed, the board's statistics page and its two public numbers addresses are
// withdrawn. Each old address says so and names the feed; the statistics page sends its visitors to the board. MCP
// stays for finding bounties (owner, 25 December 2026), so /mcp must not answer as withdrawn.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { rig, type Rig } from './support.js';

const ORIGIN = 'http://board.test';

describe('the withdrawn addresses', () => {
  let r: Rig;
  beforeAll(async () => { r = await rig('not-a-real-token'); });
  afterAll(() => r.close());

  it('answer 410 with the feed named (/rss.xml, /numbers.json, /numbers.schema.json); /numbers and /numbers/ go to /board/ with 308; /mcp still answers', async () => {
    for (const path of ['/rss.xml', '/numbers.json', '/numbers.schema.json']) {
      const answer = await handle(new Request(`${ORIGIN}${path}`), r.env);
      expect(answer.status, path).toBe(410);
      expect(answer.headers.get('content-type'), path).toContain('application/json');
      expect(await answer.json(), path).toEqual({ error: 'Removed. Next: /bounties.json.' });
    }
    for (const path of ['/numbers', '/numbers/']) {
      const answer = await handle(new Request(`${ORIGIN}${path}`, { redirect: 'manual' }), r.env);
      expect(answer.status, path).toBe(308);
      expect(new URL(answer.headers.get('location')!, ORIGIN).pathname, path).toBe('/board/');
    }
    // Kept: MCP answers a GET with its own refusal, not the withdrawn answer.
    const mcp = await handle(new Request(`${ORIGIN}/mcp`), r.env);
    expect(mcp.status).toBe(405);
  });
});
