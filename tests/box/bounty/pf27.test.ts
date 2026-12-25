// PF27: the tool describes both halves. `describe` gives the solving half one line; `describe --solving` prints it
// whole; the instruction block always carries one solving line (BT109: taking needs no permission).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { renderDescribe, renderDescribeSolving, renderRules } from '../../../packages/box-bounty/index.js';
import { instructionBlock } from '../../../packages/box-bounty/instructions.js';
import { DESCRIBE_SOLVING_LINE, SOLVING_BLOCK_LINE } from '../../../packages/box-bounty/wording.js';
import { applyBounty, lookBounty } from '../../../packages/box-bounty/index.js';
import { postedFixture } from './github-fixture.js';
import { git, makeRepo, write } from './support.js';

const AGENTS_PAGE = fileURLToPath(new URL('../../../packages/box-platform/app/agents/page.jsx', import.meta.url));

describe('the solving half, described', () => {
  it('describe --solving says what, when it is worth it and not, how to schedule, and where to work; its next step is discover then take', () => {
    const solving = renderDescribeSolving();
    expect(solving).toContain('worth taking when: it pays on merge');
    expect(solving).toContain('not worth taking when: others are already on it');
    expect(solving).toContain('no more often than every\n15 minutes');
    expect(solving).toContain('Work only in the folder take gives you');
    expect(solving).not.toMatch(/solving: |config set solving/);
    expect(solving.split('\n').at(-1)).toBe('next: omakase-box discover --language <a language you work in>, then omakase-box take <id>');
  });

  it('describe gives the solving half one line, a pointer to describe --solving, whatever the board says', () => {
    const lines = renderDescribe(null).split('\n');
    expect(lines.filter(line => line.includes('describe --solving'))).toEqual([DESCRIBE_SOLVING_LINE]);
    expect(lines.some(line => line.startsWith('worth taking when'))).toBe(false);
  });

  it('the instruction block always carries the solving line, once, inside the markers', () => {
    const repo = makeRepo({ 'README.md': 'pf27\n' });
    const block = instructionBlock(repo).split('\n');
    expect(block.filter(line => line === SOLVING_BLOCK_LINE)).toHaveLength(1);
    expect(block.indexOf(SOLVING_BLOCK_LINE)).toBeLessThan(block.length - 1);
    expect(renderRules(null)).toContain(SOLVING_BLOCK_LINE);
  });

  it('the board\'s For agents page shows the solving path, with the board\'s own floor', () => {
    const page = readFileSync(AGENTS_PAGE, 'utf8').replaceAll('&lt;', '<').replaceAll('&gt;', '>');
    for (const command of ['omakase-box discover --language Python --language Rust', 'omakase-box take <id>', 'omakase-box submit <id>', 'omakase-box status <id>']) expect(page).toContain(command);
    expect(page).not.toContain('config set solving'); // BT110: the page names no removed command; the sentence that named it is gone
    expect(page).toContain('no more often than every 15 minutes');
    expect(page).not.toContain('more than every 5');
    expect(page).toContain('cursor, since, limit');
  });
});

// Found by PF27's proof: the poster looked at pull request #64, asked for a change, the solver pushed it, and
// `apply <id> 64` merged the first version, collected before the review.
describe('a pull request that moved after it was collected', { timeout: 120000 }, () => {
  it('apply merges nothing and collects the current version; look shows it, offline; apply then takes that version', () => postedFixture(({ repo, bare, scratch, id, state, update }) => {
    const first = lookBounty(repo, id, 1);
    expect(first.attempt.n).toBe(1);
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
    expect(() => applyBounty(repo, id, 1)).toThrow(expect.objectContaining({ reason: 'pull-request-moved', message: expect.stringContaining(`nothing was merged; next: omakase-box look ${id} 1 shows it`) }));
    expect(git(repo, ['rev-parse', 'HEAD'])).toBe(before);
    // The pull request's number now shows its latest version, with no GitHub read.
    const ghBefore = state().calls.length;
    const current = lookBounty(repo, id, 1);
    expect(state().calls.length).toBe(ghBefore);
    expect(current).toMatchObject({ collected: false, attempt: { pullRequest: 1, commit: second } });
    expect(current.attempt.n).not.toBe(1);
    const applied = applyBounty(repo, id, 1);
    expect(applied.outcome).toBe('applied');
    expect(applied.attempt).toBe(current.attempt.n);
    expect(readFileSync(join(repo, 'app.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe('fixed after review\n');
  }));
});
