import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { languagesOf, summaryOf } from '../../packages/box-platform/src/query.js';
import type { StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { askJson, NOW, refreshUntilDone, rig, tellPosted, type Rig } from './support.js';

const DAY = 86400000;
const issue = (over: Partial<StandinIssue> = {}): StandinIssue => ({
  id: 'bt-aaaaaaaaaaaa', repository: 'example-tidepool/ledger', number: 44, title: 'Skip no months', // Two open bounties of one poster cannot have one task (DK1).
  task: over.number === undefined ? 'Fix the 31st.' : `Fix the 31st. (${over.number})`,
  poster: 'example-mara', amount: 45, createdAt: new Date(NOW - 4 * DAY).toISOString(), ...over
});
const pull = (number: number, author: string, daysAgo: number) => ({ number, author, state: 'open' as const, created_at: new Date(NOW - daysAgo * DAY).toISOString() });

describe('the board data (PF72)', () => {
  let r: Rig;
  beforeEach(async () => { r = await rig(); });
  afterEach(() => r.close());
  const board = async (query = '') => (await askJson(r, handle, `/api/bounties${query}`)).body;

  it('holds up to three languages, most used first, from the languages GitHub gives', async () => {
    r.standin.repositories.set('example-tidepool/ledger', { language: 'TypeScript', visibility: 'public', languages: { Python: 300, TypeScript: 900, Go: 50, Rust: 10 } });
    r.standin.issues.push(issue());
    await refreshUntilDone(r);
    expect((await board()).bounties[0].languages).toEqual(['TypeScript', 'Python', 'Go']);
  });

  it('a bounty whose project the question has not answered yet is listed with the main language as its list', async () => {
    r.standin.repositories.set('example-tidepool/ledger', { language: 'TypeScript', visibility: 'public', languages: { TypeScript: 900, Go: 50 } });
    r.standin.issues.push(issue());
    await tellPosted(r.env, r.standin);
    const answer = await board();
    expect(answer.open_total).toBe(1);
    expect(answer.bounties[0].languages).toEqual(['TypeScript']);
  });

  it('a language filter given more than once matches any of the names, in the list or as the main language', async () => {
    r.standin.repositories.set('example-tidepool/ledger', { language: 'TypeScript', visibility: 'public', languages: { TypeScript: 800, Rust: 100 } });
    r.standin.repositories.set('example-tidepool/engine', { language: 'Go', visibility: 'public' });
    r.standin.issues.push(issue());
    r.standin.issues.push(issue({ id: 'bt-bbbbbbbbbbbb', repository: 'example-tidepool/engine', number: 45, title: 'Speed up the loop' }));
    await refreshUntilDone(r);
    expect((await board('?language=Rust')).count).toBe(1);
    expect((await board('?language=Rust&language=Go')).count).toBe(2);
    expect((await board('?language=Python&language=Haskell')).count).toBe(0);
  });

  it('the languages of all open bounties come most-bounties first, then by name', async () => {
    r.standin.repositories.set('example-tidepool/ledger', { language: 'TypeScript', visibility: 'public', languages: { TypeScript: 1, Rust: 1 } });
    r.standin.repositories.set('example-tidepool/engine', { language: 'Go', visibility: 'public' });
    r.standin.issues.push(issue());
    r.standin.issues.push(issue({ id: 'bt-bbbbbbbbbbbb', repository: 'example-tidepool/ledger', number: 45, title: 'Second' }));
    r.standin.issues.push(issue({ id: 'bt-cccccccccccc', repository: 'example-tidepool/engine', number: 46, title: 'Third' }));
    await refreshUntilDone(r);
    // The languages are read after the listing, a few per run: a run with a fresh budget reads the rest.
    await r.env.DB.prepare("DELETE FROM meta WHERE key LIKE 'budget_%'").run();
    await refreshUntilDone(r);
    // TypeScript and Rust are on two bounties each: a tie goes by name. Go is on one.
    expect((await board()).languages).toEqual(['Rust', 'TypeScript', 'Go']);
  });

  it('gives the first line of the task as the summary, and none when it is the title', async () => {
    r.standin.repositories.set('example-tidepool/ledger', { language: 'TypeScript', visibility: 'public' });
    r.standin.issues.push(issue({ task: '## Fix the *31st* in `schedule.ts`\n\nMore detail follows.' }));
    r.standin.issues.push(issue({ id: 'bt-bbbbbbbbbbbb', number: 45, title: 'Only a title', task: 'Only a title' }));
    await refreshUntilDone(r);
    const cards = (await board()).bounties as { id: string; summary: string | null }[];
    expect(cards.find(card => card.id === 'bt-aaaaaaaaaaaa')?.summary).toBe('Fix the 31st in schedule.ts');
    expect(cards.find(card => card.id === 'bt-bbbbbbbbbbbb')?.summary).toBeNull();
  });

  it('the summary helper keeps at most 140 characters and cuts at a word', () => {
    const long = `${'word '.repeat(60)}end`;
    const cut = summaryOf(long, 'Title');
    expect(cut).not.toBeNull();
    expect([...cut!].length).toBeLessThanOrEqual(140);
    expect(cut!.endsWith('…')).toBe(true);
    expect(cut!.slice(0, -1).endsWith('word')).toBe(true);
    expect(summaryOf('   \n\n', 'Title')).toBeNull();
    expect(summaryOf('[a link](https://example.com) and ![img](x.png)', 'Title')).toBe('a link and');
    expect(languagesOf(null, null)).toEqual([]);
    expect(languagesOf('Go', '["Go","Rust"]')).toEqual(['Go', 'Rust']);
  });

  it('the query also searches the task', async () => {
    r.standin.repositories.set('example-tidepool/ledger', { language: 'TypeScript', visibility: 'public' });
    r.standin.issues.push(issue({ task: 'Handle leap years in the schedule.' }));
    await refreshUntilDone(r);
    expect((await board('?query=leap')).count).toBe(1);
    expect((await board('?query=leapx')).count).toBe(0);
  });

  it('fewest sorts by open solutions, fewest first, then newest', async () => {
    r.standin.repositories.set('example-tidepool/ledger', { language: 'TypeScript', visibility: 'public' });
    r.standin.issues.push(issue({ pulls: [pull(50, 'example-fern', 1), pull(51, 'example-quill', 1)] }));
    r.standin.issues.push(issue({ id: 'bt-bbbbbbbbbbbb', number: 45, title: 'No answers yet', createdAt: new Date(NOW - 2 * DAY).toISOString() }));
    await refreshUntilDone(r);
    const order = (await board('?sort=fewest')).bounties.map((card: { id: string }) => card.id);
    expect(order).toEqual(['bt-bbbbbbbbbbbb', 'bt-aaaaaaaaaaaa']);
  });

  it('solvers name up to three different authors of open solutions, by when they first answered', async () => {
    r.standin.repositories.set('example-tidepool/ledger', { language: 'TypeScript', visibility: 'public' });
    r.standin.issues.push(issue({ pulls: [pull(50, 'example-quill', 1), pull(51, 'example-fern', 3), pull(52, 'example-quill', 2), pull(53, 'example-rook', 4), pull(54, 'example-mara', 5)] }));
    await refreshUntilDone(r);
    expect((await board()).bounties[0].solvers).toEqual(['example-mara', 'example-rook', 'example-fern']);
  });

  it('automatic=1 lists only bounties that pay automatically: none without a payment setup, and each card says so', async () => {
    r.standin.repositories.set('example-tidepool/ledger', { language: 'TypeScript', visibility: 'public' });
    r.standin.issues.push(issue());
    await refreshUntilDone(r);
    expect((await board('?automatic=1')).count).toBe(0);
    expect((await board()).bounties[0].automatic).toBe(false);
  });

  it('refuses an automatic value that is not 1 by name, with a next step', async () => {
    const { status, body } = await askJson(r, handle, '/api/bounties?automatic=maybe');
    expect(status).toBe(400);
    expect(body.detail).toContain('automatic');
    expect(body.detail).toContain('Next:');
  });

  it('a single bounty says its languages and where it pays automatically: nowhere, without a setup', async () => {
    r.standin.repositories.set('example-tidepool/ledger', { language: 'TypeScript', visibility: 'public' });
    r.standin.issues.push(issue());
    await refreshUntilDone(r);
    const { status, body } = await askJson(r, handle, '/api/bounties/bt-aaaaaaaaaaaa');
    expect(status).toBe(200);
    expect(body.bounty.languages).toEqual(['TypeScript']);
    expect(body.bounty.automatic_with).toEqual([]);
  });
});
