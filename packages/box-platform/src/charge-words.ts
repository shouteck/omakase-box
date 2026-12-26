// Each state of pay on merge, in the board's and the tool's words. Facts: nobody is
// told to do anything by a reminder. Here on its own so payments.ts needs nothing of charge.ts.
export type ChargeState = 'looked' | 'charging' | 'not-counted' | 'owner-decides' | 'no-maximum' | 'refused-over-limit' | 'solver-not-ready' | 'solver-disconnected' | 'declined' | 'stripe-refused' | 'provider-refused' | 'owner-must-authenticate' | 'owner-paying' | 'paid' | 'refunded' | 'disputed';

export const CHARGE_WORDS: Record<Exclude<ChargeState, 'looked'>, string> = {
  charging: 'A charge has been started and has not finished.',
  'not-counted': 'Automatic payment does not run here: the solver is the poster.',
  'owner-decides': 'More than one solution was merged, so nothing was charged. The poster chooses.',
  'no-maximum': 'Automatic payment is off. Nothing was charged. The owner can pay the full reward with one click or by hand.',
  'refused-over-limit': 'The reward is above the most the owner lets one bounty be paid automatically. Nothing was charged. The reward stays the same: the owner can pay all of it with one click or by hand.',
  'solver-not-ready': 'Automatic payment is off for this bounty because the solver had no payout account connected and ready when the solution was accepted or merged. Once connected, the poster can pay from the bounty page, or record an outside payment. Nothing was charged.',
  'solver-disconnected': 'Automatic payment is off for this bounty because the solver had disconnected their Stripe account when the payment was due. Once connected again, the poster can pay from the bounty page, or record a payment by hand. Nothing was charged.',
  declined: 'The card was declined. Nothing was charged.',
  'stripe-refused': 'Stripe refused this charge for a reason other than the card. Nothing was charged.',
  'provider-refused': 'The payment provider refused this charge. No payment is confirmed. Use Checkout or pay by hand.',
  'owner-must-authenticate': 'The card asks its owner to authenticate. Nothing has been charged.',
  'owner-paying': 'The owner opened Stripe\'s page. Nothing has been charged yet.',
  paid: 'Stripe charged the owner\'s card and paid the solver\'s own account. Stripe\'s fee comes out of the reward.',
  refunded: 'Stripe records this payment as refunded.',
  disputed: 'The card\'s bank is disputing this payment. The dispute is on the solver\'s Stripe account.'
};

/** Where the owner's click went through PayPal, the words that differ. */
export const PAYPAL_WORDS: Partial<typeof CHARGE_WORDS> = {
  'solver-disconnected': 'The solver\'s PayPal account is no longer connected. Nothing was charged.',
  'stripe-refused': 'PayPal refused this payment. No payment is confirmed.',
  'provider-refused': 'PayPal refused this payment. No payment is confirmed. Use Checkout or pay by hand.',
  declined: 'PayPal declined the payment. Nothing was charged.',
  'owner-must-authenticate': 'PayPal has not confirmed a completed payment. The owner must finish payment; no automatic retry is made.',
  'owner-paying': 'PayPal has not confirmed a completed payment. The owner can continue on PayPal if requested.',
  paid: 'PayPal took the payment from the owner and paid the solver\'s own account. PayPal\'s fee comes out of the reward.',
  refunded: 'PayPal records this payment as refunded or reversed.',
  disputed: 'The payer is disputing this payment. The dispute is on the solver\'s PayPal account.'
};

/** `pull`: the one pull request an `owner-decides` row names, when only the poster can say it is a solution. */
export function chargeWords(state: string, provider: string | null, pull?: number | null): string | null {
  if (!Object.hasOwn(CHARGE_WORDS, state)) return null;
  if (state === 'owner-decides' && pull != null) return `#${pull} was not merged on GitHub itself, so nothing was charged. The poster decides.`;
  const key = state as keyof typeof CHARGE_WORDS;
  return (provider === 'paypal' ? PAYPAL_WORDS[key] : undefined) ?? CHARGE_WORDS[key] ?? null;
}
