import { createBounty } from './owner-settings.js';
// BT117 — GitHub is the only record two copies of a project share: no ref carries notes between them.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  acceptBounty, applyBounty, closeBounty, loadRecord, lookBounty, postBounty, renderHelp, renderStatus, statusDocument
} from '../../../packages/box-bounty/index.js';
import { readFormat, renderFormat } from '../../../packages/box-bounty/format.js';
import { fixture, headOfPull, postedFixture, refused, sharedFixture, type GithubFixture } from './github-fixture.js';
import { git, readRecordRaw, runRoot, writeRecordRaw } from './support.js';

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
      const own = createBounty({ repoPath: b.repo, taskPath: join(world.repo, 'TASK.md'), title: 'Second task' });
      expect(listed(b.repo).sort()).toEqual([own.id, world.id].sort());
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

describe('BT117: no command touches a ref of shared notes', { timeout: 180000 }, () => {
  it('post, look, status, accept, apply and close', () => {
    for (const end of ['apply', 'close'] as const) {
      const world = sharedFixture();
      world.run(() => {
        const trace = traceGit(() => {
          postBounty(world.repo, world.id, 'github');
          world.pr('solver1');
          lookBounty(world.repo, world.id, 1);
          renderStatus(world.repo);
          statusDocument(world.repo, {}, () => {});
          const commit = headOfPull(world, 1)!;
          if (end === 'apply') { acceptBounty(world.repo, world.id, 1, commit); applyBounty(world.repo, world.id, 1, { commit }); }
          else closeBounty(world.repo, world.id, 'not wanted');
        });
        expect(trace).toContain('git');
        expect(trace).not.toContain('box-bounty-records');
        for (const at of [world.repo, world.bare]) expect(git(at, ['for-each-ref', 'refs/box-bounty-records', 'refs/box-bounty-records-origin'])).toBe('');
      });
    }
  });

  it('create and help never fetch and never push', () => postedFixture(world => {
    const trace = traceGit(() => {
      createBounty({ repoPath: world.repo, taskPath: join(world.repo, 'TASK.md'), title: 'Another task' });
      renderHelp();
    });
    expect(trace).not.toMatch(/git (fetch|push)\b/);
  }));

  it('a post leaves the worktree and the branches as they were', () => fixture(({ repo, id }) => {
    const before = [git(repo, ['status', '--porcelain']), git(repo, ['branch', '--list'])];
    postBounty(repo, id, 'github');
    expect([git(repo, ['status', '--porcelain']), git(repo, ['branch', '--list'])]).toEqual(before);
  }));

  it('a secret-shaped field holds the post before anything reaches GitHub', () => fixture(({ repo, id, bare, state }) => {
    const record = JSON.parse(readRecordRaw(repo, id));
    // BT118: `why`, a retired field, is neither kept nor published; the task text is what a post publishes.
    record.content.task.text = `token is ghp_${'A'.repeat(36)}`;
    writeRecordRaw(repo, id, JSON.stringify(record));
    refused(() => postBounty(repo, id, 'github'), 'publish-held');
    expect(state().issues).toEqual([]);
    expect(git(bare, ['for-each-ref', 'refs/heads/box-bounty'])).toBe('');
  }));
});

describe('BT117: posting again after a stop makes no second issue', { timeout: 180000 }, () => {
  it('a stop between the branch push and the issue', () => fixture(({ repo, id, bare, state, update }) => {
    update({ fail: '/issues', failWritesOnly: true });
    expect(() => postBounty(repo, id, 'github')).toThrow();
    expect(git(bare, ['for-each-ref', 'refs/heads/box-bounty'])).not.toBe('');
    expect(state().issues).toEqual([]);
    update({ fail: undefined });
    postBounty(repo, id, 'github');
    expect(state().issues).toHaveLength(1);
  }));

  it('a stop between the issue and the record', () => fixture(({ repo, id, state, update }) => {
    update({ loseIssueResponse: true });
    refused(() => postBounty(repo, id, 'github'), 'github-post-incomplete');
    expect(state().issues).toHaveLength(1);
    expect(loadRecord(repo, id).github!.issue).toBeNull();
    postBounty(repo, id, 'github');
    expect(state().issues).toHaveLength(1);
  }));
});
