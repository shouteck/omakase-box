
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadRecord, postBounty, renderStatus } from '../../../packages/box-bounty/index.js';
import { repositoryIdentity, requireRepository } from '../../../packages/box-bounty/repository.js';
import { git, makeRepo } from './support.js';
import { bountyFolder } from '../../../packages/box-bounty/index.js';
import { githubRepository, refused } from './github-fixture.js';

// BT16: a checkout with several GitHub remotes — the fork workflow and the
// mirror — is `origin`'s repository. Non-GitHub remotes are ignored, and a
// checkout with several and no `origin` refuses by name.
function fork(): string {
  const root = makeRepo({ 'app.txt': 'broken\n', 'TASK.md': 'repair it\n' });
  git(root, ['remote', 'add', 'origin', 'https://github.com/me/project.git']);
  git(root, ['remote', 'add', 'upstream', 'https://github.com/owner/project.git']);
  return root;
}
const asked = (root: string) => ({ root, taskPath: join(root, 'TASK.md'), reward: '1' });
function post(root: string) {
  const world = githubRepository(root);
  const result = world.run(() => postBounty(asked(root)));
  if (result.outcome !== 'posted') throw new Error(result.outcome);
  return { id: result.record.id, record: result.record, world };
}

describe('a checkout with several remotes: the cases that do not choose the repository', () => {
  it('case 5: a GitLab mirror remote, and a GitLab pushurl on the GitHub remote, are ignored completely', () => {
    const root = makeRepo({ 'app.txt': 'broken\n', 'TASK.md': 'repair it\n' });
    git(root, ['remote', 'add', 'origin', 'https://github.com/owner/project.git']);
    git(root, ['remote', 'add', 'mirror', 'https://gitlab.com/me/project.git']);
    git(root, ['remote', 'set-url', '--push', '--add', 'origin', 'https://gitlab.com/me/project-push.git']);
    expect(repositoryIdentity(root)).toBe('owner/project');
    expect(renderStatus(root)).not.toContain('the first post will wait for the owner'); // BT104: no wait for a first post
    const { record, world } = post(root);
    // The post reached GitHub's canonical URL only — a fetch or push aimed
    // at gitlab.com would have died on the network guard, not posted.
    expect(record.github.issue!.url).toContain('github.com/owner/project/issues/');
    expect(world.state().issues).toHaveLength(1);
  });
  it('case 6: one remote naming two different GitHub addresses still refuses github-remote-mismatch', () => {
    const root = makeRepo({ 'app.txt': 'broken\n', 'TASK.md': 'repair it\n' });
    git(root, ['remote', 'add', 'origin', 'https://github.com/owner/project.git']);
    git(root, ['remote', 'set-url', '--push', '--add', 'origin', 'https://github.com/other/project.git']);
    refused(() => repositoryIdentity(root), 'github-remote-mismatch');
    refused(() => requireRepository(root), 'github-remote-mismatch');
  });
  it('case 10: a rewrite redirecting the chosen repository refuses; a rewrite on the other candidate is ignored', () => {
    const root = fork();
    git(root, ['config', 'url.https://github.com/evil/elsewhere.git.insteadOf', 'https://github.com/me/project.git']);
    refused(() => repositoryIdentity(root), 'repository-destination-mismatch');
    git(root, ['config', '--unset', 'url.https://github.com/evil/elsewhere.git.insteadOf']);
    git(root, ['config', 'url.https://github.com/evil/elsewhere.git.insteadOf', 'https://github.com/owner/project.git']);
    expect(repositoryIdentity(root)).toBe('me/project');
  });
  it('case 11: a different repository at the same folder is judged on its own remotes', () => {
    const root = fork();
    expect(repositoryIdentity(root)).toBe('me/project');
    rmSync(join(root, '.git'), { recursive: true, force: true });
    git(root, ['init', '-b', 'main', '-q']);
    git(root, ['add', '-A']);
    git(root, ['-c', 'user.name=bt16-test', '-c', 'user.email=bt16@test.invalid', 'commit', '-qm', 'base']);
    git(root, ['remote', 'add', 'origin', 'https://github.com/other/thing.git']);
    expect(repositoryIdentity(root)).toBe('other/thing');
  });
  it('case 12: the GitHub sign-in without push permission refuses github-push-denied before anything is published', () => {
    const root = makeRepo({ 'app.txt': 'broken\n', 'TASK.md': 'repair it\n' });
    git(root, ['remote', 'add', 'origin', 'https://github.com/owner/project.git']);
    const world = githubRepository(root);
    world.update({ push: false });
    try {
      world.run(() => postBounty(asked(root)));
      expect.unreachable('expected a refusal');
    } catch (error) {
      expect(error).toMatchObject({ reason: 'github-push-denied' });
      expect(String(error)).toContain('cannot push to owner/project');
    }
    expect(world.state().issues).toEqual([]);
    expect(world.state().labels).toEqual([]);
    expect(git(world.bare, ['branch', '--list', 'box-bounty/*'])).toBe('');
  });

});

// The repository is the one GitHub remote this checkout has, else origin; a posted bounty keeps the repository it was
// posted to.
describe('the repository of a checkout with several GitHub remotes: origin', () => {
  it('origin is posted to, whatever git config omakase.remote says', () => {
    const root = fork();
    git(root, ['config', '--local', 'omakase.remote', 'upstream']);
    const { id, world } = post(root);
    expect(world.state().issues[0]?.html_url).toContain('github.com/me/project/issues/');
    expect(world.run(() => loadRecord(root, id).github?.repository)).toBe('me/project');
  });

  it('several GitHub remotes and no origin: refused with the step to take, nothing changes', () => {
    const root = makeRepo({ 'app.txt': 'broken\n', 'TASK.md': 'repair it\n' });
    git(root, ['remote', 'add', 'upstream', 'https://github.com/owner/project.git']);
    git(root, ['remote', 'add', 'backup', 'https://github.com/me/project.git']);
    expect(() => postBounty(asked(root))).toThrow('several GitHub repositories, and none is origin');
    refused(() => postBounty(asked(root)), 'repository-choice-needed');
    expect(existsSync(bountyFolder(root))).toBe(false);
  });

  it('a posted bounty keeps its repository: origin changed afterwards is refused, nothing changes', () => {
    const root = fork();
    const { id, world } = post(root);
    const before = git(root, ['remote', 'get-url', 'origin']);
    git(root, ['remote', 'set-url', 'origin', 'https://github.com/owner/project.git']);
    const issues = world.state().issues.length;
    // The fake serves only the repository it posted to, so the origin named now is not public to it and the post refuses
    // before the repository check runs; the record's repository is never moved either way.
    world.run(() => {
      let reason = '';
      try { postBounty(asked(root)); expect.unreachable('expected a refusal'); }
      catch (error) { reason = (error as { reason: string }).reason; }
      // master's gh.ts names the 404 as github-repository-missing; still a refusal with nothing posted.
      expect(reason).toMatch(/^github-(visibility-unreadable|private-repository|repository-missing|bounty-mismatch)$/);
    });
    // The bounty stays where it was posted: with origin back, it reads from there.
    git(root, ['remote', 'set-url', 'origin', before]);
    expect(world.run(() => loadRecord(root, id).github?.repository)).toBe('me/project');
    expect(world.state().issues).toHaveLength(issues);
  });

});
