// BT52 — a later agent on another machine can finish a bounty. A real second
// clone of the bare remote; it reads the bounty from GitHub.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { closeBounty, loadRecord, lookBounty, postBounty, renderStatus } from '../../../packages/box-bounty/index.js';
import { mergeAndAccept } from './finish.js';
import { fixture, headOfPull, postedFixture, type GithubFixture } from './github-fixture.js';
import { CLI_DIST, git, runRoot } from './support.js';

// Run on the other machine: its own clone.
function machineB(world: GithubFixture) {
  git(world.bare, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  const repo = join(runRoot('bt52-machine-b'), 'repo');
  execFileSync('git', ['-c', `safe.directory=${world.bare}`, 'clone', '--no-local', world.bare, repo], { encoding: 'utf8', stdio: 'pipe' });
  git(repo, ['remote', 'set-url', 'origin', 'git@github.com:owner/project.git']);
  git(repo, ['config', 'user.name', 'Owner']);
  git(repo, ['config', 'user.email', 'owner@test.invalid']);
  const on = <T>(action: () => T): T => action();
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

  it('fresh clone, merge then accept: and GitHub marks it merged', () => postedFixture(world => {
    const b = machineB(world);
    b.on(() => {
      const result = mergeAndAccept(b.repo, world.id, 1, { commit: headOfPull(world, 1) });
      expect(git(b.repo, ['merge-base', '--is-ancestor', world.waitingPr, 'HEAD'])).toBe('');
      expect(loadRecord(b.repo, world.id).github!.pending).toBeNull();
      const ended = renderStatus(b.repo);
      expect(ended).not.toContain('continue the saved job');
      closeBounty(b.repo, world.id);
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
    b.on(() => { mergeAndAccept(b.repo, world.id, 1, { commit: headOfPull(world, 1) }); closeBounty(b.repo, world.id); });
    const comments = world.state().comments.length;
    // The merge reaches this computer as any commit does; until then there is no ending it can confirm.
    git(world.repo, ['pull', '-q', '--no-rebase', b.repo, 'main']);
    const head = git(world.repo, ['rev-parse', 'HEAD']);
    const status = renderStatus(world.repo);
    expect(status).toContain('no open bounties');
    expect(mergeAndAccept(world.repo, world.id, 1, { commit: headOfPull(world, 1) }).posted).toBe(false);
    closeBounty(world.repo, world.id);
    expect(world.state().comments.length).toBe(comments);
    expect(git(world.repo, ['rev-parse', 'HEAD'])).toBe(head);
  }, { prAuthor: 'solver1' }));

  it('two machines racing: the second has already looked, merges the accepted solution itself and posts nothing', () => postedFixture(world => {
    const b = machineB(world);
    b.on(() => lookBounty(b.repo, world.id, 1));
    const c = machineB(world);
    c.on(() => mergeAndAccept(c.repo, world.id, 1, { commit: headOfPull(world, 1) }));
    const comments = world.state().comments.length;
    b.on(() => expect(mergeAndAccept(b.repo, world.id, 1, { commit: headOfPull(world, 1) })).toMatchObject({ posted: false }));
    expect(world.state().comments).toHaveLength(comments);
  }, { prAuthor: 'solver1' }));

  it('close on a second machine ends it on GitHub', () => postedFixture(world => {
    const b = machineB(world);
    b.on(() => expect(closeBounty(b.repo, world.id).outcome).toBe('closed'));
    expect(world.state().issues[0]!.state).toBe('closed');
  }, { prAuthor: 'solver1' }));

});
