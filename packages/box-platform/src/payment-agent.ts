import { payeeFacts } from './charge.js';
import type { Env } from './github.js';
import { parseStored, publicOnly } from './methods.js';
import { setupLinks } from './payment-setup.js';

export async function owedNow(env: Env, id: string, origin = '') {
  const bounty = await env.DB.prepare('SELECT amount, repository, issue_number, poster_id FROM bounties WHERE id = ? AND gone_at IS NULL').bind(id).first<{ amount: number; repository: string; issue_number: number; poster_id: number | null }>();
  if (bounty === null || bounty.amount <= 0) return null;
  const { landed, recorded } = await payeeFacts(env, id);
  const settled = await env.DB.prepare(`SELECT 1 FROM charges WHERE bounty_id = ? AND state IN ('paid', 'refunded', 'disputed')`).bind(id).first();
  if (recorded || settled !== null || landed.length === 0 || landed[0]!.confirm === true) return null;
  const authors = [...new Set(landed.map(pull => pull.author))];
  const payees = await Promise.all(authors.map(async login => {
    const all = parseStored((await env.DB.prepare('SELECT kind, value, chain, visibility FROM methods WHERE login = ? COLLATE NOCASE ORDER BY position').bind(login).all()).results);
    return { login, methods: publicOnly(all), methods_more: all.filter(method => method.visibility !== 'everyone').length };
  }));
  return { state: authors.length === 1 ? 'owed' : 'owner-decides', amount: bounty.amount, currency: 'USD', payees,
    payout_setup_urls: { stripe: setupLinks(origin, id).stripe_payouts } };
}
