// BT31-ci: an earlier store (a records_fts table, made by a Node whose SQLite lacks FTS5) still migrates to the current schema and
// drops that table. The find cases that ran here went with the find command (BT113).
import { planBounty } from './owner-settings.js';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { closeStores, finalizeBounty, renderStatus, storeDbPath } from '../../../packages/box-bounty/index.js';
import type { CreateOptions } from '../../../packages/box-bounty/index.js';
import { makeRepo, write } from './support.js';

const dbPath = (repo: string): string => storeDbPath(repo);

const probe = new DatabaseSync(':memory:');
const hostHasFts5 = (probe.prepare("SELECT sqlite_compileoption_used('ENABLE_FTS5') AS f").get() as { f: number }).f === 1;
probe.close();

const create = (repo: string, title: string, task: string): string => {
  write(repo, `${title}.md`, `${task}\n`);
  const options: CreateOptions = { repoPath: repo, title, taskPath: join(repo, `${title}.md`) };
  return finalizeBounty(planBounty(options)).id;
};

const inspect = <T>(repo: string, read: (db: DatabaseSync) => T): T => {
  closeStores(repo);
  const db = new DatabaseSync(dbPath(repo));
  try { return read(db); } finally { db.close(); }
};
const ftsNames = (repo: string): string[] => inspect(repo, db =>
  (db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'records_fts%' ORDER BY name").all() as unknown as { name: string }[]).map(row => row.name));
const userVersion = (repo: string): number => inspect(repo, db => (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);

const seed = (repo: string): void => {
  create(repo, 'batching', 'rewrite the telemetry batching window');
  create(repo, 'cache', 'add a parser cache for config');
  create(repo, 'docs', 'shorten the install page');
};

afterEach(() => { closeStores(); });

describe('BT31-ci — an earlier store migrates on every Node', () => {
  
  
  for (const version of [1, 2] as const) {
      }

  // A store holding records_fts opened by a Node whose SQLite lacks FTS5
  // (DROP TABLE fails with "no such module"): the table goes through the
  // writable_schema path. Only a Node without FTS5 can drive that path, so
  // this case runs under Node 22.13.0; there it builds the FTS5-era layout
  // by hand (the virtual table's schema row and its shadow tables) exactly
  // as SQLite wrote it on Node 24.
  it.skipIf(hostHasFts5)('without FTS5, a store whose schema holds records_fts still migrates and drops it', () => {
    const repo = makeRepo({ 'src/app.py': 'x\n' });
    seed(repo);
    inspect(repo, db => {
      for (const shadow of ['data(id INTEGER PRIMARY KEY, block BLOB)', 'idx(segid, term, pgno, PRIMARY KEY(segid, term)) WITHOUT ROWID', 'content(id INTEGER PRIMARY KEY, c0, c1, c2, c3, c4, c5)', 'docsize(id INTEGER PRIMARY KEY, sz BLOB)', 'config(k PRIMARY KEY, v) WITHOUT ROWID']) {
        db.exec(`CREATE TABLE records_fts_${shadow}`);
      }
      db.exec('PRAGMA writable_schema=ON');
      db.exec("INSERT INTO sqlite_master(type, name, tbl_name, rootpage, sql) VALUES('table', 'records_fts', 'records_fts', 0, 'CREATE VIRTUAL TABLE records_fts USING fts5(id UNINDEXED, title, why, part_of, task, note)')");
      db.exec('PRAGMA writable_schema=OFF');
      db.exec('PRAGMA user_version=2');
    });
    expect(ftsNames(repo)).toContain('records_fts');
    const status = renderStatus(repo);
    for (const title of ['batching', 'cache', 'docs']) expect(status).toContain(title);
    expect(ftsNames(repo)).toEqual([]);
    expect(userVersion(repo)).toBe(8);
    expect(inspect(repo, db => (db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check)).toBe('ok');
  });
});
