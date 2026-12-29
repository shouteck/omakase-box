import { describe, expect, it } from 'vitest';
import * as bounty from '../../../packages/box-bounty/index.js';
import { postedFixture } from './github-fixture.js';
import { git, write } from './support.js';
import { join } from 'node:path';
import { acceptOnly } from './finish.js';

describe('PF6 moved-head next step', () => {
  it('look reads the head as it is now; accept of the head shown before refuses and merges nothing', () => postedFixture(({ repo, bare, scratch, id, state, update }) => {
    const first = bounty.lookBounty(repo, id, 1);
    const solver = join(scratch, 'pf6-review');
    git(repo, ['clone', '--quiet', bare, solver]);
    git(solver, ['fetch', '--quiet', 'origin', 'refs/pull/1/head']);
    git(solver, ['checkout', '--quiet', 'FETCH_HEAD']);
    write(solver, 'app.txt', 'updated after review\n');
    git(solver, ['-c', 'user.name=solver', '-c', 'user.email=solver@test.invalid', 'commit', '-qam', 'update solution']);
    const second = git(solver, ['rev-parse', 'HEAD']);
    git(solver, ['push', '--quiet', 'origin', 'HEAD:refs/pull/1/head']);
    update({ prs: state().prs.map(pr => pr.number === 1 ? { ...pr, head: { sha: second } } : pr) });
    bounty.renderStatus(repo, { id });
    expect(bounty.lookBounty(repo, id, 1).solution.commit).toBe(second);
    const before = git(repo, ['rev-parse', 'HEAD']);
    expect(() => acceptOnly(repo, id, 1, { commit: first.solution.commit })).toThrow(expect.objectContaining({ reason: 'pull-request-moved' }));
    expect(git(repo, ['rev-parse', 'HEAD'])).toBe(before);
  }));
});
