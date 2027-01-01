// DK1: the website answers whether a task is already open, and remembers a post that has not finished. Real route, real run, the GitHub stand-in.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatFor } from '../../packages/box-bounty/format.js';
import { renderBountyIssue } from '../../packages/box-bounty/issue.js';
import { taskKeyText } from '../../packages/box-bounty/task-text.js';
import { handle } from '../../packages/box-platform/src/api.js';
import { refresh, taskOf } from '../../packages/box-platform/src/refresh.js';
import { digestOf, purgeRepository, removeBounty, type Db, type Statement } from '../../packages/box-platform/src/store.js';
import type { StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { MINUTE, NOW, rig, type Rig, SCHEMA, schemaAt } from './support.js';

const ORIGIN = 'https://board.test';
const REPOSITORY = 'example-org/ledger';
const ID = 'bt-00000000000a';
const OTHER_ID = 'bt-00000000000b';
const POSTER = 'example-mara';

/** What the tool sends for a task file: the same words, hashed by node. */
const fingerprint = (task: string): string => createHash('sha256').update(taskKeyText(task)).digest('hex');

let r: Rig;
beforeEach(async () => {
  r = await rig('standin-token');
  r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
});
afterEach(async () => { await r.close(); });

const issue = (over: Partial<StandinIssue> = {}): StandinIssue => ({ id: ID, repository: REPOSITORY, number: 1, title: 'Fix it', task: 'Fix it.', poster: POSTER, amount: 45, createdAt: new Date(NOW).toISOString(), state: 'open', ...over });
const posterId = (): number => r.standin.idOf(POSTER);
const call = async (path: string, body: unknown, env: Rig['env'] = r.env) => {
  const response = await handle(new Request(`${ORIGIN}${path}`, { method: 'POST', body: JSON.stringify(body) }), env);
  return { status: response.status, body: await response.json() as any };
};
const list = async (one: StandinIssue): Promise<void> => {
  r.standin.issues = [...r.standin.issues.filter(held => held.number !== one.number), one];
  // Only so many issues are read in a minute.
  r.clock.at += MINUTE;
  expect((await call(`/api/bounties/${one.id}/posted`, { repository: one.repository, issue: one.number })).status).toBe(200);
};
const run = (name: string): string => createHash('sha256').update(name).digest('hex');
const asking = (task = 'Fix it.', over: Record<string, unknown> = {}) => ({ poster: posterId(), reward: 45, repository: REPOSITORY, task: fingerprint(task), run: run('one'), ...over });
const as = (name: string, task = 'Fix it.', env: Rig['env'] = r.env) => ask(task, { run: run(name) }, env);
const stop = (name: string, task = 'Fix it.') => ask(task, { run: run(name), stopped: true });
const rows_ = async () => (await r.env.DB.prepare('SELECT repository, task_key, bounty_id, run, until, started_at FROM posting ORDER BY started_at, task_key').all<{ repository: string; task_key: string; bounty_id: string; run: string; until: number; started_at: number }>()).results;
const changes = async () => (await r.env.DB.prepare('SELECT total_changes() AS n').first<{ n: number }>())!.n;
const ask = async (task = 'Fix it.', over: Record<string, unknown> = {}, env: Rig['env'] = r.env) => (await call('/api/posting-allowed', asking(task, over), env)).body;
const keys = async () => (await r.env.DB.prepare('SELECT id, task_key FROM bounties ORDER BY id').all<{ id: string; task_key: string | null }>()).results;
const YES = { allowed: true, id: expect.stringMatching(/^bt-[a-f\d]{12}$/), resumed: false, started: expect.any(String), seconds: 120 };
const BUSY = (seconds: number) => ({ allowed: false, reason: 'being-posted', seconds });

describe('the tool and the website take the same fingerprint from one task', () => {
  const LONG = 'x'.repeat(64000);
  it.each([
    ['one line', 'Fix it.'],
    ['LF lines', 'Fix it.\nThen this.\n'],
    ['CRLF lines', 'Fix it.\r\nThen this.\r\n'],
    ['a hidden comment', 'Keep <!-- this --> as it is.'],
    ['the comment mark written out', 'Write &lt;!-- literally.'],
    ['a last line ---', 'Fix it.\n\n---'],
    ['blank lines around', '\n\n  Fix it.\n\n\n'],
    ['emoji', 'Fix it 🎉👩‍💻.'],
    ['close to the size limit', `${LONG}\n${'🎉'.repeat(200)}`]
  ])('%s', async (_name, task) => {
    const format = formatFor({ id: ID, reward: { amount: 45 }, createdAt: new Date(NOW).toISOString(), github: { repository: REPOSITORY, branch: `box-bounty/${ID}`, commit: 'a'.repeat(40) } } as never);
    const { body } = renderBountyIssue({ format, title: 'Fix it', task, board: ORIGIN });
    for (const seen of [body, body.replace(/\r?\n/g, '\r\n')]) {
      expect(await digestOf(taskKeyText(taskOf(seen)))).toBe(fingerprint(task));
    }
  });

  it('a listed bounty holds it', async () => {
    await list(issue({ task: 'Fix it.\r\n<!-- a note -->\r\n' }));
    expect(await keys()).toEqual([{ id: ID, task_key: fingerprint('Fix it.\n<!-- a note -->') }]);
  });
});

describe('the task already open', () => {
  it('is answered with the bounty, its acceptance and the solutions of others; the newest issue when several', async () => {
    await list(issue());
    await r.env.DB.prepare(`INSERT INTO pull_requests (bounty_id, number, author, author_id, state, opened_at) VALUES
      (?1, 11, 'solver', 7001, 'open', '2026'), (?1, 12, 'other', 7002, 'merged', '2026'), (?1, 13, 'shut', 7003, 'closed', '2026'),
      (?1, 14, 'early', 7004, 'draft', '2026'), (?1, 15, '${POSTER}', ${posterId()}, 'open', '2026')`.replaceAll('?1', `'${ID}'`)).run();
    const row = await r.env.DB.prepare('SELECT work_commit FROM bounties WHERE id = ?').bind(ID).first<{ work_commit: string }>();
    const answer = { allowed: false, reason: 'already-open', bounty: { id: ID, issue: 1, reward: 45, commit: row!.work_commit, accepted: false, solutions: 2 } };
    expect(await ask('Fix it.', { repository: 'Example-Org/Ledger', reward: 100001 })).toEqual(answer);
    await r.env.DB.prepare('INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES (?, 11, ?, 1, ?)').bind(ID, 'c'.repeat(40), '2026').run();
    expect((await ask()).bounty).toMatchObject({ accepted: true });
    await list(issue({ id: OTHER_ID, number: 2 }));
    expect(await keys(), 'two open bounties may be equal, and both are saved').toEqual([{ id: ID, task_key: fingerprint('Fix it.') }, { id: OTHER_ID, task_key: fingerprint('Fix it.') }]);
    expect((await ask()).bounty).toMatchObject({ id: OTHER_ID, issue: 2 });
  });

  it('another poster or project is not affected, and a closed bounty does not count', async () => {
    await list(issue());
    expect(await ask('Fix it.', { poster: 1 })).toEqual(YES);
    expect(await ask('Fix it.', { repository: 'example-org/other' })).toEqual(YES);
    r.standin.issues[0]!.state = 'closed';
    expect((await call(`/api/bounties/${ID}/changed`, {})).status).toBe(200);
    expect(await ask()).toEqual(YES);
  });

  it('an edited task is found under its new text and not under its old', async () => {
    await list(issue());
    r.standin.issues[0]!.task = 'Fix it well.';
    expect((await call(`/api/bounties/${ID}/changed`, {})).status).toBe(200);
    expect((await ask('Fix it well.')).reason).toBe('already-open');
    expect(await ask()).toEqual(YES);
  });

  it('two open bounties can become equal, and both are saved', async () => {
    await list(issue());
    await list(issue({ id: OTHER_ID, number: 2, task: 'Another.' }));
    r.standin.issues.find(one => one.number === 2)!.task = 'Fix it.';
    r.clock.at += MINUTE;
    expect((await call(`/api/bounties/${OTHER_ID}/changed`, {})).status).toBe(200);
    expect((await keys()).map(row => row.task_key)).toEqual([fingerprint('Fix it.'), fingerprint('Fix it.')]);
  });
});

describe('what the question may be', () => {
  it('above the maximum is refused without stating it, and reserves nothing', async () => {
    const env = { ...r.env, DEFAULT_MAXIMUM_FOR_TESTING: '44' };
    const before = await changes();
    expect(await ask('Fix it.', {}, env)).toEqual({ allowed: false, reason: 'above-maximum' });
    expect(await changes()).toBe(before);
  });

  it('a value of the wrong shape is 400, and nothing is read from GitHub or written', async () => {
    const before = await changes();
    const { run: _run, ...short } = asking();
    for (const body of [null, [], {}, short, asking('Fix it.', { more: 1 }), asking('Fix it.', { poster: '1' }), asking('Fix it.', { reward: 0 }), asking('Fix it.', { reward: 1.5 }),
      asking('Fix it.', { repository: 'ledger' }), asking('Fix it.', { task: 'a'.repeat(63) }), asking('Fix it.', { task: 'A'.repeat(64) }), asking('Fix it.', { run: 'a' }),
      asking('Fix it.', { stopped: false }), asking('Fix it.', { stopped: 'true' })]) {
      const refused = await call('/api/posting-allowed', body);
      expect([refused.status, Object.keys(refused.body)], JSON.stringify(body)).toEqual([400, ['error']]);
    }
    expect(await changes()).toBe(before);
    expect(r.standin.requests).toHaveLength(0);
  });

  it('GET is like any unknown /api address', async () => {
    const get = async (path: string) => { const response = await handle(new Request(`${ORIGIN}${path}`), r.env); return [response.status, await response.text()]; };
    expect(await get('/api/posting-allowed?poster=8001&reward=5')).toEqual(await get('/api/nothing-here'));
  });
});

describe('a post being made', () => {
  /** Each call to the database waits a turn first, so two requests run between each other's statements. */
  const interleaved = (db: Db): Db => {
    const turn = () => new Promise<void>(done => setImmediate(done));
    const inner = new WeakMap<Statement, Statement>();
    const wrap = (statement: Statement): Statement => {
      const wrapped: Statement = {
        bind: (...values) => wrap(statement.bind(...values)),
        all: async <T>() => { await turn(); return statement.all<T>(); },
        first: async <T>() => { await turn(); return statement.first<T>(); },
        run: async () => { await turn(); return statement.run(); }
      };
      inner.set(wrapped, statement);
      return wrapped;
    };
    return { prepare: sql => wrap(db.prepare(sql)), batch: async statements => { await turn(); return db.batch(statements.map(one => inner.get(one)!)); } };
  };

  it.each([['as they come', (env: Rig['env']) => env], ['statement by statement', (env: Rig['env']) => ({ ...env, DB: interleaved(env.DB) })]])(
    'two runs at once, %s, give one yes', async (_how, through) => {
      const env = through(r.env);
      const answers = await Promise.all([as('one', 'Fix it.', env), as('two', 'Fix it.', env)]);
      expect(answers.filter(answer => answer.allowed)).toEqual([YES]);
      expect(answers.filter(answer => !answer.allowed)).toEqual([BUSY(120)]);
      expect(await rows_()).toHaveLength(1);
    });

  it('keeps its id for the task: the same run again, and another run after two minutes', async () => {
    const first = await as('one');
    r.clock.at += MINUTE;
    const again = await as('one');
    expect(again).toEqual({ ...first, resumed: true });
    expect(await as('two')).toEqual(BUSY(120));
    r.clock.at += 2 * MINUTE - 1000;
    expect(await as('two')).toEqual(BUSY(1));
    r.clock.at += 1000;
    expect(await as('two')).toEqual({ ...first, resumed: true });
    expect((await rows_()).map(row => [row.bounty_id, row.run])).toEqual([[first.id, run('two')]]);
  });

  it('given up by its own run, is the next run\'s at once; another run\'s giving up changes nothing', async () => {
    const first = await as('one');
    const before = await changes();
    expect(await stop('two')).toEqual({ allowed: false, reason: 'stopped' });
    expect(await stop('one', 'Another.')).toEqual({ allowed: false, reason: 'stopped' });
    expect(await changes()).toBe(before);
    expect(await as('two')).toEqual(BUSY(120));
    await stop('one');
    const after = await changes();
    await stop('one');
    expect(await changes(), 'only a live row of the run is written').toBe(after);
    expect(await as('two')).toEqual({ ...first, resumed: true });
  });

  it('after 20 writes in a minute nothing is written, and nobody is kept from posting', async () => {
    const first = await as('one', 'Task 0.');
    await as('one', 'Task 1.');
    await stop('one', 'Task 1.');
    for (let n = 2; n < 20; n += 1) await as('one', `Task ${n}.`);
    const before = await changes();
    const unwritten = await as('two', 'One more.');
    expect(unwritten).toEqual(YES);
    expect((await as('three', 'One more.')).id).not.toBe(unwritten.id);
    expect(await as('two', 'Task 0.')).toEqual(BUSY(120));
    expect(await as('two', 'Task 1.')).toMatchObject({ allowed: true, resumed: true, seconds: 120 });
    r.clock.at += 30_000;
    expect(await as('one', 'Task 0.'), 'never more time than the row holds').toEqual({ ...first, resumed: true, seconds: 90 });
    expect(await changes()).toBe(before);
    expect(await rows_()).toHaveLength(20);
    r.clock.at += 31_000;
    await as('two', 'One more.');
    expect(await rows_()).toHaveLength(21);
  });

  it('asking and giving up in a loop writes no more than that', async () => {
    const before = await changes();
    for (let n = 0; n < 60; n += 1) {
      expect(await as(`run ${n}`)).toMatchObject({ allowed: true });
      await stop(`run ${n}`);
    }
    // 20 reservations, each with its count, and one giving up for each.
    expect(await changes() - before).toBe(60);
  });

  it('is forgotten after seven days, when a post is next reserved', async () => {
    await as('one', 'Old.');
    r.clock.at += 7 * 24 * 60 * MINUTE;
    await as('one', 'Then.');
    expect(await rows_()).toHaveLength(2);
    r.clock.at += 1;
    await as('one', 'New.');
    expect((await rows_()).map(row => row.task_key)).toEqual([fingerprint('Then.'), fingerprint('New.')]);
  });

  it('above 1,000 rows, the oldest whose time has passed go too', async () => {
    const add = (n: number, until: number) => r.env.DB.prepare('INSERT INTO posting (repository, poster_id, task_key, bounty_id, run, until, started_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(REPOSITORY, posterId(), `key ${n}`, 'bt-000000000000', 'r', until, r.clock.at - 10_000 + n).run();
    await add(0, r.clock.at + MINUTE);
    for (let n = 1; n <= 1002; n += 1) await add(n, r.clock.at);
    await as('one');
    const left = (await rows_()).map(row => row.task_key);
    expect(left).toHaveLength(1001);
    expect([left.includes('key 0'), left.includes('key 1'), left.includes('key 2'), left.includes('key 3'), left.includes('key 4')]).toEqual([true, false, false, false, true]);
  });

  it('is finished when its bounty is saved, whatever its text then says, and goes when its project stops being public', async () => {
    const { id } = await as('one');
    await as('one', 'Another.');
    await list(issue({ id, task: 'Edited since.' }));
    expect((await rows_()).map(row => row.task_key)).toEqual([fingerprint('Another.')]);
    await purgeRepository(r.env.DB, REPOSITORY, r.clock.at);
    expect(await rows_()).toEqual([]);
  });
});

describe('the fingerprint of a bounty already held', () => {
  it('the circle fills it for a row with mark \'\' and none', async () => {
    await list(issue());
    await r.env.DB.prepare('UPDATE bounties SET task_key = NULL, mark = \'\'').run();
    r.clock.at += MINUTE;
    await refresh(r.env);
    expect(await keys()).toEqual([{ id: ID, task_key: fingerprint('Fix it.') }]);
  });

  it('goes with the text of a bounty kept hidden for what is owed', async () => {
    await list(issue());
    await r.env.DB.prepare('INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES (?, 11, ?, 1, ?)').bind(ID, 'c'.repeat(40), '2026').run();
    await removeBounty(r.env.DB, ID, 'gone', r.clock.at);
    expect(await keys()).toEqual([{ id: ID, task_key: null }]);
  });
});

describe('dk1.sql', () => {
  const read = (name: string) => readFileSync(fileURLToPath(new URL(`../../packages/box-platform/migrations/${name}`, import.meta.url)), 'utf8');
  /** The board before this change: the schema of the commit it was made from. */
  const before = (): DatabaseSync => { const db = new DatabaseSync(':memory:'); db.exec(schemaAt('f85b7c51')); return db; };
  const shape = (db: DatabaseSync) => (db.prepare("SELECT type, name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all() as { sql: string | null }[])
    .map(object => ({ ...object, sql: object.sql === null ? null : object.sql.replace(/--[^\n]*/g, '').replace(/\s+/g, '') }));

  it('makes the board a new one, and run a second time stops at its first change', () => {
    const db = before();
    db.exec(read('dk1.sql'));
    const fresh = new DatabaseSync(':memory:');
    fresh.exec(readFileSync(SCHEMA, 'utf8'));
    expect(shape(db)).toEqual(shape(fresh));
    const after = [shape(db), db.prepare('SELECT * FROM migrations ORDER BY name').all()];
    expect(() => db.exec(read('dk1.sql'))).toThrow(/duplicate column name: task_key/);
    expect([shape(db), db.prepare('SELECT * FROM migrations ORDER BY name').all()]).toEqual(after);
    db.close();
    fresh.close();
  });
});
