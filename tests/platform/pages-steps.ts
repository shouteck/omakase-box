import type { Page, Request, Route } from '@playwright/test';

const PAY = /\/api\/bounties\/[^/]+\/payment(\/authentication)?$/;
const NAMES: Record<string, string> = { stripe: 'pay', paypal: 'pay-paypal', saved_card: 'pay-saved' };

/** Which step of the poster's a request is: `pay`, `pay-paypal`, `pay-saved` or `authenticate`. The read of the payment is none. */
export function stepName(request: Request): string | null {
  const found = PAY.exec(new URL(request.url()).pathname);
  if (!found || request.method() !== 'POST') return null;
  return found[1] ? 'authenticate' : NAMES[(request.postDataJSON() as { method: string }).method] ?? null;
}
/** The step's body without the word that chose the way. */
export function stepBody(request: Request): unknown {
  const { method, ...rest } = request.postDataJSON() as { method?: string };
  return rest;
}
/** Answers these steps in the test's place; the read of the payment, and every other step, go where they did. */
export const onStep = (page: Page, names: string | string[], handler: (route: Route) => unknown) =>
  page.route(PAY, route => ([names].flat().includes(stepName(route.request()) ?? '') ? handler(route) : route.fallback()));
