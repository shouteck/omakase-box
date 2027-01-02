// CR1: the circle. The website learns of GitHub from the tool's calls and from one question a run that names the next
// bounties of the circle.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changedCall } from '../../packages/box-platform/src/changed-call.js';
import { recordRefund } from '../../packages/box-platform/src/charge.js';
import { CIRCLE_KEY, MEMBERS, type Bookmark } from '../../packages/box-platform/src/circle.js';
import { readBounty } from '../../packages/box-platform/src/query.js';
import { refresh } from '../../packages/box-platform/src/refresh.js';
import { bodyOf, type StandinIssue, type StandinPull } from '../../packages/box-platform/standin/standin.js';
import { MINUTE, NOW, accepting, byCommand, recordByHand, refreshUntilDone, rig, tellPosted, type Rig } from './support.js';

const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const REPOSITORY = 'example-tidepool/ledger-lite';
const idOf = (n: number): string => `bt-${n.toString(16).padStart(12, '0')}`;
const ago = (ms: number): string => new Date(NOW - ms).toISOString();
const issueOf = (n: number, more: Partial<StandinIssue> = {}): StandinIssue =>
  ({ id: idOf(n), repository: REPOSITORY, number: n, title: `Fix thing ${n}`, task: `Task ${n}.`, poster: 'example-mara', amount: 45, createdAt: ago(4 * DAY), ...more });
const pullOf = (number: number, more: Partial<StandinPull> = {}): StandinPull => ({ number, author: 'example-fern', state: 'open', created_at: ago(3 * DAY), ...more });

let r: Rig;
beforeEach(async () => {
  r = await rig('token');
  // The reads a run has on the live site (wrangler.toml).
  r.env = { ...r.env, tickReads: 6 };
  r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
});
afterEach(async () => { vi.restoreAllMocks(); await r.close(); });

const list = async (...issues: StandinIssue[]): Promise<void> => {
  r.standin.issues.push(...issues);
  await refreshUntilDone(r);
  r.standin.requests.length = 0;
};
/** One run, a minute after the last, with the hour's budget given back. */
const run = async () => {
  r.clock.at += MINUTE;
  await r.env.DB.prepare("DELETE FROM meta WHERE key LIKE 'budget_%'").run();
  return refresh(r.env);
};
const all = async <T>(sql: string, ...values: (string | number)[]): Promise<readonly T[]> => (await r.env.DB.prepare(sql).bind(...values).all<T>()).results;
const bounty = async (n: number) => (await r.env.DB.prepare('SELECT * FROM bounties WHERE id = ?').bind(idOf(n)).first<Record<string, any>>());
const pulls = (n: number) => all<{ number: number; state: string; head_sha: string | null }>('SELECT number, state, head_sha FROM pull_requests WHERE bounty_id = ? ORDER BY number', idOf(n));
const meta = async (key: string) => (await r.env.DB.prepare('SELECT value FROM meta WHERE key = ?').bind(key).first<{ value: string }>())?.value;
const bookmark = async (): Promise<Bookmark> => JSON.parse((await meta(CIRCLE_KEY))!) as Bookmark;
/** Every row of every table, but for the budget's own count. */
const everything = async () => Object.fromEntries(await Promise.all((await all<{ name: string }>("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name"))
  .map(async ({ name }) => [name, (await all<Record<string, unknown>>(`SELECT * FROM ${name}`)).filter(row => !String(row['key']).startsWith('budget_'))] as const)));
/** The ids a question asked about, in the order it asked. */
const askedIn = (query: string): string[] => [...query.matchAll(/"box-bounty\/(bt-[a-f\d]{12})/g)].map(match => match[1]!);

describe('a run with nothing changed', () => {
  it('makes one request and writes only the bookmark and the time the site was read', async () => {
    await list(issueOf(1, { pulls: [pullOf(61)] }), issueOf(2), issueOf(3, { state: 'closed', closedAt: ago(DAY) }));
    await run();
    const before = await everything();
    r.standin.requests.length = 0;
    await run();
    const after = await everything();
    expect(r.standin.requests).toEqual(['/graphql']);
    const changed = (after['meta'] as { key: string; value: string }[]).filter(row => (before['meta'] as typeof after['meta'] as { key: string; value: string }[]).find(was => was.key === row.key)?.value !== row.value).map(row => row.key);
    expect(changed.sort()).toEqual([CIRCLE_KEY, 'read_at']);
    expect({ ...after, meta: [] }).toEqual({ ...before, meta: [] });
  });

  it('finds the circle by its own index', async () => {
    for (const from of ['>', '<='] as const) {
      const plan = await all<{ detail: string }>(`EXPLAIN QUERY PLAN ${MEMBERS(from)}`, ago(30 * DAY), '', 100);
      expect(plan.map(row => row.detail).join('\n')).toContain('USING INDEX bounties_circle');
    }
  });
});

describe('a change made on GitHub by hand is found by the next round', () => {
  it('closed, reopened, and reopened twenty days after closing', async () => {
    const issue = issueOf(1);
    await list(issue);
    Object.assign(issue, { state: 'closed', closedAt: ago(0) });
    await run();
    expect((await bounty(1))!['issue_state']).toBe('closed');
    Object.assign(issue, { state: 'open', closedAt: undefined });
    await run();
    expect((await bounty(1))!['issue_state']).toBe('open');
    Object.assign(issue, { state: 'closed', closedAt: ago(0) });
    await run();
    r.clock.at += 20 * DAY;
    Object.assign(issue, { state: 'open', closedAt: undefined });
    await run();
    expect((await bounty(1))!['issue_state']).toBe('open');
  });

  it('the title and the text edited', async () => {
    const issue = issueOf(1);
    await list(issue);
    issue.title = 'Fix another thing';
    await run();
    expect((await bounty(1))!['title']).toBe('Fix another thing');
    issue.task = 'Another task.';
    await run();
    expect((await bounty(1))!['task']).toBe('Another task.');
    expect(r.standin.requests.filter(path => path === `/repos/${REPOSITORY}/issues/1`)).toHaveLength(2);
  });

  it('a pull request: new, pushed to, a draft, ready, closed and merged, with no read beside the question', async () => {
    const issue = issueOf(1, { pulls: [] });
    await list(issue);
    const pull = pullOf(61);
    issue.pulls!.push(pull);
    const seen = async (state: string, head?: string) => {
      await run();
      expect(await pulls(1)).toEqual([{ number: 61, state, head_sha: head ?? expect.any(String) }]);
    };
    await seen('open');
    pull.head = 'b'.repeat(40);
    await seen('open', 'b'.repeat(40));
    pull.draft = true;
    await seen('draft');
    pull.draft = false;
    await seen('open');
    pull.state = 'closed';
    await seen('closed');
    pull.merged_at = ago(0);
    await seen('open');
    expect(new Set(r.standin.requests)).toEqual(new Set(['/graphql']));
  });

  it('saves a bot by the login the list of pull requests gives, and passes over a pull request with no author', async () => {
    const issue = issueOf(1, { pulls: [] });
    await list(issue);
    issue.pulls!.push(pullOf(61, { author: 'example-helper[bot]' }), pullOf(62, { deleted: true }));
    await run();
    expect(await all('SELECT number, author, author_id FROM pull_requests')).toEqual([{ number: 61, author: 'example-helper[bot]', author_id: r.standin.idOf('example-helper[bot]') }]);
  });

  it('the issue deleted, open or closed: the bounty is removed', async () => {
    await list(issueOf(1), issueOf(2, { state: 'closed', closedAt: ago(DAY) }), issueOf(3));
    r.standin.issues.splice(0, 2);
    await run();
    expect(await all('SELECT id FROM bounties')).toEqual([{ id: idOf(3) }]);
  });

  describe('its branch deleted', () => {
    const confirming = `/repos/${REPOSITORY}/git/ref/heads/box-bounty/${idOf(1)}`;
    it('open and nothing accepted: the bounty is removed, once the branch and the issue were read again', async () => {
      const issue = issueOf(1, { pulls: [pullOf(61)] });
      await list(issue, issueOf(2));
      // GitHub closes the pull requests into a deleted branch.
      issue.branchGone = true;
      issue.pulls![0]!.state = 'closed';
      await run();
      expect(await all('SELECT id FROM bounties')).toEqual([{ id: idOf(2) }]);
      expect(await all('SELECT number FROM pull_requests')).toEqual([]);
      expect(r.standin.requests).toEqual(['/graphql', confirming, `/repos/${REPOSITORY}/issues/1`]);
    });

    it('closed: it stays as closed, and leaves once its issue is opened again', async () => {
      const issue = issueOf(1, { state: 'closed', closedAt: ago(DAY), branchGone: true });
      await list(issue);
      await run();
      expect(await bounty(1)).toMatchObject({ issue_state: 'closed' });
      expect(r.standin.requests).not.toContain(confirming);
      Object.assign(issue, { state: 'open', closedAt: undefined });
      await run();
      expect(await bounty(1)).toBeNull();
    });

    it('accepted, its issue open or closed: nothing changes', async () => {
      const merged = (n: number) => ({ pulls: [pullOf(60 + n, { state: 'closed' as const, merged_at: ago(DAY) })] });
      await list(accepting(issueOf(1, merged(1))), accepting(issueOf(2, { ...merged(2), state: 'closed', closedAt: ago(DAY) })));
      await run();
      for (const issue of r.standin.issues) issue.branchGone = true;
      const before = await all('SELECT id, amount, title, gone_at, issue_state FROM bounties ORDER BY id');
      expect(before).toHaveLength(2);
      await run();
      expect(await all('SELECT id, amount, title, gone_at, issue_state FROM bounties ORDER BY id')).toEqual(before);
    });

    it('`close` between the question and the read: it is saved as closed, not removed', async () => {
      const issue = issueOf(1);
      await list(issue);
      issue.branchGone = true;
      r.standin.question = answer => { Object.assign(issue, { state: 'closed', closedAt: ago(0) }); return { json: { data: answer.data } }; };
      await run();
      expect(await bounty(1)).toMatchObject({ issue_state: 'closed' });
    });

    it('a question that says so wrongly, or does not say, removes nothing', async () => {
      await list(issueOf(1));
      for (const ref of [null, undefined]) {
        r.standin.question = answer => { answer.data['b0'].ref = ref; return { json: { data: answer.data } }; };
        await run();
        expect(await bounty(1)).toMatchObject({ issue_state: 'open', gone_at: null });
      }
    });

    it('many at once: all are removed, in as many runs as the reads take', async () => {
      await list(...Array.from({ length: 7 }, (_, n) => issueOf(n + 1)));
      for (const issue of r.standin.issues) issue.branchGone = true;
      for (let n = 0; n < 4; n++) await run();
      expect(await all('SELECT id FROM bounties')).toEqual([]);
    });
  });

  it.each([
    ['private', (standin: Rig['standin']) => standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'private' })],
    ['deleted', (standin: Rig['standin']) => standin.repositories.delete(REPOSITORY)]
  ])('the project %s: it and its bounties leave the site', async (_name, change) => {
    await list(issueOf(1, { pulls: [pullOf(61)] }));
    change(r.standin);
    await run();
    expect(await all('SELECT id FROM bounties')).toEqual([]);
    expect(await all('SELECT name FROM repositories')).toEqual([]);
    expect(await all('SELECT number FROM pull_requests')).toEqual([]);
    expect(r.standin.requests).toContain(`/repos/${REPOSITORY}`);
  });

  it('the project renamed: the bounty is removed, and an owed one is kept and never paid by itself', async () => {
    const issues = [issueOf(1), accepting(issueOf(2, { state: 'closed', closedAt: ago(DAY), pulls: [pullOf(62, { state: 'closed', merged_at: ago(DAY) })] }))];
    await list(...issues);
    const renamed = 'example-tidepool/ledger';
    r.standin.repositories.set(renamed, r.standin.repositories.get(REPOSITORY)!);
    r.standin.repositories.delete(REPOSITORY);
    r.standin.renamed.set(REPOSITORY, renamed);
    // The text GitHub holds still names the old project.
    for (const issue of issues) Object.assign(issue, { rawBody: issue.rawBody ?? bodyOf(issue), repository: renamed });
    await run();
    await run();
    expect(await all('SELECT id FROM bounties')).toEqual([{ id: idOf(2) }]);
    expect(await meta(`merge_payment_off/${idOf(2)}`)).toBeDefined();
  });
});

describe('what is owed stays owed', () => {
  const owed = () => accepting(issueOf(1, { state: 'closed', closedAt: ago(DAY), pulls: [pullOf(61, { state: 'closed', merged_at: ago(DAY) })] }));

  it('when the issue is gone', async () => {
    await list(owed());
    r.standin.issues.length = 0;
    await run();
    expect(await bounty(1)).toMatchObject({ amount: 45, title: '', gone_at: expect.any(String) });
    expect(await all('SELECT pull_number FROM acceptances')).toEqual([{ pull_number: 61 }]);
  });

  it('when the project is gone', async () => {
    await list(owed());
    r.standin.repositories.delete(REPOSITORY);
    await run();
    expect(await bounty(1)).toMatchObject({ amount: 45, title: '', gone_at: expect.any(String) });
    expect(await all('SELECT pull_number FROM acceptances')).toEqual([{ pull_number: 61 }]);
  });
});

describe('round and round', () => {
  const many = Array.from({ length: 250 }, (_, n) => n + 1);

  it('asks about each of 250 bounties once a round, three runs a round', async () => {
    await list(...many.map(n => issueOf(n)));
    await r.env.DB.prepare('DELETE FROM meta WHERE key = ?').bind(CIRCLE_KEY).run();
    r.standin.questions.length = 0;
    for (let turn = 0; turn < 5; turn++) await run();
    const asked = r.standin.questions.flatMap(askedIn);
    expect(r.standin.questions).toHaveLength(5);
    expect(asked).toHaveLength(500);
    expect(asked.slice(0, 250)).toEqual(many.map(idOf));
    expect(asked.slice(250)).toEqual(many.map(idOf));
    expect((await bookmark()).round).toBeGreaterThan(NOW);
  });

  it('saves more changes than one run has reads for in the runs that follow, in order, none lost', async () => {
    const issues = Array.from({ length: 20 }, (_, n) => issueOf(n + 1));
    await list(...issues);
    await r.env.DB.prepare('DELETE FROM meta WHERE key = ?').bind(CIRCLE_KEY).run();
    for (const issue of issues) issue.title = `Changed ${issue.number}`;
    const saved = async () => (await all<{ n: number }>("SELECT issue_number AS n FROM bounties WHERE title LIKE 'Changed %' ORDER BY issue_number")).map(row => row.n);
    const after: number[][] = [];
    for (let turn = 0; turn < 4; turn++) {
      await run();
      after.push(await saved());
    }
    expect(after.map(list => list.length)).toEqual([5, 10, 15, 20]);
    expect(after[0]).toEqual([1, 2, 3, 4, 5]);
  });

  it('is not held up by a bounty whose read always fails', async () => {
    const issues = [issueOf(1), issueOf(2)];
    await list(...issues);
    const real = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) =>
      String(input).endsWith(`/repos/${REPOSITORY}/issues/1`) ? Promise.resolve(new Response('', { status: 502 })) : real(input, init));
    const mark = (await bounty(1))!['mark'];
    for (const issue of issues) issue.title = `Changed ${issue.number}`;
    await run();
    expect((await bounty(2))!['title']).toBe('Changed 2');
    expect(await bounty(1)).toMatchObject({ title: 'Fix thing 1', mark });
  });

  it('is not held up by a bounty with more pages of pull requests than a run can read', async () => {
    const first = issueOf(1, { pulls: [] });
    const second = issueOf(2);
    await list(first, second);
    first.pulls = Array.from({ length: 700 }, (_, n) => pullOf(n + 100));
    second.title = 'Changed 2';
    await run();
    await run();
    expect((await bounty(2))!['title']).toBe('Changed 2');
    await run();
    await run();
    expect(await pulls(1)).toHaveLength(700);
  });
});

describe('no answer changes nothing', () => {
  const issues = () => Array.from({ length: 3 }, (_, n) => issueOf(n + 1, { pulls: [pullOf(n + 60)] }));
  const held = async () => ({ bounties: await all('SELECT * FROM bounties ORDER BY id'), repositories: await all('SELECT name FROM repositories'), pulls: await all('SELECT * FROM pull_requests') });

  it('a part that is null without NOT_FOUND', async () => {
    const seeded = issues();
    await list(...seeded);
    const before = await held();
    r.standin.question = ({ data }) => ({ json: { data: Object.fromEntries(Object.keys(data).map(alias => [alias, null])), errors: [{ type: 'FORBIDDEN', path: ['b0'] }] } });
    expect((await run()).state).toBe('done');
    expect(await held()).toEqual(before);
    r.standin.question = ({ data }) => ({ json: { data: Object.fromEntries(Object.entries(data).map(([alias, said]) => [alias, alias.startsWith('b') ? { ...said, issue: null } : said])) } });
    await run();
    expect(await held()).toEqual(before);
    expect(r.standin.requests.filter(path => path !== '/graphql')).toEqual([]);
  });

  it.each([
    ['a 502', () => ({ status: 502 })],
    ['an answer with no data', () => ({ json: { errors: [{ type: 'INTERNAL' }] } })]
  ])('%s halves the question, and each answer doubles it again', async (_name, answer) => {
    await list(...issues());
    const before = await held();
    const after = (await bookmark()).after;
    r.standin.question = answer;
    const sizes: number[] = [];
    for (let turn = 0; turn < 3; turn++) {
      expect((await run()).state).toBe('github-unavailable');
      sizes.push((await bookmark()).size);
    }
    expect(sizes).toEqual([50, 25, 12]);
    expect((await bookmark()).after).toBe(after);
    expect(await meta('last_error')).not.toBe('');
    expect(await held()).toEqual(before);
    r.standin.question = null;
    for (const size of [24, 48, 96, 100]) {
      await run();
      expect((await bookmark()).size).toBe(size);
    }
    expect(await meta('last_error')).toBe('');
  });

  it('a question that times out', async () => {
    await list(...issues());
    const before = await held();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new DOMException('timed out', 'TimeoutError'));
    expect((await run()).state).toBe('github-unavailable');
    expect((await bookmark()).size).toBe(50);
    expect(await held()).toEqual(before);
  });

  it.each([
    ['a 403 with no request left', () => ({ status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String((NOW + HOUR) / 1000) } }), HOUR],
    ['a 200 with an error of type RATE_LIMITED', () => ({ json: { errors: [{ type: 'RATE_LIMITED' }] } }), MINUTE],
    ['a 403 that names no time and has requests left', () => ({ status: 403, headers: { 'x-ratelimit-remaining': '100' } }), MINUTE],
    ['a 429 that names no time', () => ({ status: 429 }), MINUTE]
  ])('a rate limit as %s pauses the runs', async (_name, answer, atLeast) => {
    await list(...issues());
    const before = await held();
    r.standin.question = answer;
    await run();
    expect(Number(await meta('paused_until'))).toBeGreaterThanOrEqual(atLeast === HOUR ? NOW + HOUR : r.clock.at + atLeast);
    expect((await bookmark()).size).toBe(100);
    expect(await held()).toEqual(before);
    r.standin.requests.length = 0;
    await r.env.DB.prepare("DELETE FROM meta WHERE key LIKE 'budget_%'").run();
    expect((await refresh(r.env)).state).toBe('github-unavailable');
    expect(r.standin.requests).toEqual([]);
  });
});

describe('a call and the circle', () => {
  it('an answer older than what a call has just saved is put right by the next round', async () => {
    const issue = issueOf(1);
    await list(issue);
    let called: Promise<Response> | undefined;
    const real = globalThis.fetch;
    // The question is answered first; the call saves before the run reads its answer.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const response = await real(input, init);
      if (String(input).endsWith('/graphql') && called === undefined) {
        Object.assign(issue, { state: 'closed', closedAt: ago(0) });
        called = changedCall(r.env, idOf(1), r.clock.at);
        await called;
      }
      return response;
    });
    await run();
    expect((await bounty(1))!['mark']).toBe('');
    await run();
    expect((await bounty(1))!['issue_state']).toBe('closed');
    // Back to what the circle last saw before the call: the blank mark has it read again.
    Object.assign(issue, { state: 'open', closedAt: undefined });
    await changedCall(r.env, idOf(1), r.clock.at += MINUTE);
    Object.assign(issue, { state: 'closed', closedAt: ago(0) });
    await run();
    expect((await bounty(1))!['issue_state']).toBe('closed');
  });

  it('an accept told blanks the pull requests\' half of the mark alone', async () => {
    const issue = issueOf(1, { pulls: [pullOf(61)] });
    await list(issue);
    const issueHalf = String((await bounty(1))!['mark']).split('.')[0];
    issue.comments = [byCommand({ login: issue.poster, association: 'OWNER', body: `omakase accept ${idOf(1)} #61 ${'a'.repeat(40)}`, created_at: ago(0), updated_at: ago(0) })];
    const { tellAccepts } = await import('./support.js');
    await tellAccepts(r.env, r.standin);
    expect((await bounty(1))!['mark']).toBe(`${issueHalf}.`);
  });
});

describe('who is in the circle', () => {
  it('a bounty paid, or closed for more than 30 days, leaves it; after a full refund it is back', async () => {
    const paid = accepting(issueOf(1, { state: 'closed', closedAt: ago(DAY), pulls: [pullOf(61, { state: 'closed', merged_at: ago(DAY) })] }));
    await list(paid, issueOf(2, { state: 'closed', closedAt: ago(29 * DAY) }), issueOf(3));
    await r.env.DB.prepare("INSERT INTO charges (bounty_id, state, payment_intent, amount, at) VALUES (?, 'paid', 'pi_1', 45, ?)").bind(idOf(1), NOW).run();
    r.clock.at += 2 * DAY;
    await run();
    expect(await all('SELECT id FROM bounties WHERE mark IS NULL ORDER BY id')).toEqual([{ id: idOf(1) }, { id: idOf(2) }]);
    r.standin.questions.length = 0;
    await run();
    expect(r.standin.questions.flatMap(askedIn)).toEqual([idOf(3)]);
    await recordRefund(r.env, 'pi_1', null, r.clock.at);
    await run();
    expect(r.standin.questions.flatMap(askedIn).slice(1).sort()).toEqual([idOf(1), idOf(3)]);
  });

  it('a finished bounty with a blank mark is read once, and leaves once that read is saved', async () => {
    await list(issueOf(1, { state: 'closed', closedAt: ago(40 * DAY), pulls: [pullOf(61)] }));
    await run();
    expect((await bounty(1))!['mark']).toBeNull();
    await r.env.DB.prepare('DELETE FROM pull_requests').run();
    await r.env.DB.prepare("UPDATE bounties SET mark = ''").run();
    r.standin.question = () => ({ status: 502 });
    await run();
    expect((await bounty(1))!['mark']).toBe('');
    r.standin.question = null;
    await run();
    expect((await pulls(1)).map(pull => pull.number)).toEqual([61]);
    expect((await bounty(1))!['mark']).toBeNull();
    r.standin.questions.length = 0;
    await run();
    expect(r.standin.questions.flatMap(askedIn)).toEqual([]);
  });

  it('in that one read, an issue that is gone removes nothing', async () => {
    await list(issueOf(1, { state: 'closed', closedAt: ago(40 * DAY) }));
    await run();
    r.standin.issues.length = 0;
    await r.env.DB.prepare("UPDATE bounties SET mark = ''").run();
    await run();
    expect(await bounty(1)).toMatchObject({ mark: null, issue_state: 'closed', gone_at: null });
  });

  it('a bounty is listed with a blank mark', async () => {
    r.standin.issues.push(issueOf(1));
    await tellPosted(r.env, r.standin);
    expect((await bounty(1))!['mark']).toBe('');
  });

  it('the daily pass puts back a bounty that belongs and is not in it', async () => {
    await list(issueOf(1));
    await r.env.DB.prepare('UPDATE bounties SET mark = NULL').run();
    r.clock.at += DAY;
    await run();
    expect((await bounty(1))!['mark']).not.toBeNull();
  });

  it('a run never lists an issue written by hand in the exact form', async () => {
    await list(issueOf(1));
    r.standin.issues.push(issueOf(2));
    for (let turn = 0; turn < 3; turn++) await run();
    r.clock.at += DAY;
    await run();
    expect(await all('SELECT id FROM bounties')).toEqual([{ id: idOf(1) }]);
  });

  it('a finished bounty\'s project gone private leaves the site', async () => {
    await list(issueOf(1, { state: 'closed', closedAt: ago(40 * DAY) }));
    await run();
    expect((await bounty(1))!['mark']).toBeNull();
    r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'private' });
    r.clock.at += HOUR;
    await run();
    expect(await all('SELECT id FROM bounties')).toEqual([]);
    expect(await all('SELECT name FROM repositories')).toEqual([]);
  });

  it('an unchanged project is written once an hour, and its languages when they differ', async () => {
    await list(issueOf(1));
    const project = async () => (await all<{ read_at: number; languages: string }>('SELECT read_at, languages FROM repositories'))[0]!;
    await run();
    const first = await project();
    expect(first.languages).toBe('["TypeScript"]');
    await run();
    expect(await project()).toEqual(first);
    r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public', languages: { TypeScript: 9, CSS: 4, HTML: 2, Shell: 1 } });
    await run();
    expect(await project()).toEqual({ read_at: first.read_at, languages: '["TypeScript","CSS","HTML"]' });
    r.clock.at += HOUR;
    await run();
    expect((await project()).read_at).toBe(r.clock.at);
  });

  it('writes no acceptance, reward or payment', async () => {
    const issue = issueOf(1, { pulls: [pullOf(61)] });
    await list(issue);
    issue.amount = 900;
    issue.state = 'closed';
    issue.closedAt = ago(0);
    issue.pulls![0] = pullOf(61, { state: 'closed', merged_at: ago(0) });
    issue.comments = [{ login: issue.poster, association: 'OWNER', body: `omakase accept ${idOf(1)} #61 ${'a'.repeat(40)}`, created_at: ago(0) }];
    for (let turn = 0; turn < 3; turn++) await run();
    expect((await bounty(1))!['amount']).toBe(45);
    expect((await pulls(1))[0]!.state).toBe('open');
    expect(await all('SELECT * FROM acceptances')).toEqual([]);
    expect(await all('SELECT * FROM charges')).toEqual([]);
    expect(await all('SELECT * FROM paid_clicks')).toEqual([]);
    await recordByHand(r.env.DB, idOf(1), 'example-fern', ago(0));
  });
});

describe('a question that keeps failing', () => {
  const many = Array.from({ length: 60 }, (_, n) => n + 1);

  it('passes by only the bounty a question of one fails on, so all the others are saved', async () => {
    const issues = many.map(n => issueOf(n, { pulls: [] }));
    await list(...issues);
    const bad = idOf(10);
    r.standin.question = answer => r.standin.questions.at(-1)!.includes(bad) ? { status: 502 }
      : { json: answer.errors.length === 0 ? { data: answer.data } : answer };
    for (const [n, issue] of issues.entries()) issue.pulls!.push(pullOf(100 + n));
    await r.env.DB.prepare("UPDATE meta SET value = json_set(value, '$.after', ?, '$.size', 1, '$.round', 1) WHERE key = ?").bind(idOf(9), CIRCLE_KEY).run();
    await run();
    expect(await bookmark()).toMatchObject({ after: bad, size: 1, round: 0, started: 0 });
    for (let turn = 0; turn < 100; turn++) await run();
    const saved = await all<{ bounty_id: string }>('SELECT DISTINCT bounty_id FROM pull_requests');
    expect(saved.map(row => row.bounty_id).sort()).toEqual(many.filter(n => n !== 10).map(idOf));
  });

  it('comes back to 100 by doubling after GitHub was not answering at all', async () => {
    await list(...many.map(n => issueOf(n)));
    r.standin.question = () => ({ status: 502 });
    for (let turn = 0; turn < 20; turn++) await run();
    expect((await bookmark()).size).toBe(1);
    r.standin.question = null;
    const sizes: number[] = [];
    for (let turn = 0; turn < 7; turn++) {
      await run();
      sizes.push((await bookmark()).size);
    }
    expect(sizes).toEqual([2, 4, 8, 16, 32, 64, 100]);
  });

  it('asks about no other project with 25 bounties or fewer', async () => {
    await list(issueOf(1));
    await r.env.DB.prepare("INSERT INTO repositories (name, default_branch, read_at) VALUES ('example-tidepool/finished', 'main', 0)").run();
    r.standin.question = () => ({ status: 502 });
    const asked: boolean[] = [];
    for (let turn = 0; turn < 3; turn++) {
      await run();
      asked.push(r.standin.questions.at(-1)!.includes('"finished"'));
    }
    expect(asked).toEqual([true, true, false]);
  });

  it.each([
    ['a refused sign-in', () => ({ status: 401 })],
    ['a rate limit', () => ({ json: { errors: [{ type: 'RATE_LIMITED' }] } })]
  ])('%s at a question of one moves nothing', async (_name, answer) => {
    await list(issueOf(1), issueOf(2));
    await r.env.DB.prepare("UPDATE meta SET value = json_set(value, '$.after', '', '$.size', 1) WHERE key = ?").bind(CIRCLE_KEY).run();
    const before = await bookmark();
    r.standin.question = answer;
    await run();
    expect(await bookmark()).toEqual(before);
  });
});

describe('other projects with no clear answer', () => {
  it('go to the back, so that one gone private behind twenty of them leaves the site', async () => {
    await list(issueOf(1));
    const gone = 'example-tidepool/gone-private';
    r.standin.repositories.set(gone, { language: 'Go', visibility: 'private' });
    const add = (name: string, readAt: number) => r.env.DB.prepare("INSERT INTO repositories (name, default_branch, read_at) VALUES (?, 'main', ?)").bind(name, readAt).run();
    for (let n = 0; n < 20; n++) await add(`example-tidepool/quiet-${n}`, n);
    await add(gone, 100);
    r.standin.question = ({ data, errors }) => {
      const query = r.standin.questions.at(-1)!;
      const quiet = new Set([...query.matchAll(/(r\d+):repository\(owner:"example-tidepool",name:"quiet-\d+"\)/g)].map(match => match[1]!));
      return { json: {
        data: Object.fromEntries(Object.entries(data).map(([alias, said]) => [alias, quiet.has(alias) ? null : said])),
        errors: errors.filter(error => !quiet.has(error.path[0]!))
      } };
    };
    const held = async () => await r.env.DB.prepare('SELECT 1 AS yes FROM repositories WHERE name = ?').bind(gone).first() !== null;
    await run();
    expect(await held()).toBe(true);
    await run();
    expect(await held()).toBe(false);
  });
});

describe('a page and the last completed round', () => {
  const later = async (): Promise<number> => {
    await list(issueOf(1));
    r.clock.at += 10 * MINUTE;
    return r.clock.at;
  };

  it('takes a round completed in the last five minutes as a read of the project', async () => {
    await later();
    await run();
    await run();
    await r.env.DB.prepare('UPDATE repositories SET read_at = 0').run();
    r.standin.requests.length = 0;
    expect(await readBounty(r.env, idOf(1), r.clock.at)).not.toBeNull();
    expect(r.standin.requests).toEqual([]);
    expect(await readBounty(r.env, idOf(1), r.clock.at + 10 * MINUTE)).not.toBeNull();
    expect(r.standin.requests).toEqual([`/repos/${REPOSITORY}`]);
  });

  it('has a round completed only when the end of the order is passed', async () => {
    await list(...Array.from({ length: 150 }, (_, n) => issueOf(n + 1)));
    await r.env.DB.prepare("UPDATE meta SET value = json_set(value, '$.after', '', '$.size', 100, '$.round', 0, '$.started', 7) WHERE key = ?").bind(CIRCLE_KEY).run();
    await run();
    expect(await bookmark()).toMatchObject({ round: 0, started: 7 });
    await run();
    expect(await bookmark()).toMatchObject({ round: 7, started: r.clock.at });
  });

  it('counts no round in which a project said to be gone or private could not be confirmed', async () => {
    await later();
    await run();
    r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'private' });
    const real = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) =>
      String(input).endsWith(`/repos/${REPOSITORY}`) ? Promise.resolve(new Response('', { status: 502 })) : real(input, init));
    await run();
    expect((await bookmark()).round).toBe(0);
    vi.restoreAllMocks();
    r.standin.requests.length = 0;
    expect(await readBounty(r.env, idOf(1), r.clock.at + HOUR)).toBeNull();
  });
});

describe('the post call', () => {
  it('lists a bounty; a run does not', async () => {
    r.standin.issues.push(issueOf(1));
    await run();
    expect(await all('SELECT id FROM bounties')).toEqual([]);
    await tellPosted(r.env, r.standin);
    expect(await all('SELECT id, mark FROM bounties')).toEqual([{ id: idOf(1), mark: '' }]);
  });
});
