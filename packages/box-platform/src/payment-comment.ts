// The poster's accept comments on a bounty's issue, read from the issue's comment list. A comment asks for the
// acceptance; the website's record of it is final (accept.ts), so with a record the list is not read. Nothing is derived
// from a list that was not read to its end. A list longer than a page or a run keeps the poster's own accepts found so
// far in the saved scan, so another account's comments never grow it.
import { decisionOf, formOf, isUnedited, samePerson, type CommentFacts, type Decision } from '../../box-bounty/decisions.js';
import type { Env, GitHub } from './github.js';
import { commentsDecide, writeChoice } from './accept.js';
import { getMeta, setMeta } from './store.js';

/** The latest comment by the poster that reads as an accept, edited or not. */
type Latest = { readonly id: number; readonly edited: boolean } | null;
type Scan = { position: number; after: number | null; found: Decision[]; latest: Latest };

/** The edited accept the page asks the poster to post again, or none. Only its number: a repository that leaves the board leaves no name here. */
async function noteEdited(env: Env, id: string, latest: Latest): Promise<void> {
  const key = `edited_comment/accept/${id}`;
  if (latest?.edited !== true) await env.DB.prepare('DELETE FROM meta WHERE key = ?').bind(key).run();
  else if (await getMeta(env.DB, key) !== String(latest.id)) await setMeta(env.DB, key, String(latest.id));
}

/** One comment as GitHub answers it, or null when it cannot be read. */
export function commentOf(value: unknown): CommentFacts | null {
  const comment = value as { id?: unknown; body?: unknown; user?: { id?: unknown; login?: unknown }; created_at?: unknown; updated_at?: unknown } | null;
  if (!Number.isSafeInteger(comment?.id) || typeof comment!.body !== 'string' || typeof comment!.created_at !== 'string' || typeof comment!.user?.login !== 'string') return null;
  return {
    id: comment!.id as number, body: comment!.body, createdAt: comment!.created_at,
    updatedAt: typeof comment!.updated_at === 'string' ? comment!.updated_at : null,
    author: { login: comment!.user.login, id: Number.isSafeInteger(comment!.user.id) ? comment!.user.id as number : null }
  };
}

function commentWindow(position: number) {
  let window = { page: 1, size: 100, start: 0 };
  if (position === 0) return window;
  let end = position;
  for (let size = 100; size > 0; size -= 1) {
    const page = Math.floor((position - 1) / size) + 1;
    if (page * size > end) { end = page * size; window = { page, size, start: (page - 1) * size }; }
  }
  return window;
}

/**
 * True once what the comments can still decide is decided: there is a record, or the list was read to its end and what it
 * says written. `named`: a comment read by its id from GitHub in this same call; its accept counts with the list's, once,
 * whether or not the list shows it yet.
 */
export async function readPaymentComments(env: Env, github: GitHub, id: string, repository: string, number: number, named?: CommentFacts): Promise<boolean> {
  const row = await env.DB.prepare(`SELECT b.poster, b.poster_id, b.created_at,
    EXISTS (SELECT 1 FROM charges WHERE bounty_id = b.id AND state = 'charging') AS charging FROM bounties b
    WHERE b.id = ? AND NOT EXISTS (SELECT 1 FROM charges WHERE bounty_id = b.id AND state IN ('paid', 'disputed'))`)
    .bind(id).first<{ poster: string; poster_id: number | null; created_at: string; charging: number }>();
  if (row === null) return false;
  const key = `decision_scan/${id}`;
  const reading = await commentsDecide(env.DB, id);
  if (reading === null) {
    await env.DB.prepare('DELETE FROM meta WHERE key IN (?, ?)').bind(key, `edited_comment/accept/${id}`).run();
    return true;
  }
  const bounty = { id, poster: { login: row.poster, id: row.poster_id }, openedAt: row.created_at };
  const fresh = (): Scan => ({ position: 0, after: null, found: [], latest: null });
  const stored = await getMeta(env.DB, key);
  let scan = stored === null ? fresh() : JSON.parse(stored) as Scan;
  let listed = false;
  for (;;) {
    // The saved comment must overlap this response: deletions can move or remove it, never silently skip it.
    const { page, size, start } = commentWindow(scan.position);
    const read = await github.get(`/repos/${repository}/issues/${number}/comments?since=${encodeURIComponent(row.created_at)}&per_page=${size}&page=${page}`);
    if (read.status !== 200 || !Array.isArray(read.json)) return false;
    const after = scan.after;
    if (after !== null && !read.json.some((comment: { id?: unknown }) => comment?.id === after)) {
      scan = fresh();
      await env.DB.prepare('DELETE FROM meta WHERE key = ?').bind(key).run();
      continue;
    }
    for (const entry of read.json) {
      const comment = commentOf(entry);
      if (comment !== null && comment.id === named?.id) listed = true;
      if (comment === null || formOf(comment.body, id) === null || !samePerson(comment.author, bounty.poster)) continue;
      scan.latest = { id: comment.id, edited: !isUnedited(comment) };
      const decision = decisionOf(comment, bounty);
      scan.found = scan.found.filter(held => held.id !== comment.id);
      if (decision !== null) scan.found.push(decision);
    }
    if (read.json.length < size) break;
    const last = read.json.at(-1) as { id?: unknown } | undefined;
    if (!Number.isSafeInteger(last?.id)) return false;
    scan.position = start + read.json.length; scan.after = last!.id as number;
    await setMeta(env.DB, key, JSON.stringify(scan));
  }
  // The list's own copy of the named comment, where it shows one, is the later word.
  const own = named === undefined || listed || scan.found.some(decision => decision.id === named.id) ? null : decisionOf(named, bounty);
  if (own !== null) scan.found.push(own);
  await writeChoice(env.DB, id, bounty.poster, scan.found, reading === 'no-record' ? null : reading, env.now?.() ?? Date.now());
  // The note asks for a new comment, so it is said only while nothing is recorded.
  await noteEdited(env, id, reading === 'no-record' && await commentsDecide(env.DB, id) === 'no-record' ? scan.latest : null);
  // A charge is open: nothing is written while it is, and the read is not complete until it has ended.
  if (row.charging === 1) return false;
  await env.DB.prepare('DELETE FROM meta WHERE key = ?').bind(key).run();
  return named === undefined || scan.found.some(decision => decision.id === named.id);
}
