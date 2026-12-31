// FT1: one bounty's answer holds the whole stored task, in the JSON answer and in the MCP answer.
// The task forms are the three that cost the most to encode: plain letters, characters of three and four bytes, and
// control characters, each of which JSON writes as a six-byte escape. Each form is stored at the website's maximum,
// 65,536 units (refresh.ts TASK_MAX), and ends with words the test can find.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { idOf, type StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { NOW, refreshUntilDone, rig, type Rig } from './support.js';

const ORIGIN = 'http://board.test';
const ask = (r: Rig, path: string, init?: RequestInit) => handle(new Request(`${ORIGIN}${path}`, init), r.env);
// The website's own worst case for one answer: 6 bytes for each of 65,536 units, plus 32 KiB for the rest.
const DETAIL_BYTES_MAX = 6 * 65536 + 32 * 1024;
const TASK_MAX = 65536;
const ENDING = ' FT1-LAST-WORDS.';
const REPO = 'example-org/whole';

/** Three and four byte characters in turn, to exactly `units` UTF-16 units. A four byte character is two units. */
function mixed(units: number): string {
  let text = '';
  for (let i = 0; text.length < units; i++) text += i % 2 === 0 || text.length + 2 > units ? '\u20ac' : '\u{1F600}';
  return text;
}

const FORMS: [string, string][] = [
  ['plain letters', 'a'.repeat(TASK_MAX - ENDING.length) + ENDING],
  ['three and four byte characters', mixed(TASK_MAX - ENDING.length) + ENDING],
  ['control characters, the longest escape', '\u0001'.repeat(TASK_MAX - ENDING.length) + ENDING],
  ['4,001 characters', 'e'.repeat(4000) + '!']
];

const issue = (n: number, task: string): StandinIssue => ({ id: idOf(0xf200 + n), repository: REPO, number: 8200 + n, title: `Whole task ${n}`, task, poster: 'seed-poster', amount: 25, createdAt: new Date(NOW - n * 3600000).toISOString(), pulls: [] });

describe('a bounty\'s whole task', () => {
  let r: Rig;
  beforeAll(async () => {
    r = await rig('not-a-real-token');
    r.standin.repositories.set(REPO, { language: 'TypeScript', visibility: 'public' });
    FORMS.forEach(([, task], n) => r.standin.issues.push(issue(n, task)));
    await refreshUntilDone(r);
    r.clock.at = NOW;
  }, 120000);
  afterAll(() => r.close());

  it.each(FORMS.map((form, n) => [...form, n] as const))('the JSON answer holds the whole task: %s', async (_name, task, n) => {
    const answer = await ask(r, `/bounties/${idOf(0xf200 + n)}.json`);
    expect(answer.status).toBe(200);
    const text = await answer.text();
    const { bounty } = JSON.parse(text);
    expect(bounty.poster_says).toEqual({ title: `Whole task ${n}`, task });
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(DETAIL_BYTES_MAX);
  });

  it.each(FORMS.map((form, n) => [...form, n] as const))('the MCP answer holds the whole task: %s', async (_name, task, n) => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_bounty', arguments: { id: idOf(0xf200 + n) } } });
    const answer = await (await ask(r, '/mcp', { method: 'POST', body })).json() as any;
    expect(answer.result.isError).toBeUndefined();
    expect(answer.result.structuredContent.bounty.poster_says.task).toBe(task);
    expect(JSON.parse(answer.result.content[0].text).bounty.poster_says.task).toBe(task);
  });
});
