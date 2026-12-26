// The answers the pay window is shown in its browser tests: one payment view per state of the window, as the server words it.
import { NOW } from './support.js';

const since = new Date(NOW - 86400000).toISOString();
export const TITLE = 'Fix the login redirect';
export const way = (kind: string, value: string, extra: object = {}) => ({ kind, value, link: ['paypal', 'stripe', 'github-sponsors'].includes(kind), ...extra });
export const WISE = way('wise-email', 'sam@example.com');
export const SPONSOR = way('github-sponsors', 'https://github.com/sponsors/sam');
export const WALLET = way('wallet', '0x3a9f4c2b8e1d7f0a9c3b5e6d4a2f1e0b71c4', { chain: 'Base' });
export const WALLET2 = way('wallet', '7Np4rT2kVbQx9mWfL3sHd8cJy6uZa1eG', { chain: 'Solana' });
export const PAYPAL = way('paypal', 'https://paypal.me/sam');
export const STRIPE_LINK = way('stripe', 'https://buy.stripe.com/sam');
export const person = (login: string, methods: object[] = [WISE, SPONSOR], extra: object = {}) => ({ login, number: 12, state: 'merged', url: `https://github.com/acme/app/pull/12`, methods, next: null, ...extra });
export const CARD = { label: 'visa ending 4242', saved: true, declined: false };
export const NO_CARD = { label: null, saved: false, declined: false };
export const DECLINED = { label: 'visa ending 4242', saved: true, declined: true };

export const view = (over: Record<string, unknown> = {}) => ({
  viewer: 'example-mara', role: 'owner', title: TITLE, payee: 'sam', payees: [person('sam')], on_merge: false, payee_ready: null,
  payment: { state: 'owed', owed: { to: 'sam', amount: 5, since, fact: 'pull request #12 merged', source: 'github' }, recorded_paid: null, solver_says: null, charge: null },
  recorded: null, owner_only_hidden: false, receipt: null, can_answer: false, can_remove: false, source: 'posted', amount: 5, reward_changed: null,
  can_authenticate: false, paypal_action_url: null, needs: 'pay', declined_by: null, can_pay: true, can_pay_paypal: true, pay_note: null, card: CARD, ...over
});
/** Nobody accepted yet and two solutions: the owner chooses. */
export const choosing = (over: Record<string, unknown> = {}) => view({
  payee: null, card: null, can_pay: false, can_pay_paypal: false, payment: { state: 'owner-decides', owed: { to: null, amount: 5, since }, recorded_paid: null, charge: null },
  payees: [person('sam', [WISE], { can_pay: true, can_pay_paypal: false }), person('kim', [SPONSOR], { number: 14, state: 'open', can_pay: false, can_pay_paypal: false })], ...over
});
