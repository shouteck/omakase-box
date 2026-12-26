import type { Env } from './github.js';

export const SETUP_KINDS = ['stripe-card', 'stripe-payouts', 'paypal-payouts'] as const;
export type SetupKind = typeof SETUP_KINDS[number];
export const setupLinks = (origin: string, bounty?: string) => {
  const suffix = bounty === undefined ? '' : `?bounty=${encodeURIComponent(bounty)}`;
  return {
    stripe_card: `${origin}/setup/stripe-card/${suffix}`,
    stripe_payouts: `${origin}/setup/stripe-payouts/${suffix}`,
    paypal_payouts: `${origin}/setup/paypal-payouts/${suffix}`
  };
};
export function paymentSetup(origin: string, role: 'poster' | 'solver', bounty?: string) {
  const links = setupLinks(origin, bounty);
  return role === 'poster'
    ? { role, links: { stripe: links.stripe_card }, consent: 'omakase approve <id> $<amount> on merge', plain_approval: 'omakase approve <id> $<amount>', accept: bounty === undefined ? 'omakase accept <id> #<pull request> <commit>' : `omakase accept ${bounty} #<pull request> <commit>`, note: 'After GitHub sign-in, a human saves a card, which lets them pay from the bounty\'s page, and turns on automatic payment if they want it, up to their maximum per bounty. The poster accepts one solution, and its author is owed the full reward; merging a solution counts as accepting it. Only the exact on merge approval comment authorizes automatic payment for an imported bounty. Bounties posted with the tool need no approval comment once automatic payment is on. Manual and Checkout remain available.' }
    : { role, links: { stripe: links.stripe_payouts, paypal: links.paypal_payouts }, note: 'A human connects a payout account once after GitHub sign-in. A ready Stripe account can receive automatic payment. A connected PayPal account receives a one-click payment the owner approves.' };
}

export async function paymentSetupFacts(env: Env, origin: string, role: 'poster' | 'solver', bounty?: string) {
  const base = paymentSetup(origin, role, bounty);
  if (role !== 'poster') return base;
  return base;
}
