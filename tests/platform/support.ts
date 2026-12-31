import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CALLS_KEY } from '../../packages/box-platform/src/accepted-call.js';
import { handle } from '../../packages/box-platform/src/api.js';
import type { Env } from '../../packages/box-platform/src/github.js';
import { localDb } from '../../packages/box-platform/src/local-db.js';
import { refresh } from '../../packages/box-platform/src/refresh.js';
import { STATE_IDS, Standin, type StandinIssue } from '../../packages/box-platform/standin/standin.js';

export const SCHEMA = fileURLToPath(new URL('../../packages/box-platform/schema.sql', import.meta.url));
export const NOW = Date.parse('2026-10-31T12:00:00.000Z');
export const MINUTE = 60000;

/** The schema as it was at a commit. 78bd22e8: the live site's database, before pf75.sql. */
export function schemaAt(commit: string): string {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const shown = spawnSync('git', ['-c', `safe.directory=${root.replaceAll('\\', '/').replace(/\/$/, '')}`, '-C', root, 'show', `${commit}:packages/box-platform/schema.sql`], { encoding: 'utf8' });
  if (shown.status !== 0) throw new Error(shown.stderr);
  return shown.stdout;
}
/** The same, as a file for a database to be built from. */
export function schemaFileAt(commit: string): string {
  const file = join(mkdtempSync(join(tmpdir(), 'kitchen-W1-schema-')), 'schema.sql');
  writeFileSync(file, schemaAt(commit));
  return file;
}

export type Rig = { standin: Standin; env: Env & { GITHUB_API: string }; clock: { at: number }; close(): Promise<void> };

export async function rig(token?: string, schema = SCHEMA): Promise<Rig> {
  const standin = new Standin();
  const url = await standin.start();
  const db = localDb(schema);
  await db.prepare("UPDATE meta SET value = ? WHERE key = 'pf52_deployed_at'").bind(new Date(NOW).toISOString()).run();
  const clock = { at: NOW };
  return {
    standin, clock,
    // BT60: the test board lists a bounty at $0 unless a test removes this (tests/platform/bt60.test.ts).
    env: { DB: db, GITHUB_API: url, now: () => clock.at, ALLOW_ZERO_FOR_TESTING: '1', DEFAULT_MAXIMUM_FOR_TESTING: '100000', ...(token === undefined ? {} : { GITHUB_TOKEN: token }) },
    close: async () => { db.close(); await standin.stop(); }
  };
}

/** Accept comments the `accept` command posted and the website has not yet answered as recorded. One written by hand is
    never among them. */
const untold = new WeakSet<object>();
const seeded = new WeakSet<object>();
export const byCommand = <T extends object>(comment: T): T => { untold.add(comment); return comment; };
let nextCommentId = 900000;

/**
 * The rest of `accept`: the website is told of each such comment. No payment starts in these calls, so a test's own payment
 * steps take it. The calls' rate limit is cleared, as a test's clock stands still between them.
 */
export async function tellAccepts(env: Env, standin: Standin): Promise<void> {
  // The stand-in's own seeded states hold accept comments too: each is one `accept` posted.
  for (const issue of standin.issues) {
    if (issue.id !== STATE_IDS.merged && issue.id !== STATE_IDS.owed) continue;
    for (const comment of issue.comments ?? []) {
      if (!seeded.has(comment) && comment.body.startsWith('omakase accept')) { seeded.add(comment); byCommand(comment); }
    }
  }
  const { STRIPE_SECRET_KEY: _key, defer: _defer, ...noPayment } = env;
  for (const issue of standin.issues) {
    for (const comment of issue.comments ?? []) {
      if (!untold.has(comment)) continue;
      comment.id ??= nextCommentId++;
      await env.DB.prepare('DELETE FROM meta WHERE key = ?').bind(CALLS_KEY).run();
      const response = await handle(new Request(`https://board.test/api/bounties/${issue.id}/accepted`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ comment: comment.id }) }),
        { ...noPayment, GITHUB_TOKEN: env.GITHUB_TOKEN ?? 'standin-token' });
      await env.DB.prepare('DELETE FROM meta WHERE key = ?').bind(CALLS_KEY).run();
      if (response.status === 200) untold.delete(comment);
    }
  }
}

/**
 * Refreshes until every bounty's details have been read in full once. While
 * some step was never started the clock moves a tick each time, as the cron
 * does. Then it stays put, so the steps a budget cut off stay due and the ones
 * finished do not, with the hour's budget given back, until a run is done.
 */
export async function refreshUntilDone(r: Rig): Promise<number> {
  await tellAccepts(r.env, r.standin);
  const ticks = await readUntilDone(r);
  // A bounty listed by these runs is there to be told of now.
  await tellAccepts(r.env, r.standin);
  return ticks;
}
async function readUntilDone(r: Rig): Promise<number> {
  for (let ticks = 1; ticks < 500; ticks++) {
    const { state } = await refresh(r.env);
    if (state === 'done') return ticks;
    const unread = await r.env.DB.prepare('SELECT COUNT(*) AS n FROM bounties WHERE details_read_at = 0').first<{ n: number }>();
    if (unread?.n !== 0) r.clock.at += 15 * MINUTE;
    else await r.env.DB.prepare("DELETE FROM meta WHERE key LIKE 'budget_%'").run();
  }
  throw new Error('refresh never finished');
}

export const askJson = async (r: Rig, handle: (request: Request, env: Env) => Promise<Response>, path: string): Promise<{ status: number; body: any }> => {
  const response = await handle(new Request(`http://board.test${path}`), r.env);
  return { status: response.status, body: await response.json() };
};

/** A payment made by hand, as the solver's "I got paid" records it. */
export const recordByHand = (db: Env['DB'], id: string, to: string, at: string, amount = 45, by = to) =>
  db.prepare(`INSERT INTO paid_clicks (bounty_id, by_login, to_login, amount, withdrawn, at) VALUES (?, ?, ?, ?, 0, ?)
    ON CONFLICT (bounty_id) DO UPDATE SET by_login = excluded.by_login, to_login = excluded.to_login, amount = excluded.amount, withdrawn = 0, at = excluded.at`).bind(id, by, to, amount, at).run();

/**
 * The poster's accept of an issue's one merged solution, written as of its merge: what makes that solver owed. An issue with
 * none or several merged, or whose one is the poster's own or was pushed by hand, is left without an accept.
 */
export function accepting<T extends StandinIssue>(issue: T): T {
  const merged = (issue.pulls ?? []).filter(pull => pull.merged_at !== undefined && pull.pushed !== true && pull.author !== issue.poster);
  if (merged.length !== 1 || (issue.comments ?? []).some(comment => comment.body.startsWith('omakase accept'))) return issue;
  const { number, merged_at: at } = merged[0]!;
  (issue.comments ??= []).push(byCommand({ login: issue.poster, association: 'OWNER', body: `omakase accept ${issue.id} #${number} ${'a'.repeat(40)}`, created_at: at!, updated_at: at! }));
  return issue;
}
