import { nextReward, rewardNext } from './test-env.js';
// BT103: the agent names the reward for one bounty (`create --reward`); the usual reward is the owner's, read at post time;
// the tool's own limit on what open bounties promise is gone. Written before the change, each group failing on master.
import { execFileSync } from 'node:child_process';

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BountyRefused, loadRecord, lookBounty, postBounty, renderStatus } from '../../../packages/box-bounty/index.js';
import { readFormat, renderFormat, type BountyFormat } from '../../../packages/box-bounty/format.js';
import { unpostedFixture, type GithubFixture } from './github-fixture.js';
import { git, readRecordRaw, recordIds, runRoot } from './support.js';
import { headOfPull } from './github-fixture.js';

// The suite runs with the testing allowance on (support.ts); the minimum is what these tests are about, so it is off here.
const ALLOW = 'BOX_BOUNTY_ALLOW_ZERO_FOR_TESTING';
let allowBefore: string | undefined;
beforeEach(() => { allowBefore = process.env[ALLOW]; delete process.env[ALLOW]; });
afterEach(() => { if (allowBefore === undefined) delete process.env[ALLOW]; else process.env[ALLOW] = allowBefore; });

// The reward each posted bounty's issue block states, lowest first.
const issueAmounts = (world: GithubFixture): number[] => world.state().issues.map(issue => blockOf(issue.body).reward.amount).sort((a, b) => a - b);
const blockOf = (body: string): BountyFormat => {
  const block = readFormat(body);
  if (block.kind !== 'present') throw new Error('the body has no format block');
  return block.value;
};
const task = (world: GithubFixture, name: string): string => {
  const path = join(world.scratch, `${name}.md`);
  writeFileSync(path, `Fix the ${name} parser so the tests pass.\n`);
  return path;
};
// post, the way the CLI calls it, with a reward as typed or the next one the test named.
const make = (world: GithubFixture, name: string, reward?: string) => postBounty({
  root: world.repo, taskPath: task(world, name), reward: reward ?? nextReward()
});
const draftIds = (world: GithubFixture): string[] => recordIds(world.repo);
const refusalOf = (action: () => unknown): BountyRefused => {
  try { action(); } catch (error) {
    if (error instanceof BountyRefused) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

describe('BT103: the reward a bounty states', () => {
  // @guards D4
  it('3. bad amounts are refused by name and write nothing', () => unpostedFixture(world => {
    rewardNext(10);
    const before = draftIds(world);
    const cases: [string, string][] = [['0', 'reward-required'], ['-1', 'reward-required'], ['1.5', 'reward-amount-invalid'], ['abc', 'reward-amount-invalid'], ['', 'reward-amount-invalid']];
    for (const [value, reason] of cases) {
      expect(refusalOf(() => make(world, `bad-${value || 'empty'}`, value)).reason, `--reward "${value}"`).toBe(reason);
    }
    expect(draftIds(world)).toEqual(before);
  }));

  it('6. ten open bounties with rewards far above an old limit: the eleventh posts', { timeout: 180000 }, () => unpostedFixture(world => {
    rewardNext(500);
    for (let index = 0; index < 11; index += 1) {
      make(world, `big-${index}`);
    }
    expect(issueAmounts(world)).toEqual(Array(11).fill(500));
  }));

});

// The payment lines status prints for the bounty, as the owner reads them.
function paymentLines(copy: { repo: string; on: <T>(action: () => T) => T }): string[] {
  return copy.on(() => renderStatus(copy.repo).split('\n').map(line => line.trim()).filter(line => /^payment:/i.test(line)));
}

// A second clone of the fixture's bare remote, with no shared notes. Notes are dropped from the remote first, so the copy rebuilds the bounty from GitHub alone.
function rebuiltCopy(bare: string) {
  for (const ref of git(bare, ['for-each-ref', '--format=%(refname)', 'refs/box-bounty-records/']).split('\n').filter(line => line !== '')) git(bare, ['update-ref', '-d', ref]);
  git(bare, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  const repo = join(runRoot('bt103-clone'), 'repo');
  execFileSync('git', ['-c', `safe.directory=${bare}`, 'clone', '-q', '--no-local', bare, repo], { encoding: 'utf8', stdio: 'pipe' });
  git(repo, ['remote', 'set-url', 'origin', 'git@github.com:owner/project.git']);
  const on = <T>(action: () => T): T => action();
  return { repo, on };
}
