// A page a person opened at a provider holds its bounty only while it can still be paid. freePage is the one place
// that frees such a row; the solver's "I got paid" and the minute run both ask it.
import { closeStripePage, LOOK_AGAIN_MS, PAGE_LIFE_MS, STALE_CLAIM_MS, stopIntent } from './charge.js';
import type { Env } from './github.js';
import { releaseOrder, SWEEP_MS } from './paypal-pay.js';
import { paypalOn, PayPalUnavailable } from './paypal.js';
import { setMeta } from './store.js';
import { stripeOn, StripeUnavailable } from './stripe.js';
import { payLine } from './to-do.js';

/** 'paid': the money went through. 'free': no page can take any. 'held': one still may, or a charge is under way. */
export type Freed = 'paid' | 'free' | 'held';
type Row = { state: string; provider: string | null; account_id: string | null; amount: number | null; payment_intent: string | null; at: number };

/** Ends what the row holds at its provider. 'gone': it can never be paid. Throws when the provider does not answer. */
async function ended(env: Env, id: string, row: Row, now: number): Promise<'paid' | 'gone' | 'held'> {
  const held = row.payment_intent;
  // No page or payment came of it: once a click that was making one has had its time, there is nothing to pay.
  if (held === null) return row.state !== 'owner-paying' || now - row.at > STALE_CLAIM_MS ? 'gone' : 'held';
  if (row.provider === 'paypal') {
    if (row.state !== 'owner-paying' || !paypalOn(env)) return 'held';
    const order = await releaseOrder(env, id, { payment_intent: held, account_id: row.account_id, amount: row.amount }, now);
    return order === 'paid' ? 'paid' : order === 'free' ? 'gone' : 'held';
  }
  if (!stripeOn(env)) return 'held';
  if (held.startsWith('cs_')) {
    const page = await closeStripePage(env, id, now);
    return page === 'failed' ? 'held' : page;
  }
  if (row.state !== 'owner-must-authenticate' || !held.startsWith('pi_') || row.account_id === null) return 'held';
  const stopped = await stopIntent(env, id, held, row.account_id, now);
  return stopped === 'failed' ? 'held' : stopped;
}

export async function freePage(env: Env, id: string, now: number): Promise<Freed> {
  const row = await env.DB.prepare('SELECT state, provider, account_id, amount, payment_intent, at FROM charges WHERE bounty_id = ?').bind(id).first<Row>();
  if (row?.state === 'paid') return 'paid';
  if (row !== null && ['charging', 'disputed'].includes(row.state)) return 'held';
  if (row === null || (row.state !== 'owner-paying' && row.state !== 'owner-must-authenticate')) return 'free';
  const answer = await ended(env, id, row, now);
  if (answer !== 'gone') return answer;
  // Before the row lets go of it: the next page is asked for under a key the provider has not seen.
  await setMeta(env.DB, `page_freed/${id}`, row.payment_intent ?? `at-${row.at}`);
  // Only the row as it was read: a payment recorded or a capture started since then keeps it. A card refused before this
  // page stays refused.
  await env.DB.batch([env.DB.prepare(`UPDATE charges SET state = CASE WHEN payment_method IS NULL THEN 'looked' ELSE 'declined' END,
      payment_intent = NULL, provider = NULL, account_id = NULL, at = ?
    WHERE bounty_id = ? AND state = ? AND at = ? AND payment_intent IS ?`).bind(now, id, row.state, row.at, row.payment_intent),
    payLine(env.DB, now, 'b.id = ?', [id])]);
  const freed = await env.DB.prepare(`SELECT 1 AS yes FROM charges WHERE bounty_id = ? AND state IN ('looked', 'declined') AND at = ? AND payment_intent IS NULL`).bind(id, now).first();
  return freed === null ? 'held' : 'free';
}

/**
 * The minute run's part: at most one Stripe page and one PayPal order, the one waiting longest. A row whose page was never
 * made waits only as long as a claim does. Only pages a person may simply have left: a card waiting to authenticate is freed by the solver's word alone. A row looked at goes to
 * the back, so one that cannot be freed yet never keeps the others waiting.
 */
export async function freePages(env: Env): Promise<void> {
  const now = env.now?.() ?? Date.now();
  const providers = [
    { on: stripeOn(env), provider: null, age: PAGE_LIFE_MS['owner-paying'] },
    { on: paypalOn(env), provider: 'paypal', age: SWEEP_MS }
  ];
  for (const { on, provider, age } of providers) {
    if (!on) continue;
    const due = await env.DB.prepare(`SELECT c.bounty_id FROM charges c LEFT JOIN meta looked ON looked.key = 'page_looked/' || c.bounty_id
      WHERE c.state = 'owner-paying' AND c.provider IS ? AND c.at < CASE WHEN c.payment_intent IS NULL THEN ? ELSE ? END AND COALESCE(CAST(looked.value AS INTEGER), 0) <= ?
      ORDER BY MAX(c.at, COALESCE(CAST(looked.value AS INTEGER), 0)), c.bounty_id LIMIT 1`).bind(provider, now - STALE_CLAIM_MS, now - age, now - LOOK_AGAIN_MS).first<{ bounty_id: string }>();
    if (due === null) continue;
    await setMeta(env.DB, `page_looked/${due.bounty_id}`, String(now));
    try { await freePage(env, due.bounty_id, now); }
    catch (error) { if (!(error instanceof StripeUnavailable || error instanceof PayPalUnavailable)) throw error; }
  }
}
