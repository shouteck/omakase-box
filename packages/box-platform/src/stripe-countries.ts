// Here on its own, importing nothing, so the pages can read it.

/**
 * Where a solver's Stripe account can be: K46's refusals and PF18's run, an account and a charge in each.
 * Stripe's own list also has India and Indonesia, in preview, and five countries through Paystack; none is offered here.
 */
export const STRIPE_COUNTRIES = ['AE', 'AT', 'AU', 'BE', 'BG', 'BR', 'CA', 'CH', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GB', 'GI', 'GR', 'HK', 'HR', 'HU', 'IE', 'IT', 'JP', 'LI', 'LT', 'LU', 'LV', 'MT', 'MX', 'MY', 'NL', 'NO', 'NZ', 'PL', 'PT', 'RO', 'SE', 'SG', 'SI', 'SK', 'TH', 'US'] as const;
export const countryName = (code: string): string => { try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code; } catch { return code; } };
