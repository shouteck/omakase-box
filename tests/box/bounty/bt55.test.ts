// BT55: a file's name cannot break the tool. On Windows a refused merge could leave a solver's non-ASCII file behind in the
// owner's tree (`rmSync` on Node 24.11.0).
import { cpSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { finalizeBounty } from '../../../packages/box-bounty/index.js';
import { applyGitHub, collectPullRequest, postToGitHub } from './github-solver.js';
import { fingerprint, git, makeRepo, ownerSays, runRoot, write } from './support.js';
import { planBounty } from './owner-settings.js';

describe('BT55 fault 2: a refused merge leaves nothing of the solution in the owner\'s tree', () => {
  it('3. a refused apply whose solution adds a non-ASCII file and a non-ASCII folder leaves the worktree and git status as before', () => {
    const repo = makeRepo({ 'src/app.py': 'x\n' });
    write(repo, 'TASK.md', 'the task\n');
    ownerSays(repo, 'allowed');
    const result = finalizeBounty(planBounty({ repoPath: repo, title: 'a task', taskPath: join(repo, 'TASK.md') }));
    const { destination } = postToGitHub(repo, result.id);
    // The repository moved on while the bounty was out, on the same lines: the solution will conflict.
    write(repo, 'src/app.py', 'moved on\n');
    git(repo, ['add', '-A']);
    git(repo, ['-c', 'user.name=bt55', '-c', 'user.email=bt55@test.invalid', 'commit', '-qm', 'moved on']);
    // The tool's own summary files under .box/ are not the solution's: status is compared without them.
    const owners = (status: string): string => status.split(String.fromCharCode(10)).filter(line => !line.includes('.box/')).join(String.fromCharCode(10));
    const before = { head: git(repo, ['rev-parse', 'HEAD']), status: owners(git(repo, ['status', '--porcelain'])), index: git(repo, ['ls-files', '--stage']), files: fingerprint(repo).files };

    const dir = join(runRoot('bt55-returned'), 'returned');
    cpSync(destination, dir, { recursive: true });
    write(dir, 'repo/src/app.py', 'fixed\n');
    write(dir, 'repo/café.txt', 'a non-ASCII file\n');
    write(dir, 'repo/папка/файл.txt', 'a file in a non-ASCII folder\n');
    collectPullRequest(repo, result.id, dir);

    expect(applyGitHub(repo, result.id).outcome).toBe('conflict');
    expect(git(repo, ['rev-parse', 'HEAD'])).toBe(before.head);
    expect(git(repo, ['ls-files', '--stage'])).toBe(before.index);
    expect(owners(git(repo, ['status', '--porcelain'])), 'git status moved').toBe(before.status);
    expect(fingerprint(repo).files, 'a file of the solution stayed in the owner\'s tree').toEqual(before.files);
    expect(existsSync(join(repo, 'café.txt')), 'café.txt stayed').toBe(false);
    expect(existsSync(join(repo, 'папка')), 'папка stayed').toBe(false);
  });
});
