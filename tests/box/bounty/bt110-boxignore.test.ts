import { planBounty } from './owner-settings.js';
// BT110: `.boxignore` must do the job of the never-publish list before that list's command is removed. Each case below
// is one way a file can reach a bounty: committed but not pushed; uncommitted and sent with the bounty; named with
// --include. A look-alike spelling and another letter case must hold too, as the never list does.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BountyRefused, finalizeBounty, postBounty, shipRules } from '../../../packages/box-bounty/index.js';
import { fixture } from './github-fixture.js';
import { git, write } from './support.js';

const LIST = 'secret-notes.md';

function bounty(repo: string): string {
  write(repo, 'TASK.md', 'the task\n');
  return finalizeBounty(planBounty({ repoPath: repo, why: 'a reason', title: 'a task', taskPath: join(repo, 'TASK.md') })).id;
}

function refusal(run: () => unknown): BountyRefused | null {
  try { run(); return null; }
  catch (error) { return error instanceof BountyRefused ? error : null; }
}

describe('BT110: .boxignore holds where the never list held', () => {
  it('committed but not pushed: refused by name', () => fixture(({ repo }) => {
    write(repo, '.boxignore', `${LIST}\n`);
    const id = bounty(repo);
    write(repo, LIST, 'the owner keeps this\n');
    git(repo, ['add', LIST]);
    git(repo, ['commit', '-qm', 'notes']);
    const thrown = refusal(() => postBounty(repo, id, 'github'));
    expect(thrown?.reason).toBe('github-never-ship');
    expect(thrown?.message).toContain(`"${LIST}" (rule 'owner-list')`);
  }));

  it('committed but not pushed, under a look-alike spelling of the name: refused by name', () => fixture(({ repo }) => {
    write(repo, '.boxignore', `${LIST}\n`);
    const id = bounty(repo);
    const lookAlike = 'secret-n\u043etes.md'; // Cyrillic o for Latin o
    write(repo, lookAlike, 'the owner keeps this\n');
    git(repo, ['add', lookAlike]);
    git(repo, ['commit', '-qm', 'notes']);
    const thrown = refusal(() => postBounty(repo, id, 'github'));
    expect(thrown?.reason).toBe('github-never-ship');
    expect(thrown?.message).toContain("(rule 'owner-list')");
  }));

  it('uncommitted and sent with the bounty: refused by name', () => fixture(({ repo, bare }) => {
    // The file is already public in the repository's branch; the owner lists it afterwards and edits it here.
    write(repo, LIST, 'public at first\n');
    git(repo, ['add', LIST]);
    git(repo, ['commit', '-qm', 'notes']);
    git(repo, ['push', '-q', bare, 'HEAD:refs/heads/main']);
    write(repo, '.boxignore', `${LIST}\n`);
    const id = bounty(repo);
    write(repo, LIST, 'edited here, not committed\n');
    const thrown = refusal(() => postBounty(repo, id, 'github', { choice: { withChanges: true, include: [] } }));
    expect(thrown?.reason).toBe('github-never-ship');
    expect(thrown?.message).toContain(`"${LIST}" (rule 'owner-list')`);
  }));

  it('named with --include: refused by name', () => fixture(({ repo }) => {
    write(repo, '.boxignore', `${LIST}\n`);
    const id = bounty(repo);
    write(repo, LIST, 'untracked, named by hand\n');
    const thrown = refusal(() => postBounty(repo, id, 'github', { choice: { withChanges: false, include: [LIST] } }));
    expect(thrown).not.toBeNull();
    expect(thrown?.message).toContain('owner-list');
  }));

  it('a look-alike spelling and another letter case are matched by the rule, as the never list matches them', () => fixture(({ repo }) => {
    write(repo, '.boxignore', `Secret-Notes.md\n`);
    const rules = shipRules(repo);
    const held = (path: string): boolean => rules.some(rule => rule.match(path));
    expect(held('secret-notes.md')).toBe(true);
    expect(held('SECRET-NOTES.MD')).toBe(true);
    expect(held('secret-n\u043etes.md')).toBe(true);
    expect(held('secret-notes.txt')).toBe(false);
  }));
});
