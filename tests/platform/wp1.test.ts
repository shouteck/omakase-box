// WP1: the tool tells the website of a post (POST /api/bounties/<id>/posted). The website believes nothing in the call:
// it reads the issue from GitHub and lists it by the minute run's own code. Real route, real run, the GitHub stand-in.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { refresh } from '../../packages/box-platform/src/refresh.js';
import type { StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { MINUTE, NOW, rig, type Rig } from './support.js';

const ORIGIN = 'https://board.test';
const REPOSITORY = 'example-org/ledger';
const ID = 'bt-00000000000a';
const OTHER_ID = 'bt-00000000000b';

let r: Rig;
beforeEach(async () => {
  r = await rig('standin-token');
  r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
});
afterEach(async () => { await r.close(); });

const issue = (over: Partial<StandinIssue> = {}): StandinIssue => ({ id: ID, repository: REPOSITORY, number: 1, title: 'Fix it', task: 'Fix it.', poster: 'example-mara', amount: 45, createdAt: new Date(NOW).toISOString(), state: 'open', ...over });
const call = async (path: string, body: unknown, env: Rig['env'] = r.env) => {
  const response = await handle(new Request(`${ORIGIN}${path}`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }), env);
  return { status: response.status, body: await response.json() as any };
};
const posted = (id = ID, repository = REPOSITORY, number = 1, env?: Rig['env']) => call(`/api/bounties/${id}/posted`, { repository, issue: number }, env);
const rows = async () => (await r.env.DB.prepare('SELECT id, amount, repository, issue_number FROM bounties ORDER BY id').all<{ id: string; amount: number; repository: string; issue_number: number }>()).results;
const used = async () => Number((await r.env.DB.prepare(`SELECT value FROM meta WHERE key = 'budget_used'`).first<{ value: string }>())?.value ?? 0);
const repositories = async () => (await r.env.DB.prepare('SELECT name FROM repositories').all<{ name: string }>()).results;
const publicAnswer = async (id = ID) => {
  const response = await handle(new Request(`${ORIGIN}/bounties/${id}.json`), r.env);
  return { status: response.status, body: await response.json() as any };
};

describe('a posted call lists a bounty', () => {
  it('a. the amount posted is the amount held, though the issue is edited right after', async () => {
    r.standin.issues = [issue()];
    const answer = await posted();
    expect(answer.status).toBe(200);
    expect(answer.body.bounty).toMatchObject({ id: ID, reward: { amount: 45 }, state: 'open' });
    expect(await used(), 'the reads of one call are bounded').toBeLessThanOrEqual(3);
    r.standin.issues[0]!.amount = 900;
    r.clock.at += 16 * MINUTE;
    await refresh(r.env);
    expect(await rows()).toEqual([{ id: ID, amount: 45, repository: REPOSITORY, issue_number: 1 }]);
  });

  it('h. a listed bounty called again keeps its amount, and nothing of GitHub is read for it', async () => {
    r.standin.issues = [issue()];
    await posted();
    r.standin.issues[0]!.amount = 900;
    r.clock.at += MINUTE;
    const before = await used();
    const again = await posted();
    expect([again.status, again.body.bounty.reward.amount]).toEqual([200, 45]);
    expect(await used()).toBe(before);
  });

  it('b. a private repository, a wrong id, an issue that is no bounty and another bounty\'s issue list and change nothing', async () => {
    r.standin.repositories.set('example-org/secret', { language: null, visibility: 'private' });
    r.standin.issues = [
      issue({ repository: 'example-org/secret' }),
      issue({ number: 2, rawBody: 'Just an issue.' }),
      issue({ number: 3, id: OTHER_ID }),
      issue({ number: 4, unlabelled: true })
    ];
    const answers = [await posted(ID, 'example-org/secret', 1), await posted(ID, REPOSITORY, 2), await posted(ID, REPOSITORY, 3), await posted(ID, REPOSITORY, 4), await posted(ID, REPOSITORY, 9)];
    for (const answer of answers) {
      expect(answer.status).toBe(404);
      expect(answer.body).not.toHaveProperty('not_listed');
    }
    expect(await rows()).toEqual([]);
    expect(await repositories(), 'a name alone adds no repository').toEqual([]);
  });

  it('b. a value of the wrong shape is refused before GitHub is read', async () => {
    r.standin.issues = [issue()];
    const good = { repository: REPOSITORY, issue: 1 };
    const bad: unknown[] = ['not json', null, {}, { ...good, repository: 'ledger' }, { ...good, repository: 'a/b/c' }, { ...good, repository: 'example-org/..' }, { ...good, repository: `example-org/${'x'.repeat(101)}` }, { ...good, issue: '1' }, { ...good, issue: 0 }, { ...good, issue: 1.5 }, { ...good, issue: 1e12 }];
    for (const body of bad) expect((await call(`/api/bounties/${ID}/posted`, body)).status, JSON.stringify(body)).toBe(400);
    expect((await call('/api/bounties/bt-nope/posted', good)).status).toBe(400);
    expect(await used()).toBe(0);
    expect(await rows()).toEqual([]);
  });

  it('c. above the poster\'s maximum: the public answer\'s own 404 with not_listed, stored as the minute run stores it', async () => {
    const env = { ...r.env, DEFAULT_MAXIMUM_FOR_TESTING: '10' };
    r.standin.issues = [issue()];
    const answer = await posted(ID, REPOSITORY, 1, env);
    expect(answer.status).toBe(404);
    expect(answer.body.not_listed).toEqual({ reason: 'above-maximum', issues: [`${REPOSITORY}#1`] });
    expect(answer.body).toEqual((await publicAnswer()).body);
    const kept = async () => (await r.env.DB.prepare(`SELECT key, value FROM meta WHERE key LIKE 'above_maximum/%'`).all()).results;
    const afterCall = await kept();
    await refresh(env);
    expect(await kept()).toEqual(afterCall);
    expect(await rows()).toEqual([]);
  });

  it('d. posts have limits of their own, and use up nothing of the accept call\'s', async () => {
    r.standin.issues = [issue()];
    await posted();
    for (let n = 2; n <= 5; n += 1) expect((await posted(OTHER_ID, REPOSITORY, n)).status).toBe(404);
    const over = await posted(OTHER_ID, REPOSITORY, 6);
    expect(over.status).toBe(202);
    const before = await used();
    expect((await posted(OTHER_ID, REPOSITORY, 7)).status).toBe(202);
    expect(await used()).toBe(before);
    // The accept call still reads GitHub: a comment that is not there is its 409, not its 202.
    expect((await call(`/api/bounties/${ID}/accepted`, { comment: 12345 })).status).toBe(409);
  });

  it('e. GitHub silent: 202, no run lists it, and the next call does', async () => {
    r.standin.issues = [issue()];
    const answer = await posted(ID, REPOSITORY, 1, { ...r.env, GITHUB_API: 'http://127.0.0.1:9' });
    expect(answer.status).toBe(202);
    expect(await rows()).toEqual([]);
    r.clock.at += MINUTE;
    await refresh(r.env);
    expect(await rows()).toEqual([]);
    expect((await posted()).status).toBe(200);
    expect(await rows()).toEqual([{ id: ID, amount: 45, repository: REPOSITORY, issue_number: 1 }]);
  });

  it('f. the call beside the minute run, and two calls at once: one bounty, at the amount of the first reading', async () => {
    r.standin.issues = [issue()];
    await Promise.all([posted(), refresh(r.env), posted()]);
    expect(await rows()).toEqual([{ id: ID, amount: 45, repository: REPOSITORY, issue_number: 1 }]);
    r.standin.issues[0]!.amount = 900;
    r.clock.at += MINUTE;
    await Promise.all([posted(), posted(), refresh(r.env)]);
    expect(await rows()).toEqual([{ id: ID, amount: 45, repository: REPOSITORY, issue_number: 1 }]);
  });
});

describe('whether a reward may be posted', () => {
  const POSTER = 8001;
  const ask = async (query: string, env: Rig['env']) => {
    const response = await handle(new Request(`${ORIGIN}/api/posting-allowed?${query}`), env);
    return { status: response.status, text: await response.text() };
  };
  const answer = async (reward: number, env: Rig['env'], poster = POSTER) => (await ask(`poster=${poster}&reward=${reward}`, env)).text;
  const YES = '{"allowed":true}';
  const NO = '{"allowed":false}';

  it('below, at and above the maximum; a poster not known has the default; the answer holds nothing else', async () => {
    const env = { ...r.env, DEFAULT_MAXIMUM_FOR_TESTING: '7' };
    await env.DB.prepare('INSERT INTO automatic_payment (github_id, maximum) VALUES (?, 50)').bind(POSTER).run();
    expect([await answer(49, env), await answer(50, env), await answer(51, env)]).toEqual([YES, YES, NO]);
    expect([await answer(6, env, 1), await answer(7, env, 1), await answer(8, env, 1)]).toEqual([YES, YES, NO]);
  });

  it('a value of the wrong shape is 400, and nothing is read from GitHub or written', async () => {
    const changes = async () => (await r.env.DB.prepare('SELECT total_changes() AS n').first<{ n: number }>())!.n;
    const before = await changes();
    for (const query of ['', 'poster=8001', 'reward=5', 'poster=a&reward=5', 'poster=8001&reward=0', 'poster=8001&reward=1.5', 'poster=8001&reward=-1', `poster=8001&reward=${'9'.repeat(16)}`]) {
      const refused = await ask(query, r.env);
      expect(refused.status, query).toBe(400);
      expect(Object.keys(JSON.parse(refused.text) as object)).toEqual(['error']);
    }
    await answer(5, r.env);
    expect(await changes()).toBe(before);
    expect(await used()).toBe(0);
  });

  it('agrees with the listing for the same amounts', async () => {
    const env = { ...r.env, DEFAULT_MAXIMUM_FOR_TESTING: '45' };
    r.standin.issues = [44, 45, 46].map((amount, n) => issue({ id: `bt-00000000001${n}`, number: n + 1, amount }));
    for (const one of r.standin.issues) {
      const allowed = await answer(one.amount, env, r.standin.idOf(one.poster));
      const listed = await posted(one.id, REPOSITORY, one.number, env);
      expect([one.amount, allowed === YES]).toEqual([one.amount, listed.status === 200]);
    }
    expect((await rows()).map(row => row.amount)).toEqual([44, 45]);
  });
});
