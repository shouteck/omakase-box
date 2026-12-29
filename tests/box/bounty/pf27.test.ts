// PF27: the tool describes both halves. `describe` gives the solving half one line; `describe --solving` prints it
// whole; the instruction block always carries one solving line (BT109: taking needs no permission).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { lookBounty } from '../../../packages/box-bounty/index.js';
import { acceptOnly, mergeAndAccept } from './finish.js';
import { postedFixture, prHead, commitFor } from './github-fixture.js';
import { git, makeRepo, write } from './support.js';



// PF27: `accept` names the commit `look` showed; a pull request that moved since is refused until it is looked at again.
describe('a pull request that moved after it was collected', { timeout: 120000 }, () => {
  it('accept of the commit look showed writes nothing; look shows the new commit; accept then takes it', () => postedFixture(({ repo, bare, scratch, id, state, update }) => {
    const first = lookBounty(repo, id, 1);
    expect(first.solution.n).toBe(1);
    // The solver answers the review: a new commit on the same pull request.
    const solver = join(scratch, 'answer-review');
    git(repo, ['clone', '--quiet', bare, solver]);
    git(solver, ['fetch', '--quiet', 'origin', 'refs/pull/1/head']);
    git(solver, ['checkout', '--quiet', 'FETCH_HEAD']);
    write(solver, 'app.txt', 'fixed after review\n');
    git(solver, ['-c', 'user.name=solver', '-c', 'user.email=solver@test.invalid', 'commit', '-qam', 'answer the review']);
    const second = git(solver, ['rev-parse', 'HEAD']);
    git(solver, ['push', '--quiet', 'origin', 'HEAD:refs/pull/1/head']);
    update({ prs: state().prs.map(pr => pr.number === 1 ? { ...pr, head: { sha: second } } : pr) });
    const before = git(repo, ['rev-parse', 'HEAD']);
    expect(() => acceptOnly(repo, id, 1, { commit: first.solution.commit })).toThrow(expect.objectContaining({ reason: 'pull-request-moved', message: expect.stringContaining(`#1 is at ${second.slice(0, 7)}, not ${first.solution.commit.slice(0, 12)}; nothing was sent; next: omakase-box look ${id} 1`) }));
    expect(git(repo, ['rev-parse', 'HEAD'])).toBe(before);
    // The pull request's number shows the commit it holds now.
    const current = lookBounty(repo, id, 1);
    expect(current.solution).toMatchObject({ pr: 1, commit: second });
    const applied = mergeAndAccept(repo, id, 1, { commit: commitFor(repo, id, Number(1)) ?? '' });
    expect(applied.n).toBe(1);
    expect(readFileSync(join(repo, 'app.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe('fixed after review\n');
  }, { prAuthor: 'solver' }));
});
