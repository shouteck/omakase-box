// BT52 — a later agent on another machine can finish a bounty. A real second
// clone of the bare remote with its own owner-settings folder; it reads the bounty from GitHub.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyBounty, closeBounty, loadRecord, lookBounty, postBounty, renderStatus } from '../../../packages/box-bounty/index.js';
import { fixture, headOfPull, postedFixture, refused, type GithubFixture } from './github-fixture.js';
import { CLI_DIST, git, rewriteRecordRaw, runRoot } from './support.js';

const allowed = (bounty: 'allowed' | 'ask' | null | 'nothing-written'): string => {
  const dir = join(runRoot('bt52-settings'), 'settings');
  mkdirSync(dir, { recursive: true });
  if (bounty !== 'nothing-written') writeFileSync(join(dir, 'settings.json'), JSON.stringify({ kind: 'box-owner-settings', repositories: { 'owner/project': { bounty, at: '2026-10-01T00:00:00.000Z', changes: [] } } }));
  return dir;
};

// Run on the other machine: its own clone and its own owner settings.
function machineB(world: GithubFixture, bounty: 'allowed' | 'ask' | null | 'nothing-written' = 'allowed') {
  git(world.bare, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  const repo = join(runRoot('bt52-machine-b'), 'repo');
  execFileSync('git', ['-c', `safe.directory=${world.bare}`, 'clone', '--no-local', world.bare, repo], { encoding: 'utf8', stdio: 'pipe' });
  git(repo, ['remote', 'set-url', 'origin', 'git@github.com:owner/project.git']);
  const settings = allowed(bounty);
  const on = <T>(action: () => T): T => {
    const before = process.env.BOX_BOUNTY_SETTINGS_DIR;
    process.env.BOX_BOUNTY_SETTINGS_DIR = settings;
    try { return action(); } finally { process.env.BOX_BOUNTY_SETTINGS_DIR = before; }
  };
  return { repo, on };
}

describe('a later agent on another machine can finish a bounty', { timeout: 180000 }, () => {
  it('fresh clone: status shows the waiting pull request; look shows the change, framed as the solver\'s', () => postedFixture(world => {
    const b = machineB(world);
    b.on(() => {
      const status = renderStatus(b.repo);
      expect(status).toContain(`#1 by`);
      // BT118: a bounty read from GitHub has no job context, and says nothing about one.
      expect(status).not.toContain('Picked up on this machine');
      const look = lookBounty(b.repo, world.id, 1);
      expect(look.solution.commit).toBe(world.waitingPr);
      expect(look.diff).toContain('fixed');
      const cli = spawnSync(process.execPath, [CLI_DIST, 'bounty', 'look', world.id, '1'], { cwd: b.repo, encoding: 'utf8', env: process.env, timeout: 60000 });
      expect(cli.status, cli.stderr).toBe(0);
      expect(cli.stdout.toLowerCase()).toContain('solver');
      expect(cli.stdout).toContain('fixed');
    });
  }, { prAuthor: 'solver1' }));

  it('fresh clone, apply: merges, and GitHub marks it merged', () => postedFixture(world => {
    const b = machineB(world);
    b.on(() => {
      const result = applyBounty(b.repo, world.id, 1, { commit: headOfPull(world, 1) });
      expect(result.outcome).toBe('applied');
      expect(git(b.repo, ['merge-base', '--is-ancestor', world.waitingPr, 'HEAD'])).toBe('');
      expect(loadRecord(b.repo, world.id).github!.pending).toBeNull();
      const ended = renderStatus(b.repo);
      expect(ended).not.toContain('continue the saved job');
    });
    expect(world.state().prs[0]!.merged).toBe(true);
    expect(world.state().issues[0]!.state).toBe('closed');
  }, { prAuthor: 'solver1' }));

  it('a fresh clone goes straight to look with no status first', () => postedFixture(world => {
    const b = machineB(world);
    b.on(() => expect(lookBounty(b.repo, world.id, 1).solution.commit).toBe(world.waitingPr));
  }, { prAuthor: 'solver1' }));

  it('the posting machine runs afterwards: it sees the bounty ended, and nothing is done twice', () => postedFixture(world => {
    const b = machineB(world);
    b.on(() => applyBounty(b.repo, world.id, 1, { commit: headOfPull(world, 1) }));
    const comments = world.state().comments.length;
    // The merge reaches this computer as any commit does; until then there is no ending it can confirm.
    git(world.repo, ['pull', '-q', '--no-rebase', b.repo, 'main']);
    const head = git(world.repo, ['rev-parse', 'HEAD']);
    const status = renderStatus(world.repo);
    expect(status).toContain('no open bounties');
    expect(loadRecord(world.repo, world.id).stage).toBe('applied');
    expect(loadRecord(world.repo, world.id).events.at(-1)?.command).toBe('shared');
    expect(applyBounty(world.repo, world.id, 1, { commit: headOfPull(world, 1) }).outcome).toBe('applied');
    closeBounty(world.repo, world.id);
    expect(world.state().comments.length).toBe(comments);
    expect(git(world.repo, ['rev-parse', 'HEAD'])).toBe(head);
  }, { prAuthor: 'solver1' }));

  it('two machines racing: the second has already collected, sees the first\'s merge, and merges nothing', () => postedFixture(world => {
    const b = machineB(world);
    b.on(() => lookBounty(b.repo, world.id, 1));
    const c = machineB(world);
    c.on(() => applyBounty(c.repo, world.id, 1, { commit: headOfPull(world, 1) }));
    const before = git(b.repo, ['rev-parse', 'HEAD']);
    b.on(() => refused(() => applyBounty(b.repo, world.id, 1, { commit: headOfPull(world, 1) }), 'github-ending-unconfirmed'));
    expect(git(b.repo, ['rev-parse', 'HEAD'])).toBe(before);
    git(b.repo, ['pull', '-q', '--no-rebase', c.repo, 'main']);
    const head = git(b.repo, ['rev-parse', 'HEAD']);
    b.on(() => {
      expect(applyBounty(b.repo, world.id, 1, { commit: headOfPull(world, 1) }).outcome).toBe('applied');
      expect(loadRecord(b.repo, world.id).events.at(-1)?.command).toBe('shared');
    });
    expect(git(b.repo, ['rev-parse', 'HEAD'])).toBe(head);
  }, { prAuthor: 'solver1' }));

  it('close on a second machine ends it on GitHub', () => postedFixture(world => {
    const b = machineB(world);
    b.on(() => expect(closeBounty(b.repo, world.id, 'not wanted').outcome).toBe('rejected'));
    expect(world.state().issues[0]!.state).toBe('closed');
  }, { prAuthor: 'solver1' }));

});

// BT113: a legacy resume note on an old record never reaches the issue; --resume is removed.
it('a legacy resume note never enters the issue', () => fixture(world => {
  rewriteRecordRaw(world.repo, world.id, record => { record['resume'] = { kind: 'recorded', branch: 'main', commit: 'a'.repeat(40), changed: [], note: 'PRIVATE-NOTE-TEXT' }; });
  postBounty(world.repo, world.id, 'github');
  expect(JSON.stringify(world.state().issues)).not.toContain('PRIVATE-NOTE-TEXT');
}));
