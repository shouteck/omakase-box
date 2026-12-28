export const SETUP_KINDS = ['stripe-card', 'stripe-payouts', 'paypal-payouts'] as const;
export const setupLinks = (origin: string, bounty?: string) => {
  const suffix = bounty === undefined ? '' : `?bounty=${encodeURIComponent(bounty)}`;
  return {
    stripe_card: `${origin}/setup/stripe-card/${suffix}`,
    stripe_payouts: `${origin}/setup/stripe-payouts/${suffix}`,
    paypal_payouts: `${origin}/setup/paypal-payouts/${suffix}`
  };
};
