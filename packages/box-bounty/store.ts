// The bounty-record store (BT31): records live in one SQLite database per
// checkout at `.box/local/box.db`, not one JSON file per bounty. Every
// command used to read every record file (`listRecords` scanned
// `.box/bounties/*.json`); the store answers the same questions from
// indexed columns and, for find, a lower-cased search_text column — one
// plain substring search, the same on every Node (BT31-ci). The `json` column holds
// the record exactly as appendEvents writes it — pretty JSON plus a
// trailing newline — so the record shape and `asRecord` validation are
// unchanged: the database is where records are kept, never a new shape.
//
// Compatibility: JSON files planted under `.box/bounties/` (older checkouts,
// tests, hand edits) are still honoured. Each store operation runs
// syncJsonFiles first: a file whose sha256 differs from the last import —
// or whose marker is absent — is (re)imported through JSON.parse + the same
// validation; a file that fails reads as corrupt through meta markers; a
// tracked file that vanished removes its row. A database write is stamped
// against the file's current bytes so an unchanged stale file can never
// roll the record back (rule 5 of the wave brief).

import { createHash } from 'node:crypto';
import { closeSync,existsSync,linkSync,lstatSync,mkdirSync,mkdtempSync,openSync,readFileSync,readdirSync,renameSync,rmSync,unlinkSync,writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir,tmpdir } from 'node:os';
import { basename,dirname,isAbsolute,join,resolve,sep } from 'node:path';
import type { DatabaseSync,StatementSync } from 'node:sqlite';
import { BountyRefused } from './errors.js';
import { canonicalFolder } from './folder.js';
import { gitOutcome } from './git.js';
import { emitMergeNotice } from './notice.js';
import type { BountyRecord,ListedBounty } from './record.js';
import { applyPatch, diffLeaves, INTENTS, readPath, type Intent, type LocalEvent, type Patch } from './fold.js';

// The record shape is record.ts's to define, and record.ts imports this
// module — the store validates through a seam registered at record.ts's
// load, the same direction the read-scan and open-surfaces seams run. A
// bare import of this module alone throws rather than silently trusting
// unvalidated bytes.
let codec: { readonly validate: (parsed: unknown) => BountyRecord | null; readonly isOpen: (stage: string) => boolean } | undefined;
export function setStoreCodec(next: { readonly validate: (parsed: unknown) => BountyRecord | null; readonly isOpen: (stage: string) => boolean }): void { codec = next; }
const validate = (parsed: unknown): BountyRecord | null => {
  if (codec === undefined) throw new Error('box-bounty wiring: the store validates through record.ts — import the package index');
  return codec.validate(parsed);
};
const openStage = (stage: string): boolean => {
  if (codec === undefined) throw new Error('box-bounty wiring: the store validates through record.ts — import the package index');
  return codec.isOpen(stage);
};

// The SQLite experimental warning is filtered here and in the CLI's
// node-check (whichever module loads first registers — the guard symbol is
// shared). A 'warning' listener cannot hide it: Node prints warnings to
// stderr whether or not the event has listeners, and --no-warnings is too
// broad. The narrow seam is process.emitWarning — internals call it for
// the print — so it is wrapped to drop exactly the SQLite notice while
// every other warning passes through unchanged.
const FILTERED = Symbol.for('box-bounty.sqlite-warning-filter');
const flagged = process as unknown as Record<PropertyKey, unknown>;
if (flagged[FILTERED] !== true) {
  flagged[FILTERED] = true;
  const emitWarning = process.emitWarning;
  process.emitWarning = function (warning: string | Error, ...rest: unknown[]): void {
    const message = typeof warning === 'string' ? warning : warning?.message;
    const kind = typeof warning === 'object' && warning !== null && 'name' in warning
      ? warning.name
      : typeof rest[0] === 'string' ? rest[0] : (rest[0] as { type?: string } | undefined)?.type;
    if (kind === 'ExperimentalWarning' && typeof message === 'string' && message.startsWith('SQLite is an experimental feature')) return;
    return emitWarning.call(process, warning as never, ...(rest as never[]));
  };
}

// node:sqlite emits its warning the moment the module evaluates, so it must
// load after the filter above — and lazily, so `help` and `describe` on a
// store-free checkout never pay for it. A static import cannot do either
// (bundlers hoist it ahead of the filter), hence createRequire (the
// "dynamic import after listener" the packaging station card allows).
const require_ = createRequire(import.meta.url);
let sqliteDriver: typeof DatabaseSync | undefined;
const driver = (): typeof DatabaseSync => {
  if (sqliteDriver === undefined) sqliteDriver = (require_('node:sqlite') as typeof import('node:sqlite')).DatabaseSync;
  return sqliteDriver;
};

export const localStoreDir = (repoRoot: string): string => join(repoRoot, '.box', 'local');
const legacyStoreDbPath = (repoRoot: string): string => join(localStoreDir(repoRoot), 'box.db');
const legacyDir = (repoRoot: string): string => join(repoRoot, '.box', 'bounties');
const sha256 = (buffer: Buffer | string): string => createHash('sha256').update(buffer).digest('hex');

interface StorePaths { readonly legacy: string; readonly shared: string }
const pathCache = new Map<string, StorePaths>();

/** Remember a shared path Git already answered in this process, so resolving the store never costs a second Git start. */
export function rememberStorePath(repoRoot: string, shared: string): void {
  pathCache.set(repoRoot, { legacy: legacyStoreDbPath(repoRoot), shared });
}

/** The shared destination is Git's own spelling of a path inside the common object store — never `.git` assembled by hand. */
function storePaths(repoRoot: string): StorePaths {
  const cached = pathCache.get(repoRoot);
  if (cached !== undefined) return cached;
  const primary = gitOutcome(repoRoot, ['rev-parse', '--git-path', 'common/box/box.db']);
  let shared = primary.stdout.trimEnd().split('\n').at(-1) ?? '';
  if (primary.status !== 0 || shared === '') {
    const common = gitOutcome(repoRoot, ['rev-parse', '--git-common-dir']);
    const base = common.stdout.trim();
    if (common.status !== 0 || base === '') throw new BountyRefused('local-store-path-blocked', `Git could not name this checkout's common object store; nothing was written; next: run the command inside a Git checkout`);
    shared = join(isAbsolute(base) ? base : resolve(repoRoot, base), 'box', 'box.db');
  } else if (!isAbsolute(shared)) shared = resolve(repoRoot, shared);
  const paths = { legacy: legacyStoreDbPath(repoRoot), shared };
  pathCache.set(repoRoot, paths);
  return paths;
}

/** The eventual shared destination. While a move is deferred or refused the store internally keeps using the legacy file. */
export const storeDbPath = (repoRoot: string): string => storePaths(repoRoot).shared;

// `.box` and `.box/local` are walked component by component before any path
// under them is opened: a link or junction there must never be followed
// outside the checkout.
const checkInside = (repoRoot: string): void => {
  for (const named of ['.box', join('.box', 'local')]) {
    const at = join(repoRoot, named);
    const stat = lstatSync(at, { throwIfNoEntry: false });
    if (stat === undefined) continue;
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new BountyRefused('local-store-path-blocked', `${named} is a link or not a directory — the record store must be a real directory inside this checkout; nothing was written; next: make ${named} a real directory inside this checkout, or remove the link`);
    }
  }
};

const sleep = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
const isLocked = (error: unknown): boolean => error instanceof Error && /locked|busy/i.test(error.message);
const saidLocal = new Set<string>();
const sayOnce = (key: string, line: string): void => {
  if (saidLocal.has(key)) return;
  saidLocal.add(key);
  emitMergeNotice(line);
};

const insidePath = (child: string, parent: string): boolean => {
  const normalize = (value: string): string => {
    const resolved = resolve(value);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  const mine = normalize(child);
  const root = normalize(parent);
  return mine === root || mine.startsWith(root.endsWith(sep) ? root : root + sep);
};

/** The synced folders the original brief names. The line is a warning, never a refusal; the journal mode adapts. */
function syncedFolder(repoRoot: string): { readonly folder: string; readonly service: string } | null {
  for (const [name, service] of [['OneDrive', 'OneDrive'], ['OneDriveConsumer', 'OneDrive'], ['OneDriveCommercial', 'OneDrive']] as const) {
    const value = process.env[name];
    if (value !== undefined && value !== '' && insidePath(repoRoot, value)) return { folder: value, service };
  }
  const infoFiles = process.platform === 'win32'
    ? [process.env['APPDATA'], process.env['LOCALAPPDATA']].filter((value): value is string => value !== undefined).map(value => join(value, 'Dropbox', 'info.json'))
    : [join(homedir(), '.dropbox', 'info.json')];
  for (const file of infoFiles) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      for (const account of Object.values(parsed)) {
        const path = typeof account === 'object' && account !== null && typeof (account as { path?: unknown }).path === 'string' ? (account as { path: string }).path : null;
        if (path !== null && insidePath(repoRoot, path)) return { folder: path, service: 'Dropbox' };
      }
    } catch { /* no Dropbox info, or not readable as its documented shape */ }
  }
  const cloud = join(homedir(), 'Library', 'Mobile Documents');
  if (insidePath(repoRoot, cloud)) return { folder: cloud, service: 'iCloud Drive' };
  return null;
}

function journalFor(repoRoot: string): 'wal' | 'delete' {
  const synced = syncedFolder(repoRoot);
  if (synced === null) return 'wal';
  sayOnce(`synced:${repoRoot}`, `this checkout is inside ${synced.folder}, synced by ${synced.service}; sync can corrupt SQLite databases and Git repositories while they are in use; keep projects outside synced folders`);
  return 'delete';
}

function ensureSharedFolder(repoRoot: string, shared: string): boolean {
  // Primary form: <git-common>/common/box/box.db. Fallback form: <git-common>/box/box.db.
  // Validate the components the tool itself creates, never by inspecting `.git` assumptions.
  const boxDir = dirname(shared);
  const parent = dirname(boxDir);
  const dirs = basename(parent) === 'common' ? [parent, boxDir] : [boxDir];
  for (const dir of dirs) {
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat !== undefined && (stat.isSymbolicLink() || !stat.isDirectory())) {
      sayOnce(`blocked:${repoRoot}`, `local-store-path-blocked: ${dir} is a link or not a directory; the bounty store stays at ${storePaths(repoRoot).legacy}; next: make the shared store path a real directory inside Git's common folder`);
      return false;
    }
    if (stat === undefined) mkdirSync(dir, { recursive: true });
  }
  const stat = lstatSync(shared, { throwIfNoEntry: false });
  if (stat !== undefined && stat.isSymbolicLink()) {
    sayOnce(`blocked:${repoRoot}`, `local-store-path-blocked: ${shared} is a link; the bounty store stays at ${storePaths(repoRoot).legacy}; next: remove the link from Git's common folder`);
    return false;
  }
  return true;
}

function openDbAt(repoRoot: string, path: string): DatabaseSync {
  const deadline = Date.now() + 5000;
  for (;;) {
    let db: DatabaseSync | undefined;
    try {
      db = new (driver())(path);
      setUp(db, journalFor(repoRoot));
      return db;
    } catch (error) {
      try { db?.close(); } catch { /* never opened */ }
      if (!isLocked(error) || Date.now() >= deadline) throw error;
      sleep(50);
    }
  }
}

// First open in a checkout: `.box/local` still belongs to the checkout (exports
// and legacy input), while the database itself lives at the shared Git path.
function openDb(repoRoot: string, path: string): DatabaseSync {
  checkInside(repoRoot);
  const dir = localStoreDir(repoRoot);
  mkdirSync(dir, { recursive: true });
  const gitignore = join(dir, '.gitignore');
  if (!existsSync(gitignore)) writeFileSync(gitignore, '*\n');
  return openDbAt(repoRoot, path);
}

type SqlRow = Record<string, string | number | bigint | null>;
const STORE_TABLES = ['records', 'events', 'outbox', 'shared', 'meta'] as const;
const tableCounts = (db: DatabaseSync): Record<string, number> => Object.fromEntries(STORE_TABLES.map(table => [table, (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n]));
const sameCounts = (left: Record<string, number>, right: Record<string, number>): boolean => STORE_TABLES.every(table => left[table] === right[table]);

function legacyPreflight(db: DatabaseSync): string | null {
  const integrity = db.prepare('PRAGMA integrity_check').all() as unknown as { integrity_check: string }[];
  if (!integrity.every(row => row.integrity_check === 'ok')) return 'integrity_check';
  try {
    for (const row of db.prepare('SELECT json FROM events').all() as unknown as { json: string }[]) JSON.parse(row.json);
    for (const row of db.prepare('SELECT json FROM records').all() as unknown as { json: string }[]) JSON.parse(row.json);
  } catch { return 'event payload parse'; }
  return null;
}

let installSerial = 0;
function installStore(temp: string, shared: string): boolean {
  const lose = (): boolean => {
    rmSync(temp, { force: true });
    return false;
  };
  try {
    linkSync(temp, shared);
    unlinkSync(temp);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return lose();
    // Hard links can be unavailable on a filesystem. The fallback is an
    // exclusive lock file beside the destination; the destination is checked
    // again inside it so a later loser cannot rename over the winner.
    const lock = `${shared}.install-lock`;
    let fd: number;
    try { fd = openSync(lock, 'wx'); }
    catch { return lose(); }
    try {
      if (existsSync(shared)) return lose();
      renameSync(temp, shared);
      return true;
    } catch {
      return lose();
    } finally {
      closeSync(fd);
      rmSync(lock, { force: true });
    }
  }
}

function movedName(paths: StorePaths): string {
  const date = new Date().toISOString().slice(0, 10);
  let serial = 0;
  for (;;) {
    const name = join(dirname(paths.legacy), `box.db.moved-${date}${serial === 0 ? '' : `-${serial}`}`);
    if (!existsSync(name)) return name;
    serial += 1;
  }
}

function copyOut(source: DatabaseSync, temp: string): void {
  source.exec(`VACUUM INTO '${temp.replaceAll("'", "''")}'`);
}

/** Join one old store into an existing shared store by bounty. Histories are never merged. */
function joinLegacyStore(repoRoot: string, sourcePath: string, paths: StorePaths): void {
  let source: DatabaseSync | undefined;
  let target: DatabaseSync | undefined;
  const conflicts: { id: string; kinds: string[] }[] = [];
  try {
    source = openDbAt(repoRoot, sourcePath);
    const corrupt = legacyPreflight(source);
    if (corrupt !== null) {
      sayOnce(`corrupt:${sourcePath}`, `local-store-corrupt: ${corrupt} failed in ${sourcePath}; that old store was not imported; the shared store stays in use`);
      return;
    }
    target = openDbAt(repoRoot, paths.shared);
    const ids = new Set<string>();
    for (const row of source.prepare('SELECT id FROM records').all() as unknown as { id: string }[]) ids.add(row.id);
    for (const row of source.prepare('SELECT DISTINCT bounty_id AS id FROM events').all() as unknown as { id: string }[]) ids.add(row.id);
    for (const row of source.prepare('SELECT DISTINCT bounty_id AS id FROM outbox').all() as unknown as { id: string }[]) ids.add(row.id);
    target.exec('BEGIN IMMEDIATE');
    try {
      for (const id of ids) {
        const present = target.prepare('SELECT 1 AS y FROM records WHERE id=?').get(id) !== undefined;
        if (present) {
          const kinds = (source.prepare("SELECT DISTINCT kind FROM outbox WHERE bounty_id=? AND state='pending' ORDER BY kind").all(id) as unknown as { kind: string }[]).map(row => row.kind);
          conflicts.push({ id, kinds });
          continue;
        }
        const record = source.prepare('SELECT * FROM records WHERE id=?').get(id) as SqlRow | undefined;
        if (record !== undefined) {
          target.prepare('INSERT INTO records(id, stage, open, created_at, updated_at, ended_at, json, search_text) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
            .run(record['id']!, record['stage']!, record['open']!, record['created_at']!, record['updated_at']!, record['ended_at']!, record['json']!, record['search_text']!);
        }
        for (const row of source.prepare('SELECT * FROM events WHERE bounty_id=? ORDER BY seq').all(id) as unknown as SqlRow[]) {
          target.prepare('INSERT OR IGNORE INTO events(bounty_id, seq, at, kind, json) VALUES(?, ?, ?, ?, ?)').run(row['bounty_id']!, row['seq']!, row['at']!, row['kind']!, row['json']!);
        }
        for (const row of source.prepare('SELECT * FROM outbox WHERE bounty_id=? ORDER BY rowid').all(id) as unknown as SqlRow[]) {
          target.prepare('INSERT OR IGNORE INTO outbox(key, bounty_id, event_seq, kind, state, result, done_at) VALUES(?, ?, ?, ?, ?, ?, ?)')
            .run(row['key']!, row['bounty_id']!, row['event_seq']!, row['kind']!, row['state']!, row['result']!, row['done_at']!);
        }
        for (const prefix of ['chain_authored:', 'chain_pushed:', 'chain_tip:']) {
          const row = source.prepare('SELECT value FROM meta WHERE key=?').get(`${prefix}${id}`) as { value: string } | undefined;
          if (row !== undefined) target.prepare('INSERT OR IGNORE INTO meta(key, value) VALUES(?, ?)').run(`${prefix}${id}`, row.value);
        }
      }
      target.exec('COMMIT');
    } catch (error) {
      target.exec('ROLLBACK');
      throw error;
    }
  } finally {
    try { source?.close(); } catch { /* best effort */ }
    try { target?.close(); } catch { /* best effort */ }
  }
  const moved = movedName(paths);
  renameSync(sourcePath, moved);
  for (const conflict of conflicts.splice(0)) {
    const owed = conflict.kinds.length === 0 ? '' : `; owed there: ${conflict.kinds.map((kind: string) => ({ issue: 'an issue', decision: 'a decision comment', chain: 'a shared-memory push', board: 'a board hint' })[kind as 'issue' | 'decision' | 'chain' | 'board']).join(', ')}`;
    emitMergeNotice(`${conflict.id} has a different local history in ${repoRoot}; kept the shared store's; the other is in ${moved}, which nothing reads${owed}`);
  }
}

/** First move: checkpoint, preflight, rename aside, VACUUM INTO beside the destination, compare, install atomically. */
function moveFirstStore(repoRoot: string, paths: StorePaths): boolean {
  let source: DatabaseSync | undefined;
  try {
    source = openDbAt(repoRoot, paths.legacy);
    const corrupt = legacyPreflight(source);
    if (corrupt !== null) {
      sayOnce(`corrupt:${paths.legacy}`, `local-store-corrupt: ${corrupt} failed in ${paths.legacy}; the old store stays in place and in use`);
      return false;
    }
    // File compatibility markers in this one checkout's old store belong to this checkout.
    for (const row of source.prepare("SELECT key FROM meta WHERE key GLOB 'file_sha:*'").all() as unknown as { key: string }[]) {
      const name = row.key.slice('file_sha:'.length);
      source.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(`file_owner:${name}`, canonicalFolder(repoRoot));
    }
    source.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally {
    try { source?.close(); } catch { /* best effort */ }
  }
  const wal = `${paths.legacy}-wal`;
  if (existsSync(wal) && lstatSync(wal).size > 0) {
    sayOnce(`deferred:${paths.legacy}`, `local-store-move-deferred: ${paths.legacy} still has a nonempty write-ahead log; the old store stays in use; next: close every other omakase-box process using it, then run the command again`);
    return false;
  }
  const moving = join(dirname(paths.legacy), `box.db.moving-${process.pid}-${Date.now()}-${installSerial++}`);
  try { renameSync(paths.legacy, moving); }
  catch {
    sayOnce(`deferred:${paths.legacy}`, `local-store-move-deferred: ${paths.legacy} could not be renamed aside (another process may have it open); the old store stays in use; next: close that process, then run the command again`);
    return false;
  }
  let copy: DatabaseSync | undefined;
  const temp = join(dirname(paths.shared), `box.db.install-${process.pid}-${Date.now()}-${installSerial++}`);
  try {
    copy = openDbAt(repoRoot, moving);
    copyOut(copy, temp);
    copy.close();
    copy = undefined;
    const before = new (driver())(moving, { readOnly: true });
    const after = new (driver())(temp, { readOnly: true });
    const equal = sameCounts(tableCounts(before), tableCounts(after));
    before.close();
    after.close();
    if (!equal) throw new Error(`store copy row counts differ at ${temp}`);
    if (!installStore(temp, paths.shared)) {
      joinLegacyStore(repoRoot, moving, paths);
      return true;
    }
    renameSync(moving, movedName(paths));
    return true;
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  } finally {
    try { copy?.close(); } catch { /* best effort */ }
  }
}

const deferredMoves = new Set<string>();

/** Where this command may open the store: shared normally, legacy while a first move is corrupt/deferred. */
function prepareStore(repoRoot: string): string {
  const paths = storePaths(repoRoot);
  const sharedExists = existsSync(paths.shared);
  const legacyExists = existsSync(paths.legacy);
  if (!ensureSharedFolder(repoRoot, paths.shared)) return paths.legacy;
  if (sharedExists && legacyExists) {
    closeStoreEntriesFor(paths.legacy);
    joinLegacyStore(repoRoot, paths.legacy, paths);
    return paths.shared;
  }
  if (!sharedExists && legacyExists) {
    if (deferredMoves.has(paths.legacy)) return paths.legacy;
    closeStoreEntriesFor(paths.legacy);
    if (moveFirstStore(repoRoot, paths)) {
      deferredMoves.delete(paths.legacy);
      return paths.shared;
    }
    if (existsSync(paths.legacy)) deferredMoves.add(paths.legacy);
    return paths.legacy;
  }
  return paths.shared;
}

function closeStoreEntriesFor(path: string): void {
  for (const [root, entry] of stores.entries()) {
    if (entry.path !== path) continue;
    try { entry.db.close(); } catch { /* already closed */ }
    stores.delete(root);
  }
}

// The searchable fields find matches, kept lower-cased in one plain column
// so a search never parses JSON per row: the id, title, why, part-of (or
// the retired job file), task text and the saved-job notes.
const searchText = (record: BountyRecord): string => [
  record.id,
  typeof record.title === 'string' ? record.title : '',
  record.why ?? '',
  record.partOf ?? record.job?.file ?? '',
  record.content?.task?.text ?? '',
  record.content?.note?.text ?? '',
  record.resume?.kind === 'recorded' ? record.resume.note ?? '' : ''
].join('\n').toLowerCase();

// Rows written before the search_text column: re-derive it from the stored
// JSON (the same bytes upsertRow wrote, so the fields are the record's own).
const storedSearchText = (json: string): string | null => {
  try { return searchText(JSON.parse(json) as BountyRecord); } catch { return null; }
};

// The tables SQLite's FTS5 keeps behind a virtual table named records_fts.
const FTS_SHADOWS = ['records_fts_data', 'records_fts_idx', 'records_fts_content', 'records_fts_docsize', 'records_fts_config'];

// Versions 1 (BT31) and 2 (BT31-ci round 1) kept an FTS5 table, records_fts,
// beside the records. Whether a Node's SQLite has FTS5 depends on how it was
// built (Node 22.13.0's lacks it), and FTS5's whole-word matching disagreed
// with find's substring rule, so version 3 searches search_text alone and
// drops the table. Where FTS5 exists a plain DROP removes it with its shadow
// tables; where it does not, DROP fails with "no such module", so the shadow
// tables (ordinary tables to such a build) are dropped and the virtual
// table's schema row is deleted under writable_schema. A build that refuses
// that too keeps an inert table that nothing reads or writes. Runs inside
// the migration transaction: a crash leaves the old version and the next
// open runs it again.
function dropFts(db: DatabaseSync): void {
  if ((db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='records_fts'").get() as { n: number }).n === 0) return;
  db.exec('SAVEPOINT drop_fts');
  try {
    try {
      db.exec('DROP TABLE records_fts');
    } catch {
      for (const shadow of FTS_SHADOWS) db.exec(`DROP TABLE IF EXISTS ${shadow}`);
      db.exec('PRAGMA writable_schema=ON');
      try { db.exec("DELETE FROM sqlite_master WHERE type='table' AND name='records_fts'"); } finally { db.exec('PRAGMA writable_schema=OFF'); }
    }
    db.exec('RELEASE drop_fts');
  } catch {
    db.exec('ROLLBACK TO drop_fts');
    db.exec('RELEASE drop_fts');
  }
}

const SCHEMA_VERSION = 8;

// BT101: every write to a record row appends one local event in the same savepoint, so the row is always the fold of the
// bounty's events (fold.ts). A copy handed out by the store remembers, out of band, the row text it was read from; its write
// becomes a `patched` event holding only the leaves it changed, folded onto the row as it is now, so a stale copy cannot
// undo another writer's change to a path it did not touch. A path changed both since the read and by this copy is refused
// `record-changed`. A copy with no remembered read (new, or built by spreading) writes a whole `replaced` document.
const readFrom = new WeakMap<BountyRecord, string>();
// An owed effect's row: owing it again re-arms it, bound to the newest owed event.
const OWE_ROW = "INSERT INTO outbox(key, bounty_id, event_seq, kind, state, result, done_at) VALUES(?, ?, ?, ?, 'pending', NULL, NULL) ON CONFLICT(key) DO UPDATE SET bounty_id=excluded.bounty_id, event_seq=excluded.event_seq, kind=excluded.kind, state='pending', result=NULL, done_at=NULL";

function setUp(db: DatabaseSync, journal: 'wal' | 'delete' = 'wal'): void {
  db.exec('PRAGMA busy_timeout=5000');
  // journal_mode persists in the file. A synced checkout uses DELETE; elsewhere WAL.
  if ((db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode !== journal) db.exec(`PRAGMA journal_mode=${journal === 'wal' ? 'WAL' : 'DELETE'}`);
  db.exec('PRAGMA synchronous=NORMAL');
  const version = (): number => (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  if (version() === SCHEMA_VERSION) return;
  // Locked and re-checked so two first opens never both migrate; every
  // step is safe to repeat.
  db.exec('BEGIN IMMEDIATE');
  try {
    if (version() !== SCHEMA_VERSION) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS records(
          id TEXT PRIMARY KEY,
          stage TEXT NOT NULL,
          open INTEGER NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          ended_at TEXT,
          json TEXT NOT NULL,
          search_text TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS records_open_updated ON records(open, updated_at);
        CREATE INDEX IF NOT EXISTS records_open_ended ON records(open, ended_at);
        CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
        -- BT32: facts learned from shared chain refs, keyed like records but
        -- never writable by commands; a shared row only mirrors the chain.
        CREATE TABLE IF NOT EXISTS shared(
          id TEXT PRIMARY KEY,
          stage TEXT NOT NULL,
          open INTEGER NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          ended_at TEXT,
          json TEXT NOT NULL,
          search_text TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS shared_open_updated ON shared(open, updated_at);
        -- BT101: the local event log; the records row is its fold's cache.
        CREATE TABLE IF NOT EXISTS events(bounty_id TEXT NOT NULL, seq INTEGER NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY(bounty_id, seq));
        -- BT101 stage 2: what is owed outside, one row per effect; its owed event is the authority, the row only a queue.
        CREATE TABLE IF NOT EXISTS outbox(key TEXT PRIMARY KEY, bounty_id TEXT NOT NULL, event_seq INTEGER NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL, result TEXT, done_at TEXT);
        CREATE INDEX IF NOT EXISTS outbox_state ON outbox(state);
      `);
      // BT101: a record from before the log starts it with one `created` event holding the row exactly; safe to repeat.
      db.exec("INSERT INTO events(bounty_id, seq, at, kind, json) SELECT r.id, 1, r.updated_at, 'created', r.json FROM records r WHERE NOT EXISTS (SELECT 1 FROM events e WHERE e.bounty_id = r.id)");
      // BT101 stage 2: a chain push an older store still owed (`chain_pending:<id>`, bound to the exact tip) becomes an owed
      // chain row; the key goes in the same transaction, so this runs once.
      for (const pending of db.prepare("SELECT key, value FROM meta WHERE key GLOB 'chain_pending:*'").all() as unknown as { key: string; value: string }[]) {
        const id = pending.key.slice('chain_pending:'.length);
        const seq = (db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM events WHERE bounty_id=?').get(id) as { n: number }).n;
        db.prepare("INSERT INTO events(bounty_id, seq, at, kind, json) VALUES(?, ?, ?, 'owed', ?)").run(id, seq, new Date().toISOString(), JSON.stringify({ key: `chain:${id}`, kind: 'chain', tip: pending.value }));
        db.prepare(OWE_ROW).run(`chain:${id}`, id, seq, 'chain');
        db.prepare('DELETE FROM meta WHERE key=?').run(pending.key);
      }
      // BT101 stage 4: a board hint an older store still queued (`board_hint:<id>:<event>`) becomes an owed board row,
      // one per bounty as the board reads the whole bounty on one look; the keys go in the same transaction.
      for (const queued of db.prepare("SELECT key FROM meta WHERE key GLOB 'board_hint:*' ORDER BY key").all() as unknown as { key: string }[]) {
        const [id, event] = queued.key.slice('board_hint:'.length).split(':');
        if (id !== undefined && /^bt-[a-f\d]{12}$/.test(id) && event !== undefined) {
          const seq = (db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM events WHERE bounty_id=?').get(id) as { n: number }).n;
          db.prepare("INSERT INTO events(bounty_id, seq, at, kind, json) VALUES(?, ?, ?, 'owed', ?)").run(id, seq, new Date().toISOString(), JSON.stringify({ key: `board:${id}`, kind: 'board', event }));
          db.prepare(OWE_ROW).run(`board:${id}`, id, seq, 'board');
        }
        db.prepare('DELETE FROM meta WHERE key=?').run(queued.key);
      }
      const columns = (db.prepare('PRAGMA table_info(records)').all() as unknown as { name: string }[]).map(column => column.name);
      if (!columns.includes('search_text')) db.exec("ALTER TABLE records ADD COLUMN search_text TEXT NOT NULL DEFAULT ''");
      // Version 1 rows have no search text; version 2 derived it from fewer
      // note fields. Rebuilt from each row's own JSON either way.
      const fill = db.prepare('UPDATE records SET search_text=? WHERE id=?');
      for (const row of db.prepare('SELECT id, json FROM records').all() as unknown as { id: string; json: string }[]) {
        const text = storedSearchText(row.json);
        if (text !== null) fill.run(text, row.id);
      }
      dropFts(db);
      db.exec("DELETE FROM meta WHERE key='fts_stale'");
      db.exec(`PRAGMA user_version=${SCHEMA_VERSION}`);
    }
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* nothing open */ }
    throw error;
  }
}

// Does `.box/bounties/` hold a compat file a first open would import?
// One stat + one listing, only asked while no database exists yet.
const legacyFilesWait = (repoRoot: string): boolean => {
  const dir = legacyDir(repoRoot);
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  return stat !== undefined && !stat.isSymbolicLink() && stat.isDirectory()
    && readdirSync(dir).some(entry => entry.endsWith('.json'));
};

// One open connection per checkout, cached with its prepared statements
// and compat-scan state. Per-operation open+close cost ~10 ms apiece
// (four pragmas, a compat scan and a marker write on every read) — a
// long-lived host (the test runner, a hook host, an embedding agent)
// holds the entry until closeStores releases it, which the test helpers
// call before any folder removal so Windows never keeps an open WAL
// handle. The cache validates the database file still sits where it was
// opened (ino/birthtime) before handing the connection out, so a checkout
// deleted and recreated underneath drops the stale entry instead of
// writing into an unlinked file.
// Reads never create the database: with no database and no compat files
// waiting there is nothing to answer with, and a command that only reads
// leaves no .box/local behind. Writes always open for real.
interface StoreEntry {
  readonly db: DatabaseSync;
  readonly path: string;
  readonly stmts: Map<string, StatementSync>;
  /** row.json strings already proven valid (or not) through asRecord —
      rows only ever enter `records` post-validation, so a known-valid
      string needs JSON.parse, not the validator, on each read. The value is
      the VALIDATED record — asRecord rewrites migrated fields (retired
      command names in stored text), so the raw parse is never handed out. */
  readonly validJson: Map<string, BountyRecord | null>;
  /** id -> last-parsed record and the exact json string it came from.
      Readers get a shallow clone (events copied — callers append to it),
      so a caller mutating its copy never rewrites what other readers see.
      Entries are always asRecord-validated: reads go through
      canonicalRecord, writes validate only when `github` is present —
      the retired-command scrubs live entirely under it. */
  readonly records: Map<string, { readonly json: string; readonly record: BountyRecord }>;
  /** Bumped by every local write; paired with PRAGMA data_version (which
      moves on OTHER connections' commits) it lets listOpen reuse its
      parsed list while any change — ours or another process's — busts it. */
  epoch: number;
  /** true when the compat scan just ran found no legacy files and no
      markers — writeStored can then skip its per-write file stat. */
  legacyClear: boolean;
  /** PRAGMA data_version at the last check — it moves when ANOTHER
      connection commits, so a change means every cached record could be
      stale (records entries are re-verified per-row only when their json
      is fetched, so the cheap id-only rebuilds must drop the map). */
  dataVersion: number;
  openList?: { readonly epoch: number; readonly list: readonly BountyRecord[] } | undefined;
  /** false once a compat scan proved no file_sha/file_sig/corrupt_file
      markers and no legacy dir existed — then the next scan costs one
      lstat and zero queries. */
  hasFileMarkers: boolean;
  readonly ino: number | bigint;
  readonly birthtimeMs: number;
  /** Date.now() of the last "the db file still sits where it was opened"
      re-check — throttled, since an open WAL cannot be unlinked out from
      under us on Windows and every test-removal path closes stores first. */
  statCheckedAt: number;
}

const stores = new Map<string, StoreEntry>();

const stmt = (entry: StoreEntry, sql: string): StatementSync => {
  let cached = entry.stmts.get(sql);
  if (cached === undefined) {
    cached = entry.db.prepare(sql);
    entry.stmts.set(sql, cached);
  }
  return cached;
};

function acquire(repoRoot: string, write: boolean): StoreEntry | undefined {
  const path = prepareStore(repoRoot);
  let entry = stores.get(repoRoot);
  if (entry !== undefined && write) {
    // Re-stat at most every 250 ms, on writes only: a deleted/recreated
    // checkout drops the stale entry instead of writing into an unlinked
    // file. Reads never restat — a live handle cannot be unlinked under us
    // on Windows, and every test-removal path closes stores first; the
    // compat scan below still runs on every operation.
    const now = Date.now();
    if (now - entry.statCheckedAt >= 250) {
      entry.statCheckedAt = now;
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat === undefined || !stat.isFile() || stat.ino !== entry.ino || stat.birthtimeMs !== entry.birthtimeMs) {
        try { entry.db.close(); } catch { /* already closed */ }
        stores.delete(repoRoot);
        entry = undefined;
      }
    }
  }
  if (entry === undefined) {
    if (!write && !existsSync(path) && !legacyFilesWait(repoRoot)) return undefined;
    const db = openDb(repoRoot, path);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    entry = {
      db, path, stmts: new Map(), validJson: new Map(), records: new Map(), hasFileMarkers: true, epoch: 0, dataVersion: -1, legacyClear: false,
      ino: stat?.ino ?? 0, birthtimeMs: stat?.birthtimeMs ?? 0, statCheckedAt: Date.now()
    };
    stores.set(repoRoot, entry);
    // The one-time marker: once the first scan ran, .box/bounties/ is a
    // compat input, not the place records live.
    stmt(entry, "INSERT INTO meta(key, value) VALUES('imported_from_json', '1') ON CONFLICT(key) DO NOTHING").run();
  }
  // The compat scan runs on every operation — a file planted mid-process
  // by an older tool (or a fixture) is imported before the answer is read.
  // In steady state it is one lstat and zero queries.
  syncJsonFiles(entry, repoRoot);
  return entry;
}

function withDb<T>(repoRoot: string, write: boolean, run: (entry: StoreEntry | undefined) => T): T {
  return run(acquire(repoRoot, write));
}

// Release the cached connections — the test helpers call this before any
// checkout folder is removed (Windows refuses to delete an open WAL).
export function closeStores(repoRoot?: string): void {
  if (repoRoot !== undefined) {
    const entry = stores.get(repoRoot);
    if (entry !== undefined) {
      try { entry.db.close(); } catch { /* already closed */ }
      stores.delete(repoRoot);
    }
    return;
  }
  for (const entry of stores.values()) {
    try { entry.db.close(); } catch { /* already closed */ }
  }
  stores.clear();
}

// One-shot commands never call closeStores — closing on exit checkpoints
// and removes the -wal/-shm files instead of leaving them behind.
process.once('exit', () => closeStores());

interface FileMeta { readonly sha: string | null; readonly sig: string | null; readonly corrupt: boolean; readonly owner: string | null }

// Read every file_sha/corrupt_file marker once; the sync below walks files
// by name and purges markers whose file vanished.
function fileMarkers(entry: StoreEntry): Map<string, FileMeta> {
  const markers = new Map<string, FileMeta>();
  const rows = stmt(entry, "SELECT key, value FROM meta WHERE key GLOB 'file_sha:*' OR key GLOB 'file_sig:*' OR key GLOB 'corrupt_file:*' OR key GLOB 'file_owner:*'").all() as unknown as { key: string; value: string }[];
  for (const { key, value } of rows) {
    const entry = key.slice(key.indexOf(':') + 1);
    const found = markers.get(entry) ?? { sha: null, sig: null, corrupt: false, owner: null };
    markers.set(entry, {
      sha: key.startsWith('file_sha:') ? value : found.sha,
      sig: key.startsWith('file_sig:') ? value : found.sig,
      corrupt: found.corrupt || key.startsWith('corrupt_file:'),
      owner: key.startsWith('file_owner:') ? value : found.owner
    });
  }
  return markers;
}

const deleteRow = (entry: StoreEntry, id: string): void => atomically(entry, () => {
  if (stmt(entry, 'SELECT 1 AS y FROM records WHERE id=?').get(id) !== undefined) appendLocal(entry, id, 'dropped', {});
  stmt(entry, 'DELETE FROM records WHERE id=?').run(id);
  entry.records.delete(id);
  entry.epoch++;
});

// One local event, the next for the bounty, inside the caller's savepoint.
const appendLocal = (entry: StoreEntry, id: string, kind: string, value: unknown): number => {
  const seq = ((stmt(entry, 'SELECT COALESCE(MAX(seq), 0) AS n FROM events WHERE bounty_id=?').get(id) as { n: number }).n) + 1;
  stmt(entry, 'INSERT INTO events(bounty_id, seq, at, kind, json) VALUES(?, ?, ?, ?, ?)').run(id, seq, new Date().toISOString(), kind, JSON.stringify(value));
  return seq;
};
const atomically = <T>(entry: StoreEntry, run: () => T): T => {
  entry.db.exec('SAVEPOINT bt101_write');
  try { const result = run(); entry.db.exec('RELEASE bt101_write'); return result; }
  catch (error) { entry.db.exec('ROLLBACK TO bt101_write'); entry.db.exec('RELEASE bt101_write'); throw error; }
};
// The document this write stores, and the event that records it, named by its intent (BT101 stage 4). A new row is
// `created` (or `imported` from a legacy file) with the whole document. Any other write is a patch under its intent: a
// copy handed out by the store patches only what it changed since its read; a copy with no read behind it (built by
// spreading) patches every leaf that differs from the row, which is the whole-document replace it always was.
function foldWrite(entry: StoreEntry, given: BountyRecord, intent: Intent): BountyRecord {
  const row = stmt(entry, 'SELECT json FROM records WHERE id=?').get(given.id) as { json: string } | undefined;
  if (intent === 'imported' || row === undefined) {
    appendLocal(entry, given.id, intent === 'imported' ? 'imported' : 'created', given);
    return given;
  }
  const current = JSON.parse(row.json) as BountyRecord & Record<string, unknown>;
  const read = readFrom.get(given);
  const base = read === undefined ? current : JSON.parse(read) as BountyRecord & Record<string, unknown>;
  const changed = diffLeaves(base, given);
  if (read !== undefined) {
    for (const path of [...changed.set.map(([path]) => path), ...changed.unset]) {
      const now = JSON.stringify(readPath(current, path));
      if (now !== JSON.stringify(readPath(base, path)) && now !== JSON.stringify(readPath(given, path))) {
        throw new BountyRefused('record-changed', `bounty ${given.id} changed at ${path.join('.')} since this command read it; nothing was written; next: rerun the same command`);
      }
    }
  }
  // The stage history is appended; a copy whose history does not extend the row's replaces it, as a whole write did.
  const extends_ = JSON.stringify(given.events.slice(0, base.events.length)) === JSON.stringify(base.events);
  const patch: Patch = extends_
    ? { set: changed.set, unset: changed.unset, events: given.events.slice(base.events.length) }
    : { set: [...changed.set, [['events'], given.events]], unset: changed.unset, events: [] };
  appendLocal(entry, given.id, intent, patch);
  applyPatch(current, patch);
  return current;
}
const upsertRow = (entry: StoreEntry, given: BountyRecord, intent: Intent): void => atomically(entry, () => {
  const record = foldWrite(entry, given, intent);
  const last = record.events.at(-1)?.at ?? record.createdAt;
  const ended = openStage(record.stage) ? null : last;
  const json = JSON.stringify(record, null, 2) + '\n';
  stmt(entry, 'INSERT INTO records(id, stage, open, created_at, updated_at, ended_at, json, search_text) VALUES(?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET stage=excluded.stage, open=excluded.open, updated_at=excluded.updated_at, ended_at=excluded.ended_at, json=excluded.json, search_text=excluded.search_text')
    .run(record.id, record.stage, openStage(record.stage) ? 1 : 0, record.createdAt, last, ended, json, searchText(record));
  // Cache what a fresh read would return: asRecord's in-place migrations
  // (retired command names in stored text) all live under `github`, so a
  // github-free clone is already canonical. Clone either way — a caller
  // mutating its own reference after the write must not move the cache.
  const canonical = record.github === undefined ? cloneRecord(record) : (validate(cloneRecord(record)) ?? cloneRecord(record));
  entry.records.set(record.id, { json, record: canonical });
  // The caller's copy is never rewritten (callers hold references into it, as post.ts holds `publication`). Its own text
  // becomes its base, so its next write patches only what it changes next and never reverts another writer's change.
  readFrom.set(given, record === given ? json : JSON.stringify(given, null, 2) + String.fromCharCode(10));
  entry.epoch++;
});

// Import what `.box/bounties/*.json` carries that the database has not
// already seen — fingerprinted by sha256. Every store operation runs this,
// so the steady-state scan must be cheap: a file whose recorded
// size:mtime signature still matches is skipped without a read (the sha is
// still authoritative — a changed signature costs one read+hash, and a
// rewrite that lands on the same bytes just refreshes the signature).
// Without it, a command that writes once per record re-reads the whole
// compat folder per write — O(records × files).
function syncJsonFiles(entry: StoreEntry, repoRoot: string): void {
  const dir = legacyDir(repoRoot);
  entry.legacyClear = false;
  // Steady state — no compat directory and nothing tracked from one: one
  // lstat, zero queries. Checkouts that never had .box/bounties/ (and the
  // benchmark's) stay here forever.
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if ((stat === undefined || stat.isSymbolicLink() || !stat.isDirectory()) && !entry.hasFileMarkers) {
    entry.legacyClear = true;
    return;
  }
  const present = new Map<string, string>();
  if (stat !== undefined && !stat.isSymbolicLink() && stat.isDirectory()) {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.json')) continue;
      const fileStat = lstatSync(join(dir, name), { throwIfNoEntry: false });
      if (fileStat === undefined) continue;
      present.set(name, `${fileStat.size}:${fileStat.mtimeMs}`);
    }
  }
  // An empty compat dir with no tracked markers needs no queries at all.
  if (present.size === 0 && !entry.hasFileMarkers) {
    entry.legacyClear = true;
    return;
  }
  const markers = fileMarkers(entry);
  const checkoutOwner = canonicalFolder(repoRoot);
  for (const [name, marker] of markers) {
    if (present.has(name)) continue;
    if (marker.owner !== null && marker.owner !== checkoutOwner) continue;
    // The file this marker tracked is gone: the record it described is
    // gone too — the file was the compat source for that row.
    deleteRow(entry, name.slice(0, -'.json'.length));
    stmt(entry, "DELETE FROM meta WHERE key IN ('file_sha:' || ?, 'file_sig:' || ?, 'corrupt_file:' || ?)").run(name, name, name);
    markers.delete(name);
  }
  const setMeta = stmt(entry, "INSERT INTO meta(key, value) VALUES(? || ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value");
  for (const [name, sig] of present) {
    if (markers.get(name)?.sig === sig) continue;
    let bytes: Buffer;
    try { bytes = readFileSync(join(dir, name)); } catch { continue; }
    const sha = sha256(bytes);
    if (markers.get(name)?.sha === sha) {
      // Same bytes, new timestamps — remember the signature and move on.
      setMeta.run('file_sig:', name, sig);
      markers.set(name, { sha, sig, corrupt: markers.get(name)?.corrupt ?? false, owner: checkoutOwner });
      setMeta.run('file_owner:', name, checkoutOwner);
      continue;
    }
    const id = name.slice(0, -'.json'.length);
    let record: BountyRecord | null = null;
    try { record = validate(JSON.parse(bytes.toString('utf8'))); } catch { record = null; }
    refreshDataVersion(entry);
    if (record === null) {
      deleteRow(entry, id);
      setMeta.run('corrupt_file:', name, sha);
    } else {
      upsertRow(entry, record, 'imported');
      stmt(entry, "DELETE FROM meta WHERE key='corrupt_file:' || ?").run(name);
    }
    setMeta.run('file_sha:', name, sha);
    setMeta.run('file_sig:', name, sig);
    setMeta.run('file_owner:', name, checkoutOwner);
    markers.set(name, { sha, sig, corrupt: record === null, owner: checkoutOwner });
  }
  entry.hasFileMarkers = markers.size > 0;
}

// Rows only enter `records` post-validation, so a json string already seen
// valid needs JSON.parse, not the validator's regexes — and an unchanged
// row needs no parse at all: the entry keeps the last parsed record keyed
// by the exact stored string. Callers get a shallow clone with a fresh
// events array (transitionTo pushes onto it before persisting), never a
// shared reference a mutation could leak through the cache.
const canonicalRecord = (entry: StoreEntry, id: string, json: string): BountyRecord | null => {
  const cached = entry.records.get(id);
  if (cached !== undefined && cached.json === json) return cached.record;
  let record = entry.validJson.get(json);
  if (record === undefined) {
    try { record = validate(JSON.parse(json)); } catch { record = null; }
    if (entry.validJson.size > 65536) entry.validJson.clear();
    entry.validJson.set(json, record);
  }
  if (record === null) return null;
  entry.records.set(id, { json, record });
  return record;
};

const cloneRecord = (record: BountyRecord): BountyRecord => ({ ...record, events: [...record.events] });
const rowToRecord = (entry: StoreEntry, id: string, json: string): BountyRecord | null => {
  const record = canonicalRecord(entry, id, json);
  if (record === null) return null;
  const copy = cloneRecord(record);
  readFrom.set(copy, json);
  return copy;
};

export interface StoredRead {
  readonly record: BountyRecord | null;
  /** 'missing' — nothing named id; 'corrupt' — a compat file marker says
      the bytes under that id are not a record; 'ok' — a validated record. */
  readonly state: 'ok' | 'corrupt' | 'missing';
}

export function readStored(repoRoot: string, id: string): StoredRead {
  return withDb(repoRoot, false, entry => {
    if (entry === undefined) return { record: null, state: 'missing' } as StoredRead;
    // A data_version-verified cache hit answers without touching the row —
    // the pragma is a cheaper round trip than SELECT json and the json-compare.
    refreshDataVersion(entry);
    const hit = entry.records.get(id);
    if (hit !== undefined) { const record = cloneRecord(hit.record); readFrom.set(record, hit.json); return { record, state: 'ok' }; }
    const row = stmt(entry, 'SELECT json FROM records WHERE id=?').get(id) as { json: string } | undefined;
    if (row !== undefined) {
      const record = rowToRecord(entry, id, row.json);
      return { record, state: record === null ? 'corrupt' : 'ok' };
    }
    const corrupt = stmt(entry, "SELECT value FROM meta WHERE key='corrupt_file:' || ?").get(`${id}.json`) as { value: string } | undefined;
    return { record: null, state: corrupt === undefined ? 'missing' : 'corrupt' };
  });
}

// Read a stable copy, not the live WAL connection: even SQLite's readOnly
// mode can create or update the live -shm file. No migration or compat
// import runs here, and any sidecars belong only to the disposable copy.
export function readStoredSnapshot(repoRoot: string, id: string): BountyRecord | null {
  checkInside(repoRoot);
  if (!/^bt-[a-f\d]{12}$/.test(id)) return null;
  const corrupt = (): never => { throw new BountyRefused('record-corrupt', `the record of ${id} could not be read; nothing changed; next: omakase-box status ${id}`); };
  const parse = (raw: string): BountyRecord => {
    try { const record = validate(JSON.parse(raw)); if (record !== null && record.id === id) return record; } catch { /* refused below */ }
    return corrupt();
  };
  const legacy = join(legacyDir(repoRoot), `${id}.json`);
  const legacyStat = lstatSync(legacyDir(repoRoot), { throwIfNoEntry: false });
  const fileStat = legacyStat?.isDirectory() && !legacyStat.isSymbolicLink() ? lstatSync(legacy, { throwIfNoEntry: false }) : undefined;
  if (fileStat?.isSymbolicLink()) return corrupt();
  const bytes = fileStat?.isFile() ? readFileSync(legacy) : null;
  const paths = storePaths(repoRoot);
  const path = existsSync(paths.shared) ? paths.shared : paths.legacy;
  if (!existsSync(path)) return bytes === null ? null : parse(bytes.toString('utf8'));
  const work = mkdtempSync(join(tmpdir(), 'box-pf6-read-'));
  let db: DatabaseSync | undefined;
  try {
    const read = () => [readFileSync(path), existsSync(`${path}-wal`) ? readFileSync(`${path}-wal`) : null] as const;
    let stable = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      const first = read(); const second = read();
      if (!first[0].equals(second[0]) || !(first[1] === null ? second[1] === null : second[1] !== null && first[1].equals(second[1]))) continue;
      writeFileSync(join(work, 'box.db'), first[0]);
      if (first[1] !== null) writeFileSync(join(work, 'box.db-wal'), first[1]);
      stable = true; break;
    }
    if (!stable) return corrupt();
    db = new (driver())(join(work, 'box.db'), { readOnly: true });
    const marker = db.prepare('SELECT value FROM meta WHERE key=?').get(`file_sha:${id}.json`) as { value: string } | undefined;
    if (bytes !== null && marker?.value !== sha256(bytes)) return parse(bytes.toString('utf8'));
    if (bytes === null && marker !== undefined) return null;
    const row = db.prepare('SELECT json FROM records WHERE id=?').get(id) as { json: string } | undefined;
    if (row !== undefined) return parse(row.json);
    if (bytes !== null) return parse(bytes.toString('utf8'));
    const bad = db.prepare('SELECT value FROM meta WHERE key=?').get(`corrupt_file:${id}.json`);
    return bad === undefined ? null : corrupt();
  } catch (error) {
    if (error instanceof BountyRefused) throw error;
    return corrupt();
  } finally { db?.close(); rmSync(work, { recursive: true, force: true }); }
}

export function recordExists(repoRoot: string, id: string): boolean {
  return readStored(repoRoot, id).state !== 'missing';
}

export function recordIds(repoRoot: string): string[] {
  return withDb(repoRoot, false, entry => {
    if (entry === undefined) return [];
    const ids = new Set<string>((stmt(entry, 'SELECT id FROM records').all() as unknown as { id: string }[]).map(row => row.id));
    for (const row of stmt(entry, "SELECT key FROM meta WHERE key GLOB 'corrupt_file:*'").all() as unknown as { key: string }[]) {
      ids.add(row.key.slice('corrupt_file:'.length, -'.json'.length));
    }
    return [...ids].sort();
  });
}

// One entry per record the way the file scan reported it — corrupt compat
// files list as { record: null, file } so status names them. Sorted by
// createdAt (filename for entries without a record), as listRecords did.
export function allRecords(repoRoot: string): ListedBounty[] {
  return withDb(repoRoot, false, entry => {
    if (entry === undefined) return [];
    const listed: ListedBounty[] = [];
    for (const row of stmt(entry, 'SELECT id, json FROM records').all() as unknown as { id: string; json: string }[]) {
      listed.push({ record: rowToRecord(entry, row.id, row.json), file: `${row.id}.json` });
    }
    for (const row of stmt(entry, "SELECT key FROM meta WHERE key GLOB 'corrupt_file:*'").all() as unknown as { key: string }[]) {
      listed.push({ record: null, file: row.key.slice('corrupt_file:'.length) });
    }
    listed.sort((a, b) => (a.record?.createdAt ?? a.file).localeCompare(b.record?.createdAt ?? b.file));
    return listed;
  });
}

const dataVersion = (entry: StoreEntry): number =>
  (stmt(entry, 'PRAGMA data_version').get() as { data_version: number }).data_version;

// Another connection's commits move data_version. Only callers that trust
// the records map without re-fetching a row's json pay for the check —
// listOpen's id-only rebuild and the writes that refresh that map; reads that
// fetch json anyway re-verify per row in canonicalRecord.
const refreshDataVersion = (entry: StoreEntry): void => {
  const dv = dataVersion(entry);
  if (entry.dataVersion !== dv) {
    entry.dataVersion = dv;
    entry.records.clear();
    entry.openList = undefined;
  }
};

// While data_version stands still no other connection has committed, so a
// records entry is known-current — the open list rebuilds from ids alone
// and reaches for a row's json only on a cache miss.
export function listOpen(repoRoot: string): BountyRecord[] {
  return withDb(repoRoot, false, entry => {
    if (entry === undefined) return [];
    refreshDataVersion(entry);
    if (entry.openList !== undefined && entry.openList.epoch === entry.epoch) {
      return entry.openList.list.map(cloneRecord);
    }
    const list: BountyRecord[] = [];
    for (const { id } of stmt(entry, 'SELECT id FROM records WHERE open=1 ORDER BY created_at, id').all() as unknown as { id: string }[]) {
      const hit = entry.records.get(id);
      if (hit !== undefined) { list.push(hit.record); continue; }
      const row = stmt(entry, 'SELECT json FROM records WHERE id=?').get(id) as { json: string } | undefined;
      if (row === undefined) continue;
      const record = canonicalRecord(entry, id, row.json);
      if (record !== null) list.push(record);
    }
    entry.openList = { epoch: entry.epoch, list };
    return list.map(cloneRecord);
  });
}

export function listEndedRecent(repoRoot: string, limit?: number): BountyRecord[] {
  return withDb(repoRoot, false, entry => {
    if (entry === undefined) return [];
    const sql = `SELECT id, json FROM records WHERE open=0 ORDER BY ended_at DESC, id DESC${limit === undefined ? '' : ' LIMIT ?'}`;
    const rows = (limit === undefined ? stmt(entry, sql).all() : stmt(entry, sql).all(limit)) as unknown as { id: string; json: string }[];
    return rows.map(row => rowToRecord(entry, row.id, row.json)).filter((record): record is BountyRecord => record !== null);
  });
}

export function countEnded(repoRoot: string): number {
  return withDb(repoRoot, false, entry => entry === undefined ? 0
    : (stmt(entry, 'SELECT COUNT(*) AS n FROM records WHERE open=0').get() as { n: number }).n);
}

// Compat files that failed validation — the count status and the hook name
// without materialising entries.
export function countCorrupt(repoRoot: string): number {
  return withDb(repoRoot, false, entry => entry === undefined ? 0
    : (stmt(entry, "SELECT COUNT(*) AS n FROM meta WHERE key GLOB 'corrupt_file:*'").get() as { n: number }).n);
}

// The corrupt files' names — status prints each as `! <file>`, so the
// bounded overview needs the names without the records table.
export function corruptFiles(repoRoot: string): string[] {
  return withDb(repoRoot, false, entry => entry === undefined ? []
    : (stmt(entry, "SELECT key FROM meta WHERE key GLOB 'corrupt_file:*'").all() as unknown as { key: string }[])
      .map(row => row.key.slice('corrupt_file:'.length)).sort());
}

// Ended records whose stored JSON contains a fixed substring — how the
// bounded overview finds an ended bounty still carrying `pending` work, or
// one whose applied merge a first-merge notice names, without parsing every
// ended record.
export function endedContaining(repoRoot: string, substring: string): BountyRecord[] {
  return withDb(repoRoot, false, entry => {
    if (entry === undefined) return [];
    const like = `%${substring.split(BS).join(BS + BS).replaceAll('%', BS + '%').replaceAll('_', BS + '_')}%`;
    return (stmt(entry, `SELECT id, json FROM records WHERE open=0 AND json LIKE ? ESCAPE '${BS}'`).all(like) as unknown as { id: string; json: string }[])
      .map(row => rowToRecord(entry, row.id, row.json)).filter((record): record is BountyRecord => record !== null);
  });
}

// The record's stored bytes, re-rendered the way the file used to read:
// pretty JSON plus a trailing newline. Null when the store holds nothing.
export function storedRaw(repoRoot: string, id: string): string | null {
  return withDb(repoRoot, false, entry => {
    if (entry === undefined) return null;
    const row = stmt(entry, 'SELECT json FROM records WHERE id=?').get(id) as { json: string } | undefined;
    if (row !== undefined) {
      try { return JSON.stringify(JSON.parse(row.json), null, 2) + '\n'; } catch { return row.json; }
    }
    return null;
  });
}

// One record write, row and search text together in a single transaction
// so a crashed write can never split them. The compat fingerprint for a sibling
// JSON file is stamped to the file's CURRENT bytes — a stale file an older
// tool or test left behind can never roll this write back, while a genuine
// later edit still reimports through its new hash.
export function writeStored(repoRoot: string, record: BountyRecord, intent: Intent): void {
  if (!(INTENTS as readonly string[]).includes(intent)) throw new Error(`box-bounty wiring: a record write names what happened, one of fold.ts INTENTS; got ${String(intent)}`);
  withDb(repoRoot, true, entry => {
    refreshDataVersion(entry!);
    entry!.db.exec('BEGIN IMMEDIATE');
    try {
      upsertRow(entry!, record, intent);
      // The compat stamp exists for a sibling JSON file still on disk —
      // this acquire's scan already proved none is there, so a clean
      // checkout skips the stat and both meta writes entirely.
      if (!entry!.legacyClear) {
        const name = `${record.id}.json`;
        const file = join(legacyDir(repoRoot), name);
        const bytes = existsSync(file) ? readFileSync(file) : null;
        if (bytes !== null) {
          stmt(entry!, "INSERT INTO meta(key, value) VALUES('file_sha:' || ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(name, sha256(bytes));
          stmt(entry!, "INSERT INTO meta(key, value) VALUES('file_owner:' || ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(name, canonicalFolder(repoRoot));
          entry!.hasFileMarkers = true;
        }
        stmt(entry!, "DELETE FROM meta WHERE key='corrupt_file:' || ?").run(name);
      }
      entry!.db.exec('COMMIT');
    } catch (error) {
      entry!.db.exec('ROLLBACK');
      // The write never landed — cached records and the open list could
      // repeat it, so both are dropped rather than audited per row.
      entry!.records.clear();
      entry!.openList = undefined;
      throw error;
    }
  });
}

// Many-record insert in one transaction — the benchmark's seed and any
// bulk import; per-record writeStored would pay a commit apiece.
export function seedStored(repoRoot: string, records: readonly BountyRecord[]): void {
  withDb(repoRoot, true, entry => {
    refreshDataVersion(entry!);
    entry!.db.exec('BEGIN IMMEDIATE');
    try {
      for (const record of records) upsertRow(entry!, record, 'created');
      entry!.db.exec('COMMIT');
    } catch (error) {
      entry!.db.exec('ROLLBACK');
      entry!.records.clear();
      entry!.openList = undefined;
      throw error;
    }
  });
}

// Drop a record everywhere it exists: the row, the compat
// fingerprints and the JSON file itself if one still sits there.
export function dropStored(repoRoot: string, id: string): void {
  withDb(repoRoot, true, entry => {
    const name = `${id}.json`;
    deleteRow(entry!, id);
    stmt(entry!, "DELETE FROM meta WHERE key IN ('file_sha:' || ?, 'file_sig:' || ?, 'corrupt_file:' || ?, 'file_owner:' || ?)").run(name, name, name, name);
    rmSync(join(legacyDir(repoRoot), name), { force: true });
  });
}

// Test-support seam: a fixture rewrote `.box/bounties/<entry>` on disk —
// drop the fingerprint so the next read reimports it through asRecord.
export function forgetFileSha(repoRoot: string, name: string): void {
  if (!existsSync(storeDbPath(repoRoot))) return;
  withDb(repoRoot, false, entry => {
    stmt(entry!, "DELETE FROM meta WHERE key IN ('file_sha:' || ?, 'file_sig:' || ?, 'corrupt_file:' || ?, 'file_owner:' || ?)").run(name, name, name, name);
    entry!.hasFileMarkers = true;
  });
}

// find's candidates (BT31-ci): every whitespace-separated word of the
// needle must occur, case-folded, somewhere in the row's search_text — as a
// substring, not a whole word, so "parser" also finds "subparser". This is
// the only search, so it answers the same on every Node; SQLite's FTS5 is
// not used (whether a Node's SQLite has it depends on the build, and its
// whole-word matching disagreed with find). Words are bound parameters
// only. Rows come in rowid order; find then re-checks the exact needle per
// field and lists open work first, ended most recent first. A column scan:
// no index can serve a substring. BT31-ci measured a query that matches
// nothing at about 40 ms over 10,000 records and 380 ms over 100,000.
export function searchRecords(repoRoot: string, needle: string, limit?: number): BountyRecord[] {
  return withDb(repoRoot, false, entry => {
    if (entry === undefined) return [];
    const words = needle.toLowerCase().split(/\s+/).filter(word => word !== '');
    if (words.length === 0) return [];
    const sql = `SELECT id, json FROM records WHERE ${words.map(() => 'instr(search_text, ?) > 0').join(' AND ')} ORDER BY rowid${limit === undefined ? '' : ' LIMIT ?'}`;
    const rows = (limit === undefined ? stmt(entry, sql).all(...words) : stmt(entry, sql).all(...words, limit)) as unknown as { id: string; json: string }[];
    return rows.map(row => rowToRecord(entry, row.id, row.json)).filter((record): record is BountyRecord => record !== null);
  });
}

// ---- shared rows (BT32) -----------------------------------------------------
// Bounty facts learned from chain refs fetched off the configured remote.
// They are external data — each row's json was built by this machine from
// events that passed chain.ts's allow-list, type and size validation, so it
// is trusted-shaped but never a local record: writes go only through
// importShared, and a row whose id a local record also has is ignored by
// every reader (the local record governs).

export interface SharedRow {
  readonly id: string;
  readonly stage: string;
  readonly open: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly endedAt: string | null;
  readonly record: Record<string, unknown>;
  readonly searchText: string;
}

// Store bookkeeping keys the chain sync uses — small string values under
// the same meta table the compat markers use.
export function metaGet(repoRoot: string, key: string): string | null {
  return withDb(repoRoot, false, entry => {
    if (entry === undefined) return null;
    const row = stmt(entry!, 'SELECT value FROM meta WHERE key=?').get(key) as { value: string } | undefined;
    return row?.value ?? null;
  });
}
export function metaKeys(repoRoot: string, prefix: string): string[] {
  return withDb(repoRoot, false, entry =>
    entry === undefined ? [] : (stmt(entry!, 'SELECT key FROM meta WHERE key LIKE ? ORDER BY key').all(`${prefix}%`) as unknown as { key: string }[]).map(row => row.key));
}
export function metaSet(repoRoot: string, key: string, value: string | null): void {
  withDb(repoRoot, true, entry => {
    if (value === null) stmt(entry!, 'DELETE FROM meta WHERE key=?').run(key);
    else stmt(entry!, 'INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value);
  });
}

const sharedRowToRecord = (row: { json: string }): BountyRecord | null => {
  try {
    const record = JSON.parse(row.json) as BountyRecord;
    return record !== null && typeof record === 'object' && record.kind === 'box-bounty-record' ? record : null;
  } catch { return null; }
};

// Replace one shared row (or all listed) inside one transaction — the import
// of a chain produces the whole row at once, never field by field.
export function importShared(repoRoot: string, rows: readonly SharedRow[]): void {
  if (rows.length === 0) return;
  withDb(repoRoot, true, entry => {
    refreshDataVersion(entry!);
    entry!.db.exec('BEGIN IMMEDIATE');
    try {
      const up = stmt(entry!, 'INSERT INTO shared(id, stage, open, created_at, updated_at, ended_at, json, search_text) VALUES(?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET stage=excluded.stage, open=excluded.open, updated_at=excluded.updated_at, ended_at=excluded.ended_at, json=excluded.json, search_text=excluded.search_text');
      for (const row of rows) {
        up.run(row.id, row.stage, row.open ? 1 : 0, row.createdAt, row.updatedAt, row.endedAt, JSON.stringify(row.record, null, 2) + '\n', row.searchText);
      }
      entry!.db.exec('COMMIT');
    } catch (error) {
      entry!.db.exec('ROLLBACK');
      throw error;
    }
  });
}

const localIds = (entry: StoreEntry): Set<string> =>
  new Set((stmt(entry, 'SELECT id FROM records').all() as unknown as { id: string }[]).map(row => row.id));

// Shared rows minus any id a local record claims — the merged read set the
// brief calls for: local wins, shared fills in what this machine never saw.
export function sharedOpen(repoRoot: string): BountyRecord[] {
  return withDb(repoRoot, false, entry => {
    if (entry === undefined) return [];
    const local = localIds(entry!);
    const out: BountyRecord[] = [];
    for (const row of stmt(entry!, 'SELECT id, json FROM shared WHERE open=1 ORDER BY created_at, id').all() as unknown as { id: string; json: string }[]) {
      if (local.has(row.id)) continue;
      const record = sharedRowToRecord(row);
      if (record !== null) out.push(record);
    }
    return out;
  });
}

export function sharedEnded(repoRoot: string, limit?: number): BountyRecord[] {
  return withDb(repoRoot, false, entry => {
    if (entry === undefined) return [];
    const local = localIds(entry!);
    const sql = `SELECT id, json FROM shared WHERE open=0 ORDER BY ended_at DESC, id DESC${limit === undefined ? '' : ' LIMIT ?'}`;
    const rows = (limit === undefined ? stmt(entry!, sql).all() : stmt(entry!, sql).all(limit)) as unknown as { id: string; json: string }[];
    return rows.flatMap(row => {
      if (local.has(row.id)) return [];
      const record = sharedRowToRecord(row);
      return record === null ? [] : [record];
    });
  });
}

export function sharedEndedCount(repoRoot: string): number {
  return withDb(repoRoot, false, entry => {
    if (entry === undefined) return 0;
    const local = localIds(entry!);
    let n = 0;
    for (const row of stmt(entry!, 'SELECT id FROM shared WHERE open=0').all() as unknown as { id: string }[]) if (!local.has(row.id)) n += 1;
    return n;
  });
}

// The shared row behind one id — for the shared-only refusal and for a
// status/<id> that names a bounty this machine never posted. Its issue URL
// rides in record.github.issue.url.
export function sharedRead(repoRoot: string, id: string): BountyRecord | null {
  return withDb(repoRoot, false, entry => {
    if (entry === undefined) return null;
    if ((stmt(entry!, 'SELECT id FROM records WHERE id=?').get(id) as { id: string } | undefined) !== undefined) return null;
    const row = stmt(entry!, 'SELECT json FROM shared WHERE id=?').get(id) as { json: string } | undefined;
    return row === undefined ? null : sharedRowToRecord(row);
  });
}

// The shared row whatever the local records say — for a local bounty whose
// chain may have ended on another machine (BT52).
export function sharedFor(repoRoot: string, id: string): BountyRecord | null {
  return withDb(repoRoot, false, entry => {
    if (entry === undefined) return null;
    const row = stmt(entry!, 'SELECT json FROM shared WHERE id=?').get(id) as { json: string } | undefined;
    return row === undefined ? null : sharedRowToRecord(row);
  });
}

// find over shared rows: same all-words substring rule as searchRecords.
export function sharedSearch(repoRoot: string, needle: string): BountyRecord[] {
  return withDb(repoRoot, false, entry => {
    if (entry === undefined) return [];
    const words = needle.toLowerCase().split(/\s+/).filter(word => word !== '');
    if (words.length === 0) return [];
    const local = localIds(entry!);
    const sql = `SELECT id, json FROM shared WHERE ${words.map(() => 'instr(search_text, ?) > 0').join(' AND ')} ORDER BY rowid`;
    return (stmt(entry!, sql).all(...words) as unknown as { id: string; json: string }[])
      .flatMap(row => {
        if (local.has(row.id)) return [];
        const record = sharedRowToRecord(row);
        return record === null ? [] : [record];
      });
  });
}

const BS = String.fromCharCode(92);

// Does any stored record's JSON carry this exact substring — for checks
// that ask "does some record record X" without reading every record.
// Does this copy hold a record it made itself, a draft included, rather than only ones picked up from elsewhere (BT102)?
// The key is matched as stored JSON: inside a string its quotes are escaped, so a bounty's text cannot imitate it.
export function holdsOwnRecord(repoRoot: string): boolean {
  return withDb(repoRoot, false, entry => entry !== undefined
    && (stmt(entry, `SELECT EXISTS(SELECT 1 FROM records WHERE instr(json, '"adopted":') = 0) AS n`).get() as { n: number }).n === 1);
}

export function anyJsonContaining(repoRoot: string, substring: string): boolean {
  return withDb(repoRoot, false, entry => {
    if (entry === undefined) return false;
    const like = `%${substring.split(BS).join(BS + BS).replaceAll('%', BS + '%').replaceAll('_', BS + '_')}%`;
    return (stmt(entry, `SELECT EXISTS(SELECT 1 FROM records WHERE json LIKE ? ESCAPE '${BS}') AS n`).get(like) as { n: number }).n === 1;
  });
}

// The ids the store knows, for snapshot classification — WITHOUT creating
// anything: no database file yet means no ids, and an unreadable store is
// simply empty here.
export function storedIds(repoRoot: string): string[] {
  const path = storeDbPath(repoRoot);
  if (!existsSync(path)) return [];
  let db: DatabaseSync | undefined;
  try {
    db = new (driver())(path, { readOnly: true });
    return (db.prepare('SELECT id FROM records').all() as unknown as { id: string }[]).map(row => row.id);
  } catch {
    return [];
  } finally {
    try { db?.close(); } catch { /* best-effort */ }
  }
}

// ---- the outbox (BT101 stage 2) ---------------------------------------------------------------------------------------
// One row per effect owed outside: `issue:<id>` (the branch push and the issue), `decision:<id>` (the decision comments,
// the issue's state and the branch's removal) and `chain:<id>` (the shared chain's push). A row is only a queue: what it
// may send stands on its `owed` event, and what it sends is rebuilt from the folded record at send time (reconcile.ts).

export type OutboxKind = 'issue' | 'decision' | 'chain' | 'board';
export interface OutboxRow { readonly key: string; readonly bountyId: string; readonly eventSeq: number; readonly kind: string; readonly state: string; readonly result: string | null; readonly doneAt: string | null }
/** What an owed event says: its row's key and kind, and the owe-time facts the door weighs (a chain tip, a grant). */
export interface Owed { readonly key: string; readonly kind: OutboxKind; readonly tip?: string; readonly authorised?: true; /** A board hint's event. */ readonly event?: string; /** When it was owed, from the event's own column. */ readonly at?: string }

function inTransaction<T>(repoRoot: string, run: (entry: StoreEntry) => T): T {
  return withDb(repoRoot, true, entry => {
    entry!.db.exec('BEGIN IMMEDIATE');
    try { const result = run(entry!); entry!.db.exec('COMMIT'); return result; }
    catch (error) { entry!.db.exec('ROLLBACK'); throw error; }
  });
}

/** Owe one effect: its `owed` event and its row, in one transaction. Owing it again re-arms the row. */
export function owe(repoRoot: string, id: string, kind: OutboxKind, detail: Omit<Owed, 'key' | 'kind' | 'at'> = {}): string {
  const key = `${kind}:${id}`;
  inTransaction(repoRoot, entry => {
    const seq = appendLocal(entry, id, 'owed', { key, kind, ...detail });
    stmt(entry, OWE_ROW).run(key, id, seq, kind);
  });
  return key;
}

const toRow = (row: Record<string, unknown>): OutboxRow => ({
  key: row['key'] as string, bountyId: row['bounty_id'] as string, eventSeq: row['event_seq'] as number, kind: row['kind'] as string,
  state: row['state'] as string, result: (row['result'] as string | null) ?? null, doneAt: (row['done_at'] as string | null) ?? null
});

/** The outbox, oldest first; one bounty's rows, or every row. */
export function outboxRows(repoRoot: string, id?: string): OutboxRow[] {
  return withDb(repoRoot, false, entry => entry === undefined ? []
    : (id === undefined ? stmt(entry, 'SELECT * FROM outbox ORDER BY rowid').all() : stmt(entry, 'SELECT * FROM outbox WHERE bounty_id=? ORDER BY rowid').all(id))
      .map(row => toRow(row as Record<string, unknown>)));
}

/** Only pending outbox rows, narrowed in SQL by the caller's bounty or kind. Settled rows are never scanned here. */
export function pendingOutbox(repoRoot: string, filter: { readonly bountyId?: string; readonly kind?: OutboxKind; readonly exceptKind?: OutboxKind } = {}): OutboxRow[] {
  return withDb(repoRoot, false, entry => {
    if (entry === undefined) return [];
    let sql = "SELECT * FROM outbox WHERE state='pending'";
    const values: (string)[] = [];
    if (filter.bountyId !== undefined) { sql += ' AND bounty_id=?'; values.push(filter.bountyId); }
    if (filter.kind !== undefined) { sql += ' AND kind=?'; values.push(filter.kind); }
    if (filter.exceptKind !== undefined) { sql += ' AND kind<>?'; values.push(filter.exceptKind); }
    sql += ' ORDER BY rowid';
    return (stmt(entry, sql).all(...values) as unknown as Record<string, unknown>[]).map(row => toRow(row));
  });
}

/** The `owed` event a row stands on, or null: the event at the row's seq must be `owed`, of the row's own key and kind. */
export function owedBehind(repoRoot: string, row: OutboxRow): Owed | null {
  return withDb(repoRoot, false, entry => {
    if (entry === undefined) return null;
    const event = stmt(entry, 'SELECT kind, json, at FROM events WHERE bounty_id=? AND seq=?').get(row.bountyId, row.eventSeq) as { kind: string; json: string; at: string } | undefined;
    if (event?.kind !== 'owed') return null;
    try {
      const owed = JSON.parse(event.json) as Owed;
      return owed.key === row.key && owed.kind === row.kind && row.key === `${row.kind}:${row.bountyId}` ? { ...owed, at: event.at } : null;
    } catch { return null; }
  });
}

/** The pending row of a key with the owed event behind it — how a chain push finds the exact tip it may send. */
export function pendingOwed(repoRoot: string, key: string): Owed | null {
  const row = withDb(repoRoot, false, entry => entry === undefined ? undefined : stmt(entry, "SELECT * FROM outbox WHERE key=? AND state='pending'").get(key) as Record<string, unknown> | undefined);
  return row === undefined ? null : owedBehind(repoRoot, toRow(row));
}

/** A row's outcome: `sent` (done) or `refused`, with its event, in one transaction. A send that failed leaves the row
    pending and notes why, with no event: it is still owed. */
export function settleOwed(repoRoot: string, row: OutboxRow, outcome: 'sent' | 'refused' | 'failed', result: { reason?: string; detail: string }): void {
  inTransaction(repoRoot, entry => {
    if (outcome !== 'failed') appendLocal(entry, row.bountyId, outcome, { key: row.key, ...result });
    stmt(entry, 'UPDATE outbox SET state=?, result=?, done_at=? WHERE key=? AND event_seq=?')
      .run(outcome === 'sent' ? 'done' : outcome === 'refused' ? 'refused' : 'pending', result.reason ?? result.detail, outcome === 'failed' ? null : new Date().toISOString(), row.key, row.eventSeq);
  });
}

/** BT101: a bounty's local events, oldest first: the history `status <id> --history` prints and the fold reads. */
export function localEvents(repoRoot: string, id: string): LocalEvent[] {
  return withDb(repoRoot, false, entry => entry === undefined ? [] : (stmt(entry, 'SELECT seq, at, kind, json FROM events WHERE bounty_id=? ORDER BY seq').all(id) as unknown as LocalEvent[]));
}
