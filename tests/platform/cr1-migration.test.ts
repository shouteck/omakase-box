// CR1: cr1.sql and cr1-after.sql on the live table, in both forms it may have: before and after pf75.sql.
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SCHEMA, schemaAt } from './support.js';

const read = (name: string) => readFileSync(fileURLToPath(new URL(`../../packages/box-platform/migrations/${name}`, import.meta.url)), 'utf8');
const LATER = ['pf75.sql', 'pf76.sql', 'pf77.sql', 'pf79.sql'];
const rows = (db: DatabaseSync, table = 'bounties') => db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all() as Record<string, unknown>[];
const indexes = (db: DatabaseSync) => (db.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'bounties' AND sql IS NOT NULL ORDER BY name").all() as { name: string }[]).map(row => row.name);
const shape = (db: DatabaseSync) => (db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all() as { sql: string | null }[])
  .map(object => ({ ...object, sql: object.sql === null ? null : object.sql.replace(/--[^\n]*/g, '').replace(/\s+/g, '') }));

/** The live site's database with every file of an older release that runs before a deploy, and rows of every kind. */
function live(afterPf75: boolean): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(schemaAt('78bd22e8'));
  const held = new Set((db.prepare('SELECT name FROM migrations').all() as { name: string }[]).map(row => row.name));
  const files = readdirSync(fileURLToPath(new URL('../../packages/box-platform/migrations/', import.meta.url))).sort();
  for (const name of files.filter(name => name.startsWith('pf') && !held.has(name) && !LATER.includes(name))) db.exec(read(name));
  if (afterPf75) db.exec(read('pf75.sql'));
  const add = (id: string, more: Record<string, string | number | null> = {}) => {
    const row: Record<string, string | number | null> = { id, repository: 'a/b', issue_number: 1, title: `title ${id}`, task: 'task', poster: 'poster', poster_id: 7, issue_state: 'open', closed_at: null, amount: 45, created_at: '2026-01-01T00:00:00Z', work_commit: 'c', seen_at: 111, details_read_at: 222, gone_at: null, ...more };
    db.prepare(`INSERT INTO bounties (${Object.keys(row).join()}) VALUES (${Object.keys(row).map(() => '?').join()})`).run(...Object.values(row));
  };
  add('open', afterPf75 ? {} : { source: 'listed', listed_by: 'someone', approved_amount: 45, merge_consent: 1, listed_seq: 3, events_read_at: 333 });
  add('closed', { issue_state: 'closed', closed_at: '2026-02-01T00:00:00Z', poster_id: null, seen_at: 444 });
  const lately = new Date(Date.now() - 86400000).toISOString();
  add('lately', { issue_state: 'closed', closed_at: lately });
  add('owed', { issue_state: 'closed', closed_at: '2026-02-01T00:00:00Z' });
  add('paid');
  add('received', { issue_state: 'closed', closed_at: lately });
  db.exec(`INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES ('owed', 1, 'c', 1, '2026-02-01T00:00:00Z');
    INSERT INTO charges (bounty_id, state, amount, at) VALUES ('paid', 'paid', 45, 1);
    INSERT INTO paid_clicks (bounty_id, by_login, to_login, amount, withdrawn, at) VALUES ('received', 'fern', 'Fern', 45, 0, '2026')`);
  add('gone', { gone_at: '2026-03-01T00:00:00Z', title: '', task: '', repository: '', issue_number: 0, work_commit: '' });
  db.exec(`INSERT INTO to_do (bounty_id, what, due_at) VALUES ('open', 'read', 1), ('open', 'pay', 2), ('gone', 'picture', 3), ('gone', 'refund', 4);
    INSERT INTO meta VALUES ('search_tried_at', '1'), ('search_complete_at', '1'), ('search_changed', '{}'), ('issue_search_at', '1'), ('pull_search_at', '1'), ('member_branch_miss:a/b#1', '1'), ('budget_hour', '1')`);
  return db;
}
const without = (list: Record<string, unknown>[], ...names: string[]) => list.map(row => Object.fromEntries(Object.entries(row).filter(([name]) => !names.includes(name))));

describe.each([['before', false], ['after', true]] as const)('cr1.sql on the table %s pf75.sql', (_form, afterPf75) => {
  it('keeps every row, value and index, marks what belongs in the circle, and lets a bounty be added without seen_at', () => {
    const db = live(afterPf75);
    const before = rows(db);
    const had = indexes(db);
    db.exec(read('cr1.sql'));
    expect(without(rows(db), 'mark')).toEqual(before);
    expect(rows(db).map(row => [row['id'], row['mark']])).toEqual([['closed', null], ['gone', null], ['lately', ''], ['open', ''], ['owed', ''], ['paid', null], ['received', null]]);
    expect(indexes(db)).toEqual([...had, 'bounties_circle'].sort());
    db.exec("INSERT INTO bounties (id, repository, issue_number, title, task, poster, issue_state, amount, created_at, work_commit) VALUES ('new', 'a/b', 2, 't', 't', 'p', 'open', 1, '2026', 'c')");
    expect(db.prepare("SELECT seen_at, mark FROM bounties WHERE id = 'new'").get()).toEqual({ seen_at: 0, mark: null });
    db.close();
  });

  it('cr1-after.sql marks a bounty the older code listed after cr1.sql, and no finished one', () => {
    const db = live(afterPf75);
    db.exec(read('cr1.sql'));
    db.exec("UPDATE bounties SET mark = NULL WHERE id IN ('open', 'owed'); UPDATE bounties SET mark = 'a.b' WHERE id = 'lately'");
    db.exec(read('cr1-after.sql'));
    expect(rows(db).map(row => [row['id'], row['mark']])).toEqual([['closed', null], ['gone', null], ['lately', 'a.b'], ['open', ''], ['owed', ''], ['paid', null], ['received', null]]);
    db.close();
  });

  it('run a second time, stops before the first change', () => {
    const db = live(afterPf75);
    db.exec(read('cr1.sql'));
    db.exec("UPDATE bounties SET mark = 'a.b', seen_at = 5 WHERE id = 'open'");
    const before = [rows(db), shape(db), rows(db, 'migrations')];
    expect(() => db.exec(read('cr1.sql'))).toThrow(/duplicate column name: mark/);
    expect([rows(db), shape(db), rows(db, 'migrations')]).toEqual(before);
    db.close();
  });

  const later = afterPf75 ? LATER.slice(1) : LATER;
  it.each([['before', ['cr1-after.sql', ...later]], ['after', [...later, 'cr1-after.sql']]] as const)('then cr1-after.sql %s the older files that drop, ends as a new database', (_order, order) => {
    const db = live(afterPf75);
    db.exec(read('cr1.sql'));
    for (const name of order) db.exec(read(name));
    for (const name of ['al1.sql', 'dk1.sql', 'lb1.sql', 'lb1-after.sql']) db.exec(read(name));
    const fresh = new DatabaseSync(':memory:');
    fresh.exec(readFileSync(SCHEMA, 'utf8'));
    expect(shape(db)).toEqual(shape(fresh));
    expect(rows(db).map(row => row['id'])).toEqual(['closed', 'gone', 'lately', 'open', 'owed', 'paid', 'received']);
    expect(rows(db, 'to_do').map(row => [row['bounty_id'], row['what']])).toEqual([['gone', 'picture'], ['gone', 'refund'], ['open', 'pay']]);
    expect(rows(db, 'meta').map(row => row['key']).filter(key => /search|member_branch/.test(String(key)))).toEqual([]);
    db.close();
    fresh.close();
  });
});
