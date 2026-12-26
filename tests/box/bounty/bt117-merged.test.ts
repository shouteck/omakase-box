// BT117 — merges are read from GitHub. A merged solution (the merge commit is not the head) is accepted when it is the only
// one; one whose head is the merge commit may be merged and waits for the poster; a head the posted commit contains, and the
// poster's own pull request, are never solutions. Against the GitHub stand-in.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  acceptBounty, applyBounty, closeBounty, loadRecord, postBounty, renderStatus, statusDocument
} from '../../../packages/box-bounty/index.js';
import { readFormat } from '../../../packages/box-bounty/format.js';
import { fixture, headOfPull, refused, type GithubFixture } from './github-fixture.js';
import { git, runRoot } from './support.js';

const tipOf = (g: GithubFixture) => git(g.bare, ['rev-parse', `refs/heads/box-bounty/${g.id}`]);
const onBare = (g: GithubFixture, args: readonly string[]) => git(g.bare, ['-c', 'user.name=maintainer', '-c', 'user.email=maintainer@test.invalid', ...args]);

function markMerged(g: GithubFixture, n: number, mergeCommit: string): void {
  g.update({ prs: g.state().prs.map(pr => pr.number === n ? { ...pr, merged: true, merged_at: '2026-12-25T10:00:00Z', state: 'closed', merge_commit_sha: mergeCommit } : pr) });
}

// (a) GitHub's merge commit on the bounty branch is not the head; (b) it is the head.
function mergeA(g: GithubFixture, n: number): void {
  const sha = headOfPull(g, n)!;
  const merged = onBare(g, ['commit-tree', `${sha}^{tree}`, '-p', tipOf(g), '-p', sha, '-m', 'Merge pull request']);
  onBare(g, ['update-ref', `refs/heads/box-bounty/${g.id}`, merged]);
  markMerged(g, n, merged);
}
function mergeB(g: GithubFixture, n: number): void {
  onBare(g, ['update-ref', `refs/heads/box-bounty/${g.id}`, headOfPull(g, n)!]);
  markMerged(g, n, headOfPull(g, n)!);
}

const solve = (g: GithubFixture, author: string, file = `${author}.txt`) => g.pr(author, { [file]: `${author}\n` });
const posted = (run: (g: GithubFixture) => void, reward = 0) => () => fixture(g => { postBounty(g.repo, g.id, 'github'); run(g); }, undefined, undefined, undefined, undefined, reward);
const entry = (g: GithubFixture) => (statusDocument(g.repo, { id: g.id }, () => {})['bounties'] as { next: string | null; notAccepted: { n: number; state: string }[] }[])[0]!;
const texts = (g: GithubFixture) => [renderStatus(g.repo), renderStatus(g.repo, { id: g.id })];
const writes = (g: GithubFixture) => ({ comments: g.state().comments.length, body: g.state().issues[0]!.body, state: g.state().issues[0]!.state, tip: tipOf(g) });
const message = (action: () => unknown): string => { try { action(); } catch (error) { return (error as Error).message; } return 'no error'; };
const short = (g: GithubFixture, n: number) => headOfPull(g, n)!.slice(0, 12);

describe('BT117: the rule table', { timeout: 180000 }, () => {
  it('one merged solution is accepted', posted(g => {
    solve(g, 'solver1'); mergeA(g, 1);
    for (const text of texts(g)) expect(text).toContain('accepted: #1 by');
    expect(renderStatus(g.repo, { id: g.id })).toContain(', merged on GitHub');
    expect(entry(g)).toMatchObject({ notAccepted: [], next: `omakase-box close ${g.id}` });
    expect(closeBounty(g.repo, g.id).record.stage).toBe('applied');
  }));

  it('one that may be merged is named and waits; accept takes it', posted(g => {
    solve(g, 'solver1'); mergeB(g, 1);
    for (const text of texts(g)) {
      expect(text).toContain('#1 may be merged; accept it if it is the solution');
      expect(text).toContain(`omakase-box accept ${g.id} 1 ${short(g, 1)}`);
      expect(text).not.toContain('accepted: #1');
    }
    expect(entry(g)).toMatchObject({ notAccepted: [{ n: 1, state: 'may-be-merged' }], next: `omakase-box accept ${g.id} 1 ${short(g, 1)}` });
    const before = writes(g);
    refused(() => closeBounty(g.repo, g.id), 'merged-unchosen');
    const words = message(() => closeBounty(g.repo, g.id));
    expect(words).toContain(`omakase-box accept ${g.id} 1 ${short(g, 1)}`);
    expect(words).toContain(`omakase-box close ${g.id} --reason`);
    expect(writes(g)).toEqual(before);
    expect(acceptBounty(g.repo, g.id, 1, headOfPull(g, 1)!).posted).toBe(true);
    expect(closeBounty(g.repo, g.id).record.stage).toBe('applied');
  }));

  it('with only one that may be merged, a reason closes the bounty with nobody accepted', posted(g => {
    solve(g, 'solver1'); mergeB(g, 1);
    expect(closeBounty(g.repo, g.id, 'not the fix').outcome).toBe('rejected');
    const block = readFormat(g.state().issues[0]!.body);
    expect(block.kind === 'present' && JSON.stringify(block.value)).not.toContain('solver1');
    expect(g.state().issues[0]!.state).toBe('closed');
  }));

  it('with only one that may be merged, another solution can be accepted', posted(g => {
    solve(g, 'solver1'); solve(g, 'solver2'); mergeB(g, 1);
    expect(acceptBounty(g.repo, g.id, 2, headOfPull(g, 2)!).posted).toBe(true);
    for (const text of texts(g)) expect(text).toContain('accepted: #2 by');
  }));

  it('several that may be merged: named, a reason closes', posted(g => {
    solve(g, 'solver1'); solve(g, 'solver2'); mergeB(g, 1); mergeB(g, 2);
    for (const text of texts(g)) expect(text).toContain('#1, #2 are merged');
    expect(entry(g)).toMatchObject({ next: `omakase-box accept ${g.id} <number> <commit>` });
    refused(() => closeBounty(g.repo, g.id), 'merged-unchosen');
    expect(closeBounty(g.repo, g.id, 'neither').outcome).toBe('rejected');
  }));

  it('a merged one beside one that may be: close refuses both ways, another solution is refused', posted(g => {
    solve(g, 'solver1'); solve(g, 'solver2'); solve(g, 'solver3'); mergeA(g, 1); mergeB(g, 2);
    for (const text of texts(g)) expect(text).toContain('#1, #2 are merged');
    expect(entry(g).notAccepted.map(row => row.state)).toEqual(['merged', 'may-be-merged']);
    const before = writes(g);
    refused(() => closeBounty(g.repo, g.id), 'merged-unchosen');
    refused(() => closeBounty(g.repo, g.id, 'neither'), 'merged-unchosen');
    refused(() => acceptBounty(g.repo, g.id, 3, headOfPull(g, 3)!), 'already-accepted');
    expect(writes(g)).toEqual(before);
    expect(acceptBounty(g.repo, g.id, 2, headOfPull(g, 2)!).posted).toBe(true);
    expect(closeBounty(g.repo, g.id).record.stage).toBe('applied');
  }));

  it('a head the posted commit contains is no solution, merged either way', posted(g => {
    const contained = loadRecord(g.repo, g.id).github!.commit;
    for (const [n, mergeCommit] of [[1, 'f'.repeat(40)], [2, contained]] as const) {
      solve(g, `solver${n}`);
      g.update({ prs: g.state().prs.map(pr => pr.number === n ? { ...pr, head: { sha: contained } } : pr) });
      markMerged(g, n, mergeCommit);
    }
    for (const text of texts(g)) expect(text).not.toMatch(/accepted: #|may be merged|are merged|in main/);
    expect(entry(g).notAccepted).toEqual([]);
    expect(closeBounty(g.repo, g.id, 'not wanted').outcome).toBe('rejected');
  }));

  it('the poster\'s own merged pull request is no solution', posted(g => {
    solve(g, 'owner'); mergeA(g, 1);
    for (const text of texts(g)) expect(text).not.toMatch(/accepted: #|may be merged|is merged/);
    expect(entry(g).notAccepted).toEqual([]);
    expect(closeBounty(g.repo, g.id, 'did it myself').outcome).toBe('rejected');
  }));

  it('an open solution merged by hand into this copy\'s branch is named, and nothing changes by itself', posted(g => {
    const sha = solve(g, 'solver1');
    git(g.repo, ['fetch', '-q', g.bare, sha]);
    git(g.repo, ['-c', 'user.name=poster', '-c', 'user.email=poster@test.invalid', 'merge', '-q', '--no-ff', '-m', 'by hand', sha]);
    const before = writes(g);
    for (const text of texts(g)) {
      expect(text).toContain('#1 is in main, not accepted');
      expect(text).toContain(`omakase-box accept ${g.id} 1 ${sha.slice(0, 12)}`);
    }
    expect(entry(g).notAccepted).toMatchObject([{ n: 1, state: 'in-main' }]);
    expect(writes(g)).toEqual(before);
    expect(loadRecord(g.repo, g.id).stage).toBe('posted');
  }));
});

describe('BT117: accepted on the posting copy, merged on GitHub, closed on another', { timeout: 180000 }, () => {
  const ending = (g: GithubFixture) => {
    const block = readFormat(g.state().issues[0]!.body);
    if (block.kind !== 'present') throw new Error('no format block');
    return JSON.stringify(block.value).replaceAll(g.id, 'ID').replaceAll(/[a-f\d]{40}/g, 'SHA').replaceAll(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'AT');
  };
  const accepted = (g: GithubFixture) => { solve(g, 'solver1'); acceptBounty(g.repo, g.id, 1, headOfPull(g, 1)!); mergeA(g, 1); };

  it('B shows it accepted and merged, and its close writes what A\'s would; A then shows it ended and sends nothing', () => {
    let fromA = '';
    posted(g => { accepted(g); closeBounty(g.repo, g.id); fromA = ending(g); }, 25)();
    posted(g => {
      accepted(g);
      git(g.bare, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
      const repo = join(runRoot('bt117-other'), 'repo');
      execFileSync('git', ['-c', `safe.directory=${g.bare}`, 'clone', '-q', '--no-local', g.bare, repo], { stdio: 'pipe' });
      git(repo, ['remote', 'set-url', 'origin', 'git@github.com:owner/project.git']);
      const settings = join(runRoot('bt117-settings'), 'settings');
      mkdirSync(settings, { recursive: true });
      writeFileSync(join(settings, 'settings.json'), JSON.stringify({ kind: 'box-owner-settings', repositories: {} }));
      const own = process.env.BOX_BOUNTY_SETTINGS_DIR;
      process.env.BOX_BOUNTY_SETTINGS_DIR = settings;
      try {
        const seen = renderStatus(repo, { id: g.id });
        expect(seen).toContain('accepted: #1 by');
        expect(seen).toContain(', merged on GitHub');
        expect(loadRecord(repo, g.id).stage).toBe('posted');
        const closed = closeBounty(repo, g.id);
        expect(closed.record.stage).toBe('applied');
        expect(closed.record.github!.pay).toMatchObject({ solver: 'solver1' });
      } finally { process.env.BOX_BOUNTY_SETTINGS_DIR = own; }
      expect(ending(g)).toBe(fromA);
      expect(fromA).toContain('"state":{"kind":"closed-merged","pullRequest":1');
      const before = writes(g);
      console.log(renderStatus(g.repo));
      expect(renderStatus(g.repo)).toContain('no open bounties');
      expect(loadRecord(g.repo, g.id).stage).toBe('applied');
      closeBounty(g.repo, g.id);
      expect(writes(g)).toEqual(before);
    }, 25)();
  });
});

describe('BT117: a read GitHub does not answer inside a command', { timeout: 600000 }, () => {
  // The reads a command makes before its first write.
  const reads = (g: GithubFixture) => {
    const calls = g.state().calls.filter(args => args[0] === 'api');
    const first = calls.findIndex(args => !args.includes('graphql') && args.some(arg => ['POST', 'PATCH', 'DELETE'].includes(arg)));
    return [...new Set(calls.slice(0, first).map(args => args.find(arg => arg === 'user' || arg === 'graphql' || arg.startsWith('repos/'))!.split('?')[0]!))];
  };
  const commands: [string, (g: GithubFixture) => void, (g: GithubFixture) => void][] = [
    ['accept', g => { solve(g, 'solver1'); }, g => { acceptBounty(g.repo, g.id, 1, headOfPull(g, 1)!); }],
    ['apply', g => { solve(g, 'solver1'); }, g => { applyBounty(g.repo, g.id, 1, { commit: headOfPull(g, 1)! }); }],
    ['close', g => { solve(g, 'solver1'); mergeA(g, 1); }, g => { closeBounty(g.repo, g.id); }]
  ];

  it.each(commands)('%s: each read in turn writes nothing and names why', (_name, prepare, command) => {
    let asked: string[] = [];
    posted(g => { prepare(g); g.update({ calls: [] }); command(g); asked = reads(g); })();
    expect(asked.length).toBeGreaterThan(0);
    const went: string[] = [];
    for (const read of asked) posted(g => {
      prepare(g);
      const before = [writes(g), git(g.repo, ['rev-parse', 'HEAD'])];
      g.update({ fail: read, calls: [] });
      try { command(g); went.push(read); }
      catch (error) { expect((error as { reason?: string }).reason, read).toMatch(/^[a-z]+(-[a-z]+)+$/); }
      g.update({ fail: undefined });
      if (!went.includes(read)) expect([writes(g), git(g.repo, ['rev-parse', 'HEAD'])], read).toEqual(before);
    })();
    expect(went).toEqual([]);
  });
});
