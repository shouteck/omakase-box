// PF28 and P6: what a change on GitHub takes to reach the board, and that no bounty can stall the reading. The live Worker
// runs once a minute and allows 6 GitHub reads a run (worker.ts); these tests run on that clock and at that cap.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { refresh } from '../../packages/box-platform/src/refresh.js';
import type { StandinIssue, StandinPull } from '../../packages/box-platform/standin/standin.js';
import { askJson, MINUTE, NOW, rig, type Rig } from './support.js';

const REPOSITORY = 'example-tidepool/ledger';
const OWNER = 'example-mara';
const DAY = 86400000;
const SHA = 'a'.repeat(40);
const idOf = (n: number) => `bt-${String(n).padStart(12, '0')}`;
const before = (ms: number) => new Date(NOW - ms).toISOString();
const bounty = (n: number, over: Partial<StandinIssue> = {}): StandinIssue => ({
  id: idOf(n), repository: REPOSITORY, number: n, title: 't', task: 't', poster: OWNER, amount: 45, createdAt: before(DAY), comments: [],
  pulls: [{ number: 100 + n, author: 'example-fern', state: 'open', created_at: before(DAY), commits: [SHA] }], ...over
});

describe('a minute\'s run at 6 reads', { timeout: 120000 }, () => {
  let r: Rig;
  let live: Rig['env'] & { tickReads: number };
  beforeEach(async () => {
    r = await rig('token');
    live = { ...r.env, tickReads: 6 };
    r.standin.repositories.set(REPOSITORY, { language: 'Go', visibility: 'public' });
  });
  afterEach(() => r.close());

  const issue = (n: number) => r.standin.issues.find(entry => entry.number === n)!;
  const run = async (env: Rig['env'] = live) => {
    r.clock.at += MINUTE;
    const outcome = await refresh(env);
    expect(outcome.requests).toBeLessThanOrEqual(env.tickReads!);
    return outcome;
  };
  /** Bounties on the board, each read at least once, with their issues long unchanged. */
  const held = async (...issues: StandinIssue[]) => {
    r.standin.issues.push(...issues);
    for (let turn = 0; turn < 60; turn++) await run();
    expect(await r.env.DB.prepare('SELECT COUNT(*) AS n FROM bounties WHERE details_read_at = 0').first()).toEqual({ n: 0 });
  };
  /** Something done on the issue now, so GitHub moves its updated_at. */
  const touched = (n: number, over: Partial<StandinIssue>) => Object.assign(issue(n), over, { updatedAt: new Date(r.clock.at).toISOString() });
  const accept = (n: number) => {
    const at = new Date(r.clock.at).toISOString();
    issue(n).comments!.push({ login: OWNER, association: 'OWNER', body: `omakase accept ${idOf(n)} #${100 + n} ${SHA}`, created_at: at, updated_at: at });
    touched(n, {});
  };
  const merge = (pull: StandinPull) => Object.assign(pull, { state: 'closed', merged_at: new Date(r.clock.at).toISOString() });
  const row = (n: number) => r.env.DB.prepare('SELECT * FROM bounties WHERE id = ?').bind(idOf(n)).first<Record<string, unknown>>();
  const accepted = async (n: number) => (await r.env.DB.prepare('SELECT pull_number FROM acceptances WHERE bounty_id = ?').bind(idOf(n)).first<{ pull_number: number }>())?.pull_number ?? null;
  const merged = async () => (await r.env.DB.prepare(`SELECT COUNT(*) AS n FROM pull_requests WHERE state = 'merged' AND pushed = 0`).first<{ n: number }>())!.n;
  const listed = async () => (await askJson(r, handle, '/api/board')).body.open_total as number;

  // @guards BD3
  it('a new bounty is listed by the next run', async () => {
    await held(bounty(1), bounty(2));
    r.standin.issues.push(bounty(3, { createdAt: new Date(r.clock.at).toISOString() }));
    await run();
    expect(await listed()).toBe(3);
  });

  it('an accept comment, a close and a reopen are each seen by the next run', async () => {
    await held(bounty(1), bounty(2));
    accept(1);
    await run();
    expect(await accepted(1)).toBe(101);
    touched(2, { state: 'closed', closedAt: new Date(r.clock.at).toISOString() });
    await run();
    expect(await row(2)).toMatchObject({ issue_state: 'closed' });
    for (let turn = 0; turn < 20; turn++) await run();
    delete issue(2).closedAt;
    touched(2, { state: 'open' });
    await run();
    expect(await row(2)).toMatchObject({ issue_state: 'open' });
  });

  it('on a closed bounty, an accept comment is seen by the next run, not after its hour', async () => {
    await held(bounty(1, { state: 'closed', closedAt: before(DAY / 2) }), bounty(2));
    accept(1);
    await run();
    expect(await accepted(1)).toBe(101);
  });

  it('a merge, which leaves the issue as it was, is seen by the next run when two bounties are open', async () => {
    await held(bounty(1), bounty(2));
    for (const n of [1, 2]) merge(issue(n).pulls![0]!);
    await run();
    expect(await merged()).toBe(2);
  });

  it('with ten bounties open, every merge is seen within six runs', async () => {
    await held(...Array.from({ length: 10 }, (_, i) => bounty(i + 1)));
    for (let n = 1; n <= 10; n++) merge(issue(n).pulls![0]!);
    for (let turn = 0; turn < 6; turn++) await run();
    expect(await merged()).toBe(10);
  });

  it('an issue read since it changed is skipped while the search still returns it: no write, no read', async () => {
    await held(bounty(1, { state: 'closed', closedAt: before(DAY / 2) }));
    touched(1, {});
    await run();
    const stored = await row(1);
    for (let turn = 0; turn < 5; turn++) {
      const asked = r.standin.requests.length;
      await run();
      expect(r.standin.requests.slice(asked)).toEqual(['/search/issues']);
      expect(await row(1)).toEqual(stored);
    }
  });

  it('a closed bounty that is accepted and not paid is read at every run, as an open one is', async () => {
    await held(bounty(1, { state: 'closed', closedAt: before(DAY / 2) }));
    accept(1);
    await run();
    expect(await accepted(1)).toBe(101);
    // No new time on the issue: a deleted comment does not move it.
    issue(1).comments!.splice(0);
    await run();
    expect(await accepted(1)).toBeNull();
  });

  it('a bounty with several pages of pull requests does not hold up the others, and is read in the end', async () => {
    const many = bounty(1, { pulls: Array.from({ length: 650 }, (_, i) => ({ number: 1000 + i, author: 'example-pike', state: 'open' as const, created_at: before(DAY) })) });
    r.standin.issues.push(many, bounty(2), bounty(3));
    for (let turn = 0; turn < 6; turn++) await run();
    merge(issue(2).pulls![0]!);
    merge(issue(3).pulls![0]!);
    for (let turn = 0; turn < 4; turn++) await run();
    expect(await merged()).toBe(2);
    for (let turn = 0; turn < 20; turn++) await run();
    expect(await r.env.DB.prepare('SELECT COUNT(*) AS n FROM pull_requests WHERE bounty_id = ?').bind(idOf(1)).first()).toEqual({ n: 650 });
  });

  it('only the full search, every 15 minutes, removes what is gone', async () => {
    await held(bounty(1), bounty(2));
    const complete = () => r.env.DB.prepare(`SELECT value FROM meta WHERE key = 'search_complete_at'`).first<{ value: string }>();
    // Just after a full search, so the next one is 15 minutes away.
    const last = (await complete())!.value;
    while ((await complete())!.value === last) await run();
    const was = { complete: await complete(), seen: (await row(1))!['seen_at'] };
    r.standin.issues.splice(0, 1);
    await run();
    expect(await complete()).toEqual(was.complete);
    expect((await row(1))!['seen_at']).toBe(was.seen);
    for (let turn = 0; turn < 30; turn++) await run();
    expect((await askJson(r, handle, `/api/b/${idOf(1)}`)).status).toBe(404);
    expect(await listed()).toBe(1);
  });

  it.each([1, 2])('runs left %i read(s) lose nothing: a closed bounty\'s accept is recorded by the next full run', async reads => {
    await held(bounty(1, { state: 'closed', closedAt: before(DAY / 2) }), bounty(2), bounty(3));
    accept(1);
    for (let turn = 0; turn < 3; turn++) await run({ ...r.env, tickReads: reads });
    await run();
    expect(await accepted(1)).toBe(101);
  });

  const meta = async (key: string) => (await r.env.DB.prepare('SELECT value FROM meta WHERE key = ?').bind(key).first<{ value: string }>())?.value;

  // @guards BD3
  it('search failing for several runs holds up no held bounty, and claims nothing it did not finish', async () => {
    await held(bounty(1), bounty(2));
    const stood = { read: await meta('read_at'), complete: await meta('search_complete_at'), changed: await meta('search_changed') };
    r.standin.searchStatus = 503;
    accept(1);
    merge(issue(2).pulls![0]!);
    r.standin.issues.push(bounty(3, { createdAt: new Date(r.clock.at).toISOString() }));
    const states = new Set<string>();
    for (let turn = 0; turn < 20; turn++) {
      // One read fewer than a run has: with the repository read due, the others run out.
      const outcome = await run({ ...live, tickReads: 5 });
      states.add(outcome.state);
      // A run whose other reads ran out says so; either way the failure is what is recorded.
      if (outcome.state !== 'budget-spent') expect(outcome.reason).toBe('GitHub answered 503');
      expect(await meta('last_error')).toBe('GitHub answered 503');
    }
    expect([...states].sort()).toEqual(['budget-spent', 'github-unavailable']);
    expect(await accepted(1)).toBe(101);
    expect(await merged()).toBe(1);
    expect({ read: await meta('read_at'), complete: await meta('search_complete_at'), changed: await meta('search_changed') }).toEqual(stood);
    r.standin.searchStatus = null;
    // The new bounty is older than the short search by now: the next full one, within 15 minutes, lists it.
    expect(await row(3)).toBeNull();
    for (let turn = 0; turn < 20; turn++) await run();
    expect(await row(3)).toMatchObject({ issue_state: 'open' });
    expect(await meta('last_error')).toBe('');
    expect(Number(await meta('read_at'))).toBeGreaterThan(Number(stood.read));
  });

  it('a bounty posted during a short failure of search is listed by the next run after it', async () => {
    await held(bounty(1), bounty(2));
    r.standin.searchStatus = 503;
    r.standin.issues.push(bounty(3, { createdAt: new Date(r.clock.at).toISOString() }));
    for (let turn = 0; turn < 3; turn++) await run();
    expect(await listed()).toBe(2);
    r.standin.searchStatus = null;
    await run();
    expect(await listed()).toBe(3);
    expect(await meta('last_error')).toBe('');
  });

  it.each([['rate limit', 'GitHub\'s rate limit for this hour is used up'], ['401', 'GitHub refused Omakase Box\'s own sign-in (401)']])('search answering with a %s ends the run at once', async (kind, reason) => {
    await held(bounty(1), bounty(2));
    merge(issue(2).pulls![0]!);
    if (kind === '401') r.standin.searchStatus = 401;
    else { r.standin.rateLimitAfter = 0; r.standin.resetAt = Math.floor(r.clock.at / 1000) + 600; }
    expect(await run()).toMatchObject({ requests: 1, state: 'github-unavailable', reason });
    if (kind === '401') return;
    for (let turn = 0; turn < 5; turn++) expect(await run()).toMatchObject({ requests: 0, state: 'github-unavailable' });
    r.standin.rateLimitAfter = null;
    for (let turn = 0; turn < 10; turn++) await run();
    expect(await merged()).toBe(1);
  });
});
