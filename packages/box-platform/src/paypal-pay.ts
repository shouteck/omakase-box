// The owner's click through PayPal (PF13). PayPal's `payee` sends the money straight to the
// account the accepted solver connected, and only the board's capture moves it: an order the
// board has dropped can never be paid. The payee and amount are enforced here; PayPal would take any.
import { afterFreed, afterRefund, claimPage, closeStripePage, decidePay, payeeFacts, recordRefund } from './charge.js';
import type { ChargeState } from './charge-words.js';
import type { Env } from './github.js';
import { issueOf, paypal, paypalOn, PayPalUnavailable } from './paypal.js';
import { stripeOn } from './stripe.js';
import { isGone } from './store.js';
import { DAY_MS, WATCH_MS, pictureLine } from './to-do.js';

type Row = { state: string; provider: string | null; account_id: string | null; amount: number | null; payment_intent: string | null; at: number };
type Order = Record<string, unknown>;
type Unit = { amount?: { value?: unknown; currency_code?: unknown }; payee?: { merchant_id?: unknown }; custom_id?: unknown; payments?: { captures?: { id?: unknown; status?: unknown }[] } };

const rowOf = (env: Env, id: string): Promise<Row | null> => env.DB.prepare('SELECT state, provider, account_id, amount, payment_intent, at FROM charges WHERE bounty_id = ?').bind(id).first<Row>();
const unitOf = (order: Order): Unit => (order['purchase_units'] as Unit[] | undefined)?.[0] ?? {};
const usd = (amount: number): string => `${amount}.00`;

/** The order is the one the board made for this bounty, for this account and this amount. */
const isOurs = (order: Order, id: string, row: Pick<Row, 'account_id' | 'amount'>): boolean => {
  const unit = unitOf(order);
  return unit.custom_id === id && unit.payee?.merchant_id === row.account_id && row.amount !== null && unit.amount?.value === usd(row.amount) && unit.amount?.currency_code === 'USD';
};

const completedCapture = (order: Order): string | null => {
  const capture = unitOf(order).payments?.captures?.[0];
  return capture?.status === 'COMPLETED' && typeof capture.id === 'string' ? capture.id : null;
};

/** PayPal says it was paid. From here the row holds the capture's id, because a refund or a dispute names the capture. */
async function recordCapture(env: Env, id: string, capture: string, now: number): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(`UPDATE charges SET state = 'paid', payment_intent = ?, at = ? WHERE bounty_id = ? AND state IN ('owner-paying', 'charging') AND provider = 'paypal'`).bind(capture, now, id),
    env.DB.prepare(`INSERT INTO to_do (bounty_id, what, due_at) SELECT bounty_id, 'refund', ? FROM charges WHERE bounty_id = ? AND state = 'paid' AND provider = 'paypal'
      ON CONFLICT (bounty_id, what) DO UPDATE SET due_at = excluded.due_at`).bind(now + DAY_MS, id),
    pictureLine(env.DB, now, 'b.id = ?', [id])
  ]);
}

/**
 * Whatever has happened to the open order, carried as far as it goes: approved is captured, completed is recorded.
 * This is what makes a closed page safe: an owner who approved and left is still recorded, from any look.
 */
export async function finishOrder(env: Env, id: string, now: number): Promise<'paid' | 'open' | 'none'> {
  const row = await rowOf(env, id);
  if (row?.state !== 'owner-paying' || row.provider !== 'paypal' || row.payment_intent === null) return 'none';
  if ((await payeeFacts(env, id)).recorded) return 'none'; // The owner says they paid by hand: an approved order is left uncaptured, so nobody pays twice.
  const read = await paypal(env, 'GET', `/v2/checkout/orders/${row.payment_intent}`);
  if (read.status !== 200 || !isOurs(read.json, id, row)) return 'none';
  const done = completedCapture(read.json);
  if (done !== null) { await recordCapture(env, id, done, now); return 'paid'; }
  if (read.json['status'] !== 'APPROVED') return 'open';
  if (await env.DB.prepare('SELECT 1 AS yes FROM bounties WHERE id = ?').bind(id).first() === null) return 'open'; // Off the board: nothing new is taken.
  // The saved card's click replaces this row only with the same time, so moving the time here means one of the two wins, never both.
  const claimed = await env.DB.prepare(`UPDATE charges SET at = at + 1 WHERE bounty_id = ? AND state = 'owner-paying' AND provider = 'paypal' AND payment_intent = ? RETURNING bounty_id`).bind(id, row.payment_intent).first();
  if (claimed === null) return 'open';
  const captured = await paypal(env, 'POST', `/v2/checkout/orders/${row.payment_intent}/capture`, {}, `pf13/${id}/capture/${row.payment_intent}`);
  const capture = completedCapture(captured.json);
  if (capture !== null) { await recordCapture(env, id, capture, now); return 'paid'; }
  return 'open';
}

/**
 * The owner's saved-card click over an open PayPal order. An approved order is captured first (then the answer is paid).
 * The row may be replaced only when PayPal says the order is still open for the payer; any other status, or no answer, is coming.
 */
export async function releaseOrder(env: Env, id: string, held: { payment_intent: string; account_id: string | null; amount: number | null }, now: number): Promise<'paid' | 'free' | 'coming'> {
  if (await finishOrder(env, id, now) === 'paid') return 'paid';
  const read = await paypal(env, 'GET', `/v2/checkout/orders/${held.payment_intent}`);
  // PayPal no longer has an order nobody approved, or the order is voided: it can never be captured, so the card may go.
  if (read.status === 404) return 'free';
  if (read.status !== 200 || !isOurs(read.json, id, held)) return 'coming';
  const status = read.json['status'];
  return status === 'CREATED' || status === 'PAYER_ACTION_REQUIRED' || status === 'VOIDED' ? 'free' : 'coming';
}

/** The payee rule, with the account tied to the accepted author's GitHub id. Never read from anything a solver wrote. */
async function decidePayPal(env: Env, bounty: { amount: number; poster: string }, id: string, reward?: unknown) {
  const facts = await payeeFacts(env, id);
  const row = await rowOf(env, id);
  const authorId = facts.landed.length === 1 ? facts.landed[0]!.author_id : null;
  const connected = authorId === null ? null : await env.DB.prepare('SELECT payer_id FROM paypal_accounts WHERE github_id = ?').bind(authorId).first<{ payer_id: string }>();
  const decision = decidePay({ amount: bounty.amount, reward, poster: bounty.poster, poster_id: facts.poster_id ?? null, landed: facts.landed, recorded: facts.recorded, state: row?.state as ChargeState | undefined ?? null, solver: connected === null ? null : { account_id: connected.payer_id, ready: true }, provider: 'PayPal' });
  return { decision, row, facts };
}

/** The poster's click. One bounty has one live order: an unfinished one is opened again, and clicks at once share one key. */
export async function openPayPalPage(env: Env, id: string, origin: string, now: number, reward?: unknown): Promise<{ url: string } | { paid: true } | { error: string }> {
  const bounty = await env.DB.prepare(`SELECT amount, poster FROM bounties WHERE id = ?`).bind(id).first<{ amount: number; poster: string }>();
  if (bounty === null) return { error: 'This bounty is not on Omakase Box. Nothing was charged.' };
  if (await finishOrder(env, id, now) === 'paid') return { paid: true };
  const { decision, row } = await decidePayPal(env, bounty, id, reward);
  if (decision.act === 'refuse') return { error: decision.words };
  const { pull, account, amount } = decision;
  const held = row?.provider === 'paypal' && row.state === 'owner-paying' ? row.payment_intent : null;
  if (held !== null && row!.account_id === account && row!.amount === amount) {
    const read = await paypal(env, 'GET', `/v2/checkout/orders/${held}`);
    const link = (read.json['links'] as { rel?: unknown; href?: unknown }[] | undefined)?.find(entry => entry.rel === 'payer-action' || entry.rel === 'approve')?.href;
    if (read.status === 200 && read.json['status'] !== 'VOIDED' && typeof link === 'string') return { url: link };
  }
  // A Stripe page left open could be paid as well, so it goes first, or the click stops.
  const stripePage = await closeStripePage(env, id, now);
  if (stripePage === 'paid') return { paid: true };
  if (stripePage === 'failed') return { error: 'Stripe\'s page for this bounty is still open and could not be closed. Nothing was charged. Next: try again.' };
  const claimed = await claimPage(env, id, row, pull, account, amount, 'paypal', held, now);
  if (claimed === null) return { error: 'A charge has been started and has not finished. Nothing more was charged. Next: reload this page in a few minutes.' };
  const page = `${origin}${await isGone(env.DB, id) ? '/me/' : `/b/${id}/`}`;
  const order = await paypal(env, 'POST', '/v2/checkout/orders', {
    intent: 'CAPTURE',
    purchase_units: [{ custom_id: id, description: `Bounty ${id}`, amount: { currency_code: 'USD', value: usd(amount) }, payee: { merchant_id: account } }],
    payment_source: { paypal: { experience_context: { user_action: 'PAY_NOW', shipping_preference: 'NO_SHIPPING', return_url: page, cancel_url: page } } }
  }, `pf13/${id}/paypal/${held ?? await afterFreed(env, id)}/${amount}${await afterRefund(env, id)}`);
  const link = (order.json['links'] as { rel?: unknown; href?: unknown }[] | undefined)?.find(entry => entry.rel === 'payer-action' || entry.rel === 'approve')?.href;
  if ((order.status !== 200 && order.status !== 201) || typeof order.json['id'] !== 'string' || typeof link !== 'string') {
    return { error: issueOf(order) === 'PAYEE_ACCOUNT_INVALID' ? 'PayPal does not accept this solver\'s connected account. Nothing was charged. Next: pay by a method they listed.' : `PayPal refused this order${issueOf(order) === null ? '' : ` (${issueOf(order)})`}. Nothing was charged. Next: try again.` };
  }
  // Its address is given out only if the order is recorded, and it is recorded only on the row it was asked for.
  const kept = await env.DB.prepare(`UPDATE charges SET payment_intent = ?1 WHERE bounty_id = ?2 AND state = 'owner-paying' AND provider = 'paypal' AND (at = ?3 OR payment_intent = ?1) RETURNING bounty_id`).bind(order.json['id'], id, claimed.at).first();
  return kept === null ? { error: 'This bounty changed while the page was opening. Nothing was charged. Next: reload this page.' } : { url: link };
}

/** What the poster's page offers. Calls no one: the click checks with PayPal. */
export async function paypalOffer(env: Env, id: string, githubId: number): Promise<{ can_pay_paypal: boolean; note: string | null }> {
  if (!paypalOn(env)) return { can_pay_paypal: false, note: null };
  const bounty = await env.DB.prepare(`SELECT amount, poster, poster_id FROM bounties WHERE id = ?`).bind(id).first<{ amount: number; poster: string; poster_id: number | null }>();
  if (bounty === null || bounty.poster_id !== githubId) return { can_pay_paypal: false, note: null };
  const { decision, facts } = await decidePayPal(env, bounty, id);
  if (facts.recorded || facts.landed.length === 0 || bounty.amount <= 0) return { can_pay_paypal: false, note: null };
  return { can_pay_paypal: decision.act === 'open', note: decision.act === 'refuse' && decision.shown ? decision.words : null };
}

export const SWEEP_MS = 6 * 3600000; // An owner who approved and closed the page is finished by the next run; after this, by their own next look.

/** One open order and one paid capture a run: Workers Free allows little CPU, and this runs every minute. */
export async function settlePayPal(env: Env): Promise<void> {
  if (!paypalOn(env)) return;
  const now = env.now?.() ?? Date.now();
  const due = await env.DB.prepare(`SELECT bounty_id FROM charges WHERE state = 'owner-paying' AND provider = 'paypal' AND at > ? AND at <= ? ORDER BY RANDOM() LIMIT 1`).bind(now - SWEEP_MS, now - 60000).first<{ bounty_id: string }>();
  if (due !== null) await finishOrder(env, due.bounty_id, now);
  await readPaidAgain(env, now);
}

/**
 * A refund made on the solver's own account sends the platform no event (PF13's proof), and its status can still be read:
 * each paid capture once a day, the one due longest.
 */
async function readPaidAgain(env: Env, now: number): Promise<void> {
  const line = await env.DB.prepare(`SELECT t.bounty_id, c.payment_intent, (c.provider = 'paypal' AND c.state IN ('paid', 'disputed') AND c.at > ?) AS watched
    FROM to_do t LEFT JOIN charges c ON c.bounty_id = t.bounty_id WHERE t.what = 'refund' AND t.due_at <= ? ORDER BY t.due_at, t.bounty_id LIMIT 1`)
    .bind(now - WATCH_MS, now).first<{ bounty_id: string; payment_intent: string | null; watched: number | null }>();
  if (line === null) return;
  if (line.watched !== 1) { await env.DB.prepare(`DELETE FROM to_do WHERE bounty_id = ? AND what = 'refund'`).bind(line.bounty_id).run(); return; }
  await env.DB.prepare(`UPDATE to_do SET due_at = ? WHERE bounty_id = ? AND what = 'refund'`).bind(now + DAY_MS, line.bounty_id).run();
  const read = await paypal(env, 'GET', `/v2/payments/captures/${line.payment_intent}`);
  if (returned(read.json)) await recordRefund(env, line.payment_intent!, 'paypal', now);
}

/** A capture PayPal shows as returned in full. */
const returned = (capture: Record<string, unknown>): boolean => capture['status'] === 'REFUNDED' || capture['status'] === 'REVERSED';
/** A dispute's outcome that gave the buyer the money (PayPal's `dispute_outcome_code`; `ACCEPTED` is its older spelling of it). */
const FOR_THE_BUYER: readonly unknown[] = ['RESOLVED_BUYER_FAVOUR', 'ACCEPTED'];

type Event = { event_type?: unknown; resource?: Record<string, unknown> };

const captureOfLinks = (resource: Record<string, unknown>): string | null => {
  const links = resource['links'] as { href?: unknown; rel?: unknown }[] | undefined;
  for (const link of links ?? []) {
    const found = typeof link.href === 'string' ? /\/captures\/([A-Z\d]{1,40})$/.exec(link.href) : null;
    if (found !== null) return found[1]!;
  }
  return null;
};

/** A verified event. Only the row holding that id moves, and what a refund means is read from PayPal itself. */
export async function applyPayPalEvent(env: Env, event: Event, now: number): Promise<void> {
  const resource = event.resource ?? {};
  const rowFor = (paymentId: string) => env.DB.prepare(`SELECT bounty_id FROM charges WHERE payment_intent = ? AND provider = 'paypal'`).bind(paymentId).first<{ bounty_id: string }>();
  const move = (from: 'paid' | 'disputed', to: 'paid' | 'disputed', capture: string) => env.DB.batch([
    pictureLine(env.DB, now, `b.id IN (SELECT bounty_id FROM charges WHERE payment_intent = ? AND provider = 'paypal' AND state = ?)`, [capture, from]),
    env.DB.prepare(`UPDATE charges SET state = ?, at = ? WHERE payment_intent = ? AND provider = 'paypal' AND state = ?`).bind(to, now, capture, from)
  ]);
  const disputed = ((resource['disputed_transactions'] as { seller_transaction_id?: unknown }[] | undefined) ?? [])
    .map(entry => entry.seller_transaction_id).filter((id): id is string => typeof id === 'string');
  if (event.event_type === 'CHECKOUT.ORDER.APPROVED' && typeof resource['id'] === 'string') {
    const row = await rowFor(resource['id']);
    if (row !== null) await finishOrder(env, row.bounty_id, now);
    return;
  }
  if (event.event_type === 'PAYMENT.CAPTURE.REFUNDED' || event.event_type === 'PAYMENT.CAPTURE.REVERSED') {
    const capture = event.event_type === 'PAYMENT.CAPTURE.REFUNDED' ? captureOfLinks(resource) : captureOfLinks(resource) ?? (typeof resource['id'] === 'string' ? resource['id'] : null);
    if (capture === null || await rowFor(capture) === null) return;
    const read = await paypal(env, 'GET', `/v2/payments/captures/${capture}`);
    if (returned(read.json)) await recordRefund(env, capture, 'paypal', now);
    return;
  }
  if (event.event_type === 'CUSTOMER.DISPUTE.CREATED') {
    for (const capture of disputed) await move('paid', 'disputed', capture);
    return;
  }
  if (event.event_type === 'CUSTOMER.DISPUTE.RESOLVED') {
    const outcome = (resource['dispute_outcome'] as { outcome_code?: unknown } | undefined)?.outcome_code;
    for (const capture of disputed) {
      if (await env.DB.prepare(`SELECT 1 AS yes FROM charges WHERE payment_intent = ? AND provider = 'paypal' AND state = 'disputed'`).bind(capture).first() === null) continue;
      const read = await paypal(env, 'GET', `/v2/payments/captures/${capture}`);
      if (read.status !== 200) throw new PayPalUnavailable(`PayPal answered ${read.status}`);
      // Part of the amount returned leaves it paid, as at Stripe. `NONE`: PayPal opened a newer dispute on the same payment.
      if (returned(read.json) || (FOR_THE_BUYER.includes(outcome) && read.json['status'] !== 'PARTIALLY_REFUNDED')) await recordRefund(env, capture, 'paypal', now);
      else if (outcome !== 'NONE') await move('disputed', 'paid', capture);
    }
  }
}
