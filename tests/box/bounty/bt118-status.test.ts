// BT118: what `status` asks GitHub for, what it says when GitHub cannot be read, and what a command does with an old
// database or a folder it cannot write.
import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BountyRefused, bountyFolder, closeBounty, createBounty, postBounty, renderStatus } from '../../../packages/box-bounty/index.js';
import { fixture, type GithubFixture } from './github-fixture.js';
import { git } from './support.js';

const another = (context: GithubFixture, title: string): string =>
  createBounty({ repoPath: context.repo, taskPath: join(context.repo, 'TASK.md'), title, reward: '1' }).id;

/** The GitHub requests one command made: `gh version` is a process, not a request. */
const requests = (context: GithubFixture, command: () => unknown): number => {
  const before = context.state().calls.length;
  command();
  return context.state().calls.slice(before).filter(call => call[0] === 'api').length;
};

describe('BT118: the number of GitHub calls of status', { timeout: 300000 }, () => {
  it('is pinned for 1 and 5 open bounties, and status <id> does not grow with the number open', () => fixture(context => {
    const { repo, id } = context;
    postBounty(repo, id, 'github');
    const one = { all: requests(context, () => renderStatus(repo)), asked: requests(context, () => renderStatus(repo, { id })) };
    for (const title of ['two', 'three', 'four', 'five']) postBounty(repo, another(context, title), 'github');
    const five = { all: requests(context, () => renderStatus(repo)), asked: requests(context, () => renderStatus(repo, { id })) };
    expect(renderStatus(repo)).toContain('5 open bounties');
    expect({ one, five }).toEqual({ one: { all: 5, asked: 6 }, five: { all: 13, asked: 6 } });
  }, 'Repair app', undefined, undefined, undefined, 5));
});

describe('BT118: status and the files of this computer', () => {
  it('shows the files with one line when GitHub cannot be read', () => fixture(context => {
    const { repo, id, update } = context;
    postBounty(repo, id, 'github');
    const draft = another(context, 'kept here');
    update({ fail: '/issues' });
    const said = renderStatus(repo);
    expect(said).toContain(draft);
    expect(said).not.toContain(id);
    expect(said.split('\n').filter(line => line.includes('GitHub was not read'))).toHaveLength(1);
  }, 'Repair app', undefined, undefined, undefined, 5));

  it('leaves an old box.db as it was, byte for byte', () => fixture(context => {
    const { repo, id } = context;
    const folder = join(repo, git(repo, ['rev-parse', '--git-common-dir']), 'box');
    mkdirSync(folder, { recursive: true });
    const old = Buffer.from('SQLite format 3\0 — an older version wrote this\n');
    writeFileSync(join(folder, 'box.db'), old);
    renderStatus(repo);
    postBounty(repo, id, 'github');
    const said = renderStatus(repo);
    closeBounty(repo, id);
    expect(readFileSync(join(folder, 'box.db'))).toEqual(old);
    expect(readdirSync(folder)).toEqual(['box.db']);
    expect(said).not.toContain('box.db');
  }, 'Repair app', undefined, undefined, undefined, 5));

  // A folder's write permission is not a thing chmod takes away on Windows.
  it.skipIf(process.platform === 'win32')('a folder that cannot be written refuses before anything leaves the computer', () => fixture(context => {
    const { repo, bare, id, state } = context;
    const folder = bountyFolder(repo);
    chmodSync(folder, 0o500);
    try {
      let refused: unknown;
      try { postBounty(repo, id, 'github'); } catch (error) { refused = error; }
      expect(refused).toBeInstanceOf(BountyRefused);
      expect((refused as BountyRefused).reason).toBe('record-write-failed');
      expect(state().issues).toEqual([]);
      expect(git(bare, ['for-each-ref', 'refs/heads/box-bounty'])).toBe('');
    } finally { chmodSync(folder, 0o700); }
  }, 'Repair app', undefined, undefined, undefined, 5));
});
