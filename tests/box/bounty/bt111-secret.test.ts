// BT111: the owner's safe-to-publish entry cannot publish a never-ship file, and a .boxignore entry
// is the way to keep a working file out of a post. The secret value is built at run time.
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { canonicalFolder } from '../../../packages/box-bounty/folder.js';
import { CLI_DIST, git, write } from './support.js';
import { fixture } from './github-fixture.js';
import { writeOwnerSettings } from './owner-settings.js';

const cli = (root: string, ...args: string[]) => spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args], { cwd: root, encoding: 'utf8', env: process.env, timeout: 60000 });
const secretValue = 'aB3' + 'q'.repeat(30);
const fixture5 = (run: Parameters<typeof fixture>[0]) => fixture(run, undefined, undefined, undefined, undefined, 5);
// The files on the bounty branch in the stand-in remote; empty when the branch was never pushed.
const branchFiles = (bare: string, id: string): string => {
  try { return git(bare, ['ls-tree', '-r', '--name-only', `refs/heads/box-bounty/${id}`]); } catch { return ''; }
};
const safeList = (repo: string, paths: string[]): void =>
  writeOwnerSettings({ publishing: { [canonicalFolder(repo)]: { never: [], safe: paths } } });
const commitSecret = (repo: string, path: string): void => {
  write(repo, path, `api_key = "${secretValue}"\n`);
  git(repo, ['add', path]);
  git(repo, ['commit', '-qm', `add ${path}`]);
};

describe('a safe-to-publish entry never publishes a never-ship file', () => {
  it('a hand-written safe entry for .env does not publish .env, and the secret reaches no GitHub state', () => fixture5(({ repo, id, bare, state }) => {
    commitSecret(repo, '.env');
    safeList(repo, ['.env']);
    const out = cli(repo, 'post', id, '--to', 'github');
    expect(out.stdout + out.stderr).not.toContain(secretValue);
    expect(branchFiles(bare, id)).not.toContain('.env');
    expect(JSON.stringify(state())).not.toContain(secretValue);
  }));

  it('a path in .boxignore that is also safe-listed is not published either', () => fixture5(({ repo, id, bare, state }) => {
    write(repo, '.boxignore', 'config/creds.txt\n');
    git(repo, ['add', '.boxignore']);
    git(repo, ['commit', '-qm', 'owner ignore list']);
    commitSecret(repo, 'config/creds.txt');
    safeList(repo, ['config/creds.txt']);
    const out = cli(repo, 'post', id, '--to', 'github');
    expect(out.stdout + out.stderr).not.toContain(secretValue);
    expect(branchFiles(bare, id)).not.toContain('config/creds.txt');
    expect(JSON.stringify(state())).not.toContain(secretValue);
  }));

  it('a .boxignore entry alone keeps a committed secret file out of the post, so the message can name it', () => fixture5(({ repo, id, bare, state }) => {
    write(repo, '.boxignore', 'config/creds.txt\n');
    git(repo, ['add', '.boxignore']);
    git(repo, ['commit', '-qm', 'owner ignore list']);
    commitSecret(repo, 'config/creds.txt');
    const out = cli(repo, 'post', id, '--to', 'github');
    expect(out.stdout + out.stderr).not.toContain(secretValue);
    expect(out.stdout).not.toContain('nothing was published');
    expect(branchFiles(bare, id)).not.toContain('config/creds.txt');
    expect(JSON.stringify(state())).not.toContain(secretValue);
  }));
});
