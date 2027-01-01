// LB1: a solution is open, closed or accepted, and merging on GitHub is not a state of it. On the real routes and runs
// against the GitHub stand-in, and the two migrations on a database with rows of every kind.
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { removeBounty } from '../../packages/box-platform/src/store.js';
import type { StandinIssue, StandinPull } from '../../packages/box-platform/standin/standin.js';
import { byCommand, MINUTE, NOW, recordByHand, refreshUntilDone, rig, SCHEMA, schemaAt, type Rig } from './support.js';

const ORIGIN = 'https://board.test';
const REPO = 'owner/project';
const ID = 'bt-0000000000b1';
const OWNER = { github_id: 8001, login: 'owner' };
const SOLVER = { github_id: 7001, login: 'solver' };
const OTHER = { github_id: 7002, login: 'other' };
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();

describe('a solution on the website', () => {
  let r: Rig;
  let issue: StandinIssue;
  beforeEach(async () => {
    r = await rig('standin-read');
    r.standin.repositories.set(REPO, { visibility: 'public', language: 'TypeScript' });
    for (const who of [OWNER, SOLVER, OTHER]) r.standin.accountIds.set(who.login, who.github_id);
    issue = { id: ID, repository: REPO, number: 12, title: 'Fix it', task: 'Fix it.', poster: OWNER.login, amount: 45, createdAt: at(-10), state: 'open', pulls: [] };
    r.standin.issues = [issue];
  });
  afterEach(() => r.close());

  const open = (number: number, who = SOLVER, over: Partial<StandinPull> = {}): StandinPull => ({ number, author: who.login, state: 'open', created_at: at(1), ...over });
  const merged = (number: number, who = SOLVER): StandinPull => open(number, who, { state: 'closed', merged_at: at(5) });
  const run = (sql: string, ...values: (string | number | null)[]) => r.env.DB.prepare(sql).bind(...values).run();
  const saved = async () => (await r.env.DB.prepare('SELECT number, state FROM pull_requests ORDER BY number').bind().all<{ number: number; state: string }>()).results;
  async function reread(): Promise<void> {
    r.clock.at += 20 * MINUTE;
    issue.updatedAt = new Date(r.clock.at).toISOString();
    await refreshUntilDone(r);
  }
  async function accept(number: number): Promise<void> {
    r.clock.at += MINUTE;
    const now = new Date(r.clock.at).toISOString();
    (issue.comments ??= []).push(byCommand({ login: OWNER.login, association: 'OWNER', body: `omakase accept ${ID} #${number} ${'a'.repeat(40)}`, created_at: now, updated_at: now }));
    await reread();
  }
  async function send(path: string, who?: typeof OWNER): Promise<string> {
    const headers: Record<string, string> = { origin: ORIGIN };
    if (who !== undefined) {
      const token = `session-${who.login}`;
      const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))].map(byte => byte.toString(16).padStart(2, '0')).join('');
      await run('INSERT OR REPLACE INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)', digest, who.github_id, who.login, r.clock.at + 86400000);
      headers['cookie'] = `__Host-board_session=${token}`;
    }
    const response = await handle(new Request(`${ORIGIN}${path}`, { headers }), r.env);
    expect(response.status, path).toBe(200);
    return await response.text();
  }
  const ask = async (path: string, who?: typeof OWNER) => JSON.parse(await send(path, who)) as any;
  const facts = async () => (await ask(`/bounties/${ID}.json`)).bounty;
  const mine = async (who: typeof OWNER) => await ask('/api/me', who);
  /** Every answer about the one bounty, as text. */
  async function answers(): Promise<string> {
    const texts = [];
    for (const path of [`/api/bounties/${ID}`, `/api/bounties/${ID}/payment`, '/api/bounties', '/bounties.json', `/bounties/${ID}.json`, '/openapi.json', '/llms.txt']) texts.push(await send(path));
    for (const who of [OWNER, SOLVER]) texts.push(await send('/api/me', who));
    return texts.join('\n');
  }

  it('two merged and neither accepted wait as two open solutions', async () => {
    issue.pulls = [merged(41), merged(42, OTHER)];
    await reread();
    expect(await saved()).toEqual([{ number: 41, state: 'open' }, { number: 42, state: 'open' }]);
    const bounty = await facts();
    expect(bounty.state).toBe('solutions-waiting');
    expect(bounty.solution_list.map((s: any) => [s.number, s.state])).toEqual([[41, 'open'], [42, 'open']]);
    expect(bounty.solution_list[0]).not.toHaveProperty('merged_at');
    expect(await answers()).not.toMatch(/\bmerged\b|merged_at/i);
  });

  it('the poster\'s own merged pull request is closed, by id whatever their name is now, and never waits', async () => {
    r.standin.accountIds.set('owner-renamed', OWNER.github_id);
    issue.pulls = [merged(41, { github_id: OWNER.github_id, login: 'owner-renamed' })];
    await reread();
    expect(await saved()).toEqual([{ number: 41, state: 'closed' }]);
    expect((await facts()).state).toBe('open');
    expect(await answers()).not.toMatch(/\bmerged\b/i);
  });

  it('merged, never accepted and the issue closed: closed on both Your pages, and an accept then makes the solver owed', async () => {
    issue.pulls = [merged(41)];
    await reread();
    issue.state = 'closed';
    issue.closedAt = new Date(r.clock.at).toISOString();
    await reread();
    expect((await facts()).state).toBe('closed-none');
    expect((await mine(OWNER)).bounties.list[0]).toMatchObject({ stage: 'closed' });
    expect((await mine(SOLVER)).solutions.list[0]).toMatchObject({ stage: 'closed', note: 'The bounty was closed.' });
    expect(await answers()).not.toMatch(/\bmerged\b/i);
    await accept(41);
    expect(await ask(`/api/bounties/${ID}/payment`)).toMatchObject({ payment: { state: 'owed', owed: { amount: 45, to: SOLVER.login } } });
    expect((await mine(SOLVER)).solutions.list[0]).toMatchObject({ stage: 'due' });
    expect(await answers()).not.toMatch(/\bmerged\b/i);
  });

  it('a row still stored as merged, before lb1.sql runs, reads as open', async () => {
    issue.pulls = [open(41)];
    await reread();
    await run(`UPDATE pull_requests SET state = 'merged'`);
    const bounty = await facts();
    expect(bounty.state).toBe('solutions-waiting');
    expect(bounty.solution_list).toMatchObject([{ number: 41, state: 'open' }]);
    expect((await ask('/bounties.json')).bounties).toMatchObject([{ state: 'solutions-waiting', solutions: { open: 1 } }]);
    expect((await mine(SOLVER)).solutions.list[0]).toMatchObject({ stage: 'progress' });
    expect(await answers()).not.toMatch(/\bmerged\b/i);
  });

  it('kept hidden for what is owed, a bounty keeps the accepted pull request and any a payment record points to', async () => {
    issue.pulls = [merged(41), open(42, OTHER), open(43, { github_id: 7003, login: 'third' }), open(44, { github_id: 7004, login: 'fourth' })];
    r.standin.accountIds.set('third', 7003);
    r.standin.accountIds.set('fourth', 7004);
    await reread();
    await accept(41);
    await recordByHand(r.env.DB, ID, OTHER.login, new Date(r.clock.at).toISOString());
    // Accepted and recorded as paid is not owed; a payment on its way is, and keeps the bounty.
    await run(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, at) VALUES (?, 'charging', 43, 'third', 'acct', 45, ?)`, ID, r.clock.at);
    await removeBounty(r.env.DB, ID, 'gone', r.clock.at);
    expect((await saved()).map(row => row.number)).toEqual([41, 42, 43]);
  });
});

const read = (name: string) => readFileSync(fileURLToPath(new URL(`../../packages/box-platform/migrations/${name}`, import.meta.url)), 'utf8');
const OLDER = ['pf75.sql', 'pf76.sql', 'pf77.sql', 'pf79.sql', 'cr1-after.sql'];
const shape = (db: DatabaseSync) => (db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all() as { sql: string | null }[])
  .map(object => ({ ...object, sql: object.sql === null ? null : object.sql.replace(/--[^\n]*/g, '').replace(/\s+/g, '') }));

/** The live site's database with every file that ran before this release, and pull requests of every kind. */
function live(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(schemaAt('78bd22e8'));
  const held = new Set((db.prepare('SELECT name FROM migrations').all() as { name: string }[]).map(row => row.name));
  const files = readdirSync(fileURLToPath(new URL('../../packages/box-platform/migrations/', import.meta.url))).sort();
  for (const name of files.filter(name => name.startsWith('pf') && !held.has(name) && !OLDER.includes(name))) db.exec(read(name));
  db.exec(read('cr1.sql'));
  db.exec(read('dk1.sql'));
  for (const [id, posterId] of [['by-id', 8001], ['by-name', null]] as const) {
    db.prepare(`INSERT INTO bounties (id, repository, issue_number, title, task, poster, poster_id, issue_state, amount, created_at, work_commit, seen_at) VALUES (?, 'a/b', 1, 't', 't', 'Owner', ?, 'open', 45, '2026', 'c', 1)`).run(id, posterId);
  }
  const pull = (bounty: string, number: number, author: string, authorId: number | null, state: string) =>
    db.prepare('INSERT INTO pull_requests (bounty_id, number, author, author_id, state, opened_at, merged_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(bounty, number, author, authorId, state, '2026', state === 'merged' ? '2026' : null);
  pull('by-id', 1, 'solver', 7001, 'merged');
  pull('by-id', 2, 'renamed', 8001, 'merged'); // the poster's own, by id
  pull('by-id', 3, 'owner', 7002, 'merged'); // another account with the poster's old name
  pull('by-id', 4, 'solver', 7001, 'open');
  pull('by-id', 5, 'solver', 7001, 'closed');
  pull('by-id', 6, 'solver', 7001, 'draft');
  pull('by-name', 1, 'owner', null, 'merged'); // the poster's own, by name
  pull('by-name', 2, 'solver', null, 'merged');
  db.exec(`INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES ('by-id', 1, 'c', 1, '2026');
    INSERT INTO charges (bounty_id, state, pull_number, amount, at) VALUES ('by-id', 'paid', 1, 45, 1);
    INSERT INTO paid_clicks (bounty_id, by_login, to_login, amount, withdrawn, at) VALUES ('by-name', 'solver', 'solver', 45, 0, '2026')`);
  return db;
}
const records = (db: DatabaseSync) => ['acceptances', 'charges', 'paid_clicks'].map(table => db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all());
const states = (db: DatabaseSync) => db.prepare('SELECT bounty_id, number, state FROM pull_requests ORDER BY 1, 2').all().map(row => `${row['bounty_id']} ${row['number']} ${row['state']}`);
const CONVERTED = ['by-id 1 open', 'by-id 2 closed', 'by-id 3 open', 'by-id 4 open', 'by-id 5 closed', 'by-id 6 draft', 'by-name 1 closed', 'by-name 2 open'];

describe('lb1.sql and lb1-after.sql', () => {
  it.each([
    ['both before the older files', ['lb1.sql', 'lb1-after.sql', ...OLDER]],
    ['both after the older files', [...OLDER, 'lb1.sql', 'lb1-after.sql']],
    ['one before and one after', ['lb1.sql', ...OLDER, 'lb1-after.sql']]
  ])('%s: no row is merged, the records of money stay, and the board ends as a new one', (_name, order) => {
    const db = live();
    const before = records(db);
    for (const name of order) db.exec(read(name));
    db.exec(read('al1.sql'));
    expect(states(db)).toEqual(CONVERTED);
    // The older files drop columns of the records; what is left of each row is as it was.
    const after = records(db);
    const held = before.map((rows, table) => rows.map((row, index) => Object.fromEntries(Object.entries(row).filter(([key]) => key in after[table]![index]!))));
    expect(after).toEqual(held);
    const fresh = new DatabaseSync(':memory:');
    fresh.exec(readFileSync(SCHEMA, 'utf8'));
    expect(shape(db)).toEqual(shape(fresh));
    db.close();
    fresh.close();
  });

  it('lb1.sql run again changes nothing', () => {
    const db = live();
    db.exec(read('lb1.sql'));
    const once = [states(db), records(db)];
    db.exec(read('lb1.sql'));
    expect([states(db), records(db)]).toEqual(once);
    db.close();
  });
});
