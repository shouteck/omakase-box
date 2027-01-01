// BT49: the text the tool posts and prints has a ceiling. An over-size issue is
// refused before anything is pushed or recorded; a change too large to show
// lists its files and says so, under --full and --json alike; no part of a
// diff ever passes for the whole.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BountyRefused, LOOK_BYTES_MAX, lookBounty, postBounty } from '../../../packages/box-bounty/index.js';
import { ISSUE_BODY_MAX } from '../../../packages/box-bounty/issue.js';
import { postedFixture, unpostedFixture } from './github-fixture.js';
import { CLI_DIST, git, ownerSays, write } from './support.js';
import { bountyFolder } from '../../../packages/box-bounty/index.js';

const refusal = (action: () => unknown): BountyRefused => {
  try { action(); }
  catch (error) { if (error instanceof BountyRefused) return error; throw error; }
  throw new Error('expected a refusal');
};
const box = (repo: string, ...args: string[]) => spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args, '--repo', repo], { encoding: 'utf8', env: process.env, maxBuffer: 64 * 1024 * 1024 });
const asked = (repo: string) => ({ root: repo, taskPath: join(repo, 'TASK.md'), reward: '1' });
const setTask = (repo: string, text: string): void => write(repo, 'TASK.md', text);
// The listing's own text around the task, read from the issue a one-character task posts in a world of its own.
const bodyAround = (): number => {
  let around = 0;
  unpostedFixture(({ repo, state }) => {
    setTask(repo, 'x');
    postBounty(asked(repo));
    around = [...state().issues[0]!.body].length - 1;
  });
  return around;
};

describe('BT49 an issue over GitHub\'s size is refused before anything goes out', () => {
  const unchanged = (repo: string, bare: string, issues: number) => {
    expect(existsSync(bountyFolder(repo))).toBe(false);
    expect(git(bare, ['for-each-ref', 'refs/heads/box-bounty'])).toBe('');
    expect(issues).toBe(0);
  };

  it('a 65,537-character task is refused with its count; no branch, issue or record', () => unpostedFixture(({ repo, bare, state }) => {
    setTask(repo, 'y'.repeat(ISSUE_BODY_MAX + 1));
    const error = refusal(() => postBounty(asked(repo)));
    expect(error.reason).toBe('issue-too-large');
    expect(error.message).toContain(`the task text is ${ISSUE_BODY_MAX + 1}`);
    expect(error.message).toContain(`at most ${ISSUE_BODY_MAX}`);
    unchanged(repo, bare, state().issues.length);
  }));

  it('a body that crosses the limit only with the template is refused at its exact count', () => unpostedFixture(({ repo, bare, state }) => {
    const around = bodyAround();
    setTask(repo, 'y'.repeat(ISSUE_BODY_MAX - around + 1));
    const error = refusal(() => postBounty(asked(repo)));
    expect(error.reason).toBe('issue-too-large');
    expect(error.message).toContain(`at least ${ISSUE_BODY_MAX + 1} characters`);
    unchanged(repo, bare, state().issues.length);
  }));

  it('a body at exactly the limit goes out, counted in code points', () => unpostedFixture(({ repo, state }) => {
    const around = bodyAround();
    // Two UTF-16 units each: counting units would refuse this one.
    setTask(repo, '\u{1F600}'.repeat(ISSUE_BODY_MAX - around));
    expect(postBounty(asked(repo)).outcome).toBe('posted');
    expect([...state().issues[0]!.body].length).toBe(ISSUE_BODY_MAX);
  }));

  it('an owner set to be asked each time is not asked about a post that cannot go', () => unpostedFixture(({ repo, bare, state }) => {
    ownerSays(repo, 'ask');
    setTask(repo, 'y'.repeat(ISSUE_BODY_MAX + 1));
    expect(refusal(() => postBounty(asked(repo))).reason).toBe('issue-too-large');
    unchanged(repo, bare, state().issues.length);
  }));

});

describe('BT49 a change too large to show says so', () => {
  const line = 'solver line of exactly forty characters\n';
  const sized = (bytes: number) => line.repeat(Math.ceil(bytes / line.length));
  const OVER = 3 * 1024 * 1024;

  it('--full prints the file list and the named line, not one line of the diff', () => postedFixture(({ repo, id, pr }) => {
    pr('solver', { 'huge.txt': sized(OVER), 'small.txt': 'marker-in-small\n' });
    const run = box(repo, 'look', id, '2', '--full');
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('solution-too-large-to-show');
    const result = lookBounty(repo, id, 2, { full: true });
    expect(run.stdout).toContain(`the change is ${result.tooLarge!.bytes} bytes, over the ${LOOK_BYTES_MAX}`);
    expect(result.tooLarge!.bytes).toBeGreaterThan(OVER);
    expect(run.stdout).toContain('3 file(s) changed:');
    expect(run.stdout).toContain('huge.txt');
    expect(run.stdout).not.toContain('solver line of exactly');
    expect(run.stdout).not.toContain('marker-in-small');
    expect(run.stdout).toContain('the full change: git diff');
    expect(run.stdout).not.toContain('omakase-box accept');
    // The full-change command names commits that exist: running it works.
    const own = /git diff (--no-ext-diff --no-textconv --stat [a-f\d]{40} [a-f\d]{40})/.exec(run.stdout)!;
    expect(git(repo, ['diff', ...own[1]!.split(' ')])).toContain('huge.txt');
    // Over the cap, the no-switch form must not promise --full.
    expect(box(repo, 'look', id, '2').stdout).not.toContain('--full prints the whole change');
  }));

  it('--json holds the diff back the same way, with the count', () => postedFixture(({ repo, id, pr }) => {
    pr('solver', { 'huge.txt': sized(OVER) });
    const run = box(repo, 'look', id, '2', '--full', '--json');
    expect(run.status).toBe(0);
    expect(run.stdout.length).toBeLessThan(LOOK_BYTES_MAX);
    const doc = JSON.parse(run.stdout) as Record<string, unknown>;
    expect(doc['diff']).toBeNull();
    expect(doc['tooLarge']).toMatchObject({ reason: 'solution-too-large-to-show', limit: LOOK_BYTES_MAX, fileCount: 2, filesOmitted: 0 });
    expect((doc['tooLarge'] as { bytes: number }).bytes).toBeGreaterThan(OVER);
    expect((doc['files'] as { path: string }[]).map(file => file.path)).toContain('huge.txt');
  }));

  it('a change just under the cap still prints in full', () => postedFixture(({ repo, id, pr }) => {
    pr('solver', { 'big.txt': sized(LOOK_BYTES_MAX - 64 * 1024) });
    const result = lookBounty(repo, id, 2, { full: true });
    expect(result.tooLarge).toBeNull();
    expect(Buffer.byteLength(result.diff!)).toBeLessThanOrEqual(LOOK_BYTES_MAX);
    const run = box(repo, 'look', id, '2', '--full');
    expect(run.stdout).not.toContain('solution-too-large-to-show');
    expect(run.stdout).toContain('solver line of exactly');
    const doc = JSON.parse(box(repo, 'look', id, '2', '--full', '--json').stdout) as Record<string, unknown>;
    expect(doc['tooLarge']).toBeNull();
    expect(doc['diff']).toBe(result.diff);
  }));

});
