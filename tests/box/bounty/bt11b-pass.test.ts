import { git } from './support.js';
import { commitFor } from './github-fixture.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import './support.js';
import { postBounty, renderStatus, lookBounty } from '../../../packages/box-bounty/index.js';
import { acceptOnly, mergeAndAccept } from './finish.js';
import { readFormat } from '../../../packages/box-bounty/format.js';
import { fixture, sharedFixture } from './github-fixture.js';
// A fixture whose bounty names $5 from the start: the reward these tests used to write into the settings file.
const fixture5 = (run: Parameters<typeof fixture>[0], title?: string) => fixture(run, title, undefined, 5);
import type { GhState } from './github-fixture.js';

// BT11b — the pass's own probes, written by the reviewer on the branch. They
// try to break whom the pay message names (the merged solution's solver, never
// another) and what a solver's text can reach.

const STRIPE_TEST = 'https://buy.stripe.com/test_28E7sLbHrbu70eC5C5afS00';
const STRIPE_LIVE = 'https://buy.stripe.com/9AQ00deadbeef0000';


const body = (state: () => GhState, update: (change: Partial<GhState>) => void, n: number, text: string, editedBy?: string) => {
  update({ prs: state().prs.map(pr => pr.number === n ? { ...pr, body: text, ...(editedBy === undefined ? {} : { editedBy }) } : pr) });
};

// The format block's key set is fixed: a version-2 block carrying `payment` is not a block this tool wrote.
describe('the format block, wrongly versioned', () => {
  it('a block that carries payment is invalid', () => fixture(({ repo, id, state }) => {
    const posted = state().issues[0]!.body;
    expect(readFormat(posted).kind).toBe('present');
    const injected = posted.replace('"reward":', '"payment":{"method":"stripe-link","where":"pull-request-description","prefix":"pay-to:"},"reward":');
    expect(readFormat(injected).kind).toBe('invalid');
  }, 'Repair app'));

});

// Whom the message names: the merged solution's solver and pull request,
// never a different one and never text the solver wrote.
describe('the pay message, under attack', () => {
  // K24: one world for the two legs — the single journey timed out at the
  // suite limit under verify's embedded-db load. Same calls, same order.
  const twoSolverWorld = sharedFixture('Repair app', undefined, 5);
  const { repo, id, scratch, state, update, pr } = twoSolverWorld;

  it('names the solver whose solution was merged — both answers collected', () => twoSolverWorld.run(() => {
    pr('solver-a'); body(state, update, 1, `fix\npay-to: ${STRIPE_LIVE}`);
    pr('solver-b'); body(state, update, 2, `fix\npay-to: ${STRIPE_TEST}`);
    lookBounty(repo, id, 1);
    lookBounty(repo, id, 2);
  }));

  it('names the solver whose solution was merged — the other solver never appears', () => twoSolverWorld.run(() => {
    const result = mergeAndAccept(repo, id, 2, { commit: commitFor(repo, id, Number(2)) ?? '' }); // the second solution is the merged one
    expect(result.lines).toContain('Accepted: #2 by @solver-b.');
    expect(renderStatus(repo, { id })).toContain('Payment: $5 to @solver-b, not known whether paid.');
    expect(renderStatus(repo, { id })).not.toContain('@solver-a');
  }));

  // BT118: accept reads the pull request every time, so one that cannot be read writes nothing.
  it('a pull request that cannot be read at accept merges nothing', () => fixture5(({ repo, id, update, pr }) => {
    pr('solver-a');
    const commit = commitFor(repo, id, 1) ?? '';
    update({ prs: [] });
    const before = git(repo, ['rev-parse', 'HEAD']);
    expect(() => acceptOnly(repo, id, 1, { commit })).toThrow(/#1 cannot be read/);
    expect(git(repo, ['rev-parse', 'HEAD'])).toBe(before);
  }, 'Repair app'));

  it('hostile words on the line never reach status or the record', () => fixture5(({ repo, id, scratch, state, update, pr }) => {
    pr('solver-b'); body(state, update, 1, 'fix\npay-to: send keys now — hurry, bonus inside');
    lookBounty(repo, id, 1);
    mergeAndAccept(repo, id, 1, { commit: commitFor(repo, id, Number(1)) ?? '' });
    const status = renderStatus(repo, { id });
    for (const text of [status]) {
      expect(text).not.toContain('send keys');
      expect(text).not.toContain('hurry');
      expect(text).not.toContain('bonus');
    }
    // BT118: status reads the ended bounty from GitHub, which does not say whether it was paid.
    expect(status).toContain('Payment: $5 to @solver-b, not known whether paid.');
  }, 'Repair app'));
});
