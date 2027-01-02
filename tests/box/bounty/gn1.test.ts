// GN1: what each command says once a bounty is gone: its branch deleted, its issue deleted, or its project private or
// deleted. GitHub and the website are the stand-ins.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attemptStatus, submitTakenResult } from '../../../packages/box-bounty/attempt.js';
import { closeBounty } from '../../../packages/box-bounty/close.js';
import { statusDocument } from '../../../packages/box-bounty/json.js';
import { renderStatus } from '../../../packages/box-bounty/render.js';
import { loadTaken, takeBounty, workFolder } from '../../../packages/box-bounty/take.js';
import { postedFixture, type GhState } from './github-fixture.js';
import { scratchHomePerTest } from './scratch-home.js';
import { git, runRoot } from './support.js';
import { setBoardAddress } from './test-env.js';
import { postedRow, websiteAnswer, type Run } from './website-answer.js';
scratchHomePerTest('gn1');

const STANDIN = fileURLToPath(new URL('./board-standin.cjs', import.meta.url));
let folder: string;
let board: string;
let server: ChildProcess;
let id: string;
beforeAll(async () => {
  folder = runRoot('gn1-board');
  mkdirSync(folder, { recursive: true });
  server = spawn(process.execPath, [STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
  let base = '';
  postedFixture(run => { id = run.id; base = git(run.bare, ['rev-parse', `refs/heads/box-bounty/${id}`]); });
  listed = await websiteAnswer(id, async (run: Run) => { await postedRow(run, id, base); });
});
afterAll(() => { server.kill(); });

let listed: Record<string, unknown>;
const serve = (answer: { status: number; body: unknown }): void => writeFileSync(join(folder, 'routes.json'), JSON.stringify({ [`/bounties/${id}.json`]: answer }));
const onTheSite = (): void => serve({ status: 200, body: listed });
const offTheSite = (): void => serve({ status: 404, body: { type: 'https://omakasebox.dev/problems/not-found', title: 'Not found', status: 404 } });
type FixtureRun = Parameters<typeof postedFixture>[0];
type Context = Parameters<FixtureRun>[0];
const world = (run: FixtureRun): void => postedFixture(context => { setBoardAddress(board); onTheSite(); run(context); });

const deleteBranch = ({ bare }: Context): void => { git(bare, ['update-ref', '-d', `refs/heads/box-bounty/${id}`]); };
const deleteIssue = ({ update }: Context): void => update({ ghFailure: { on: 'issues/1', stdout: 'HTTP/2.0 410 Gone\r\n\r\n{"message":"This issue was deleted"}', exit: 1 } });
const goPrivate = ({ update }: Context): void => update({ ghFailure: { on: 'repos/owner/project', stdout: 'HTTP/2.0 404 Not Found\r\n\r\n{"message":"Not Found"}', exit: 1 } });
function takeAndCommit({ update }: Context): string {
  update({ account: 'solver' });
  const { workspace } = takeBounty(id);
  writeFileSync(join(workspace, 'app.txt'), 'fixed\n');
  git(workspace, ['commit', '-qam', 'Fix app.txt']);
  return workspace;
}
const solverBranches = ({ bare }: Context): string => git(bare, ['for-each-ref', '--format=%(refname)', 'refs/heads/box-solve/']);
const pulls = (state: () => GhState): number => state().prs.length;

const noBranch = (): string => `${id} is no longer available: its branch was deleted on GitHub`;
const noIssue = (): string => `${id} is no longer available: its issue was deleted`;
const noProject = (): string => `${id} is no longer available: its project is private or was deleted`;
const earned = (says: () => string) => (): string => `${says()}. Anything you earned is still on omakasebox.dev/me`;

describe('take', { timeout: 120000 }, () => {
  it.each([
    ['its branch deleted', deleteBranch, noBranch],
    ['its project private', goPrivate, noProject]
  ])('%s, the website not yet knowing: refused, and nothing is made', (_name, change, says) => world(context => {
    context.update({ account: 'solver' });
    change(context);
    expect(() => takeBounty(id)).toThrow(expect.objectContaining({ reason: 'bounty-not-open', message: `${says()}; nothing was taken` }));
    expect(existsSync(workFolder(id))).toBe(false);
    expect(loadTaken(id)).toBeNull();
  }));

  it('not on the website: refused by that alone', () => world(() => {
    offTheSite();
    expect(() => takeBounty(id)).toThrow(expect.objectContaining({ reason: 'board-unread', message: `${id} is not on Omakase Box: it was taken down or is not listed yet; nothing changed` }));
    expect(existsSync(workFolder(id))).toBe(false);
  }));
});

describe('submit', { timeout: 120000 }, () => {
  it.each([
    ['its branch deleted', deleteBranch, noBranch],
    ['its issue deleted', deleteIssue, noIssue],
    ['its project private', goPrivate, noProject]
  ])('%s: refused before anything is pushed, whether or not the website knows', (_name, change, says) => world(context => {
    takeAndCommit(context);
    const before = pulls(context.state);
    change(context);
    for (const site of [onTheSite, offTheSite]) {
      site();
      expect(() => submitTakenResult(id)).toThrow(expect.objectContaining({ reason: 'bounty-not-open', message: `${says()}; nothing changed` }));
    }
    expect(pulls(context.state)).toBe(before);
    expect(solverBranches(context)).toBe('');
  }));
});

describe('a solver\'s status', { timeout: 120000 }, () => {
  it.each([
    ['its branch deleted, nothing submitted', deleteBranch, false, noBranch],
    ['its branch deleted, a solution submitted', deleteBranch, true, noBranch],
    ['its issue deleted, nothing submitted', deleteIssue, false, earned(noIssue)],
    ['its issue deleted, a solution submitted', deleteIssue, true, earned(noIssue)],
    ['its project private, nothing submitted', goPrivate, false, earned(noProject)],
    ['its project private, a solution submitted', goPrivate, true, earned(noProject)]
  ])('%s: no longer available, and why', (_name, change, submit, says) => {
    world(context => {
      takeAndCommit(context);
      if (submit) {
        const { pullRequest } = submitTakenResult(id);
        // GitHub closes the pull requests into a deleted branch.
        if (change === deleteBranch) context.update({ prs: context.state().prs.map(pr => pr.number === pullRequest ? { ...pr, state: 'closed' } : pr) });
      }
      change(context);
      offTheSite();
      expect(attemptStatus(id)).toBe(says());
    });
  });

  it('a pull request closed with the branch still there is said as that', () => world(context => {
    takeAndCommit(context);
    const { pullRequest } = submitTakenResult(id);
    context.update({ prs: context.state().prs.map(pr => pr.number === pullRequest ? { ...pr, state: 'closed' } : pr) });
    expect(attemptStatus(id)).toBe(`${id} pull request #${pullRequest} closed on GitHub; nothing accepted`);
  }));
});

describe('the poster', { timeout: 120000 }, () => {
  it('status says the branch is gone once the bounty is off the website, and close then ends it', () => world(context => {
    const { repo } = context;
    offTheSite();
    expect(renderStatus(repo, { id })).toContain('Omakase Box: not listed yet');
    deleteBranch(context);
    expect(renderStatus(repo, { id })).toContain('Omakase Box: not listed, its branch was deleted on GitHub. Close it, then post it again.');
    expect(statusDocument(repo, { id }, () => {})).toMatchObject({ bounties: [{ board: { kind: 'not-listed', branchDeleted: true } }] });
    const { outcome, lines } = closeBounty(repo, id);
    expect({ outcome, lines }).toEqual({ outcome: 'closed', lines: [`Closed: ${id}. Omakase Box does not list it; anything owed is on omakasebox.dev/me.`] });
    expect(context.state().issues[0]!.state).toBe('closed');
  }));

  it('with the project private, status says so; the poster still reads it on GitHub', () => world(({ repo, update }) => {
    offTheSite();
    update({ private: true, visibility: 'private' });
    expect(renderStatus(repo, { id })).toContain('Omakase Box: not listed, because the project is private. Anything owed is still on omakasebox.dev/me.');
    expect(statusDocument(repo, { id }, () => {})).toMatchObject({ bounties: [{ board: { kind: 'not-listed', projectPrivate: true } }] });
  }));

  it('with the issue deleted, status says GitHub has none', () => world(({ repo, update }) => {
    update({ issues: [] });
    expect(() => renderStatus(repo, { id })).toThrow(expect.objectContaining({ reason: 'unknown-bounty', message: expect.stringContaining('you have no issue for it on GitHub') }));
  }));
});
