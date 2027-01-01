// Every error answer of the website, in one form (RFC 9457), and the one table of its types. Programs go by `type`;
// `detail` is the sentence a person reads. /mcp (JSON-RPC) and the two providers' webhooks have their own forms.

export const PROBLEM_TYPE = 'application/problem+json';
const BASE = 'https://omakasebox.dev/problems/';

/** name: [status, title]. */
export const PROBLEMS = {
  'invalid-request': [400, 'The request is not valid'],
  'not-signed-in': [401, 'Not signed in'],
  'not-allowed': [403, 'Not allowed to this account'],
  'foreign-page': [403, 'Not from this site\'s own page'],
  'not-found': [404, 'Not found'],
  'method-not-allowed': [405, 'Method not allowed'],
  'conflict': [409, 'The state does not allow it'],
  'already-open': [409, 'The task is already open'],
  'above-maximum': [409, 'Above the poster\'s maximum'],
  'no-saved-card': [409, 'No saved card'],
  'not-set-up': [409, 'Not set up'],
  'payment-refused': [409, 'The payment step was refused'],
  'too-large': [413, 'The request is too large'],
  'unsupported-media-type': [415, 'Unsupported media type'],
  'too-many-requests': [429, 'Too many requests'],
  'not-finished': [503, 'The call could not finish'],
  'github-unavailable': [503, 'GitHub could not be read'],
  'provider-unavailable': [503, 'The payment provider could not be reached'],
  'not-built': [503, 'Not built']
} as const;

export type Problem = keyof typeof PROBLEMS;

/** `members`: what a reader of this error needs besides the sentence. */
export function problem(name: Problem, detail: string, members: Readonly<Record<string, unknown>> = {}, headers: Readonly<Record<string, string>> = {}): Response {
  const [status, title] = PROBLEMS[name];
  return new Response(JSON.stringify({ type: `${BASE}${name}`, title, status, detail, ...members }), {
    status,
    headers: { 'content-type': PROBLEM_TYPE, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers }
  });
}
