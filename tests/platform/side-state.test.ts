import { describe, expect, it } from 'vitest';
// The bounty page's side card, one row per state of the design's table (s3-spec.md, 3c). It reads the answer only.
import { chipFor, sideState } from '../../packages/box-platform/components/side-state.js';

const AT = '2026-12-25T00:00:00.000Z';
const merged5000 = { number: 5000, state: 'merged', login: 'solver-a', methods: [] };
const bounty = () => ({ poster: 'poster-0', accepted: { pull_request: 5000 } as { pull_request: number } | null, solutions: [{ number: 5000, state: 'merged' }, { number: 5001, state: 'open' }] });
const payment = (over: Record<string, unknown> = {}) => ({ state: 'owed', owed: { to: 'solver-a', amount: 45, since: AT }, recorded_paid: null, solver_says: null, charge: null, ...over });
const view = (role: 'owner' | 'payee' | 'other', over: Record<string, unknown> = {}, pay: Record<string, unknown> = {}) => ({
  viewer: role === 'owner' ? 'poster-0' : role === 'payee' ? 'solver-a' : 'someone', role,
  payees: [merged5000], payment: payment(pay), payee_ready: false, ...over,
});

describe('the side card reads one state from the answer', () => {
  it.each([
    ['open, no answer yet', null, 'open', { label: 'Reward', sub: 'For the solution that is accepted.' }],
    ['no reward', view('other'), 'none', {}],
    ['owed, owner', view('owner'), 'owe', { label: 'You owe solver-a', sub: 'Solution #5000 was accepted.' }],
    ['several merged, none accepted, owner', view('owner', { payees: [] }, { state: 'nothing-owed', owed: null }), 'open', { label: 'Reward', sub: 'For the solution that is accepted.' }, { accepted: null }],
    ['owed, others', view('other'), 'owed', { label: 'Owed to solver-a', sub: 'Solution #5000 was accepted.' }],
    ['several merged, none accepted, others', view('other', { payees: [] }, { state: 'nothing-owed', owed: null }), 'open', { label: 'Reward', sub: 'For the solution that is accepted.' }, { accepted: null }],
    ['owed, solver who can receive', view('payee', { payee_ready: true }), 'owed', { label: "You're owed", sub: 'Solution #5000 was accepted.' }],
    ['owed, solver who cannot receive', view('payee'), 'owed-unpayable', { label: "You're owed", sub: 'Add a way to get paid.' }],
    ['paid by Stripe, others', view('other', {}, { recorded_paid: { source: 'stripe', at: AT } }), 'paid', { label: 'Paid to solver-a', sub: '25 December, through Stripe.' }],
    ['paid by Stripe, solver', view('payee', {}, { recorded_paid: { source: 'stripe', at: AT } }), 'paid', { label: 'Paid to you', sub: '25 December, through Stripe.' }],
    ['confirmed, others', view('other', {}, { recorded_paid: { source: 'by-hand', at: AT }, solver_says: { word: 'received', by: 'solver-a' } }), 'confirmed', { label: 'Paid to solver-a', sub: 'solver-a confirmed it arrived.' }],
    ['paid without a provider, owner', view('owner', {}, { recorded_paid: { source: 'board', at: AT } }), 'confirmed', { label: 'Paid to solver-a', sub: 'solver-a confirmed it arrived.' }],
    ['paid without a provider, solver', view('payee', {}, { recorded_paid: { source: 'board', at: AT } }), 'confirmed', { label: 'Paid to you', sub: 'You confirmed it arrived.' }],
    ['accepted but not merged, others', { ...view('other'), payees: [] }, 'owed', { label: 'Owed to solver-a', sub: 'Solution #5001 was accepted.' }, { accepted: { pull_request: 5001, commit: 'abc', author: 'poster-0', at: '2026-12-25T00:00:00.000Z' } }],
    ['closed, nothing accepted', view('other', {}, { owed: null, state: 'closed-none' }), 'closed', { label: 'Reward', sub: 'Closed. Nothing is owed.' }],
  ])('%s', (_name, answer, kind, words, extra: Record<string, unknown> = {}) => {
    const state = _name.startsWith('closed') ? 'closed-none' : 'open';
    const amount = kind === 'none' ? 0 : 45;
    const side = sideState(answer, { ...bounty(), ...extra }, amount, state);
    expect(side.kind).toBe(kind);
    expect(side).toMatchObject(words);
  });
});

describe("a bounty's label", () => {
  it.each([
    ['open', 'Open', 'green'], ['owe', 'Payment due', 'blue'], ['owed', 'Payment due', 'blue'], ['owed-unpayable', 'Payment due', 'blue'],
    ['paid', 'Paid', 'green'], ['confirmed', 'Paid', 'green'], ['disputed', 'Disputed', ''], ['closed', 'Closed', '']
  ])('%s is %s', (kind, text, tone) => { expect(chipFor(kind)).toEqual({ text, tone }); });
});
