// PF22: the facts an agent needs to weigh a bounty.
// Each claim first shows the bounty it is about is really on the board.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { idOf, seed120, type StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { MINUTE, NOW, refreshUntilDone, rig, type Rig } from './support.js';

const ORIGIN = 'http://board.test';
const askJson = async (r: Rig, path: string): Promise<any> => (await handle(new Request(`${ORIGIN}${path}`), r.env)).json();
const DAY = 86400000;
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
const issue = (n: number, over: Partial<StandinIssue> = {}): StandinIssue => ({ id: idOf(0xe000 + n), repository: 'example-org/pf22', number: 8000 + n, title: `PF22 ${n}`, task: `Task ${n}.`, poster: 'pf22-poster', amount: 40, createdAt: ago(1), pulls: [], ...over });

let r: Rig;
/** Read the board again, as its cron would 15 minutes later. */
const reread = async () => { r.clock.at += 15 * MINUTE; await refreshUntilDone(r); };
/** The board reaches this bounty again in its rotation: its pull requests are read afresh. */
const rereadBounty = async (id: string) => { await r.env.DB.prepare('UPDATE bounties SET details_read_at = 0 WHERE id = ?').bind(id).run(); await reread(); };
/** Every open bounty, through the ordinary newest-first cursor. */
const listed = async (): Promise<string[]> => {
  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const page: any = await askJson(r, `/bounties.json?limit=25${cursor === null ? '' : `&cursor=${cursor}`}`);
    seen.push(...page.bounties.map((b: { id: string }) => b.id));
    cursor = page.next_cursor;
  } while (cursor !== null);
  return seen;
};
beforeEach(async () => {
  r = await rig('not-a-real-token');
  seed120(r.standin, NOW);
  r.standin.repositories.set('example-org/pf22', { language: 'TypeScript', visibility: 'public' });
  await refreshUntilDone(r);
}, 120000);
afterEach(() => r.close());

describe('the facts to weigh a bounty', () => {
  const entry = async (id: string) => (await askJson(r, `/bounties/${id}.json`)).bounty;

  it('a draft is not a solution yet and is not shown; made ready, it is one', async () => {
    const pull = (number: number, author: string, draft: boolean) => ({ number, author, state: 'open' as const, created_at: ago(1), draft });
    r.standin.issues.push(issue(10, { pulls: [pull(1, 'agent-a', true), pull(2, 'agent-b', false)] }), issue(13, { pulls: [pull(3, 'agent-c', true)] }));
    await reread();
    expect(await listed()).toContain(idOf(0xe000 + 10));
    const one = await entry(idOf(0xe000 + 10));
    expect(one.solutions).toMatchObject({ open: 1, total: 1 });
    expect(one.solution_list.map((s: { author: string }) => s.author)).toEqual(['agent-b']);
    expect(one.history.map((line: { event: string }) => line.event)).not.toContain('solution: pull request #1');
    // Only drafts: the bounty is open, not waiting on solutions.
    expect(await entry(idOf(0xe000 + 13))).toMatchObject({ state: 'open', solutions: { open: 0, total: 0 }, solution_list: [] });
    r.standin.issues.find(entry => entry.id === idOf(0xe000 + 10))!.pulls![0]!.draft = false;
    await rereadBounty(idOf(0xe000 + 10));
    expect((await entry(idOf(0xe000 + 10))).solutions).toMatchObject({ open: 2, total: 2 });
  });

  it('the poster answering its own bounty is said; another author makes it false', async () => {
    const own = { number: 1, author: 'pf22-poster', state: 'open' as const, created_at: ago(1) };
    r.standin.issues.push(issue(11, { pulls: [own] }), issue(12));
    await reread();
    expect((await entry(idOf(0xe000 + 11))).solutions.open_all_by_poster).toBe(true);
    expect((await entry(idOf(0xe000 + 12))).solutions.open_all_by_poster).toBe(false);
    r.standin.issues.find(entry => entry.id === idOf(0xe000 + 11))!.pulls!.push({ number: 2, author: 'someone-else', state: 'open', created_at: ago(1) });
    await rereadBounty(idOf(0xe000 + 11));
    expect((await entry(idOf(0xe000 + 11))).solutions.open_all_by_poster).toBe(false);
  });

  it('pays_on_merge says the reward must be at or below the poster\'s one maximum', async () => {
    const page: any = await askJson(r, '/bounties.json');
    expect(page.legend.pays_on_merge).toContain('a reward at or below that maximum');
    expect(JSON.stringify(page.legend)).not.toMatch(/within their limit|equals the reward they approved/);
  });
});
