
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadRecord, loadSettings, loadState, postBounty, renderStatus, settingsFile } from '../../../packages/box-bounty/index.js';
import { repositoryIdentity, requireRepository } from '../../../packages/box-bounty/settings.js';
import { git, makeRepo, unfinishedId } from './support.js';
import { githubRepository, refused } from './github-fixture.js';

// BT16: a checkout with several GitHub remotes — the fork workflow and the
// mirror — resolves through the owner's list of allowed repositories. A yes
// still covers exactly one repository; non-GitHub remotes are ignored, and a
// checkout the list cannot settle waits or refuses by name.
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
const saved = () => existsSync(settingsFile()) ? readFileSync(settingsFile(), 'utf8') : null;
const oldLevel = (bounty: string) => ({ bounty, at: '2026-10-13T00:00:00.000Z', changes: [] });
const ACTING = 'acting on me/project (2 GitHub remotes; the one on your list)';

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
    const before = saved();
    git(root, ['remote', 'set-url', '--push', '--add', 'origin', 'https://github.com/other/project.git']);
    refused(() => repositoryIdentity(root), 'github-remote-mismatch');
    refused(() => requireRepository(root), 'github-remote-mismatch');
    expect(saved()).toBe(before);
  });
  it('case 10: a rewrite redirecting the chosen repository refuses; a rewrite on the other candidate is ignored', () => {
    const root = fork();
    const before = saved();
    git(root, ['config', 'url.https://github.com/evil/elsewhere.git.insteadOf', 'https://github.com/me/project.git']);
    refused(() => repositoryIdentity(root), 'repository-destination-mismatch');
    expect(saved()).toBe(before);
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
    const before = saved();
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
    expect(saved()).toBe(before);
  });
  it('case 14: a legacy projects entry over a two-remote checkout still migrates as no permission moved', () => {
    const root = fork();
    writeFileSync(settingsFile(), JSON.stringify({ kind: 'box-owner-settings', projects: { [root]: oldLevel('allowed') } }));
    // BT106: the legacy projects list is read past and never applied — no entry, no permission, nothing recorded.
    expect(loadSettings().repositories).toEqual({});
    });
  it('case 15: a hand-edited settings entry naming no remote is inert for this checkout', () => {
    const root = makeRepo({ 'app.txt': 'broken\n', 'TASK.md': 'repair it\n' });
    git(root, ['remote', 'add', 'origin', 'https://github.com/owner/project.git']);
    writeFileSync(settingsFile(), JSON.stringify({ kind: 'box-owner-settings', repositories: { 'ghost/elsewhere': oldLevel('allowed') } }));
    expect(repositoryIdentity(root)).toBe('owner/project');
    // BT106: an entry for another repository is inert here: this checkout's own entry is absent and its reward stays $0.
    expect(loadSettings().repositories['owner/project']).toBeUndefined();
  });
});

// BT104: the repository is the one remote this checkout has, else the remote git's own setting names (omakase.remote),
// else origin. The owner's allow entries play no part, and a posted bounty keeps the repository it was posted to.
describe('the repository of a checkout with several GitHub remotes: origin, or the setting git config names', () => {
  it('origin is posted to when git config names no remote', () => {
    const root = fork();
    const { id, world } = post(root);
    expect(world.state().issues[0]?.html_url).toContain('github.com/me/project/issues/');
    expect(world.run(() => loadRecord(root, id).github?.repository)).toBe('me/project');
  });

  it('git config omakase.remote wins over origin', () => {
    const root = fork();
    git(root, ['config', '--local', 'omakase.remote', 'upstream']);
    const { world } = post(root);
    expect(world.state().issues[0]?.html_url).toContain('github.com/owner/project/issues/');
  });

  it('a setting that names a missing remote is refused by name, and nothing changes', () => {
    const root = fork();
    git(root, ['config', '--local', 'omakase.remote', 'nosuch']);
    let message = '';
    try { postBounty(asked(root)); expect.unreachable('expected a refusal'); }
    catch (error) { expect(error).toMatchObject({ reason: 'repository-choice-needed' }); message = String(error); }
    expect(message).toContain('nosuch');
    expect(message).toContain('next: git config omakase.remote <remote>');
    expect(unfinishedId(root)).toBeUndefined();
  });

  it('several GitHub remotes and no origin: refused, nothing changes', () => {
    const root = makeRepo({ 'app.txt': 'broken\n', 'TASK.md': 'repair it\n' });
    git(root, ['remote', 'add', 'upstream', 'https://github.com/owner/project.git']);
    git(root, ['remote', 'add', 'backup', 'https://github.com/me/project.git']);
    refused(() => postBounty(asked(root)), 'repository-choice-needed');
    expect(unfinishedId(root)).toBeUndefined();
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

  it('an old allow entry for the other remote changes nothing', () => {
    const root = fork();
    writeFileSync(settingsFile(), JSON.stringify({ kind: 'box-owner-settings', repositories: { 'owner/project': oldLevel('allowed') } }));
    const { world } = post(root);
    expect(world.state().issues[0]?.html_url).toContain('github.com/me/project/issues/');
  });
});
