// BT37 — the five fixes real use exposed:
//  2. status counts waiting, uncollected pull requests — never
//     "no solution yet" beside one; --json's lastActivityAt follows.
//  3. describe names the case a solver cannot help either.
//  4. the tracked-records warning is said once per checkout (status and
//     config share the 'records-tracked' topic); --full always states it.
//  5. the OPEN index beside the records is rewritten only when its content
//     changed — bytes
//     and mtime stand, and a CRLF-smudged file under autocrlf is not a change.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { postedFixture, prHead, commitFor } from './github-fixture.js';
import { boxFile, CLI_DIST, git, makeRepo, RECORDS_DIR_REL } from './support.js';
import { bountyAge, waitingPullRequests } from '../../../packages/box-bounty/render.js';
import type { BountyRecord } from '../../../packages/box-bounty/index.js';

const box = (cwd: string, args: string[]) =>
  spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args], { cwd, encoding: 'utf8', env: process.env, timeout: 60000 });


// A minimal record shape for the two age helpers — enough fields for
// attemptsOf and the posted event, typed as what they read.
const recordWith = (fields: Record<string, unknown>): BountyRecord => ({
  id: 'bt-0000000000aa', title: 'seed', stage: 'posted',
  createdAt: '2026-10-01T00:00:00.000Z',
  events: [{ stage: 'drafted', at: '2026-10-01T00:00:00.000Z' }, { stage: 'posted', at: '2026-10-01T00:00:00.000Z' }],
  ...fields
} as unknown as BountyRecord);

const PR = (n: number, commit: string, at: string) => ({ n, commit, at });

describe('2. status never says "no solution yet" while a pull request waits', () => {
  it('a draft appears as waiting only after it is ready for review', () => postedFixture(({ repo, id, state, update }) => {
    update({ prs: state().prs.map(pr => ({ ...pr, draft: true })) });
    const draft = box(repo, ['status', id]);
    expect(draft.status).toBe(0);
    expect(draft.stdout).toContain('no solution yet');
    expect(draft.stdout).not.toContain(`omakase-box accept ${id}`);

    update({ prs: state().prs.map(pr => ({ ...pr, draft: false })) });
    const submitted = box(repo, ['status', id]);
    expect(submitted.status).toBe(0);
    expect(submitted.stdout).toContain('1 solution(s) waiting');
    expect(submitted.stdout).toMatch(/#1 by .*; commit [0-9a-f]{40}/);
  }));

  it('a waiting uncollected pull request shows "1 solution(s) waiting"', () => postedFixture(({ repo, id }) => {
    // The first status refreshes outside state: the stand-in's PR lands on
    // availablePullRequests. Nothing is collected.
    const run = box(repo, ['status']);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('1 solution(s) waiting');
    expect(run.stdout).not.toContain('no solution yet');
    const doc = JSON.parse(box(repo, ['status', '--json']).stdout) as { bounties: { id: string; openedAt: unknown; lastActivityAt: unknown }[] };
    const entry = doc.bounties.find(row => row.id === id)!;
    expect(entry.openedAt).not.toBeNull();
    // The newest waiting pull request's time is the latest activity — recorded,
    // so it matches the ISO contract rather than staying null.
    expect(entry.lastActivityAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
  }));

  it('an empty current listing means nothing waits, whatever seen history holds', () => {
    const record = recordWith({
      github: {
        availablePullRequests: [],
        seenPullRequests: [PR(7, 'b'.repeat(40), '2026-10-04T00:00:00.000Z')]
      }
    });
    expect(waitingPullRequests(record)).toEqual([]);
  });

  it('a malformed waiting time makes lastActivityAt unavailable, never a false older fact', () => {
    const record = recordWith({
      github: { availablePullRequests: [PR(7, 'b'.repeat(40), 'not-a-time')] }
    });
    expect(bountyAge(record).lastActivityAt).toBeNull();
    const good = recordWith({
      github: { availablePullRequests: [PR(7, 'b'.repeat(40), '2026-10-05T00:00:00.000Z')] }
    });
    expect(bountyAge(good).lastActivityAt).toBe('2026-10-05T00:00:00.000Z');
  });
});

