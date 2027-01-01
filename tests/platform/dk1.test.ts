// DK1: the website answers whether a task is already open, and does not save a second open bounty of it. Real route, real run, the GitHub stand-in.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatFor } from '../../packages/box-bounty/format.js';
import { renderBountyIssue } from '../../packages/box-bounty/issue.js';
import { taskKeyText } from '../../packages/box-bounty/task-text.js';
import { handle } from '../../packages/box-platform/src/api.js';
import { GitHub } from '../../packages/box-platform/src/github.js';
import { listNamedIssue, refresh, taskOf } from '../../packages/box-platform/src/refresh.js';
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
  const response = await handle(new Request(`${ORIGIN}${path}`, { method: /\/refresh$/.test(path) ? 'POST' : 'PUT', body: JSON.stringify(body) }), env);
  return { status: response.status, body: response.status === 204 ? null : await response.json() as any };
};
const list = async (one: StandinIssue): Promise<void> => {
  r.standin.issues = [...r.standin.issues.filter(held => held.number !== one.number), one];
  // Only so many issues are read in a minute.
  r.clock.at += MINUTE;
  expect((await call(`/api/bounties/${one.id}`, { repository: one.repository, issue_number: one.number })).status).toBe(201);
};
const asking = (task = 'Fix it.', over: Record<string, unknown> = {}) => ({ poster: posterId(), reward: 45, repository: REPOSITORY, task: fingerprint(task), ...over });
const question = async (query: string, env: Rig['env'] = r.env) => {
  const response = await handle(new Request(`${ORIGIN}/api/posting-allowed?${query}`), env);
  return { status: response.status, cache: response.headers.get('cache-control'), body: await response.json() as any };
};
const query = (values: Record<string, unknown>): string => new URLSearchParams(Object.entries(values).map(([name, value]) => [name, String(value)])).toString();
const ask = async (task = 'Fix it.', over: Record<string, unknown> = {}, env: Rig['env'] = r.env) => (await question(query(asking(task, over)), env)).body;
const changes = async () => (await r.env.DB.prepare('SELECT total_changes() AS n').first<{ n: number }>())!.n;
const count = async (table: string): Promise<number> => (await r.env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
/** The tool's telling of an issue the stand-in holds. */
const tell = (one: StandinIssue, env: Rig['env'] = r.env) => call(`/api/bounties/${one.id}`, { repository: one.repository, issue_number: one.number }, env);
const keys = async () => (await r.env.DB.prepare('SELECT id, task_key FROM bounties ORDER BY id').all<{ id: string; task_key: string | null }>()).results;
const YES = { allowed: true };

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
    await list(issue({ id: OTHER_ID, number: 2, task: 'Another.' }));
    r.standin.issues.find(one => one.number === 2)!.task = 'Fix it.';
    r.clock.at += MINUTE;
    await call(`/api/bounties/${OTHER_ID}/refresh`, {});
    expect(await keys(), 'an edit made two open bounties equal').toEqual([{ id: ID, task_key: fingerprint('Fix it.') }, { id: OTHER_ID, task_key: fingerprint('Fix it.') }]);
    expect((await ask()).bounty).toMatchObject({ id: OTHER_ID, issue: 2 });
  });

  it('another poster or project is not affected, and a closed bounty does not count', async () => {
    await list(issue());
    expect(await ask('Fix it.', { poster: 1 })).toEqual(YES);
    expect(await ask('Fix it.', { repository: 'example-org/other' })).toEqual(YES);
    r.standin.issues[0]!.state = 'closed';
    expect((await call(`/api/bounties/${ID}/refresh`, {})).status).toBe(204);
    expect(await ask()).toEqual(YES);
  });

  it('an edited task is found under its new text and not under its old', async () => {
    await list(issue());
    r.standin.issues[0]!.task = 'Fix it well.';
    expect((await call(`/api/bounties/${ID}/refresh`, {})).status).toBe(204);
    expect((await ask('Fix it well.')).reason).toBe('already-open');
    expect(await ask()).toEqual(YES);
  });

  it('two open bounties can become equal, by an edit or a reopening, and both are saved', async () => {
    await list(issue());
    await list(issue({ id: OTHER_ID, number: 2, task: 'Another.' }));
    const second = () => r.standin.issues.find(one => one.number === 2)!;
    const changed = async () => {
      r.clock.at += MINUTE;
      expect((await call(`/api/bounties/${OTHER_ID}/refresh`, {})).status).toBe(204);
    };
    second().task = 'Fix it.';
    await changed();
    expect((await keys()).map(row => row.task_key)).toEqual([fingerprint('Fix it.'), fingerprint('Fix it.')]);
    second().state = 'closed';
    await changed();
    second().state = 'open';
    await changed();
    expect(await r.env.DB.prepare("SELECT COUNT(*) AS n FROM bounties WHERE issue_state = 'open'").first()).toEqual({ n: 2 });
  });
});

describe('what the question may be', () => {
  it('above the maximum is refused without stating it', async () => {
    const env = { ...r.env, DEFAULT_MAXIMUM_FOR_TESTING: '44' };
    expect(await ask('Fix it.', {}, env)).toEqual({ allowed: false, reason: 'above-maximum' });
  });

  it('writes nothing and reads nothing of GitHub, whatever the answer', async () => {
    await list(issue());
    const before = [await changes(), r.standin.requests.length];
    for (let n = 0; n < 30; n += 1) {
      await ask();
      await ask(`Task ${n}.`);
    }
    expect([await changes(), r.standin.requests.length]).toEqual(before);
  });

  it('a value of the wrong shape is 400', async () => {
    const before = await changes();
    const { task: _task, ...short } = asking();
    for (const wrong of ['', query(short), `${query(asking())}&run=a`, `${query(asking())}&reward=45`, ...[{ poster: 'a' }, { reward: 0 }, { reward: 1.5 }, { reward: -1 }, { reward: '9'.repeat(16) },
      { repository: 'ledger' }, { task: 'a'.repeat(63) }, { task: 'A'.repeat(64) }].map(over => query(asking('Fix it.', over)))]) {
      const refused = await question(wrong);
      expect([refused.status, Object.keys(refused.body)], wrong).toEqual([400, ['type', 'title', 'status', 'detail']]);
    }
    expect(await changes()).toBe(before);
    expect(r.standin.requests).toHaveLength(0);
  });

  it('is not cached, and another method there is refused', async () => {
    expect((await question(query(asking()))).cache).toBe('no-store');
    expect([(await call('/api/posting-allowed', asking())).status, (await call('/api/nothing-here', asking())).status]).toEqual([405, 404]);
  });
});

describe('saving a second open bounty of one task', () => {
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
  const first = issue();
  const second = issue({ id: OTHER_ID, number: 2 });
  const refusal = async () => expect.objectContaining({ type: 'https://omakasebox.dev/problems/already-open', bounty: (await ask()).bounty });
  /** What a saved bounty leaves, by table. */
  const held = async () => [await count('bounties'), await count(`to_do WHERE bounty_id = '${OTHER_ID}'`), await count(`pull_requests`)];

  it.each([['as they come', (env: Rig['env']) => env], ['statement by statement', (env: Rig['env']) => ({ ...env, DB: interleaved(env.DB) })]])(
    'two first savings at once, %s, give one row, and the other is answered 409', async (_how, through) => {
      r.standin.issues = [first, second];
      const env = through(r.env);
      // Below the route, whose count of readings lets only one of two calls of one instant read at all.
      const saved = await Promise.all(r.standin.issues.map(one => listNamedIssue(env, new GitHub(env, false), one.id, one.repository, one.number, r.clock.at)));
      expect(saved.filter(answer => answer !== undefined)).toHaveLength(1);
      expect(await keys()).toHaveLength(1);
      const winner = (await keys())[0]!.id;
      expect(await count(`to_do WHERE bounty_id != '${winner}'`)).toBe(0);
      const lost = await tell(winner === ID ? second : first, env);
      expect([lost.status, lost.body]).toEqual([409, await refusal()]);
      expect(lost.body.bounty.id).toBe(winner);
    });

  it('two tellings at once end the same way once the one told to wait asks again', async () => {
    r.standin.issues = [first, second];
    const env = { ...r.env, DB: interleaved(r.env.DB) };
    const answers = await Promise.all([tell(first, env), tell(second, env)]);
    const again = [];
    r.clock.at += MINUTE;
    for (const [n, one] of [first, second].entries()) again.push(answers[n]!.status === 429 ? (await tell(one)).status : answers[n]!.status);
    expect(again.sort()).toEqual([201, 409]);
    expect(await keys()).toHaveLength(1);
  });

  /** The first bounty, listed with an accepted solution, its payment as `how` leaves it. */
  const accepted = async (how: Money): Promise<void> => {
    await list(first);
    await r.env.DB.prepare('INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES (?, 11, ?, 1, ?)').bind(ID, 'c'.repeat(40), '2026').run();
    const charge = (state: string, provider: string | null) => r.env.DB.prepare('INSERT INTO charges (bounty_id, state, pull_number, solver, amount, at, provider) VALUES (?, ?, 11, ?, 45, ?, ?)').bind(ID, state, 'solver', r.clock.at, provider).run();
    if (how === 'card') await charge('paid', null);
    if (how === 'PayPal') await charge('paid', 'paypal');
    if (how === 'disputed') await charge('disputed', null);
    if (how === 'refunded') await charge('refunded', null);
    if (how === 'by hand') await r.env.DB.prepare(`INSERT INTO paid_clicks (bounty_id, by_login, to_login, amount, withdrawn, at) VALUES (?, 'solver', 'solver', 45, 0, '2026')`).bind(ID).run();
  };
  type Money = 'unpaid' | 'refunded' | 'card' | 'PayPal' | 'by hand' | 'disputed';

  it.each<Money>(['unpaid', 'refunded'])('an accepted bounty, %s, still counts: answered as open, and no second one is saved', async how => {
    await accepted(how);
    expect((await ask()).bounty).toMatchObject({ id: ID, accepted: true });
    r.standin.issues.push(second);
    r.clock.at += MINUTE;
    const refused = await tell(second);
    expect([refused.status, refused.body.bounty.id]).toEqual([409, ID]);
    expect(await keys()).toHaveLength(1);
  });

  // Its poster may have closed the issue since: the website no longer asks about a settled bounty, and holds it open.
  it.each<Money>(['card', 'PayPal', 'by hand', 'disputed'])('a settled bounty (%s) does not count, though held open: the task is posted again, once', async how => {
    await accepted(how);
    expect(await ask()).toEqual(YES);
    r.standin.issues.push(second, issue({ id: 'bt-00000000000c', number: 3 }));
    const env = { ...r.env, DB: interleaved(r.env.DB) };
    const saved = await Promise.all(r.standin.issues.slice(1).map(one => listNamedIssue(env, new GitHub(env, false), one.id, one.repository, one.number, r.clock.at)));
    expect(saved.filter(answer => answer !== undefined)).toHaveLength(1);
    expect(await keys()).toHaveLength(2);
    expect((await ask()).bounty.id).not.toBe(ID);
  });

  it('the refused issue leaves no row of its own, and is refused again', async () => {
    await list(first);
    r.standin.issues.push(second);
    const before = await held();
    for (const again of [1, 2]) {
      r.clock.at += MINUTE;
      const refused = await tell(second);
      expect([refused.status, refused.body], String(again)).toEqual([409, await refusal()]);
    }
    expect(await held()).toEqual(before);
    r.standin.issues[0]!.state = 'closed';
    await call(`/api/bounties/${ID}/refresh`, {});
    r.clock.at += MINUTE;
    expect((await tell(second)).status, 'the first closed: the second is saved').toBe(201);
  });

  it('the same bounty told twice is listed once', async () => {
    r.standin.issues = [first];
    const answers = await Promise.all([tell(first, { ...r.env, DB: interleaved(r.env.DB) }), tell(first, { ...r.env, DB: interleaved(r.env.DB) })]);
    expect(answers.map(answer => answer.status)).toContain(201);
    expect(answers.map(answer => answer.status)).not.toContain(409);
    r.clock.at += MINUTE;
    expect((await tell(first)).status).toBe(200);
    expect(await keys()).toHaveLength(1);
  });

  it('another poster or project with the same text is saved', async () => {
    await list(first);
    r.standin.repositories.set('example-org/other', { language: 'TypeScript', visibility: 'public' });
    await list(issue({ id: OTHER_ID, number: 2, poster: 'example-noor' }));
    await list(issue({ id: 'bt-00000000000c', number: 3, repository: 'example-org/other' }));
    expect(await keys()).toHaveLength(3);
  });

  it('a poster without an id is saved, and so is an issue closed when first read', async () => {
    await list(first);
    await list(issue({ id: OTHER_ID, number: 2, state: 'closed' }));
    await r.env.DB.prepare('UPDATE bounties SET poster_id = NULL').run();
    await list(issue({ id: 'bt-00000000000c', number: 3 }));
    expect(await keys()).toHaveLength(3);
  });

  it('a bounty listed before that comes back is never refused', async () => {
    await list(second);
    await removeBounty(r.env.DB, OTHER_ID, 'readable', r.clock.at);
    await list(first);
    expect(await keys()).toHaveLength(1);
    await list(second);
    expect(await keys()).toHaveLength(2);
  });

  it('above the limit of 10 readings a minute the answer is 429', async () => {
    const many = Array.from({ length: 11 }, (_one, n) => issue({ id: `bt-${String(n).padStart(12, '0')}`, number: n + 1, task: `Task ${n}.` }));
    r.standin.issues = many;
    const statuses: number[] = [];
    for (const one of many) statuses.push((await tell(one)).status);
    expect(statuses).toEqual([...Array<number>(10).fill(201), 429]);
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
