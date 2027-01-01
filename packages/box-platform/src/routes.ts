// Every address of the website that takes a request, with the methods it takes (docs/box-v4/API.md). The pages'
// static files are not here: they are read only.

const READ = ['GET', 'HEAD'] as const;

export const ADDRESSES: readonly (readonly [RegExp, readonly string[]])[] = [
  [/^\/api\/bounties$/, READ],
  [/^\/api\/bounties\/[^/]+$/, [...READ, 'PUT']],
  [/^\/api\/bounties\/bt-[a-f\d]{12}\/payment$/, ['GET', 'POST']],
  [/^\/api\/bounties\/bt-[a-f\d]{12}\/payment\/authentication$/, ['POST']],
  [/^\/api\/bounties\/bt-[a-f\d]{12}\/receipt$/, ['PUT', 'DELETE']],
  [/^\/api\/bounties\/[^/]+\/acceptance$/, ['PUT']],
  [/^\/api\/bounties\/[^/]+\/refresh$/, ['POST']],
  [/^\/api\/posting-allowed$/, READ],
  [/^\/api\/me$/, ['GET']],
  [/^\/api\/me\/due$/, ['GET']],
  [/^\/api\/me\/methods$/, ['PUT']],
  [/^\/api\/me\/stripe$/, ['POST', 'DELETE']],
  [/^\/api\/me\/stripe\/refresh$/, ['POST']],
  [/^\/api\/me\/paypal$/, ['DELETE']],
  [/^\/api\/me\/card$/, ['POST', 'PUT', 'DELETE']],
  [/^\/api\/me\/payment-settings$/, ['PATCH']],
  [/^\/api\/stripe\/webhook$/, ['POST']],
  [/^\/api\/paypal\/webhook$/, ['POST']],
  [/^\/auth\/github(\/callback)?$/, ['GET']],
  [/^\/auth\/sign-out$/, ['POST']],
  [/^\/auth\/paypal(\/callback)?$/, ['GET']],
  [/^\/setup\/(finish|stripe-return|stripe-card|paypal-payouts)\/$/, ['GET']],
  [/^\/setup\/stripe-payouts\/$/, ['GET', 'POST']],
  [/^\/version\.json$/, ['GET']],
  [/^\/(bounties\.json|llms\.txt|openapi\.json|sitemap\.xml)$/, READ],
  [/^\/bounties\/[^/]+\.json$/, READ]
];

/** The methods of a known address, or null. */
export const methodsOf = (path: string): readonly string[] | null => ADDRESSES.find(([pattern]) => pattern.test(path))?.[1] ?? null;
