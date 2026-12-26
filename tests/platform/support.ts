import { fileURLToPath } from 'node:url';
import type { Env } from '../../packages/box-platform/src/github.js';
import { localDb } from '../../packages/box-platform/src/local-db.js';
import { refresh } from '../../packages/box-platform/src/refresh.js';
import { Standin } from '../../packages/box-platform/standin/standin.js';

export const SCHEMA = fileURLToPath(new URL('../../packages/box-platform/schema.sql', import.meta.url));
export const NOW = Date.parse('2026-10-31T12:00:00.000Z');
export const MINUTE = 60000;

export type Rig = { standin: Standin; env: Env & { GITHUB_API: string }; clock: { at: number }; close(): Promise<void> };

export async function rig(token?: string): Promise<Rig> {
  const standin = new Standin();
  const url = await standin.start();
  const db = localDb(SCHEMA);
  await db.prepare("UPDATE meta SET value = ? WHERE key = 'pf52_deployed_at'").bind(new Date(NOW).toISOString()).run();
  // Everything a test merges is merged under today's rule, unless the test says when the rule arrived.
  await db.prepare("UPDATE meta SET value = '2000-01-01T00:00:00.000Z' WHERE key = 'merge_counts_since'").run();
  const clock = { at: NOW };
  return {
    standin, clock,
    // BT60: the test board lists a bounty at $0 unless a test removes this (tests/platform/bt60.test.ts).
    env: { DB: db, GITHUB_API: url, now: () => clock.at, ALLOW_ZERO_FOR_TESTING: '1', DEFAULT_MAXIMUM_FOR_TESTING: '100000', ...(token === undefined ? {} : { GITHUB_TOKEN: token }) },
    close: async () => { db.close(); await standin.stop(); }
  };
}

/**
 * Refreshes until every bounty's details have been read in full once. While
 * some step was never started the clock moves a tick each time, as the cron
 * does. Then it stays put, so the steps a budget cut off stay due and the ones
 * finished do not, with the hour's budget given back, until a run is done.
 */
export async function refreshUntilDone(r: Rig): Promise<number> {
  for (let ticks = 1; ticks < 500; ticks++) {
    const { state } = await refresh(r.env);
    if (state === 'done') return ticks;
    const unread = await r.env.DB.prepare('SELECT COUNT(*) AS n FROM bounties WHERE details_read_at = 0 OR events_read_at = 0').first<{ n: number }>();
    if (unread?.n !== 0) r.clock.at += 15 * MINUTE;
    else await r.env.DB.prepare("DELETE FROM meta WHERE key LIKE 'budget_%'").run();
  }
  throw new Error('refresh never finished');
}

export const askJson = async (r: Rig, handle: (request: Request, env: Env) => Promise<Response>, path: string): Promise<{ status: number; body: any }> => {
  const response = await handle(new Request(`http://board.test${path}`), r.env);
  return { status: response.status, body: await response.json() };
};

/**
 * A bounty the board lists from a GitHub issue, written straight to the store. The board's listing route is gone (bounties
 * are created only with the tool), so fixtures seed the row the listing used to write. `pending`: an imported issue that
 * waits for its approval comment; its poster is the issue's author (`author`, default the lister or the owner).
 */
export async function listDirect(env: Env, lister: { github_id: number; login: string } | null, address: string, reward: number, now: number, pending = false, author?: { github_id: number; login: string }): Promise<{ id: string; approve_with?: string }> {
  const found = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)$/.exec(address);
  if (found === null) throw new Error(`not an issue address: ${address}`);
  const repository = found[1]!;
  const number = Number(found[2]);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`direct:${repository}#${number}`)));
  const id = `bt-${[...digest.slice(0, 6)].map(byte => byte.toString(16).padStart(2, '0')).join('')}`;
  const poster = pending ? (author ?? lister ?? { github_id: 8001, login: 'owner' }) : (lister ?? { github_id: 8001, login: 'owner' });
  // The listing read the repository first; the feed joins it, so the fixture writes the same row (a test's own row is kept).
  await env.DB.prepare('INSERT INTO repositories (name, language, default_branch, read_at) VALUES (?, NULL, ?, ?) ON CONFLICT (name) DO NOTHING').bind(repository, 'main', now).run();
  await env.DB.prepare(`INSERT INTO bounties (id, repository, issue_number, title, task, poster, poster_id, issue_state, closed_at, amount, created_at, work_commit, seen_at, listed_seq, source, listed_by_id, listed_by, issue_author, approval)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'open', NULL, ?, ?, ?, ?, (SELECT COALESCE(MAX(listed_seq), 0) + 1 FROM bounties), 'listed', ?, ?, ?, ?)`)
    .bind(id, repository, number, `Issue #${number}`, `Task for issue #${number}`, poster.login, poster.github_id, reward, new Date(now).toISOString(), '0'.repeat(40), now,
      lister?.github_id ?? null, lister?.login ?? null, poster.login, pending ? 'pending' : null).run();
  return pending ? { id, approve_with: `omakase approve ${id} $${reward}` } : { id };
}

/** An owner's record made by hand, as the board kept it before S5 (the owner's mark is gone; the row is the same shape). */
export const recordByHand = (db: Env['DB'], id: string, to: string, at: string, amount = 45, by = 'owner') =>
  db.prepare(`INSERT INTO paid_clicks (bounty_id, by_login, to_login, amount, withdrawn, at) VALUES (?, ?, ?, ?, 0, ?)
    ON CONFLICT (bounty_id) DO UPDATE SET by_login = excluded.by_login, to_login = excluded.to_login, amount = excluded.amount, withdrawn = 0, at = excluded.at`).bind(id, by, to, amount, at).run();
