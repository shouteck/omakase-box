// The owner's click on the saved card (Stripe only). It shares the claim with the scheduled run, so the two can never both charge.
import { chargeStripe, closeStripePage, decidePay, payFacts, SETTLED, STALE_CLAIM_MS, STILL_OPEN, type Replacing } from './charge.js';
import { endedWords, type ChargeState } from './charge-words.js';
import type { Env } from './github.js';
import { releaseOrder } from './paypal-pay.js';
import { stripeOn } from './stripe.js';

export type OwnerPayAnswer = { state: 'paid' | 'coming' | 'declined' | 'confirm' | 'refused'; message: string };
type Held = { state: ChargeState; provider: string | null; payment_intent: string | null; at: number; account_id: string | null; amount: number | null };

const refuse = (message: string): OwnerPayAnswer => ({ state: 'refused', message });
const COMING: OwnerPayAnswer = { state: 'coming', message: 'On its way. Nothing more was charged.' };
const PAID: OwnerPayAnswer = { state: 'paid', message: 'Already paid. Nothing was charged.' };
const settled = (state: string): OwnerPayAnswer => { const ended = endedWords(state); return ended === null ? PAID : refuse(`${ended} Nothing was charged.`); };
const heldOf = (env: Env, id: string): Promise<Held | null> =>
  env.DB.prepare('SELECT state, provider, payment_intent, at, account_id, amount FROM charges WHERE bounty_id = ?').bind(id).first<Held>();

/**
 * The owner's click. Its amount must be the reward the board holds (decidePay, as the one-click page uses it).
 * A page the owner opened and left does not block the card: a Stripe page is closed first, a PayPal order is finished or
 * read first. Then the same claim as the run takes the bounty, and the answer is what the claim says.
 */
export async function payFromSavedCard(env: Env, id: string, posterId: number, amount: number, now: number): Promise<OwnerPayAnswer> {
  if (!stripeOn(env)) return refuse('Stripe is not set up here. Nothing was charged.');
  const card = await env.DB.prepare(`SELECT s.customer_id, s.payment_method FROM bounties b LEFT JOIN pay_settings s ON s.github_id = b.poster_id WHERE b.id = ? AND b.poster_id = ?`)
    .bind(id, posterId).first<{ customer_id: string | null; payment_method: string | null }>();
  if (card === null) return refuse('This bounty is not on Omakase Box. Nothing was charged.');
  if (card.customer_id === null || card.payment_method === null) return refuse('There is no saved card. Nothing was charged. Next: save a card on this page.');
  const held = await heldOf(env, id);
  if (held !== null && (SETTLED as readonly string[]).includes(held.state)) return settled(held.state);
  if (held?.state === 'charging' && now - held.at < STALE_CLAIM_MS) return COMING;
  if (held?.state === 'owner-must-authenticate') return { state: 'confirm', message: 'Finish on Stripe to confirm. Nothing more was charged.' };
  if (await env.DB.prepare("SELECT 1 FROM receipts WHERE bounty_id = ? AND says = 'received'").bind(id).first() !== null) return refuse('The solver has confirmed they got paid. Nothing was charged.');
  const found = await payFacts(env, id, amount);
  if (found === null) return refuse('This bounty is not on Omakase Box. Nothing was charged.');
  // A charge that stopped long ago is the claim's to take over, so it is not a refusal here.
  const decision = decidePay({ ...found.facts, state: held?.state === 'charging' ? null : found.facts.state });
  if (decision.act === 'refuse') return refuse(decision.words);
  const { pull, account } = decision;
  let replacing: Replacing = null;
  if (held?.state === 'owner-paying' && held.payment_intent === null) {
    // A page nobody got to open: Stripe or PayPal refused to make it. It is replaced once it is as old as a stale claim, never sooner.
    if (now - held.at < STALE_CLAIM_MS) return COMING;
    replacing = { intent: null, provider: held.provider === 'paypal' ? 'paypal' : null };
  } else if (held?.state === 'owner-paying' && held.provider === null && held.payment_intent?.startsWith('cs_') === true) {
    const page = await closeStripePage(env, id, now);
    if (page === 'paid') return PAID;
    if (page === 'failed') return refuse(STILL_OPEN);
    replacing = { intent: held.payment_intent, provider: null };
  } else if (held?.state === 'owner-paying' && held.provider === 'paypal' && held.payment_intent !== null) {
    const order = await releaseOrder(env, id, { payment_intent: held.payment_intent, account_id: held.account_id, amount: held.amount }, now);
    if (order === 'paid') return PAID;
    if (order === 'coming') return COMING;
    replacing = { intent: held.payment_intent, provider: 'paypal' };
  } else if (held?.state === 'owner-paying') {
    return COMING; // A page of a shape this click does not know is left alone.
  }
  const outcome = await chargeStripe(env, id, decision.amount, { act: 'charge', pull, account, card: { payment_method: card.payment_method, customer: card.customer_id, limit: null } }, held?.at ?? null, now, 'owner', true, replacing);
  if (outcome === 'busy') {
    // Another click or the run took the bounty between the read and the claim: what it left decides the answer.
    const again = await heldOf(env, id);
    if (again?.state === 'charging') return COMING;
    if (again !== null && (SETTLED as readonly string[]).includes(again.state)) return settled(again.state);
    return refuse('This payment just changed. Nothing was charged. Next: reload the page.');
  }
  if (outcome === 'not-sent') return refuse('Stripe could not be reached. Nothing was charged. Next: try again.');
  if (outcome === 'paid') return { state: 'paid', message: `Paid $${decision.amount} to ${pull.author} from the saved card.` };
  if (outcome === 'refunded') return refuse('This payment just changed. Nothing was charged. Next: reload the page.');
  if (outcome === 'disputed') return refuse(`${endedWords(outcome)} Nothing was charged.`);
  if (outcome === 'declined') return { state: 'declined', message: 'The card was declined. Nothing was charged. Next: replace the card on this page; the same card is not tried again.' };
  if (outcome === 'stripe-refused') return refuse('Stripe refused this payment. Nothing was charged.');
  if (outcome === 'owner-must-authenticate') return { state: 'confirm', message: 'The card asks its owner to authenticate. Finish on Stripe. Nothing more was charged.' };
  if (outcome === 'solver-disconnected' || outcome === 'solver-not-ready') return refuse(`${pull.author} can't receive through Stripe right now. Nothing was charged.`);
  return COMING;
}
