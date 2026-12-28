import { refused, unpostedFixture } from './github-fixture.js';
import { post, postToGitHub, onGitHub, collectPullRequest, applyGitHub, closeGitHub, statusGitHub } from './github-solver.js';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BountyRefused, closeBounty, loadRecord, postBounty, renderStatus, resolveRepoRoot } from '../../../packages/box-bounty/index.js';
import type { BountyRecord } from '../../../packages/box-bounty/index.js';
import { CLI_DIST, RECORDS_DIR_REL, git, recordFilePath, listTree, makeRepo, ownerSays, readRecord, recordExists, runRoot, write, writeRecord, unfinishedId } from './support.js';

// The record and the lifecycle: the record file is written at create
// and the bounty moves drafted → posted through recorded events — or ends as
// withdrawn, or waits on the owner. The create-time capture is used while
// `create` runs and kept nowhere; records from before that carry `snapshot`
// and a `refs/box-bounty/<id>` pin and still load and close. Every wrong move
// is a named refusal, never a crash and never silence.

let nth = 0;
/** A posted bounty; each call is its own task, since the same task is one bounty. */
function created(repo: string) {
  write(repo, 'TASK.md', 'the task\n');
  return post(repo, { title: `a task ${++nth}` });
}

const expectRefusal = (fn: () => unknown, reason: string): BountyRefused => {
  try {
    fn();
    expect.unreachable('expected a refusal');
  } catch (error) {
    expect(error).toBeInstanceOf(BountyRefused);
    expect((error as BountyRefused).reason).toBe(reason);
    return error as BountyRefused;
  }
  throw new Error('unreachable');
};

describe('the bounty record', () => {
  it(`a post that stops keeps ${RECORDS_DIR_REL}/<id>.json at stage posting — no snapshot field`, () => unpostedFixture(({ repo, update }) => {
    update({ fail: '/issues', failWritesOnly: true });
    refused(() => postBounty({ root: repo, taskPath: join(repo, 'TASK.md'), reward: '1' }), 'github-post-incomplete');
    const record = readRecord(repo, unfinishedId(repo)!);
    expect(record.kind).toBe('box-bounty-record');
    expect(record.stage).toBe('posting');
    expect('level' in record).toBe(false); // records written now carry no level
    expect(record.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect('snapshot' in record).toBe(false); // records written now keep no snapshot
    expect('folder' in record).toBe(false);
    expect(record.events).toEqual([{ stage: 'posting', at: record.createdAt }]);
  }));

  it('status says what to do on an empty project — never nothing', () => {
    const repo = makeRepo({ 'src/app.py': 'x\n' });
    const status = statusGitHub(resolveRepoRoot(repo));
    expect(status).toContain('no open bounties');
    expect(status).toContain('omakase-box post --task <file> --reward <dollars>');
    expect(status).toContain('ended: none');
  });

  it('status lists every open bounty with id, stage and next step; ended are a compact line', () => {
    const repo = makeRepo({ 'src/app.py': 'x\n' });
    const open = created(repo);
    const second = created(repo);
    const closed = created(repo);
    closeGitHub(repo, closed.id);
    const status = statusGitHub(resolveRepoRoot(repo));
    expect(status).toContain('2 open');
    expect(status).toContain(`${open.id}  posted`);
    expect(status).toContain(`${second.id}  posted`);
    expect(status).not.toContain('the first post will wait for the owner'); // BT104: no wait for a first post
    // BT118: a closed bounty is finished; it is read from its closed issue and listed as ended.
    expect(status).toContain(`ended: ${closed.id} closed`);
    expect(status).not.toContain(`${closed.id}  posted`);
  });

  it('a record left `undone` by the removed command still loads, shows what it is, and names a next step that exists', () => {
    const repo = makeRepo({ 'src/app.py': 'x\n' });
    const { id } = created(repo);
    // Only `undo` could leave this stage; the file is rewritten the way an
    // old record sits on disk, never produced through a live command.
    const older = onGitHub(repo, () => readRecord(repo, id));
    older.stage = 'undone';
    older.events = [...older.events, { stage: 'undone' as BountyRecord['stage'], at: new Date().toISOString() }];
    writeRecord(repo, older);
    const status = statusGitHub(resolveRepoRoot(repo));
    expect(status).toContain(`ended: ${id} undone`);
    expect(status).toContain(`omakase-box status ${id} --full`);
    expect(status).toContain('omakase-box post --task <file> --reward <dollars>');
    for (const gone of ['answer', 'questions', 'reply', 'undo', 'reject', 'withdraw', 'remind', 'confirm']) {
      expect(status).not.toContain(`bounty ${gone}`);
      expect(status).not.toContain(`omakase-box ${gone}`); // BT63: and in the new spelling
    }
  });
});

describe('close — ends an open bounty cleanly', () => {
  it('ends a bounty and keeps nothing of it', () => {
    const repo = makeRepo({ 'src/app.py': 'x\n' });
    const { id } = created(repo);
    const first = closeGitHub(repo, id);
    expect(first.outcome).toBe('withdrawn');
    expect(first.record.events.map(event => event.stage).at(-1)).toBe('withdrawn');
    const ref = spawnSync('git', ['-C', repo, 'rev-parse', '--verify', '-q', `refs/box-bounty/${id}-github`], { encoding: 'utf8' });
    expect(ref.status).not.toBe(0);
    expect(existsSync(recordFilePath(repo, id))).toBe(false);
    onGitHub(repo, () => refused(() => closeBounty(repo, 'bt-000000000000'), 'unknown-bounty'));
  });
});

// The agent-facing surface, driven through the built CLI: exit codes and the
// exact printed states. Skipped unless the bundle exists — verify builds first.
describe('omakase-box lifecycle (built cli)', () => {
  const cli = (cwd: string, args: string[]) =>
    spawnSync(process.execPath, [CLI_DIST, ...args], { cwd, encoding: 'utf8' });
  const built = existsSync(CLI_DIST);
  const need = () => { if (!built) throw new Error('packages/box-cli/dist/cli.js is missing — run the build first'); };

  it('status on an empty project exits 0 and says what to do', () => {
    need();
    const repo = makeRepo({ 'src/app.py': 'x\n' });
    const run = cli(repo, ['bounty', 'status']);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('no open bounties');
    expect(run.stdout).toContain('omakase-box post --task <file> --reward <dollars>');
  });
});

