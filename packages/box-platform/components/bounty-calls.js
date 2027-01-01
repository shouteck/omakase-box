// The addresses and requests the pages use for one bounty (docs/box-v4/API.md).
export const bountyAddress = (id, rest = '') => `/api/bounties/${encodeURIComponent(id)}${rest}`;
export const sendJson = (method, body) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const METHOD_OF = { pay: 'stripe', 'pay-paypal': 'paypal' };
/** The address and request of a step at a provider: `pay` (Stripe's page), `pay-paypal`, or `authenticate`. */
export const stepCall = (id, step) => (step === 'authenticate'
  ? [bountyAddress(id, '/payment/authentication'), sendJson('POST', {})]
  : [bountyAddress(id, '/payment'), sendJson('POST', { method: METHOD_OF[step] })]);
