import { describe, expect, it } from 'vitest';
// The bounty page's side card, one row per state of the design's table (s3-spec.md, 3c). It reads the answer only.
import { sideState } from '../../packages/box-platform/components/side-state.js';

const AT = '2026-12-25T00:00:00.000Z';
const merged5000 = { number: 5000, state: 'merged', login: 'solver-a', methods: [] };
const merged5001 = { number: 5001, state: 'merged', login: 'solver-b', methods: [] };
const bounty = (approval: unknown = null) => ({ poster: 'poster-0', accepted: null, approval, solutions: [{ number: 5000, state: 'merged' }, { number: 5001, state: 'open' }] });
const payment = (over: Record<string, unknown> = {}) => ({ state: 'owed', owed: { to: 'solver-a', amount: 45, since: AT }, recorded_paid: null, solver_says: null, charge: null, ...over });
const view = (role: 'owner' | 'payee' | 'other', over: Record<string, unknown> = {}, pay: Record<string, unknown> = {}) => ({
  viewer: role === 'owner' ? 'poster-0' : role === 'payee' ? 'solver-a' : 'someone', role,
  payees: [merged5000], payment: payment(pay), payee_ready: false, ...over,
});

describe('the side card reads one state from the answer', () => {
  it.each([
    ['open, no answer yet', null, 'open', { label: 'Reward', sub: 'Paid when a solution is accepted.' }],
    ['no reward', view('other'), 'none', {}],
    ['not approved yet', view('owner'), 'pending', { label: 'Reward', sub: 'Not promised until poster-0 approves it.' }],
    ['owed, owner', view('owner'), 'owe', { label: 'You owe solver-a', sub: 'Solution #5000 was accepted.' }],
    ['several merged, owner', view('owner', { payees: [merged5000, merged5001] }, { state: 'owner-decides', owed: { to: null, to_one_of: ['solver-a', 'solver-b'], amount: 45, since: AT } }), 'owe-several', { label: 'You owe one solver', sub: '#5000 and #5001 were merged. Choose one.' }],
    ['owed, others', view('other'), 'owed', { label: 'Owed to solver-a', sub: 'Solution #5000 was accepted.' }],
    ['several merged, others', view('other', { payees: [merged5000, merged5001] }, { state: 'owner-decides', owed: { to: null, to_one_of: ['solver-a', 'solver-b'], amount: 45, since: AT } }), 'owed-several', { label: 'Owed to one solver', sub: 'poster-0 chooses between #5000 and #5001.' }],
    ['owed, solver who can receive', view('payee', { payee_ready: true }), 'owed', { label: "You're owed", sub: 'Solution #5000 was accepted.' }],
    ['owed, solver who cannot receive', view('payee'), 'owed-unpayable', { label: "You're owed", sub: 'Add a way to get paid.' }],
    ['paid by Stripe, others', view('other', {}, { recorded_paid: { source: 'stripe', at: AT } }), 'paid', { label: 'Paid to solver-a', sub: '25 December, through Stripe.' }],
    ['paid by Stripe, solver', view('payee', {}, { recorded_paid: { source: 'stripe', at: AT } }), 'paid', { label: 'Paid to you', sub: '25 December, through Stripe.' }],
    ['confirmed, others', view('other', {}, { recorded_paid: { source: 'by-hand', at: AT }, solver_says: { word: 'received', by: 'solver-a' } }), 'confirmed', { label: 'Paid to solver-a', sub: 'solver-a confirmed it arrived.' }],
    ['marked by hand, owner', view('owner', {}, { recorded_paid: { source: 'by-hand', at: AT } }), 'marked-owner', { label: 'Marked as paid', sub: 'Waiting for solver-a to confirm it arrived.' }],
    ['marked by hand, solver', view('payee', {}, { recorded_paid: { source: 'by-hand', at: AT } }), 'marked-solver', { label: 'Marked as paid', sub: 'Did it arrive?' }],
    ['marked by hand, others', view('other', {}, { recorded_paid: { source: 'by-hand', at: AT } }), 'marked', { label: 'Marked as paid', sub: "solver-a hasn't confirmed it yet." }],
    ['solver says not arrived, others', view('other', {}, { recorded_paid: { source: 'by-hand', at: AT }, solver_says: { word: 'not-received', by: 'solver-a' } }), 'not-arrived', { label: 'Marked as paid', sub: "solver-a says it hasn't arrived." }],
    ['solver says not arrived, solver', view('payee', {}, { recorded_paid: { source: 'by-hand', at: AT }, solver_says: { word: 'not-received', by: 'solver-a' } }), 'not-arrived-solver', { label: 'Marked as paid', sub: "You said it hasn't arrived." }],
    ['accepted but not merged, others', { ...view('other'), payees: [] }, 'owed', { label: 'Owed to solver-a', sub: 'Solution #5001 was accepted.' }, { accepted: { pull_request: 5001, commit: 'abc', author: 'poster-0', at: '2026-12-25T00:00:00.000Z' } }],
    ['closed, nothing accepted', view('other', {}, { owed: null, state: 'closed-none' }), 'closed', { label: 'Reward', sub: 'Closed. Nothing is owed.' }],
  ])('%s', (_name, answer, kind, words, extra: Record<string, unknown> = {}) => {
    const state = _name.startsWith('closed') ? 'closed-none' : 'open';
    const amount = kind === 'none' ? 0 : 45;
    const side = sideState(answer, { ...bounty(kind === 'pending' ? { state: 'pending' } : null), ...extra }, amount, state);
    expect(side.kind).toBe(kind);
    expect(side).toMatchObject(words);
  });
});
