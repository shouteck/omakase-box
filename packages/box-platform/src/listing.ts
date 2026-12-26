// An owner removes a bounty the board lists from a GitHub issue, before any merge or payment. Bounties are created only
// with the tool (omakase-box post); the board no longer lists or imports an issue. The issue itself is never edited.
import type { Env } from './github.js';
import { removeBounty } from './store.js';

export type Lister = { github_id: number; login: string };

/** Removing a listed bounty: its owner, only before any merge or payment; it leaves every surface (rule: Remove and Withdraw never both). */
export async function removeListed(env: Env, lister: Lister, id: string): Promise<{ removed: true } | { error: string; status: number }> {
  const row = await env.DB.prepare('SELECT source, poster_id, listed_by_id, approval FROM bounties WHERE id = ?').bind(id).first<{ source: string; poster_id: number | null; listed_by_id: number | null; approval: string | null }>();
  if (row === null) return { error: 'This bounty is not on Omakase Box. Nothing changed.', status: 404 };
  if (row.source !== 'listed') return { error: 'Only a bounty listed from Omakase Box can be removed here. A bounty the tool posted ends when its issue closes. Nothing changed.', status: 409 };
  if (row.poster_id !== lister.github_id && !(row.approval === 'pending' && row.listed_by_id === lister.github_id)) return { error: 'Only the person who listed this bounty can remove it. Nothing changed.', status: 403 };
  const merged = await env.DB.prepare(`SELECT 1 AS yes FROM pull_requests WHERE bounty_id = ? AND state = 'merged'`).bind(id).first();
  if (merged !== null) return { error: 'A linked pull request is merged, so this bounty stays on Omakase Box as a fact. Nothing changed. Next: pay whom you choose, or leave it.', status: 409 };
  const paid = await env.DB.prepare(`SELECT 1 AS yes FROM paid_clicks WHERE bounty_id = ? AND withdrawn = 0 UNION SELECT 1 FROM charges WHERE bounty_id = ? AND state = 'paid'`).bind(id, id).first();
  if (paid !== null) return { error: 'This is already paid, so it stays. Nothing changed.', status: 409 };
  if (!await removeBounty(env.DB, id, 'readable')) return { error: 'A reward is owed on this bounty, so it stays. Nothing changed. Next: pay it, or leave it.', status: 409 };
  return { removed: true };
}
