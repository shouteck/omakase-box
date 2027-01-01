// D1's shape on node:sqlite, for running the board on one machine. Never deployed.
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { Db, Statement } from './store.js';

export function localDb(schemaFile: string, file = ':memory:'): Db & { close(): void } {
  const database = new DatabaseSync(file);
  database.exec(readFileSync(schemaFile, 'utf8'));
  let failed = false;
  const statement = (sql: string, values: readonly (string | number | null)[]): Statement => ({
    bind: (...next) => statement(sql, next),
    all: async <T>() => ({ results: database.prepare(sql).all(...values) as T[] }),
    first: async <T>() => (database.prepare(sql).get(...values) as T | undefined) ?? null,
    // As D1 answers a statement: with its rows, such as those of RETURNING.
    run: async () => { try { return { results: database.prepare(sql).all(...values) }; } catch (error) { failed = true; throw error; } }
  });
  return {
    prepare: sql => statement(sql, []),
    // All or nothing, as D1's batch is, and in one turn: every statement runs as it is asked, so nothing else lands inside it.
    batch: async statements => {
      database.exec('BEGIN');
      failed = false;
      const running = statements.map(one => one.run());
      database.exec(failed ? 'ROLLBACK' : 'COMMIT');
      return Promise.all(running);
    },
    close: () => database.close()
  };
}
