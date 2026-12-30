// reads: packages/box-platform/backup.mjs, packages/box-platform/schema.sql, packages/box-platform/migrations/*.sql
// PF75: a table that a migration file creates may be missing from the board's dump only while that migration is not recorded as
// applied in the dump's own migrations table. Every other missing table refuses and is named. Fixtures are built from schema.sql
// in memory; nothing reaches a board.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = new URL('../../packages/box-platform/', import.meta.url);
const { manifest, tablesByMigration } = await import(new URL('backup.mjs', here).href);
const schema = readFileSync(new URL('schema.sql', here), 'utf8');
const required = Object.keys(manifest(schema).tables);
const owners = tablesByMigration(fileURLToPath(new URL('migrations', here)));

// Remove one CREATE TABLE statement from the schema text, as a board that has not applied its migration would lack it.
const without = (text: string, table: string): string => text.replace(new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\([^;]*\\);`), '')
  .replace(new RegExp(`CREATE INDEX IF NOT EXISTS \\w+ ON ${table} [^;]*;`, 'g'), '');
// Delete the migration records of the given files after the schema has written them, as a board that has not recorded them has.
const unrecorded = (text: string, files: string[]): string => `${text}\nDELETE FROM migrations WHERE name IN (${files.map(file => `'${file}'`).join(', ')});\n`;

describe('PF75: a dump may lack a table only while its migration is unrecorded', () => {
  it('the owners map names the migration file that creates each new table', () => {
    expect(owners.get('acceptances')).toBe('pf71.sql');
    expect(owners.get('automatic_payment')).toBe('pf59.sql');
    expect(owners.has('migrations')).toBe(true);
  });

  it('a dump from before pf59 and pf71 passes: both tables and both records are absent', () => {
    const before = unrecorded(without(without(schema, 'acceptances'), 'automatic_payment'), ['pf59.sql', 'pf71.sql']);
    const result = manifest(before, required, owners);
    expect(result.tables).not.toHaveProperty('acceptances');
    expect(result.tables).not.toHaveProperty('automatic_payment');
    expect(result.tables).toHaveProperty('migrations');
  });

  it('a dump that records pf71 without its table fails, and names the table', () => {
    const recordedButMissing = without(schema, 'acceptances');
    expect(() => manifest(recordedButMissing, required, owners)).toThrow('backup-missing-tables: acceptances');
  });

  it('a dump without the migrations table fails, and names it', () => {
    const noTracker = without(schema.replace(/INSERT OR IGNORE INTO migrations[^;]*;/, ''), 'migrations');
    expect(() => manifest(noTracker, required, owners)).toThrow(/^backup-missing-tables: .*\bmigrations\b/);
  });

  it('any other missing table still fails, and the refusal names it', () => {
    expect(() => manifest(without(schema, 'repositories'), required, owners)).toThrow('backup-missing-tables: repositories');
  });

  it('a table the schema has but no migration creates is never pending, even when its migration is unrecorded', () => {
    const noOwners = new Map([...owners].filter(([name]) => name !== 'repositories'));
    expect(() => manifest(unrecorded(without(schema, 'repositories'), []), required, noOwners)).toThrow('backup-missing-tables: repositories');
  });

  it('without the owners map, no table is pending: the refusal is as before, plus the names', () => {
    expect(() => manifest(without(schema, 'acceptances'), required)).toThrow('backup-missing-tables: acceptances');
  });
});
