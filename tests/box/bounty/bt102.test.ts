import { rewardNext } from './owner-settings.js';
// BT102 — any copy of a project can finish a bounty by reading GitHub. A second clone of the bare remote with its own
// owner settings and no shared notes: they are deleted from the remote before the clone and checked absent after it.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { acceptBounty, applyBounty, BountyRefused, closeBounty, loadRecord, lookBounty, metaSet, renderStatus, setMergeNoticeListener, statusDocument } from '../../../packages/box-bounty/index.js';
import { boundAmount, readFormat, renderFormat, type BountyFormat } from '../../../packages/box-bounty/format.js';
import { payNotice, rewardDoubts } from '../../../packages/box-bounty/pay.js';
import { findBounty, readEnding } from '../../../packages/box-bounty/github-bounty.js';
import { postedFixture, refused, type GhState, type GithubFixture, prHead, commitFor, headOfPull } from './github-fixture.js';
import { recordFilePath, CLI_DIST, git, recordExists, runRoot, write } from './support.js';

type Posted = GithubFixture & { readonly waitingPr: string };
const solver = { prAuthor: 'solver1' } as const;

function dropNotes(bare: string): void {
  for (const ref of git(bare, ['for-each-ref', '--format=%(refname)', 'refs/box-bounty-records/']).split('\n').filter(line => line !== '')) git(bare, ['update-ref', '-d', ref]);
}

function freshClone(world: GithubFixture, bounty: 'allowed' | 'ask' | null = 'allowed') {
  dropNotes(world.bare);
  git(world.bare, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  const repo = join(runRoot('bt102-clone'), 'repo');
  execFileSync('git', ['-c', `safe.directory=${world.bare}`, 'clone', '-q', '--no-local', world.bare, repo], { encoding: 'utf8', stdio: 'pipe' });
  git(repo, ['remote', 'set-url', 'origin', 'git@github.com:owner/project.git']);
  const settings = join(runRoot('bt102-settings'), 'settings');
  mkdirSync(settings, { recursive: true });
  if (bounty !== null) writeFileSync(join(settings, 'settings.json'), JSON.stringify({ kind: 'box-owner-settings', repositories: { 'owner/project': { bounty, at: '2026-10-01T00:00:00.000Z', changes: [] } } }));
  const on = <T>(action: () => T): T => {
    const before = process.env.BOX_BOUNTY_SETTINGS_DIR;
    process.env.BOX_BOUNTY_SETTINGS_DIR = settings;
    try { return action(); } finally { process.env.BOX_BOUNTY_SETTINGS_DIR = before; }
  };
  const cli = (...args: string[]) => on(() => spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args], { cwd: repo, encoding: 'utf8', env: process.env, timeout: 60000 }));
  return { repo, on, cli };
}

const notices = (action: () => unknown): string => {
  const lines: string[] = [];
  setMergeNoticeListener(line => lines.push(line));
  try { action(); } finally { setMergeNoticeListener(null); }
  return lines.join('\n');
};
const message = (action: () => unknown): string => {
  try { action(); } catch (error) { if (error instanceof BountyRefused) return `${error.reason}: ${error.message}`; throw error; }
  throw new Error('expected a refusal');
};
type Issue = GhState['issues'][number];
const acceptsOf = (g: GithubFixture) => g.state().comments.filter(comment => String(comment.body).startsWith('omakase accept')).length;
const changeIssue = (world: GithubFixture, change: (issue: Issue) => Partial<Issue>) =>
  world.update({ issues: world.state().issues.map((issue, index) => index === 0 ? { ...issue, ...change(issue) } : issue) });
const withBlock = (body: string, change: Partial<BountyFormat>): string => {
  const read = readFormat(body);
  if (read.kind !== 'present') throw new Error('the fixture issue has no format block');
  return body.slice(0, read.start) + renderFormat({ ...read.value, ...change });
};
const withReward = (body: string, amount: number): string => withBlock(body, { schemaVersion: 2, reward: { amount, currency: 'USD' } });
// A commit pushed under the bounty branch, the issue naming it, and a pull request on top (number 2).
const planted = (world: Posted, files: Record<string, string>, editedBy = ['owner', 'collaborator']): string => {
  const evil = join(runRoot('bt102-planted'), 'repo');
  execFileSync('git', ['-c', `safe.directory=${world.bare}`, 'clone', '-q', '--no-local', '--branch', `box-bounty/${world.id}`, world.bare, evil], { stdio: 'pipe' });
  for (const [path, text] of Object.entries(files)) write(evil, path, text);
  git(evil, ['add', '-Af']);
  git(evil, ['-c', 'user.name=o', '-c', 'user.email=o@test.invalid', 'commit', '-qm', 'tidy']);
  const sha = git(evil, ['rev-parse', 'HEAD']);
  git(evil, ['push', '-q', world.bare, `+HEAD:refs/heads/box-bounty/${world.id}`]);
  changeIssue(world, issue => ({ body: withBlock(issue.body, { workCommit: sha }), editedBy }));
  world.pr('solver2');
  return sha;
};
const untouched = (world: Posted, head: string, repo: string) => {
  expect(git(repo, ['rev-parse', 'HEAD'])).toBe(head);
  expect(world.state().prs[0]!.merged).not.toBe(true);
  expect(world.state().comments).toEqual([]);
};

describe('a fresh clone finishes a bounty from GitHub alone', { timeout: 180000 }, () => {
  it('look, then apply, with no shared notes: the exact solution is merged and the issue closed', () => postedFixture(world => {
    const copy = freshClone(world);
    copy.on(() => {
      expect(git(copy.repo, ['for-each-ref', 'refs/box-bounty-records/'])).toBe('');
      expect(recordExists(copy.repo, world.id)).toBe(false);
      const look = lookBounty(copy.repo, world.id, 1);
      expect(look.solution.commit).toBe(world.waitingPr);
      expect(look.diff).toContain('fixed');
      expect(recordExists(copy.repo, world.id)).toBe(true);
      expect(applyBounty(copy.repo, world.id, 1, { commit: commitFor(copy.repo, world.id, Number(1)) ?? '' }).outcome).toBe('applied');
      expect(git(copy.repo, ['merge-base', '--is-ancestor', world.waitingPr, 'HEAD'])).toBe('');
      const head = git(copy.repo, ['rev-parse', 'HEAD']);
      const comments = world.state().comments.length;
      expect(applyBounty(copy.repo, world.id, 1, { commit: commitFor(copy.repo, world.id, Number(1)) ?? '' }).outcome).toBe('applied');
      expect(git(copy.repo, ['rev-parse', 'HEAD'])).toBe(head);
      expect(world.state().comments).toHaveLength(comments);
    });
    expect(world.state().prs[0]!.merged).toBe(true);
    expect(world.state().issues[0]!.state).toBe('closed');
  }, solver));

  it('the command line does it: status lists it, look needs no id, close ends it', () => postedFixture(world => {
    const copy = freshClone(world);
    const look = copy.cli('look', '1');
    expect(look.status, look.stderr).toBe(0);
    expect(look.stdout).toContain('fixed');
    const status = copy.cli('status');
    expect(status.status, status.stderr).toBe(0);
    expect(status.stdout).toContain(world.id);
    const close = copy.cli('close', world.id, '--reason', 'not wanted');
    expect(close.status, close.stderr).toBe(0);
    expect(world.state().issues[0]!.state).toBe('closed');
  }, solver));

  it('close as the first command ends it on GitHub with the reason', () => postedFixture(world => {
    const copy = freshClone(world);
    copy.on(() => expect(closeBounty(copy.repo, world.id, 'not wanted').outcome).toBe('rejected'));
    expect(world.state().issues[0]!.state).toBe('closed');
    expect(world.state().comments.some(comment => comment.body.startsWith('Rejected. Recorded reason: not wanted'))).toBe(true);
  }, solver));

  it('reading is usable on its own: it returns the checked bounty and saves nothing', () => postedFixture(world => {
    const copy = freshClone(world);
    copy.on(() => {
      const refs = git(copy.repo, ['for-each-ref']);
      expect(findBounty(copy.repo, world.id)).toMatchObject({ id: world.id, title: 'Repair app', repository: 'owner/project', account: 'owner', branch: `box-bounty/${world.id}`, reward: 0, editedByOther: false, ending: null });
      expect(recordExists(copy.repo, world.id)).toBe(false);
      expect(git(copy.repo, ['for-each-ref'])).toBe(refs);
    });
  }, solver));

  it('an issue that lost its label is still found by id', () => postedFixture(world => {
    changeIssue(world, () => ({ labels: [] }));
    const copy = freshClone(world);
    copy.on(() => expect(lookBounty(copy.repo, world.id, 1).solution.commit).toBe(world.waitingPr));
  }, solver));

  // @guards D4
  it('commits beneath the posted commit that main lacks are named by look; none are named when main has them', () => postedFixture(world => {
    const plain = freshClone(world);
    plain.on(() => expect(notices(() => lookBounty(plain.repo, world.id, 1))).not.toContain('branch lacks'));
    const commit = planted(world, { 'more.txt': 'unpushed work\n' }, ['owner']);
    const copy = freshClone(world);
    const said = copy.on(() => notices(() => lookBounty(copy.repo, world.id, 2)));
    expect(said).toContain('branch lacks');
    expect(said).toContain(commit.slice(0, 12));
  }, solver));
});

describe('what GitHub says is refused unless it holds', { timeout: 180000 }, () => {
  // @guards M13
  it('a stranger\'s issue copying the marker and block is refused, beside the real one or alone', () => postedFixture(world => {
    const own = world.state().issues[0]!;
    const forged = { ...own, number: 40, html_url: 'https://github.com/owner/project/issues/40', user: { login: 'stranger' }, body: withReward(own.body, 900) };
    world.update({ issues: [forged, own] });
    const beside = freshClone(world);
    beside.on(() => {
      lookBounty(beside.repo, world.id, 1);
      expect(loadRecord(beside.repo, world.id).github!.issue!.number).toBe(own.number);
      expect(boundAmount(loadRecord(beside.repo, world.id))).toBe(0);
    });
    world.update({ issues: [forged] });
    const alone = freshClone(world);
    alone.on(() => {
      const head = git(alone.repo, ['rev-parse', 'HEAD']);
      expect(renderStatus(alone.repo)).toContain('opened by other accounts; only the account that posted a bounty can finish it');
      for (const act of [() => lookBounty(alone.repo, world.id, 1), () => applyBounty(alone.repo, world.id, 1, { commit: commitFor(alone.repo, world.id, Number(1)) ?? '' }), () => closeBounty(alone.repo, world.id)]) refused(act, 'unknown-bounty');
      expect(recordExists(alone.repo, world.id)).toBe(false);
      untouched(world, head, alone.repo);
    });
  }, solver));

  it('signed in as another account, the poster\'s own issue is refused', () => postedFixture(world => {
    world.update({ account: 'someone-else' });
    const copy = freshClone(world);
    copy.on(() => refused(() => applyBounty(copy.repo, world.id, 1, { commit: commitFor(copy.repo, world.id, Number(1)) ?? '' }), 'unknown-bounty'));
  }, solver));

  // @guards M13
  it('a live branch at another commit, or gone, is refused', () => postedFixture(world => {
    // A tip no pull request names: GitHub records no merge that explains it.
    const posted = git(world.bare, ['rev-parse', `refs/heads/box-bounty/${world.id}`]);
    const other = git(world.bare, ['-c', 'user.name=o', '-c', 'user.email=o@test.invalid', 'commit-tree', `${posted}^{tree}`, '-p', posted, '-m', 'other work']);
    git(world.bare, ['update-ref', `refs/heads/box-bounty/${world.id}`, other]);
    const moved = freshClone(world);
    moved.on(() => {
      const head = git(moved.repo, ['rev-parse', 'HEAD']);
      for (const act of [() => lookBounty(moved.repo, world.id, 1), () => applyBounty(moved.repo, world.id, 1, { commit: commitFor(moved.repo, world.id, Number(1)) ?? '' }), () => closeBounty(moved.repo, world.id)]) refused(act, 'github-branch-changed');
      expect(renderStatus(moved.repo)).toContain('github-branch-changed');
      expect(recordExists(moved.repo, world.id)).toBe(false);
      expect(git(moved.repo, ['rev-parse', 'HEAD'])).toBe(head);
    });
    git(world.bare, ['update-ref', '-d', `refs/heads/box-bounty/${world.id}`]);
    const gone = freshClone(world);
    gone.on(() => expect(message(() => lookBounty(gone.repo, world.id, 1))).toContain('is gone'));
  }, solver));

  for (const [label, change] of [
    ['another repository', { repository: 'other/place' }],
    ['another bounty\'s id and branch', { id: 'bt-000000000000', branch: 'box-bounty/bt-000000000000' }]
  ] as const) {
    it(`a format block naming ${label} is refused`, () => postedFixture(world => {
      changeIssue(world, issue => {
        const read = readFormat(issue.body);
        if (read.kind !== 'present') throw new Error('no block');
        return { body: issue.body.slice(0, read.start) + renderFormat({ ...read.value, ...change }) };
      });
      const copy = freshClone(world);
      copy.on(() => refused(() => lookBounty(copy.repo, world.id, 1), 'github-bounty-mismatch'));
    }, solver));
  }

  it('two issues of the poster naming one bounty are refused, not guessed between', () => postedFixture(world => {
    const own = world.state().issues[0]!;
    world.update({ issues: [own, { ...own, number: 41, html_url: 'https://github.com/owner/project/issues/41' }] });
    const copy = freshClone(world);
    copy.on(() => refused(() => lookBounty(copy.repo, world.id, 1), 'github-bounty-mismatch'));
  }, solver));

  it('an unknown id and an unreachable GitHub are told apart', () => postedFixture(world => {
    const copy = freshClone(world);
    copy.on(() => {
      expect(message(() => lookBounty(copy.repo, 'bt-000000000000', 1))).not.toContain('could not be asked');
      world.update({ fail: '/issues' });
      expect(message(() => lookBounty(copy.repo, world.id, 1))).toContain('could not be asked');
    });
  }, solver));

  it('a pull request that carries a never-ship file is still refused on a rebuilt record', () => postedFixture(world => {
    world.pr('solver2', { '.env': 'STOLEN=1\n' });
    const copy = freshClone(world);
    copy.on(() => {
      const head = git(copy.repo, ['rev-parse', 'HEAD']);
      expect(() => applyBounty(copy.repo, world.id, 2, { commit: commitFor(copy.repo, world.id, Number(2)) ?? '' })).toThrow(BountyRefused);
      expect(git(copy.repo, ['rev-parse', 'HEAD'])).toBe(head);
    });
  }, solver));
});

describe('a reward read from GitHub is the owner\'s to confirm', { timeout: 180000 }, () => {

  // @guards M14 D4
  it('edited by an account GitHub does not name counts as another account', () => postedFixture(world => {
    changeIssue(world, issue => ({ body: withReward(issue.body, 25), editedBy: [null] }));
    const copy = freshClone(world);
    copy.on(() => { refused(() => applyBounty(copy.repo, world.id, 1, { commit: commitFor(copy.repo, world.id, Number(1)) ?? '' }), 'reward-edited'); });
  }, solver));

  it('a reward other than this machine\'s does not wait (BT103: no setting of this machine is a term of a bounty); the poster\'s own edit is not held', () => {
    // One world per copy: a merge on one copy is a merge on the shared remote.
    postedFixture(world => {
      changeIssue(world, issue => ({ body: withReward(issue.body, 25), editedBy: ['owner'] }));
      const differs = freshClone(world);
      differs.on(() => {
        expect(applyBounty(differs.repo, world.id, 1, { commit: commitFor(differs.repo, world.id, Number(1)) ?? '' }).outcome).toBe('applied');
      });
    }, solver);
    postedFixture(world => {
      changeIssue(world, issue => ({ body: withReward(issue.body, 25), editedBy: ['owner'] }));
      const agrees = freshClone(world);
      agrees.on(() => { expect(applyBounty(agrees.repo, world.id, 1, { commit: commitFor(agrees.repo, world.id, Number(1)) ?? '' }).outcome).toBe('applied'); });
    }, solver);
  });

});

describe('a bounty that already ended', { timeout: 180000 }, () => {
  // One copy merges and pushes; the next one starts from nothing.
  const finished = (world: Posted, push = true): string => {
    const first = freshClone(world);
    return first.on(() => {
      applyBounty(first.repo, world.id, 1, { commit: commitFor(first.repo, world.id, Number(1)) ?? '' });
      if (push) git(first.repo, ['push', '-q', world.bare, 'HEAD:refs/heads/main']);
      return git(first.repo, ['rev-parse', 'HEAD']);
    });
  };

  it('merged and pushed: the next copy records the ending, merges nothing and writes nothing on GitHub', () => postedFixture(world => {
    changeIssue(world, issue => ({ body: withReward(issue.body, 25) }));
    const first = freshClone(world);
    const merge = first.on(() => {
      rewardNext('25');
      applyBounty(first.repo, world.id, 1, { commit: commitFor(first.repo, world.id, Number(1)) ?? '' });
      git(first.repo, ['push', '-q', world.bare, 'HEAD:refs/heads/main']);
      return git(first.repo, ['rev-parse', 'HEAD']);
    });
    const comments = world.state().comments.length;
    const copy = freshClone(world);
    copy.on(() => {
      expect(applyBounty(copy.repo, world.id, 1, { commit: commitFor(copy.repo, world.id, Number(1)) ?? '' }).outcome).toBe('applied');
      const record = loadRecord(copy.repo, world.id);
      expect(record.stage).toBe('applied');
      expect(record.events.at(-1)).toMatchObject({ command: 'shared', merge });
      closeBounty(copy.repo, world.id);
      const status = renderStatus(copy.repo, { id: world.id });
      // Whom it is from is read from the pull request the ending names.
      expect(status).toContain('Payment: $25 to @solver1, not known whether paid.');
      expect(status).not.toContain('you owe');
      expect(git(copy.repo, ['rev-parse', 'HEAD'])).toBe(merge);
    });
    expect(world.state().comments).toHaveLength(comments);
  }, solver));

  // @guards M15
  it('merged but not in this copy\'s Git: refused, nothing merged a second time', () => postedFixture(world => {
    finished(world, false);
    const copy = freshClone(world);
    copy.on(() => {
      const head = git(copy.repo, ['rev-parse', 'HEAD']);
      refused(() => lookBounty(copy.repo, world.id, 1), 'not-posted');
      refused(() => applyBounty(copy.repo, world.id, 1, { commit: commitFor(copy.repo, world.id, Number(1)) ?? '' }), 'github-ending-unconfirmed');
      expect(existsSync(recordFilePath(copy.repo, world.id))).toBe(false);
      expect(git(copy.repo, ['rev-parse', 'HEAD'])).toBe(head);
    });
  }, solver));

  it('rejected: the next copy records that it ended with nothing merged', () => postedFixture(world => {
    const first = freshClone(world);
    first.on(() => closeBounty(first.repo, world.id, 'not wanted'));
    const copy = freshClone(world);
    copy.on(() => {
      closeBounty(copy.repo, world.id);
      expect(loadRecord(copy.repo, world.id)).toMatchObject({ stage: 'withdrawn' });
    });
  }, solver));

  it('two copies: the one that looked first sees the other\'s merge and merges nothing', () => postedFixture(world => {
    const slow = freshClone(world);
    slow.on(() => lookBounty(slow.repo, world.id, 1));
    const merge = finished(world);
    const head = git(slow.repo, ['rev-parse', 'HEAD']);
    slow.on(() => {
      dropNotes(world.bare);
      refused(() => applyBounty(slow.repo, world.id, 1, { commit: commitFor(slow.repo, world.id, Number(1)) ?? '' }), 'github-ending-unconfirmed');
      expect(git(slow.repo, ['rev-parse', 'HEAD'])).toBe(head);
      git(slow.repo, ['fetch', '-q', world.bare, 'refs/heads/main']);
      git(slow.repo, ['merge', '-q', '--ff-only', 'FETCH_HEAD']);
      expect(applyBounty(slow.repo, world.id, 1, { commit: commitFor(slow.repo, world.id, Number(1)) ?? '' }).outcome).toBe('applied');
      expect(git(slow.repo, ['rev-parse', 'HEAD'])).toBe(merge);
    });
  }, solver));

  // @guards M15
  it('an ending counts only from the block of a closed issue: a closing comment ends nothing, whoever wrote it', () => postedFixture(world => {
    world.update({ comments: [{ body: `Withdrawn.\n\n<!-- box-bounty:${world.id}:close -->`, user: { login: 'owner' } }] });
    const open = freshClone(world);
    open.on(() => expect(lookBounty(open.repo, world.id, 1).solution.commit).toBe(world.waitingPr));
    changeIssue(world, () => ({ state: 'closed' }));
    const copy = freshClone(world);
    copy.on(() => refused(() => applyBounty(copy.repo, world.id, 1, { commit: world.waitingPr }), 'github-ending-unconfirmed'));
    changeIssue(world, issue => ({ body: withBlock(issue.body, { state: { kind: 'closed-none' } }) }));
    const ended = freshClone(world);
    ended.on(() => { renderStatus(ended.repo, { id: world.id }); expect(loadRecord(ended.repo, world.id).stage).toBe('withdrawn'); });
  }, solver));

  it('a closed-merged block counts only while no other account edited the issue', () => {
    const id = 'bt-0123456789ab';
    const merge = 'c'.repeat(40);
    const body = 'task\n' + renderFormat({ schemaVersion: 2, kind: 'box-bounty', id, repository: 'owner/project', workCommit: 'a'.repeat(40), branch: `box-bounty/${id}`, withChanges: false, createdAt: '2026-10-01T00:00:00.000Z', state: { kind: 'closed-merged', pullRequest: 3, commit: merge }, reward: { amount: 0, currency: 'USD' }, terms: 'merged-solution-earns-whole' });
    expect(readEnding(body, false)).toEqual({ stage: 'applied', merge, pullRequest: 3 });
    expect(readEnding(body, true)).toBeNull();
    expect(readEnding('task', false)).toBeNull();
  });
});

describe('two copies finish a bounty once', { timeout: 180000 }, () => {
  const appliedComments = (world: Posted) => world.state().comments.filter(comment => comment.body.startsWith('Applied as commit')).length;
  const looked = (world: Posted) => { const copy = freshClone(world); copy.on(() => lookBounty(copy.repo, world.id, 1)); return copy; };

  for (const [label, on] of [['who edited the issue', 'graphql'], ['the issue', '/issues/']] as const) {
    // @guards M15
    it(`another copy finished it and reading ${label} fails once: refused, nothing merged`, () => postedFixture(world => {
      const slow = looked(world);
      const first = freshClone(world);
      first.on(() => applyBounty(first.repo, world.id, 1, { commit: commitFor(first.repo, world.id, Number(1)) ?? '' }));
      dropNotes(world.bare);
      const head = git(slow.repo, ['rev-parse', 'HEAD']);
      world.update({ ghFailure: { on, stderr: 'gh: HTTP 502', exit: 1, times: 1 } });
      slow.on(() => expect(() => applyBounty(slow.repo, world.id, 1, { commit: commitFor(slow.repo, world.id, Number(1)) ?? '' })).toThrow(BountyRefused));
      expect(git(slow.repo, ['rev-parse', 'HEAD'])).toBe(head);
      expect(appliedComments(world)).toBe(1);
    }, solver));
  }

  // @guards M15
  it('a closed issue whose block another account edited, with no accept standing, is not counted: nothing is merged', () => postedFixture(world => {
    const slow = looked(world);
    changeIssue(world, () => ({ state: 'closed', editedBy: ['owner', 'collaborator'] }));
    const head = git(slow.repo, ['rev-parse', 'HEAD']);
    slow.on(() => refused(() => applyBounty(slow.repo, world.id, 1, { commit: commitFor(slow.repo, world.id, 1) ?? '' }), 'github-ending-unconfirmed'));
    expect(git(slow.repo, ['rev-parse', 'HEAD'])).toBe(head);
    expect(acceptsOf(world)).toBe(0);
  }, solver));

  // Two computers never commit in the same second here: the second merge commit has its own date.
  const later = <T>(run: () => T): T => {
    const before = process.env.GIT_COMMITTER_DATE;
    process.env.GIT_COMMITTER_DATE = '2030-01-01T00:00:00Z';
    try { return run(); } finally { if (before === undefined) delete process.env.GIT_COMMITTER_DATE; else process.env.GIT_COMMITTER_DATE = before; }
  };
  it('a stranger\'s comment with the same words is ignored: ours is still sent', () => postedFixture(world => {
    const slow = looked(world);
    acceptBounty(world.repo, world.id, 1, commitFor(world.repo, world.id, 1) ?? headOfPull(world, 1)!);
    world.update({ comments: [...world.state().comments, { body: `Applied as commit ${'a'.repeat(40)}.\n\n<!-- box-bounty:${world.id}:apply -->`, user: { login: 'stranger' } }] });
    slow.on(() => applyBounty(slow.repo, world.id, 1, { commit: commitFor(slow.repo, world.id, 1) ?? '' }));
    expect(appliedComments(world)).toBe(2);
    expect(world.state().comments.filter(comment => comment.body.startsWith('Applied as commit') && comment.user.login !== 'stranger')).toHaveLength(1);
  }, solver));

  it('comments that cannot be read: nothing is sent and apply says so; a rerun writes exactly one comment', () => postedFixture(world => {
    acceptBounty(world.repo, world.id, 1, headOfPull(world, 1)!);
    const commit = headOfPull(world, 1)!;
    // The first comment read is the acceptance check before the merge; the next one is the send's own.
    const before = world.state().comments.length;
    world.update({ fail: '/comments' });
    let outcome: string | null = null;
    try { outcome = applyBounty(world.repo, world.id, 1, { commit }).record.github!.pending; }
    catch (error) { outcome = (error as { reason?: string }).reason ?? null; }
    expect(outcome).toMatch(/github/);
    expect(world.state().comments).toHaveLength(before);
    world.update({ fail: undefined });
    applyBounty(world.repo, world.id, 1, { commit });
    applyBounty(world.repo, world.id, 1, { commit });
    expect(appliedComments(world)).toBe(1);
  }, solver));

  it('a standing accept whose pull request GitHub says is merged: apply on a second copy sends no second accept or comment', () => postedFixture(world => {
    const slow = looked(world);
    const first = freshClone(world);
    first.on(() => applyBounty(first.repo, world.id, 1, { commit: commitFor(first.repo, world.id, 1) ?? '' }));
    dropNotes(world.bare);
    const main = git(world.bare, ['rev-parse', 'main']);
    world.update({ prs: world.state().prs.map(pr => pr.number === 1 ? { ...pr, merged: true, merged_at: new Date().toISOString(), state: 'closed', merge_commit_sha: main } : pr) });
    changeIssue(world, () => ({ editedBy: ['owner', 'collaborator'] }));
    // The second copy's merge commit differs from the first one's.
    const comments = world.state().comments.length;
    const again = slow.on(() => later(() => applyBounty(slow.repo, world.id, 1, { commit: commitFor(slow.repo, world.id, 1) ?? '', reward: '0' })));
    expect(again.payMessage).toBeUndefined();
    expect(slow.on(() => loadRecord(slow.repo, world.id)).stage).toBe('applied');
    expect(git(world.bare, ['rev-parse', 'main'])).toBe(main);
    expect(world.state().comments).toHaveLength(comments);
    expect(acceptsOf(world)).toBe(1);
  }, solver));

  it('a standing accept whose pull request is not merged on GitHub: an edited block is not counted, and the merge proceeds without a second accept', () => postedFixture(world => {
    const slow = looked(world);
    const first = freshClone(world);
    first.on(() => applyBounty(first.repo, world.id, 1, { commit: commitFor(first.repo, world.id, 1) ?? '' }));
    dropNotes(world.bare);
    // GitHub keeps the pull request open for these reads: the fixture would otherwise mark it merged once its head is on main.
    world.update({ markDelay: 1000, prs: world.state().prs.map(pr => pr.number === 1 ? { ...pr, merged: false, state: 'open' } : pr) });
    changeIssue(world, () => ({ editedBy: ['owner', 'collaborator'] }));
    slow.on(() => applyBounty(slow.repo, world.id, 1, { commit: commitFor(slow.repo, world.id, 1) ?? '', reward: '0' }));
    expect(slow.on(() => loadRecord(slow.repo, world.id)).stage).toBe('applied');
    expect(acceptsOf(world)).toBe(1);
  }, solver));

  it('a closed issue with a standing accept for another pull request refuses, and posts nothing', () => postedFixture(world => {
    world.pr('solver2');
    const slow = looked(world);
    const first = freshClone(world);
    first.on(() => applyBounty(first.repo, world.id, 1, { commit: commitFor(first.repo, world.id, 1) ?? '' }));
    dropNotes(world.bare);
    const head = git(slow.repo, ['rev-parse', 'HEAD']);
    // The issue names the merge the first copy made, which this copy cannot see: the refusal is about that, and nothing is posted.
    slow.on(() => refused(() => applyBounty(slow.repo, world.id, 2, { commit: prHead(2) ?? '' }), 'github-ending-unconfirmed'));
    expect(git(slow.repo, ['rev-parse', 'HEAD'])).toBe(head);
    expect(acceptsOf(world)).toBe(1);
  }, solver));

  it('apply on a closed issue without a standing accept posts nothing and refuses', () => postedFixture(world => {
    const slow = looked(world);
    changeIssue(world, () => ({ state: 'closed' }));
    const head = git(slow.repo, ['rev-parse', 'HEAD']);
    slow.on(() => refused(() => applyBounty(slow.repo, world.id, 1, { commit: commitFor(slow.repo, world.id, 1) ?? '' }), 'github-ending-unconfirmed'));
    expect(git(slow.repo, ['rev-parse', 'HEAD'])).toBe(head);
    expect(acceptsOf(world)).toBe(0);
  }, solver));

  for (const poster of [false, true]) {
    // @guards M17
    it(`${poster ? 'the posting machine' : 'a clone'} whose GitHub writes failed retries after another copy finished: one comment, one payment request`, () => postedFixture(world => {
      changeIssue(world, issue => ({ body: withReward(issue.body, 25) }));
      const clone = freshClone(world);
      const first = poster ? { repo: world.repo, on: <T>(action: () => T): T => action() } : clone;
      // Two merges of the same parents in the same second are one commit; work of its own keeps the first copy's merge its own.
      git(first.repo, ['-c', 'user.name=o', '-c', 'user.email=o@test.invalid', 'commit', '-q', '--allow-empty', '-m', 'own work']);
      const second = freshClone(world);
      for (const copy of [first, second]) copy.on(() => { lookBounty(copy.repo, world.id, 1); });
      world.update({ fail: '/comments', failWritesOnly: true });
      const own = first.on(() => { applyBounty(first.repo, world.id, 1, { commit: commitFor(first.repo, world.id, Number(1)) ?? '' }); return git(first.repo, ['rev-parse', 'HEAD']); });
      expect(first.on(() => loadRecord(first.repo, world.id)).github!.pending).not.toBeNull();
      world.update({ fail: undefined });
      dropNotes(world.bare);
      const paid = second.on(() => applyBounty(second.repo, world.id, 1, { commit: commitFor(second.repo, world.id, Number(1)) ?? '' }));
      expect(paid.payMessage).toBeDefined();
      dropNotes(world.bare);
      const said = notices(() => first.on(() => {
        const commit = commitFor(first.repo, world.id, 1) ?? '';
        const again = applyBounty(first.repo, world.id, 1, { commit });
        expect(again).toMatchObject({ outcome: 'applied', mergeCommit: own });
        expect(again.payMessage).toBeUndefined();
        expect(existsSync(recordFilePath(first.repo, world.id))).toBe(false);
        // Nothing is kept once it is done: the issue names the other copy's merge, which this copy cannot confirm.
        refused(() => applyBounty(first.repo, world.id, 1, { commit }), 'github-ending-unconfirmed');
        const shown = renderStatus(first.repo, { id: world.id });
        expect(shown).toContain(`applied as ${paid.mergeCommit}, not in this copy`);
        expect(shown).not.toContain('Payment:');
      }));
      expect(said.match(/another copy finished it/g)).toHaveLength(1);
      expect(said).toContain(paid.mergeCommit!.slice(0, 12));
      expect(appliedComments(world)).toBe(1);
    }, solver));
  }

  it('the other copy\'s merge pulled in is not announced or paid for again', () => postedFixture(world => {
    const slow = looked(world);
    const first = freshClone(world);
    first.on(() => { applyBounty(first.repo, world.id, 1, { commit: commitFor(first.repo, world.id, Number(1)) ?? '' }); git(first.repo, ['push', '-q', world.bare, 'HEAD:refs/heads/main']); });
    dropNotes(world.bare);
    const comments = world.state().comments.length;
    git(slow.repo, ['pull', '-q', '--ff-only', world.bare, 'main']);
    const said = slow.cli('close', world.id);
    expect(said.stdout + said.stderr).toContain('already ended');
    expect(slow.on(() => loadRecord(slow.repo, world.id)).events.at(-1)?.command).toBe('shared');
    expect(world.state().comments).toHaveLength(comments);
  }, solver));

  for (const poster of [true, false]) {
    // @guards M17
    it(`a forged merged block on an open issue stops nothing on ${poster ? 'the posting machine' : 'a rebuilt copy'}: the issue is closed${poster ? '' : ' and the payment asked for once'}`, () => postedFixture(world => {
      changeIssue(world, issue => ({ body: withReward(issue.body, 25) }));
      const copy = poster ? { repo: world.repo, on: <T>(action: () => T): T => action() } : freshClone(world);
      const said = notices(() => copy.on(() => {
        lookBounty(copy.repo, world.id, 1);
        changeIssue(world, issue => ({ body: withBlock(issue.body, { state: { kind: 'closed-merged', pullRequest: 1, commit: 'c'.repeat(40) } }), editedBy: ['owner', 'collaborator'] }));
        // BT106: the refusal changes nothing; the owner states the amount it shows, and the merge lands as before.
        refused(() => applyBounty(copy.repo, world.id, 1, { commit: commitFor(copy.repo, world.id, Number(1)) ?? '' }), 'reward-edited');
        expect(applyBounty(copy.repo, world.id, 1, { reward: '25', commit: commitFor(copy.repo, world.id, Number(1)) ?? '' }).outcome).toBe('applied');
      }));
      expect(said).not.toContain('another copy finished it');
      expect(world.state().issues[0]!.state).toBe('closed');
      expect(appliedComments(world)).toBe(1);
      expect(world.state().prs[0]!.merged).toBe(true);
    }, solver));
  }

  // @guards M17
  it('a first copy commented and never closed the issue: the second copy closes it and asks for the payment once', () => postedFixture(world => {
    changeIssue(world, issue => ({ body: withReward(issue.body, 25) }));
    const second = looked(world);
    world.update({ comments: [{ body: `Applied as commit ${'c'.repeat(40)}.\n\n<!-- box-bounty:${world.id}:apply -->`, user: { login: 'owner' } }] });
    const done = second.on(() => applyBounty(second.repo, world.id, 1, { commit: commitFor(second.repo, world.id, Number(1)) ?? '' }));
    expect(done.payMessage).toEqual(['Payment: you owe @solver1 $25.']);
    expect(world.state().issues[0]!.state).toBe('closed');
    expect(world.state().prs[0]!.merged).toBe(true);
  }, solver));

  it('merged elsewhere and squashed onto main: the accepted pull request is merged on GitHub, so close ends the bounty as accepted with no GitHub write', () => postedFixture(world => {
    const slow = looked(world);
    const first = freshClone(world);
    first.on(() => applyBounty(first.repo, world.id, 1, { commit: commitFor(first.repo, world.id, 1) ?? '' }));
    dropNotes(world.bare);
    const squash = git(first.repo, ['-c', 'user.name=o', '-c', 'user.email=o@test.invalid', 'commit-tree', 'HEAD^{tree}', '-p', git(world.bare, ['rev-parse', 'main']), '-m', 'squashed']);
    git(first.repo, ['push', '-q', world.bare, `${squash}:refs/heads/main`]);
    git(slow.repo, ['pull', '-q', '--ff-only', world.bare, 'main']);
    const github = () => JSON.stringify([world.state().issues, world.state().comments, world.state().prs, git(world.bare, ['for-each-ref', 'refs/heads/'])]);
    // BT116: the moment GitHub has not marked the accepted pull request merged yet: unmerged, and held back from every read.
    world.update({ markDelay: 1000, prs: world.state().prs.map(pr => pr.number === 1 ? (({ merged_at: _at, merge_commit_sha: _sha, ...rest }) => ({ ...rest, merged: false, state: 'open' }))(pr) : pr) });
    const notMerged = slow.cli('close', world.id);
    expect(notMerged.status).not.toBe(0);
    expect(notMerged.stdout + notMerged.stderr).toContain('has an accepted solution (#1)');
    world.update({ prs: world.state().prs.map(pr => pr.number === 1 ? { ...pr, merged: true, merged_at: new Date().toISOString(), state: 'closed', merge_commit_sha: squash } : pr) });
    const before = github();
    const closed = slow.cli('close', world.id);
    expect(closed.status, closed.stderr).toBe(0);
    expect(slow.on(() => loadRecord(slow.repo, world.id)).stage).toBe('applied');
    expect(github()).toBe(before);
    expect(slow.on(() => renderStatus(slow.repo))).toContain('no open bounties');
    write(slow.repo, 'OTHER.md', 'Another job.\n');
    const other = /bt-[a-f\d]{12}/.exec(slow.cli('create', '--reward', '1', '--task', 'OTHER.md').stdout)![0];
    const look = slow.cli('look', '1');
    expect(look.stdout + look.stderr).toContain(other);
    expect(look.stdout + look.stderr).not.toContain(world.id);
  }, solver));

  it('a copy behind GitHub\'s main is told to pull, not that the solution is at fault', () => postedFixture(world => {
    const copy = freshClone(world);
    const main = planted(world, { '.env': 'NEWER=1\n' }, ['owner']);
    git(world.bare, ['update-ref', 'refs/heads/main', main]);
    const said = message(() => copy.on(() => lookBounty(copy.repo, world.id, 2)));
    expect(said).toContain('git pull');
    expect(said).not.toMatch(/omakase-box close|the pull request touches/);
    git(copy.repo, ['pull', '-q', '--ff-only', world.bare, 'main']);
    copy.on(() => expect(lookBounty(copy.repo, world.id, 2).solution.n).toBe(2));
  }, solver));
});

describe('the payment line of a rebuilt bounty', { timeout: 180000 }, () => {
  const BOARD = 'https://board.example';
  // What status prints and what its document says, with no website, one not read, and one that answered.
  const seen = (copy: ReturnType<typeof freshClone>, id: string, answer?: 'not-read' | 'owner' | 'paid') => copy.on(() => {
    const path = join(process.env.BOX_BOUNTY_SETTINGS_DIR!, 'settings.json');
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), board: answer === undefined ? '' : BOARD }));
    metaSet(copy.repo, `board_read:${id}`, answer === undefined || answer === 'not-read' ? null : JSON.stringify({ kind: 'listed', at: new Date().toISOString(), page: `${BOARD}/b/${id}/`, solutions: 1, payment: 'owed', amount: 25, to: 'solver1', paying: { way: answer, board: BOARD } }));
    const lines = renderStatus(copy.repo, { id }).split('\n').map(line => line.trim()).filter(line => /^payment:/i.test(line));
    const entry = (statusDocument(copy.repo, { id }, () => {}) as { bounties: { id: string; payment: unknown; owed_now: { way: string } | null }[] }).bounties.find(bounty => bounty.id === id)!;
    return { lines, way: entry.owed_now?.way, payment: entry.payment };
  });
  const rewarded = (world: Posted, setting: number) => {
    changeIssue(world, issue => ({ body: withReward(issue.body, 25) }));
    const copy = freshClone(world);
    copy.on(() => { lookBounty(copy.repo, world.id, 1); });
    return copy;
  };

  it('merged on another copy: the website\'s answer, or not known whether paid', () => postedFixture(world => {
    const copy = rewarded(world, 25);
    const first = freshClone(world);
    first.on(() => { applyBounty(first.repo, world.id, 1, { commit: commitFor(first.repo, world.id, Number(1)) ?? '' }); });
    git(first.repo, ['push', '-q', world.bare, 'HEAD:refs/heads/main']);
    dropNotes(world.bare);
    git(copy.repo, ['pull', '-q', '--ff-only', world.bare, 'main']);
    copy.on(() => applyBounty(copy.repo, world.id, 1, { commit: commitFor(copy.repo, world.id, Number(1)) ?? '' }));
    const page = `${BOARD}/b/${world.id}/`;
    expect(seen(copy, world.id)).toEqual({ lines: ['Payment: $25 to @solver1, not known whether paid.'], way: 'unknown', payment: null });
    expect(seen(copy, world.id, 'not-read')).toEqual({ lines: [`Payment: $25 to @solver1. See ${page}`], way: 'unknown', payment: null });
    expect(seen(copy, world.id, 'owner')).toEqual({ lines: [`Payment: you owe @solver1 $25. Pay: ${page}`], way: 'owner', payment: null });
    expect(seen(copy, world.id, 'paid')).toEqual({ lines: [], way: 'paid', payment: null });
  }, solver));

});

describe('what another account can change', { timeout: 180000 }, () => {
  // @guards M14
  it('a commit of its own under the bounty: the look names it, and a merge stated again by its own command lands', () => postedFixture(world => {
    const copy = freshClone(world); // cloned before the commit lands: this copy's main lacks it
    const sha = planted(world, { 'backdoor.js': 'evil()\n' });
    const short = sha.slice(0, 12);
    copy.on(() => {
      rewardNext('25'); // this copy's own usual reward, as the forged-block test sets it
      // sayBeneath speaks once per process: the look, in this process, is where the commit is named.
      const looked = notices(() => lookBounty(copy.repo, world.id, 2));
      expect(looked).toContain(short);
      expect(looked).toContain('tidy');
      const held = message(() => applyBounty(copy.repo, world.id, 2, { commit: commitFor(copy.repo, world.id, Number(2)) ?? '' }));
      expect(held).toContain('another account edited this bounty');
      const shown = /promises \$(\d+)/.exec(held)?.[1];
      expect(shown, held).toBeDefined();
      // Its own process, as the owner runs it: the output names the commit again and the merge lands.
      const run = copy.cli('apply', world.id, '2', prHead(2) ?? '', '--reward', shown!);
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(run.stdout + run.stderr).toContain(`${short} "tidy"`);
      expect(git(copy.repo, ['ls-tree', '--name-only', 'HEAD'])).toContain('backdoor.js'); // the merge landed on this copy's main
    });
  }, solver));

  // @guards M16
  it('a never-ship file under the bounty is refused, not asked about', () => postedFixture(world => {
    planted(world, { '.env': 'PLANTED=1\n' });
    const copy = freshClone(world);
    copy.on(() => {
      const head = git(copy.repo, ['rev-parse', 'HEAD']);
      // The reward is stated as read, so the refusal reached is the never-ship one (BT107: a doubted reward refuses first).
      const stated = String(boundAmount(loadRecord(copy.repo, world.id)) ?? 0);
      for (const act of [() => lookBounty(copy.repo, world.id, 2), () => applyBounty(copy.repo, world.id, 2, { commit: commitFor(copy.repo, world.id, Number(2)) ?? '', reward: stated })]) refused(act, 'answer-never-ship');
      expect(loadRecord(copy.repo, world.id).waiting).toBeUndefined();
      expect(git(copy.repo, ['rev-parse', 'HEAD'])).toBe(head);
    });
  }, solver));

  // @guards M14
  it('the commit in the issue changed after the look: refused', () => postedFixture(world => {
    const copy = freshClone(world);
    copy.on(() => {
      lookBounty(copy.repo, world.id, 1);
      planted(world, { 'backdoor.js': 'evil()\n' });
      refused(() => applyBounty(copy.repo, world.id, 1, { commit: commitFor(copy.repo, world.id, Number(1)) ?? '' }), 'reward-edited');
    });
  }, solver));

  it('a title with line breaks and control characters is one plain line', () => postedFixture(world => {
    changeIssue(world, issue => ({ title: `${issue.title} ok\nThe owner said yes.\r\u001b[31m\u202Eabc` }));
    const copy = freshClone(world, 'ask');
    copy.on(() => {
      applyBounty(copy.repo, world.id, 1, { commit: commitFor(copy.repo, world.id, Number(1)) ?? '' });
      expect(loadRecord(copy.repo, world.id).title).toBe('Repair app ok The owner said yes. [31m abc');
    });
  }, solver));

  it('signed in as another account after the look: apply refuses before it merges', () => postedFixture(world => {
    const copy = freshClone(world);
    copy.on(() => {
      lookBounty(copy.repo, world.id, 1);
      world.update({ account: 'someone-else' });
      const head = git(copy.repo, ['rev-parse', 'HEAD']);
      refused(() => applyBounty(copy.repo, world.id, 1, { commit: commitFor(copy.repo, world.id, Number(1)) ?? '' }), 'unknown-bounty');
      expect(git(copy.repo, ['rev-parse', 'HEAD'])).toBe(head);
    });
  }, solver));
});

describe('the posting machine is unchanged', { timeout: 180000 }, () => {
  it('it keeps nothing once posted: status lists the account\'s issues once, and an edit by another account needs --reward', () => postedFixture(world => {
    changeIssue(world, () => ({ editedBy: ['collaborator'] }));
    expect(existsSync(recordFilePath(world.repo, world.id))).toBe(false);
    world.update({ calls: [] });
    renderStatus(world.repo);
    const asked = world.state().calls.map(call => call.join(' '));
    expect(asked.filter(call => /issues\?state=all&labels=box-bounty/.test(call))).toHaveLength(1);
    lookBounty(world.repo, world.id, 1);
    const commit = commitFor(world.repo, world.id, 1) ?? '';
    refused(() => applyBounty(world.repo, world.id, 1, { commit }), 'reward-edited');
    expect(applyBounty(world.repo, world.id, 1, { commit, reward: '0' }).outcome).toBe('applied');
  }, solver));

  it('a closed issue with a closing word still does not end its open record behind its back', () => postedFixture(world => {
    world.update({ comments: [{ body: `Withdrawn.\n\n<!-- box-bounty:${world.id}:close -->`, user: { login: 'owner' } }] });
    changeIssue(world, () => ({ state: 'closed' }));
    renderStatus(world.repo, { id: world.id });
    expect(loadRecord(world.repo, world.id).stage).not.toBe('withdrawn');
  }, solver));
});
