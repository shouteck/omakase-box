// The poster's decisions on a bounty's issue, read from the issue's comment list. Nothing is derived from a list that was
// not read to its end. A list longer than a page or a run keeps the poster's own decisions found so far in the saved scan,
// so another account's comments never grow it.
import { decisionOf, formOf, isUnedited, samePerson, type CommentFacts, type Decision } from '../../box-bounty/decisions.js';
import type { Env, GitHub } from './github.js';
import { writeChoice } from './accept.js';
import { getMeta, setMeta } from './store.js';

/** The latest comment by the poster that reads as a decision, edited or not. */
type Latest = { readonly id: number; readonly edited: boolean } | null;
/** `checked`: the held decisions already read again by id in this pass. It goes when the pass ends or starts over. */
type Scan = { position: number; after: number | null; found: Decision[]; latest: Latest; checked: number[] };

/** The edited decision the page asks the poster to post again, or none. Only its number: a repository that leaves the board leaves no name here. */
async function noteEdited(env: Env, id: string, latest: Latest): Promise<void> {
  const key = `edited_comment/accept/${id}`;
  if (latest?.edited !== true) await env.DB.prepare('DELETE FROM meta WHERE key = ?').bind(key).run();
  else if (await getMeta(env.DB, key) !== String(latest.id)) await setMeta(env.DB, key, String(latest.id));
}

/** One comment as GitHub answers it, or null when it cannot be read. */
function commentOf(value: unknown): CommentFacts | null {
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
 * Reads the comments and, once the list has been read to its end, writes what the poster's decisions add up to. True once
 * that is done. `charge` is the look before a charge: it reads every held decision again itself, whatever an earlier run
 * already checked. Its `inFlight`: a charge was started and its answer never came, so the read counts although it is open.
 */
export async function readPaymentComments(env: Env, github: GitHub, id: string, repository: string, number: number, charge?: { readonly inFlight: boolean }): Promise<boolean> {
  const row = await env.DB.prepare(`SELECT b.poster, b.poster_id, b.created_at,
    EXISTS (SELECT 1 FROM charges WHERE bounty_id = b.id AND state = 'charging') AS charging FROM bounties b
    WHERE b.id = ? AND NOT EXISTS (SELECT 1 FROM charges WHERE bounty_id = b.id AND state IN ('paid', 'refunded', 'disputed'))`)
    .bind(id).first<{ poster: string; poster_id: number | null; created_at: string; charging: number }>();
  if (row === null) return false;
  const bounty = { id, poster: { login: row.poster, id: row.poster_id }, openedAt: row.created_at };
  const key = `decision_scan/${id}`;
  const fresh = (): Scan => ({ position: 0, after: null, found: [], latest: null, checked: [] });
  const stored = await getMeta(env.DB, key);
  let scan = stored === null ? fresh() : JSON.parse(stored) as Scan;
  // Whether part of what this reading holds was read by an earlier run.
  let resumed = scan.position > 0;
  for (;;) {
    // The saved comment must overlap this response: deletions can move or remove it, never silently skip it.
    const { page, size, start } = commentWindow(scan.position);
    const read = await github.get(`/repos/${repository}/issues/${number}/comments?since=${encodeURIComponent(row.created_at)}&per_page=${size}&page=${page}`);
    if (read.status !== 200 || !Array.isArray(read.json)) return false;
    const after = scan.after;
    if (after !== null && !read.json.some((comment: { id?: unknown }) => comment?.id === after)) {
      scan = fresh(); resumed = false;
      await env.DB.prepare('DELETE FROM meta WHERE key = ?').bind(key).run();
      continue;
    }
    for (const entry of read.json) {
      const comment = commentOf(entry);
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
  // A decision an earlier run found may have been edited or deleted since: each is read again by its id. There can be more
  // than one run may read, so each one checked is noted in the saved scan and the next run goes on from there.
  if (resumed) {
    const skip = new Set(charge === undefined ? scan.checked : []);
    for (const earlier of scan.found.filter(held => !skip.has(held.id))) {
      const answer = await github.get(`/repos/${repository}/issues/comments/${earlier.id}`);
      const gone = answer.status === 404 || answer.status === 410;
      const comment = answer.status === 200 ? commentOf(answer.json) : null;
      if (!gone && comment === null) return false;
      const decision = comment === null ? null : decisionOf(comment, bounty);
      scan.found = scan.found.flatMap(held => held.id !== earlier.id ? [held] : decision === null ? [] : [decision]);
      if (decision === null && comment !== null && scan.latest?.id === earlier.id) scan.latest = { id: earlier.id, edited: !isUnedited(comment) };
      if (!scan.checked.includes(earlier.id)) scan.checked.push(earlier.id);
      await setMeta(env.DB, key, JSON.stringify(scan));
    }
    if (scan.latest !== null && !scan.latest.edited && !scan.found.some(decision => decision.id === scan.latest!.id)) {
      const last = scan.found.at(-1);
      scan.latest = last === undefined ? null : { id: last.id, edited: false };
    }
  }
  await writeChoice(env.DB, id, bounty.poster, scan.found);
  await noteEdited(env, id, scan.latest);
  // A charge is open: the choice is fixed while it is, and the read is not complete until it has ended.
  if (row.charging === 1 && charge?.inFlight !== true) {
    if (scan.checked.length > 0) await setMeta(env.DB, key, JSON.stringify({ ...scan, checked: [] }));
    return false;
  }
  await env.DB.prepare('DELETE FROM meta WHERE key = ?').bind(key).run();
  return true;
}
