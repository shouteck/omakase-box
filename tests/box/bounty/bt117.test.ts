// BT117 — GitHub is the only record two copies of a project share: no ref carries notes between them.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { acceptBounty, applyBounty, closeBounty, loadRecord, lookBounty, postBounty, renderHelp, renderStatus, statusDocument, previewPost } from '../../../packages/box-bounty/index.js';
import { readFormat, renderFormat } from '../../../packages/box-bounty/format.js';
import { fixture, headOfPull, postedFixture, refused, sharedFixture, type GithubFixture, unpostedFixture } from './github-fixture.js';
import { git, readRecordRaw, runRoot, writeRecordRaw, unfinishedId } from './support.js';

// A second computer: its own clone and owner settings.
function otherCopy(world: GithubFixture) {
  git(world.bare, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  const repo = join(runRoot('bt117-other'), 'repo');
  execFileSync('git', ['-c', `safe.directory=${world.bare}`, 'clone', '-q', '--no-local', world.bare, repo], { stdio: 'pipe' });
  git(repo, ['remote', 'set-url', 'origin', 'git@github.com:owner/project.git']);
  const settings = join(runRoot('bt117-settings'), 'settings');
  mkdirSync(settings, { recursive: true });
  writeFileSync(join(settings, 'settings.json'), JSON.stringify({ kind: 'box-owner-settings', repositories: {} }));
  const on = <T>(action: () => T): T => {
    const before = process.env.BOX_BOUNTY_SETTINGS_DIR;
    process.env.BOX_BOUNTY_SETTINGS_DIR = settings;
    try { return action(); } finally { process.env.BOX_BOUNTY_SETTINGS_DIR = before; }
  };
  return { repo, on };
}

function traceGit(action: () => void): string {
  const file = join(runRoot('bt117-trace'), 'git-trace.log');
  const before = process.env.GIT_TRACE;
  process.env.GIT_TRACE = file;
  try { action(); } finally {
    if (before === undefined) delete process.env.GIT_TRACE; else process.env.GIT_TRACE = before;
  }
  return readFileSync(file, 'utf8');
}

const listed = (repo: string): string[] =>
  (statusDocument(repo, {}, () => {})['bounties'] as { id: string }[]).map(row => row.id);

const solver = { prAuthor: 'solver1' };

describe('BT117: two copies of one project', { timeout: 180000 }, () => {
  it('post on A; B lists, looks and accepts; A shows it accepted and refuses to apply another', () => postedFixture(world => {
    const b = otherCopy(world);
    const commit = headOfPull(world, 1)!;
    b.on(() => {
      expect(listed(b.repo)).toContain(world.id);
      expect(lookBounty(b.repo, world.id, 1).solution.commit).toBe(commit);
      acceptBounty(b.repo, world.id, 1, commit);
    });
    world.pr('solver2', { 'other.txt': 'other\n' });
    expect(renderStatus(world.repo, { id: world.id })).toContain('accepted');
    refused(() => applyBounty(world.repo, world.id, 2, { commit: headOfPull(world, 2)! }), 'already-accepted');
  }, solver));

  it('post on A; B closes it; A shows it ended and sends nothing', () => postedFixture(world => {
    const b = otherCopy(world);
    b.on(() => expect(closeBounty(b.repo, world.id, 'not wanted').outcome).toBe('rejected'));
    const comments = world.state().comments.length;
    expect(renderStatus(world.repo)).toContain('no open bounties');
    expect(loadRecord(world.repo, world.id).stage).toBe('withdrawn');
    closeBounty(world.repo, world.id);
    expect(world.state().comments).toHaveLength(comments);
  }, solver));

  it('a copy with a bounty of its own also lists the one posted elsewhere', () => postedFixture(world => {
    const b = otherCopy(world);
    b.on(() => {
      const own = post(b.repo, otherTask('Second task'));
      expect(listed(b.repo).sort()).toEqual([own, world.id].sort());
    });
  }, solver));

  it('a reward another account edited refuses a merge without --reward on the copy that posted it', () => postedFixture(world => {
    const issue = world.state().issues[0]!;
    const read = readFormat(issue.body);
    if (read.kind !== 'present') throw new Error('the fixture issue has no format block');
    const body = issue.body.slice(0, read.start) + renderFormat({ ...read.value, reward: { amount: 25, currency: 'USD' } });
    world.update({ issues: [{ ...issue, body, editedBy: ['collaborator'] }] });
    const head = git(world.repo, ['rev-parse', 'HEAD']);
    refused(() => applyBounty(world.repo, world.id, 1, { commit: headOfPull(world, 1)! }), 'reward-edited');
    expect(git(world.repo, ['rev-parse', 'HEAD'])).toBe(head);
    expect(world.state().comments).toEqual([]);
  }, { ...solver, reward: 5 }));
});

const post = (repo: string, taskPath = join(repo, 'TASK.md')): string => {
  const result = postBounty({ root: repo, taskPath, reward: '1' });
  if (result.outcome !== 'posted') throw new Error(result.outcome);
  return result.record.id;
};
const otherTask = (name: string): string => {
  const path = join(runRoot('bt117-task'), 'TASK.md');
  writeFileSync(path, `${name}\n`);
  return path;
};

describe('BT117: no command touches a ref of shared notes', { timeout: 180000 }, () => {
  it('post, look, status, accept, apply and close', () => {
    for (const end of ['apply', 'close'] as const) {
      const world = sharedFixture(undefined, undefined, 0, false);
      world.run(() => {
        const trace = traceGit(() => {
          const id = post(world.repo);
          world.pr('solver1', {}, `box-bounty/${id}`, `box-bounty/${id}`);
          lookBounty(world.repo, id, 1);
          renderStatus(world.repo);
          statusDocument(world.repo, {}, () => {});
          const commit = headOfPull(world, 1)!;
          if (end === 'apply') { acceptBounty(world.repo, id, 1, commit); applyBounty(world.repo, id, 1, { commit }); }
          else closeBounty(world.repo, id, 'not wanted');
        });
        expect(trace).toContain('git');
        expect(trace).not.toContain('box-bounty-records');
        for (const at of [world.repo, world.bare]) expect(git(at, ['for-each-ref', 'refs/box-bounty-records', 'refs/box-bounty-records-origin'])).toBe('');
      });
    }
  });

  // A preview reads the repository's public commits as a post does, so it fetches; it sends nothing and keeps no ref.
  it('a preview and help never push, and leave no ref', () => postedFixture(world => {
    const refs = git(world.repo, ['for-each-ref']);
    const trace = traceGit(() => {
      previewPost({ root: world.repo, taskPath: otherTask('Another task'), reward: '1' });
      renderHelp();
    });
    expect(trace).not.toMatch(/git push\b/);
    expect(git(world.repo, ['for-each-ref'])).toBe(refs);
  }));

  it('a post leaves the worktree and the branches as they were', () => unpostedFixture(({ repo }) => {
    const before = [git(repo, ['status', '--porcelain']), git(repo, ['branch', '--list'])];
    post(repo);
    expect([git(repo, ['status', '--porcelain']), git(repo, ['branch', '--list'])]).toEqual(before);
  }));

});

describe('BT117: posting again after a stop makes no second issue', { timeout: 180000 }, () => {
  it('a stop between the branch push and the issue', () => unpostedFixture(({ repo, bare, state, update }) => {
    update({ fail: '/issues', failWritesOnly: true });
    expect(() => post(repo)).toThrow();
    expect(git(bare, ['for-each-ref', 'refs/heads/box-bounty'])).not.toBe('');
    expect(state().issues).toEqual([]);
    update({ fail: undefined });
    expect(postBounty({ root: repo, taskPath: join(repo, 'TASK.md'), reward: '1' }).outcome).toBe('finished');
    expect(state().issues).toHaveLength(1);
  }));

  it('a stop between the issue and the record', () => unpostedFixture(({ repo, state, update }) => {
    update({ loseIssueResponse: true });
    refused(() => post(repo), 'github-post-incomplete');
    expect(state().issues).toHaveLength(1);
    expect(loadRecord(repo, unfinishedId(repo)!).github!.issue).toBeNull();
    expect(postBounty({ root: repo, taskPath: join(repo, 'TASK.md'), reward: '1' }).outcome).toBe('finished');
    expect(state().issues).toHaveLength(1);
  }));
});
