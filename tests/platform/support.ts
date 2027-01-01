import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CALLS_KEY } from '../../packages/box-platform/src/accepted-call.js';
import { handle } from '../../packages/box-platform/src/api.js';
import type { Env } from '../../packages/box-platform/src/github.js';
import { POSTS_KEY } from '../../packages/box-platform/src/posted-call.js';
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
      const response = await handle(new Request(`https://board.test/api/bounties/${issue.id}/acceptance`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ comment_id: comment.id }) }),
        { ...noPayment, GITHUB_TOKEN: env.GITHUB_TOKEN ?? 'standin-token' });
      await env.DB.prepare('DELETE FROM meta WHERE key = ?').bind(CALLS_KEY).run();
      if (response.status === 200 || response.status === 201) untold.delete(comment);
    }
  }
}

/**
 * The rest of `post`, which alone lists a bounty: the website is told of each of the stand-in's issues it does not list
 * yet. The calls' rate limit and the hour's budget are cleared, so a test's own reads are counted from nothing.
 */
export async function tellPosted(env: Env, standin: Standin): Promise<void> {
  const clear = (): Promise<unknown> => env.DB.prepare("DELETE FROM meta WHERE key = ? OR key LIKE 'budget_%'").bind(POSTS_KEY).run();
  const { PICTURES: _pictures, ...quiet } = env;
  for (const issue of standin.issues) {
    if (issue.unlabelled === true) continue;
    await clear();
    await handle(new Request(`https://board.test/api/bounties/${issue.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ repository: issue.repository, issue_number: issue.number }) }), quiet);
  }
  await clear();
}

/**
 * Tells the website of the stand-in's issues and accepts, then runs until every bounty of the circle has been asked about
 * and read: the clock stays put, and a run the budget cut off is followed by one with the hour's budget given back.
 */
export async function refreshUntilDone(r: Rig): Promise<number> {
  await tellPosted(r.env, r.standin);
  await tellAccepts(r.env, r.standin);
  const ticks = await readUntilDone(r);
  await tellAccepts(r.env, r.standin);
  return ticks;
}
async function readUntilDone(r: Rig): Promise<number> {
  for (let ticks = 1; ticks < 500; ticks++) {
    const { state } = await refresh(r.env);
    const unread = await r.env.DB.prepare("SELECT COUNT(*) AS n FROM bounties WHERE mark = ''").first<{ n: number }>();
    if (state === 'done' && unread?.n === 0) return ticks;
    await r.env.DB.prepare("DELETE FROM meta WHERE key LIKE 'budget_%'").run();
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

/** Takes something away: the body of a test's call that is a DELETE. */
export const REMOVE = Symbol('DELETE');

/**
 * The request the page sends to one of its addresses (docs/box-v4/API.md): the method, and the body if it has one. A
 * receipt has no body; `says` is the tests' word for which of its two it is, put ('received') or taken away (null).
 */
export function asSent(path: string, body: unknown): { method: string; body?: string } {
  if (body === REMOVE) return { method: 'DELETE' };
  if (path.endsWith('/receipt')) return { method: (body as { says?: unknown } | null)?.says === null ? 'DELETE' : 'PUT' };
  const method = path.endsWith('/payment-settings') ? 'PATCH' : path === '/api/me/card' && (body as { session?: unknown } | null)?.session !== undefined ? 'PUT' : 'POST';
  return { method, body: JSON.stringify(body) };
}

/** A step of the poster's on a bounty, as the page sends it: a provider's page to pay on, or Stripe's to confirm on. */
export const stepOf = (id: string, step: string, body: object = {}): [string, object] => step === 'authenticate'
  ? [`/api/bounties/${id}/payment/authentication`, body]
  : [`/api/bounties/${id}/payment`, { method: step === 'pay' ? 'stripe' : 'paypal', ...body }];
