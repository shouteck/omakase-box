// BT102 — any copy of a project can finish a bounty by reading GitHub. A second clone of the bare remote with its own
// owner settings and no shared notes: they are deleted from the remote before the clone and checked absent after it.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { allowBounty, applyBounty, BountyRefused, changeConfig, closeBounty, loadRecord, lookBounty, renderStatus, setMergeNoticeListener } from '../../../packages/box-bounty/index.js';
import { boundAmount, readFormat, renderFormat } from '../../../packages/box-bounty/format.js';
import { rewardDoubts } from '../../../packages/box-bounty/pay.js';
import { findBounty, readEnding } from '../../../packages/box-bounty/github-bounty.js';
import { postedFixture, refused, type GhState, type GithubFixture } from './github-fixture.js';
import { CLI_DIST, git, recordExists, runRoot, write } from './support.js';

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
const changeIssue = (world: GithubFixture, change: (issue: Issue) => Partial<Issue>) =>
  world.update({ issues: world.state().issues.map((issue, index) => index === 0 ? { ...issue, ...change(issue) } : issue) });
const withReward = (body: string, amount: number): string => {
  const read = readFormat(body);
  if (read.kind !== 'present') throw new Error('the fixture issue has no format block');
  return body.slice(0, read.start) + renderFormat({ ...read.value, schemaVersion: 2, reward: { amount, currency: 'USD' } });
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
      expect(look.attempt.commit).toBe(world.waitingPr);
      expect(look.diff).toContain('fixed');
      expect(recordExists(copy.repo, world.id)).toBe(true);
      expect(applyBounty(copy.repo, world.id, 1).outcome).toBe('applied');
      expect(git(copy.repo, ['merge-base', '--is-ancestor', world.waitingPr, 'HEAD'])).toBe('');
      const head = git(copy.repo, ['rev-parse', 'HEAD']);
      const comments = world.state().comments.length;
      expect(applyBounty(copy.repo, world.id, 1).outcome).toBe('applied');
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
    copy.on(() => expect(lookBounty(copy.repo, world.id, 1).attempt.commit).toBe(world.waitingPr));
  }, solver));

  // @guards D4
  it('GitHub gives no permission: with nothing written here the merge waits, close is refused, and one answer releases that exact commit', () => postedFixture(world => {
    const copy = freshClone(world, null);
    copy.on(() => {
      const head = git(copy.repo, ['rev-parse', 'HEAD']);
      refused(() => applyBounty(copy.repo, world.id, 1), 'merge-held');
      refused(() => closeBounty(copy.repo, world.id), 'owner-permission-needed');
      untouched(world, head, copy.repo);
      expect(loadRecord(copy.repo, world.id).waiting?.merge?.commit).toBe(world.waitingPr);
      allowBounty(copy.repo, world.id);
      expect(loadRecord(copy.repo, world.id).stage).toBe('applied');
    });
    expect(world.state().prs[0]!.merged).toBe(true);
  }, solver));

  it('an approval is for the commit shown: a branch that moved underneath asks again', () => postedFixture(world => {
    const copy = freshClone(world, 'ask');
    copy.on(() => {
      refused(() => applyBounty(copy.repo, world.id, 1), 'merge-held');
      write(copy.repo, 'other.txt', 'moved\n');
      git(copy.repo, ['add', 'other.txt']);
      git(copy.repo, ['-c', 'user.name=o', '-c', 'user.email=o@test.invalid', 'commit', '-qm', 'moved']);
      refused(() => allowBounty(copy.repo, world.id), 'merge-approval-stale');
    });
    expect(world.state().prs[0]!.merged).not.toBe(true);
  }, solver));

  it('commits beneath the posted commit that main lacks are named by look; none are named when main has them', () => postedFixture(world => {
    const plain = freshClone(world);
    plain.on(() => expect(notices(() => lookBounty(plain.repo, world.id, 1))).not.toContain('branch lacks'));
    // Main on the remote goes back to an unrelated root, so the posted commit now carries work main never had.
    const posted = world.state().issues[0]!;
    const read = readFormat(posted.body);
    const commit = read.kind === 'present' ? read.value.workCommit : '';
    const tree = git(world.bare, ['rev-parse', `${commit}^{tree}`]);
    const root = git(world.bare, ['-c', 'user.name=o', '-c', 'user.email=o@test.invalid', 'commit-tree', tree, '-m', 'other root']);
    git(world.bare, ['update-ref', 'refs/heads/main', root]);
    const copy = freshClone(world);
    const said = copy.on(() => notices(() => lookBounty(copy.repo, world.id, 1)));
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
      expect(renderStatus(alone.repo)).toContain('opened by other accounts');
      for (const act of [() => lookBounty(alone.repo, world.id, 1), () => applyBounty(alone.repo, world.id, 1), () => closeBounty(alone.repo, world.id)]) refused(act, 'github-bounty-not-yours');
      expect(recordExists(alone.repo, world.id)).toBe(false);
      untouched(world, head, alone.repo);
    });
  }, solver));

  it('signed in as another account, the poster\'s own issue is refused', () => postedFixture(world => {
    world.update({ account: 'someone-else' });
    const copy = freshClone(world);
    copy.on(() => refused(() => applyBounty(copy.repo, world.id, 1), 'github-bounty-not-yours'));
  }, solver));

  // @guards M13
  it('a live branch at another commit, or gone, is refused', () => postedFixture(world => {
    git(world.bare, ['update-ref', `refs/heads/box-bounty/${world.id}`, world.waitingPr]);
    const moved = freshClone(world);
    moved.on(() => {
      const head = git(moved.repo, ['rev-parse', 'HEAD']);
      for (const act of [() => lookBounty(moved.repo, world.id, 1), () => applyBounty(moved.repo, world.id, 1), () => closeBounty(moved.repo, world.id)]) refused(act, 'github-branch-changed');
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
      expect(() => applyBounty(copy.repo, world.id, 2)).toThrow(BountyRefused);
      expect(git(copy.repo, ['rev-parse', 'HEAD'])).toBe(head);
    });
  }, solver));
});

describe('a reward read from GitHub is the owner\'s to confirm', { timeout: 180000 }, () => {
  const setReward = (repo: string, amount: number) => { changeConfig(repo, 'set', 'reward-limit', '1000'); changeConfig(repo, 'set', 'reward', String(amount)); };

  // @guards M14 D4
  it('edited by another account: the merge waits even where merges are allowed and the amounts agree; allow releases it', () => postedFixture(world => {
    changeIssue(world, issue => ({ body: withReward(issue.body, 25), editedBy: ['owner', 'collaborator'] }));
    const copy = freshClone(world);
    copy.on(() => {
      setReward(copy.repo, 25);
      const head = git(copy.repo, ['rev-parse', 'HEAD']);
      const held = message(() => applyBounty(copy.repo, world.id, 1));
      expect(held).toContain('merge-held');
      expect(held).toContain('$25');
      expect(held).toContain('an account other than yours');
      expect(loadRecord(copy.repo, world.id).waiting?.reason).toBe('owner-reward');
      refused(() => applyBounty(copy.repo, world.id, 1), 'merge-held');
      untouched(world, head, copy.repo);
      allowBounty(copy.repo, world.id);
      expect(loadRecord(copy.repo, world.id).stage).toBe('applied');
    });
  }, solver));

  it('edited by an account GitHub does not name counts as another account', () => postedFixture(world => {
    changeIssue(world, issue => ({ body: withReward(issue.body, 25), editedBy: [null] }));
    const copy = freshClone(world);
    copy.on(() => { setReward(copy.repo, 25); refused(() => applyBounty(copy.repo, world.id, 1), 'merge-held'); });
  }, solver));

  it('a reward other than this machine\'s setting waits; the same reward edited only by the poster does not', () => postedFixture(world => {
    changeIssue(world, issue => ({ body: withReward(issue.body, 25), editedBy: ['owner'] }));
    const differs = freshClone(world);
    differs.on(() => {
      setReward(differs.repo, 10);
      const held = message(() => applyBounty(differs.repo, world.id, 1));
      expect(held).toContain('$25');
      expect(held).toContain('$10');
    });
    const agrees = freshClone(world);
    agrees.on(() => { setReward(agrees.repo, 25); expect(applyBounty(agrees.repo, world.id, 1).outcome).toBe('applied'); });
  }, solver));

  it('merged by hand before the owner confirmed: the message says they were not asked and why', () => postedFixture(world => {
    changeIssue(world, issue => ({ body: withReward(issue.body, 25), editedBy: ['collaborator'] }));
    const copy = freshClone(world);
    copy.on(() => {
      setReward(copy.repo, 25);
      lookBounty(copy.repo, world.id, 1);
      git(copy.repo, ['-c', 'user.name=o', '-c', 'user.email=o@test.invalid', 'merge', '-q', '--no-ff', '-m', 'by hand', world.waitingPr]);
    });
    const closed = copy.cli('close', world.id);
    expect(closed.stdout + closed.stderr).toContain('You were not asked before this merge.');
    expect(closed.stdout + closed.stderr).toContain('an account other than yours may have edited that text');
  }, solver));
});

describe('a bounty that already ended', { timeout: 180000 }, () => {
  // One copy merges and pushes; the next one starts from nothing.
  const finished = (world: Posted, push = true): string => {
    const first = freshClone(world);
    return first.on(() => {
      applyBounty(first.repo, world.id, 1);
      if (push) git(first.repo, ['push', '-q', world.bare, 'HEAD:refs/heads/main']);
      return git(first.repo, ['rev-parse', 'HEAD']);
    });
  };

  it('merged and pushed: the next copy records the ending, merges nothing and writes nothing on GitHub', () => postedFixture(world => {
    changeIssue(world, issue => ({ body: withReward(issue.body, 25) }));
    const first = freshClone(world);
    const merge = first.on(() => {
      changeConfig(first.repo, 'set', 'reward-limit', '100'); changeConfig(first.repo, 'set', 'reward', '25');
      applyBounty(first.repo, world.id, 1);
      git(first.repo, ['push', '-q', world.bare, 'HEAD:refs/heads/main']);
      return git(first.repo, ['rev-parse', 'HEAD']);
    });
    const comments = world.state().comments.length;
    const copy = freshClone(world);
    copy.on(() => {
      expect(applyBounty(copy.repo, world.id, 1).outcome).toBe('applied');
      const record = loadRecord(copy.repo, world.id);
      expect(record.stage).toBe('applied');
      expect(record.events.at(-1)).toMatchObject({ command: 'shared', merge });
      closeBounty(copy.repo, world.id);
      const status = renderStatus(copy.repo, { id: world.id });
      expect(status).toContain('cannot tell whether that was paid');
      expect(status).not.toContain('payment owed');
      refused(() => changeConfig(copy.repo, 'set', 'paid', world.id), 'paid-nothing-owed');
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
      for (const act of [() => lookBounty(copy.repo, world.id, 1), () => applyBounty(copy.repo, world.id, 1)]) refused(act, 'github-ending-unconfirmed');
      expect(recordExists(copy.repo, world.id)).toBe(false);
      expect(git(copy.repo, ['rev-parse', 'HEAD'])).toBe(head);
    });
  }, solver));

  it('rejected: the next copy records the rejection and its reason', () => postedFixture(world => {
    const first = freshClone(world);
    first.on(() => closeBounty(first.repo, world.id, 'not wanted'));
    const copy = freshClone(world);
    copy.on(() => {
      closeBounty(copy.repo, world.id);
      expect(loadRecord(copy.repo, world.id)).toMatchObject({ stage: 'rejected' });
      expect(loadRecord(copy.repo, world.id).events.at(-1)?.reason).toBe('not wanted');
    });
  }, solver));

  it('two copies: the one that looked first sees the other\'s merge and merges nothing', () => postedFixture(world => {
    const slow = freshClone(world);
    slow.on(() => lookBounty(slow.repo, world.id, 1));
    const merge = finished(world);
    const head = git(slow.repo, ['rev-parse', 'HEAD']);
    slow.on(() => {
      dropNotes(world.bare);
      refused(() => applyBounty(slow.repo, world.id, 1), 'github-ending-unconfirmed');
      expect(git(slow.repo, ['rev-parse', 'HEAD'])).toBe(head);
      git(slow.repo, ['fetch', '-q', world.bare, 'refs/heads/main']);
      git(slow.repo, ['merge', '-q', '--ff-only', 'FETCH_HEAD']);
      expect(applyBounty(slow.repo, world.id, 1).outcome).toBe('applied');
      expect(git(slow.repo, ['rev-parse', 'HEAD'])).toBe(merge);
    });
  }, solver));

  // @guards M15
  it('a closing word counts only on a closed issue, from the poster, unedited', () => postedFixture(world => {
    const word = `Withdrawn.\n\n<!-- box-bounty:${world.id}:close -->`;
    world.update({ comments: [{ body: word, user: { login: 'owner' } }] });
    const open = freshClone(world);
    open.on(() => expect(lookBounty(open.repo, world.id, 1).attempt.commit).toBe(world.waitingPr));
    for (const comment of [{ body: word, user: { login: 'stranger' } }, { body: word, user: { login: 'owner' }, lastEditedAt: '2026-10-02T00:00:00Z' }]) {
      changeIssue(world, () => ({ state: 'closed' }));
      world.update({ comments: [comment] });
      const copy = freshClone(world);
      copy.on(() => refused(() => lookBounty(copy.repo, world.id, 1), 'github-ending-unconfirmed'));
    }
    world.update({ comments: [{ body: word, user: { login: 'owner' } }] });
    const ended = freshClone(world);
    ended.on(() => { renderStatus(ended.repo, { id: world.id }); expect(loadRecord(ended.repo, world.id).stage).toBe('withdrawn'); });
  }, solver));

  it('a closed-merged block counts only while no other account edited the issue', () => {
    const id = 'bt-0123456789ab';
    const merge = 'c'.repeat(40);
    const body = 'task\n' + renderFormat({ schemaVersion: 2, kind: 'box-bounty', id, repository: 'owner/project', workCommit: 'a'.repeat(40), branch: `box-bounty/${id}`, withChanges: false, createdAt: '2026-10-01T00:00:00.000Z', state: { kind: 'closed-merged', pullRequest: 3, commit: merge }, reward: { amount: 0, currency: 'USD' }, terms: 'merged-solution-earns-whole' });
    expect(readEnding(id, 'owner', body, { editedByOther: false, comments: [] })).toEqual({ stage: 'applied', merge, pullRequest: 3 });
    expect(readEnding(id, 'owner', body, { editedByOther: true, comments: [] })).toBeNull();
    const other = `Applied as commit ${merge}.\n\n<!-- box-bounty:bt-000000000000:apply -->`;
    expect(readEnding(id, 'owner', 'task', { editedByOther: false, comments: [{ body: other, by: 'owner', edited: false }] })).toBeNull();
  });
});

describe('the posting machine is unchanged', { timeout: 180000 }, () => {
  it('its record is not rebuilt, asks GitHub nothing new, and ignores a doubt that is not its own', () => postedFixture(world => {
    changeIssue(world, () => ({ editedBy: ['collaborator'] }));
    const before = loadRecord(world.repo, world.id);
    expect(before.adopted).toBeUndefined();
    expect(rewardDoubts(before)).toEqual([]);
    world.update({ calls: [] });
    renderStatus(world.repo);
    lookBounty(world.repo, world.id, 1);
    expect(applyBounty(world.repo, world.id, 1).outcome).toBe('applied');
    expect(loadRecord(world.repo, world.id).adopted).toBeUndefined();
    const asked = world.state().calls.map(call => call.join(' '));
    expect(asked.some(call => /issues\?state=(?:open|all)/.test(call) && !call.includes('/comments'))).toBe(false);
  }, solver));

  it('a closed issue with a closing word still does not end its open record behind its back', () => postedFixture(world => {
    world.update({ comments: [{ body: `Withdrawn.\n\n<!-- box-bounty:${world.id}:close -->`, user: { login: 'owner' } }] });
    changeIssue(world, () => ({ state: 'closed' }));
    renderStatus(world.repo, { id: world.id });
    expect(loadRecord(world.repo, world.id).stage).not.toBe('withdrawn');
  }, solver));
});
