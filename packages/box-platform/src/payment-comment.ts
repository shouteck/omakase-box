import type { Env, GitHub } from './github.js';
import { paySaved } from './charge.js';
import { acceptSaved, unacceptSaved, wasHandled } from './accept.js';
import { paymentLandingVersion } from './payments.js';
import { getMeta, setMeta } from './store.js';
import type { Rail } from './payment-rail.js';

/** GitHub keeps a comment's author and created_at when someone else with write access edits it, so only an untouched comment is its author's word. */
export const unedited = (comment: { created_at?: unknown; updated_at?: unknown }): boolean => typeof comment.updated_at === 'string' && comment.updated_at === comment.created_at;

/** The edited command ignored since the last unedited one (null: none), so the page can ask for a new comment. Only its number: a repository that leaves the board leaves no name here. */
export async function noteEdited(env: Env, id: string, kind: 'approve' | 'pay', comment: number | null | undefined): Promise<void> {
  if (comment === undefined) return;
  if (comment === null) await env.DB.prepare('DELETE FROM meta WHERE key = ?').bind(`edited_comment/${kind}/${id}`).run();
  else await setMeta(env.DB, `edited_comment/${kind}/${id}`, String(comment));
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

/** True once every comment up to now has been read. `inFlight`: a charge was started and its answer never came, so a record made since still counts. */
export async function readPaymentComments(env: Env, github: GitHub, id: string, repository: string, number: number, inFlight = false, look = false): Promise<boolean> {
  const row = await env.DB.prepare(`SELECT b.amount, b.poster_id, b.created_at, b.approval_at, MAX(c.at) AS paid_at,
    EXISTS (SELECT 1 FROM charges WHERE bounty_id = b.id AND state IN ('charging', 'owner-paying', 'owner-must-authenticate')) AS busy,
    EXISTS (SELECT 1 FROM charges WHERE bounty_id = b.id AND state = 'charging') AS charging FROM bounties b
    LEFT JOIN paid_clicks c ON c.bounty_id = b.id WHERE b.id = ? AND COALESCE(b.approval, '') != 'pending'
    AND NOT EXISTS (SELECT 1 FROM charges WHERE bounty_id = b.id AND state IN ('paid', 'refunded', 'disputed')) GROUP BY b.id`).bind(id).first<{ amount: number; poster_id: number | null; created_at: string; approval_at: string | null; paid_at: string | null; busy: number; charging: number }>();
  if (row === null || row.poster_id === null) return false;
  const landing = await env.DB.prepare(`SELECT (${paymentLandingVersion}) AS version FROM bounties b WHERE b.id = ?`).bind(id).first<{ version: string }>();
  const key = `payment_comment_scan/${id}`;
  const since = row.paid_at ?? row.created_at;
  const stored = await getMeta(env.DB, key);
  const scan = stored === null ? null : JSON.parse(stored) as { since: string; version: string; position?: number; after?: number };
  const resume = scan?.since === since && scan.version === landing!.version && Number.isSafeInteger(scan.position) && scan.position! > 0 && Number.isSafeInteger(scan.after);
  let position = resume ? scan!.position! : 0;
  let after = resume ? scan!.after! : null;
  for (;;) {
    // The saved comment must overlap this response: deletions can move or remove it, never silently skip it.
    const { page, size, start } = commentWindow(position);
    const read = await github.get(`/repos/${repository}/issues/${number}/comments?since=${encodeURIComponent(since)}&per_page=${size}&page=${page}`);
    if (read.status !== 200 || !Array.isArray(read.json)) return false;
    if (after !== null && !read.json.some((comment: { id?: unknown }) => comment?.id === after)) {
      position = 0; after = null;
      await env.DB.prepare('DELETE FROM meta WHERE key = ?').bind(key).run();
      continue;
    }
    let edited: number | null | undefined;
    for (const comment of read.json as { id?: unknown; body?: unknown; user?: { id?: unknown; login?: unknown }; created_at?: unknown; updated_at?: unknown }[]) {
      if (typeof comment.body !== 'string' || typeof comment.created_at !== 'string' || comment.user?.id !== row.poster_id || typeof comment.user.login !== 'string') continue;
      if (!Number.isFinite(Date.parse(comment.created_at)) || Date.parse(comment.created_at) < Date.parse(row.created_at) || (row.paid_at !== null && comment.created_at <= row.paid_at)) continue;
      const body = comment.body.trim();
      const accept = new RegExp(`^omakase accept ${id} #(\\d+) ([a-f\\d]{40})$`, 'i').exec(body);
      const unaccept = new RegExp(`^omakase unaccept ${id}$`, 'i').test(body);
      if (accept !== null || unaccept) {
        // Handled once: a comment with its marker is never read again, even if it was edited or its pull request changed since.
        if (Number.isSafeInteger(comment.id) && await wasHandled(env.DB, id, comment.id as number)) continue;
        if (!unedited(comment)) { if (Number.isSafeInteger(comment.id)) edited = comment.id as number; continue; }
        if (!Number.isSafeInteger(comment.id) || typeof comment.created_at !== 'string') continue;
        edited = null;
        const handledAt = { id: comment.id as number, created_at: comment.created_at };
        if (accept === null) { await unacceptSaved(env, id, handledAt); continue; }
        const outcome = await acceptSaved(env, github, id, repository, handledAt, Number(accept[1]), accept[2]!.toLowerCase());
        if (outcome === 'retry') return false;
        continue;
      }
      const match = new RegExp(`^omakase (pay|paid) ${id} \\$${row.amount} to @([a-z\\d](?:[a-z\\d-]{0,37}[a-z\\d])?(?:\\[bot\\])?)(?: via (stripe|paypal))?$`, 'i').exec(body);
      if (match === null) continue;
      if (match[1]!.toLowerCase() === 'paid' && match[3] !== undefined) continue;
      // While a charge is open, a paid record waits for it to end, as before; an accept or unaccept is handled at once (above).
      if (match[1]!.toLowerCase() === 'paid' && row.charging === 1 && !inFlight) continue;
      if (!unedited(comment)) { if (Number.isSafeInteger(comment.id)) edited = comment.id as number; continue; }
      edited = null;
      if (match[1]!.toLowerCase() === 'pay') {
        if (look) return false; // A look only reads: the regular run makes the payment, and this comment is read again then.
        if (row.busy === 1) continue; // Not handled, so not spent: it is read again once nothing is open.
        if (!Number.isSafeInteger(comment.id) || Date.parse(comment.created_at) < Date.parse(row.approval_at ?? row.created_at)) continue;
        const command = await env.DB.prepare(`INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING RETURNING key`)
          .bind(`payment_command/${id}/${comment.id as number}`, comment.created_at).first();
        if (command === null) continue;
        await noteEdited(env, id, 'pay', null);
        await paySaved(env, id, row.poster_id, row.amount, match[2]!, match[3]?.toLowerCase() as Rail | undefined);
        return false;
      }
      const pull = await env.DB.prepare('SELECT author FROM pull_requests WHERE bounty_id = ? AND author = ? COLLATE NOCASE LIMIT 1').bind(id, match[2]!).first<{ author: string }>();
      if (pull === null) continue;
      await env.DB.prepare(`INSERT INTO paid_clicks (bounty_id, by_login, to_login, amount, withdrawn, at) VALUES (?, ?, ?, ?, 0, ?)
        ON CONFLICT (bounty_id) DO UPDATE SET by_login = excluded.by_login, to_login = excluded.to_login, amount = excluded.amount, withdrawn = 0, at = excluded.at WHERE paid_clicks.at < excluded.at`)
        .bind(id, comment.user.login, pull.author, row.amount, comment.created_at).run();
    }
    await noteEdited(env, id, 'pay', edited);
    if (read.json.length < size) {
      // A charge is open: what was read is handled, but the read is not complete until it has ended, as before.
      if (row.charging === 1 && !inFlight) return false;
      await setMeta(env.DB, `payment_comments/${id}`, landing!.version);
      await env.DB.prepare('DELETE FROM meta WHERE key = ?').bind(key).run();
      return true;
    }
    const last = read.json.at(-1) as { id?: unknown } | undefined;
    if (!Number.isSafeInteger(last?.id)) return false;
    position = start + read.json.length; after = last!.id as number;
    await setMeta(env.DB, key, JSON.stringify({ since, version: landing!.version, position, after }));
  }
}
