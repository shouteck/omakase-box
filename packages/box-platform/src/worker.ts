// The deployed form: Cloudflare Workers Free, static assets and D1
// The owner deploys it (DEPLOY.md); nothing here needs an account to build.
import { handle } from './api.js';
import { settleCharges } from './charge.js';
import { freePages } from './free-page.js';
import { settlePayPal } from './paypal-pay.js';
import { makePictures } from './picture.js';
import type { Env } from './github.js';
import { refresh } from './refresh.js';

// One run spends this little and runs every minute (wrangler.toml): Workers Free allows 10 ms of CPU.
// PF8's numbers read from Cloudflare are in waves/PF8.md.
const SLICE = { tickReads: 6 };

export default {
  fetch: (request: Request, env: Env, context: { waitUntil(work: Promise<unknown>): void }): Promise<Response> => handle(request, { ...env, ...SLICE, defer: work => context.waitUntil(work) }),
  scheduled: async (event: { readonly scheduledTime?: number } | undefined, env: Env): Promise<void> => {
    // The minute the run was due, not the moment it started: a start a little early would find nothing a minute old.
    const due = event?.scheduledTime;
    await refresh({ ...env, ...SLICE, ...(due === undefined ? {} : { now: () => due }) });
    await settleCharges(env);
    await settlePayPal(env);
    await freePages(env);
    // Last: a picture waits for everything else.
    await makePictures(env);
  }
};
