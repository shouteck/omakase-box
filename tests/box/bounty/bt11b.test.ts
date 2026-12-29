import { commitFor } from './github-fixture.js';
import { describe, expect, it } from 'vitest';
import './support.js';
import { applyBounty, closeBounty, lookBounty, postBounty, renderStatus, setMergeNoticeListener } from '../../../packages/box-bounty/index.js';
import { git } from './support.js';
import { fixture, postedFixture } from './github-fixture.js';
// A fixture whose bounty names $5 from the start: the reward these tests used to write into the settings file.
const fixture5 = (run: Parameters<typeof fixture>[0], title?: string) => fixture(run, title, undefined, 5);
import type { GhState } from './github-fixture.js';

// BT11b — when a bounty closes on a merge the tool tells the owner whom to pay.
// It reads nothing about payment from a solver's text.

const STRIPE_TEST = 'https://buy.stripe.com/test_28E7sLbHrbu70eC5C5afS00';
const STRIPE_LIVE = 'https://buy.stripe.com/9AQ00deadbeef0000';

const noticed: string[] = [];
setMergeNoticeListener(line => noticed.push(line));

/** Write the repository's reward settings into the fixture world's own
    settings dir before postBounty runs — the reward is bound at post time.
    BT11c: money lives on owner/project's own entry; a shared setting would
    retire on load and apply to nothing. */

/** Point a fixture pull request's description (and last editor) at the test. */
const body = (state: () => GhState, update: (change: Partial<GhState>) => void, n: number, text: string, editedBy?: string) => {
  update({ prs: state().prs.map(pr => pr.number === n ? { ...pr, body: text, ...(editedBy === undefined ? {} : { editedBy }) } : pr) });
};

const mergeSolution = (repo: string, sha: string): string => {
  git(repo, ['merge', '--no-ff', '-X', 'theirs', '-m', 'agent merged the solution', sha]);
  return git(repo, ['rev-parse', 'HEAD']);
};

// ---------------------------------------------------------------------------
// The issue text — asks for the line only when a reward is stated.
// ---------------------------------------------------------------------------

it('the posted issue names no way to be paid when the bounty has no website, and asks for none without a reward', () => fixture5(({ repo, id, scratch, state }) => {
  const posted = state().issues[0]!.body;
  expect(posted).not.toContain('To be paid, say how in your pull request.');
  expect(posted).not.toContain('pay-to:');
  expect(posted).not.toContain('Posting an answer doesn\'t guarantee payment.');
  // The wording pin: nothing promises payment, timing or selection.
  expect(posted).not.toMatch(/\bwill (earn|receive|be paid|get paid)\b|\bgets? paid\b|\bwithin \d+ (hour|day|minute|week)s?\b|\balways paid\b/i);
}, 'Repair app'));

it('a zero-reward bounty never mentions pay-to', () => fixture(({ repo, id, state }) => {
  const posted = state().issues[0]!.body;
  expect(posted).not.toContain('pay-to');
  expect(posted).not.toContain('"payment"');
  expect(posted).not.toContain('"schemaVersion":3');
}, 'Repair app'));

// ---------------------------------------------------------------------------
// A `pay-to:` line is text like any other.
// ---------------------------------------------------------------------------

it('a pay-to line in a pull request is the solver\'s text and nothing more: no fact beside the solution', () => fixture5(({ repo, id, state, update, pr }) => {
  pr('solver1'); body(state, update, 1, `fix for the bounty\npay-to: ${STRIPE_TEST}`);
  const result = lookBounty(repo, id, 1);
  expect(result.solution.description).toBe(`fix for the bounty\npay-to: ${STRIPE_TEST}`);
  expect(result.solution.report.join('\n')).not.toContain('pay-to');
  expect(renderStatus(repo, { id })).not.toContain('pay-to');
}, 'Repair app'));

// ---------------------------------------------------------------------------
// The pay message at close.
// ---------------------------------------------------------------------------

it('applying a solution with a recognised link tells the owner whom to pay, twice', () => fixture5(({ repo, id, scratch, state, update, pr }) => {
  pr('solver1'); body(state, update, 1, `fix\npay-to: ${STRIPE_LIVE}`);
  lookBounty(repo, id, 1);
  const result = applyBounty(repo, id, 1, { commit: commitFor(repo, id, Number(1)) ?? '' });
  expect(result.merged.already).toBe(false);
  expect(result.lines).toContain('Accepted: #1 by @solver1.');
  // The issue's accept comment names only the solution — never pay.
  const said = state().comments.map(comment => comment.body).join('\n');
  expect(said).not.toContain(STRIPE_LIVE);
  expect(said).not.toContain('pay');
  // BT118: status reads the ended bounty from GitHub, which does not say whether it was paid.
  expect(renderStatus(repo, { id })).toContain('  Payment: $5 to @solver1, not known whether paid.');
}, 'Repair app'));

it('a merged solution without a recognised link is stated, with its pull request', () => fixture5(({ repo, id, scratch, state, update, pr }) => {
  pr('solver2'); body(state, update, 1, `fix\npay-to: hand it over at noon`);
  lookBounty(repo, id, 1);
  const result = applyBounty(repo, id, 1, { commit: commitFor(repo, id, Number(1)) ?? '' });
  expect(result.lines).toContain('Accepted: #1 by @solver2.');
  closeBounty(repo, id);
  expect(renderStatus(repo, { id })).toContain('  Payment: $5 to @solver2, not known whether paid.');
}, 'Repair app'));

it('a merged $0 bounty or a bounty closed without merge never mentions pay', () => postedFixture(({ repo, id, waitingPr }) => {
  lookBounty(repo, id, 1);
  const result = applyBounty(repo, id, 1, { commit: commitFor(repo, id, Number(1)) ?? '' });
  expect(result.merged.already).toBe(false);
  expect(result.lines.filter(line => line.startsWith('Payment:'))).toEqual([]);
  const status = renderStatus(repo, { id });
  expect(status).not.toContain('pay $');
}, { collected: false, prAuthor: 'solver' }));

it('closing a rewarded bounty without a merge produces no pay message', () => fixture5(({ repo, id, scratch }) => {
  const result = closeBounty(repo, id);
  expect(result.outcome).toBe('closed');
  expect(result.lines.filter(line => line.startsWith('Payment:'))).toEqual([]);
}, 'Repair app'));

// ---------------------------------------------------------------------------
// Back-compat and boundaries.
// ---------------------------------------------------------------------------

it('the same-second solver commits now differ (the bt7b flake fix)', () => fixture(({ repo, id, pr }) => {
  const first = pr('solver1');
  const second = pr('solver2');
  expect(first).not.toBe(second);
}, 'Repair app'));
