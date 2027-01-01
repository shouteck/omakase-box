// PF28 and P6: what a change on GitHub takes to reach the board, and that no bounty can stall the reading. The live Worker
// runs once a minute and allows 6 GitHub reads a run (worker.ts); these tests run on that clock and at that cap.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { refresh } from '../../packages/box-platform/src/refresh.js';
import type { StandinIssue, StandinPull } from '../../packages/box-platform/standin/standin.js';
import { askJson, MINUTE, NOW, rig, tellPosted, type Rig } from './support.js';

const REPOSITORY = 'example-tidepool/ledger';
const OWNER = 'example-mara';
const DAY = 86400000;
const SHA = 'a'.repeat(40);
const idOf = (n: number) => `bt-${String(n).padStart(12, '0')}`;
const before = (ms: number) => new Date(NOW - ms).toISOString();
const bounty = (n: number, over: Partial<StandinIssue> = {}): StandinIssue => ({
  id: idOf(n), repository: REPOSITORY, number: n, title: 't', task: `t ${n}`, poster: OWNER, amount: 45, createdAt: before(DAY), comments: [],
  pulls: [{ number: 100 + n, author: OWNER, state: 'open', created_at: before(DAY), commits: [SHA] }], ...over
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
  /** Bounties on the board, as `post` told of them, after some rounds with nothing changed. */
  const held = async (...issues: StandinIssue[]) => {
    r.standin.issues.push(...issues);
    await tellPosted(r.env, r.standin);
    for (let turn = 0; turn < 20; turn++) await run();
    expect(await r.env.DB.prepare("SELECT COUNT(*) AS n FROM bounties WHERE mark = ''").first()).toEqual({ n: 0 });
  };
  /** Something done on the issue now; GitHub moves its updated_at. */
  const touched = (n: number, over: Partial<StandinIssue>) => Object.assign(issue(n), over, { updatedAt: new Date(r.clock.at).toISOString() });
  /** A further solution arrives, and GitHub moves the issue's updated_at. */
  const answered = (n: number) => {
    issue(n).pulls!.push({ number: 200 + n, author: 'example-wren', state: 'open', created_at: new Date(r.clock.at).toISOString() });
    touched(n, {});
  };
  const holds = async (n: number) => await r.env.DB.prepare('SELECT 1 AS yes FROM pull_requests WHERE bounty_id = ? AND number = ?').bind(idOf(n), 200 + n).first() !== null;
  const merge = (pull: StandinPull) => Object.assign(pull, { state: 'closed', merged_at: new Date(r.clock.at).toISOString() });
  const row = (n: number) => r.env.DB.prepare('SELECT * FROM bounties WHERE id = ?').bind(idOf(n)).first<Record<string, unknown>>();
  /** Pull requests saved as closed: each bounty's one is its poster's own, so only a merge closes it here. */
  const merged = async () => (await r.env.DB.prepare(`SELECT COUNT(*) AS n FROM pull_requests WHERE state = 'closed'`).first<{ n: number }>())!.n;
  const listed = async () => (await askJson(r, handle, '/api/bounties')).body.open_total as number;

  // @guards BD3
  it('a new bounty is listed by its call, and no run lists one', async () => {
    await held(bounty(1), bounty(2));
    r.standin.issues.push(bounty(3, { createdAt: new Date(r.clock.at).toISOString() }));
    await run();
    expect(await listed()).toBe(2);
    await tellPosted(r.env, r.standin);
    expect(await listed()).toBe(3);
  });

  it('a new solution, a close and a reopen are each seen by the next run', async () => {
    await held(bounty(1), bounty(2));
    answered(1);
    await run();
    expect(await holds(1)).toBe(true);
    touched(2, { state: 'closed', closedAt: new Date(r.clock.at).toISOString() });
    await run();
    expect(await row(2)).toMatchObject({ issue_state: 'closed' });
    for (let turn = 0; turn < 20; turn++) await run();
    delete issue(2).closedAt;
    touched(2, { state: 'open' });
    await run();
    expect(await row(2)).toMatchObject({ issue_state: 'open' });
  });

  it('on a closed bounty, a new solution is seen by the next run, not after its hour', async () => {
    await held(bounty(1, { state: 'closed', closedAt: before(DAY / 2) }), bounty(2));
    answered(1);
    await run();
    expect(await holds(1)).toBe(true);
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

  it('a change already saved costs nothing after it: no write of the bounty, one request a run', async () => {
    await held(bounty(1, { state: 'closed', closedAt: before(DAY / 2) }));
    touched(1, { title: 'u' });
    await run();
    const stored = await row(1);
    expect(stored).toMatchObject({ title: 'u' });
    for (let turn = 0; turn < 5; turn++) {
      const asked = r.standin.requests.length;
      await run();
      expect(r.standin.requests.slice(asked)).toEqual(['/graphql']);
      expect(await row(1)).toEqual(stored);
    }
  });

  it('a bounty with several pages of pull requests does not hold up the others, and is read in the end', async () => {
    const many = bounty(1, { pulls: Array.from({ length: 650 }, (_, i) => ({ number: 1000 + i, author: 'example-pike', state: 'open' as const, created_at: before(DAY) })) });
    r.standin.issues.push(many, bounty(2), bounty(3));
    await tellPosted(r.env, r.standin);
    for (let turn = 0; turn < 6; turn++) await run();
    merge(issue(2).pulls![0]!);
    merge(issue(3).pulls![0]!);
    for (let turn = 0; turn < 4; turn++) await run();
    expect(await merged()).toBe(2);
    for (let turn = 0; turn < 20; turn++) await run();
    expect(await r.env.DB.prepare('SELECT COUNT(*) AS n FROM pull_requests WHERE bounty_id = ?').bind(idOf(1)).first()).toEqual({ n: 650 });
  });

  it('what is gone is removed by the next run', async () => {
    await held(bounty(1), bounty(2));
    r.standin.issues.splice(0, 1);
    await run();
    expect((await askJson(r, handle, `/api/bounties/${idOf(1)}`)).status).toBe(404);
    expect(await listed()).toBe(1);
  });

  it.each([1, 2])('runs left %i read(s) lose nothing: a closed bounty\'s new solution is saved', async reads => {
    await held(bounty(1, { state: 'closed', closedAt: before(DAY / 2) }), bounty(2), bounty(3));
    answered(1);
    for (let turn = 0; turn < 3; turn++) await run({ ...r.env, tickReads: reads });
    expect(await holds(1)).toBe(true);
  });

  const meta = async (key: string) => (await r.env.DB.prepare('SELECT value FROM meta WHERE key = ?').bind(key).first<{ value: string }>())?.value;

  // @guards BD3
  it('the question failing for several runs claims nothing, and everything changed meanwhile is saved after', async () => {
    await held(bounty(1), bounty(2));
    const stood = await meta('read_at');
    r.standin.question = () => ({ status: 503 });
    answered(1);
    merge(issue(2).pulls![0]!);
    for (let turn = 0; turn < 20; turn++) {
      expect(await run()).toMatchObject({ requests: 1, state: 'github-unavailable', reason: 'GitHub answered 503' });
      expect(await meta('last_error')).toBe('GitHub answered 503');
    }
    expect(await holds(1)).toBe(false);
    expect(await merged()).toBe(0);
    expect(await meta('read_at')).toBe(stood);
    r.standin.question = null;
    // The question grows back from one bounty, doubling: two runs reach both.
    await run();
    await run();
    expect(await holds(1)).toBe(true);
    expect(await merged()).toBe(1);
    expect(await meta('last_error')).toBe('');
    expect(Number(await meta('read_at'))).toBeGreaterThan(Number(stood));
  });

  it.each([['rate limit', 'GitHub\'s rate limit for this hour is used up'], ['401', 'GitHub refused Omakase Box\'s own sign-in (401)']])('the question answering with a %s ends the run at once', async (kind, reason) => {
    await held(bounty(1), bounty(2));
    merge(issue(2).pulls![0]!);
    if (kind === '401') r.standin.question = () => ({ status: 401 });
    else { r.standin.rateLimitAfter = 0; r.standin.resetAt = Math.floor(r.clock.at / 1000) + 600; }
    expect(await run()).toMatchObject({ requests: 1, state: 'github-unavailable', reason });
    if (kind === '401') return;
    for (let turn = 0; turn < 5; turn++) expect(await run()).toMatchObject({ requests: 0, state: 'github-unavailable' });
    r.standin.rateLimitAfter = null;
    for (let turn = 0; turn < 10; turn++) await run();
    expect(await merged()).toBe(1);
  });
});
