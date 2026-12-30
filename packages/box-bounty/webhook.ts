// The project's webhook: it tells the website about pull requests, so the website reads a bounty when something happened.
// `post` adds it and `close` removes it with the last open bounty. GitHub lets only an admin of the project see or change
// webhooks. Neither command depends on it: what GitHub does not allow or answer is left, and nothing is said.
import { boardAddress } from './board.js';
import { BountyRefused } from './errors.js';
import { api, isObject, pages } from './gh.js';

/** The hook's address, or null: no website is set, or its address is not https. */
const hookAddress = (): string | null => boardAddress().startsWith('https:') ? `${boardAddress()}/api/github/webhook` : null;

const hooksTo = (root: string, repository: string, url: string): Record<string, unknown>[] => pages(root, `repos/${repository}/hooks`)
  .filter(isObject).filter(hook => isObject(hook['config']) && hook['config']['url'] === url);

/** `has`: whether the project is known to have the hook. `line`: what `post` says when it added it. */
export interface Webhook { readonly has: boolean; readonly line: string | null }

/** Adds the hook if the project has none with this address; one that is there, switched off or not, is left. Null: no hook address. */
export function addWebhook(root: string, repository: string): Webhook | null {
  const url = hookAddress();
  if (url === null) return null;
  try {
    if (hooksTo(root, repository, url).length > 0) return { has: true, line: null };
    api(root, `repos/${repository}/hooks`, { name: 'web', active: true, events: ['pull_request'], config: { url, content_type: 'json' } });
    return { has: true, line: `Webhook added to ${repository}: it tells Omakase Box about pull requests.` };
  } catch (error) {
    if (!(error instanceof BountyRefused)) throw error;
    return { has: false, line: null };
  }
}

/** Removes the hook when no bounty but the one just closed is open. The line `close` adds, or null. */
export function removeWebhook(root: string, repository: string, closed: number | null): string | null {
  const url = hookAddress();
  if (url === null) return null;
  try {
    const open = pages(root, `repos/${repository}/issues?state=open&labels=box-bounty`).filter(isObject)
      .filter(issue => issue['pull_request'] === undefined && issue['number'] !== closed);
    if (open.length > 0) return null;
    const hooks = hooksTo(root, repository, url);
    for (const hook of hooks) api(root, `repos/${repository}/hooks/${Number(hook['id'])}`, {}, 'DELETE');
    return hooks.length > 0 ? `Webhook removed from ${repository}.` : null;
  } catch (error) {
    if (!(error instanceof BountyRefused)) throw error;
    return null;
  }
}
