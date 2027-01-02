// KA1: what each command says of an accepted bounty whose issue or project is gone: the website keeps its page for the payment.
// GitHub and the website are the stand-ins.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attemptStatus, submittedStatus, submitTakenResult } from '../../../packages/box-bounty/attempt.js';
import { asOneCommand } from '../../../packages/box-bounty/git.js';
import { statusDocument } from '../../../packages/box-bounty/json.js';
import { renderStatus } from '../../../packages/box-bounty/render.js';
import { loadTaken, takeBounty, workFolder } from '../../../packages/box-bounty/take.js';
import { postedFixture } from './github-fixture.js';
import { scratchHomePerTest } from './scratch-home.js';
import { git, runRoot } from './support.js';
import { setBoardAddress } from './test-env.js';
import { postedRow, pullRow, websiteAnswer, type Run } from './website-answer.js';
scratchHomePerTest('ka1');

const STANDIN = fileURLToPath(new URL('./board-standin.cjs', import.meta.url));
let folder: string;
let board: string;
let server: ChildProcess;
let id: string;
beforeAll(async () => {
  folder = runRoot('ka1-board');
  mkdirSync(folder, { recursive: true });
  server = spawn(process.execPath, [STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
  let base = '';
  postedFixture(run => { id = run.id; base = git(run.bare, ['rev-parse', `refs/heads/box-bounty/${id}`]); });
  listed = await websiteAnswer(id, async (run: Run) => { await postedRow(run, id, base); });
  for (const paid of [false, true]) kept.set(paid, await websiteAnswer(id, async (run: Run) => {
    await postedRow(run, id, base);
    await pullRow(run, id, 1, 'solver', 'open');
    await run(`INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES (?, 1, ?, 1, '2026-11-03T00:00:00.000Z')`, id, base);
    if (paid) await run(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, payment_intent, at) VALUES (?, 'paid', 1, 'solver', 'acct_x', 45, NULL, 'pi_x', 1793880000000)`, id);
    await run(`UPDATE bounties SET gone_at = '2026-11-04T00:00:00.000Z', title = '', task = '', repository = '', issue_number = 0, work_commit = '', issue_state = 'closed' WHERE id = ?`, id);
  }));
});
afterAll(() => { server.kill(); });

let listed: Record<string, unknown>;
/** The website's answer once the bounty is gone from GitHub, by whether it is paid. */
const kept = new Map<boolean, Record<string, unknown>>();
const serve = (answer: { status: number; body: unknown }): void => writeFileSync(join(folder, 'routes.json'), JSON.stringify({ [`/bounties/${id}.json`]: answer }));
const onTheSite = (): void => serve({ status: 200, body: listed });
const keptOnTheSite = (paid = false): void => serve({ status: 200, body: kept.get(paid) });
type FixtureRun = Parameters<typeof postedFixture>[0];
type Context = Parameters<FixtureRun>[0];
const world = (run: FixtureRun): void => postedFixture(context => { setBoardAddress(board); onTheSite(); run(context); });

const deleteIssue = ({ update }: Context): void => update({ ghFailure: { on: 'issues/1', stdout: 'HTTP/2.0 410 Gone\r\n\r\n{"message":"This issue was deleted"}', exit: 1 } });
const goPrivate = ({ update }: Context): void => update({ ghFailure: { on: 'repos/owner/project', stdout: 'HTTP/2.0 404 Not Found\r\n\r\n{"message":"Not Found"}', exit: 1 } });
function takeAndCommit({ update }: Context): string {
  update({ account: 'solver' });
  const { workspace } = takeBounty(id);
  writeFileSync(join(workspace, 'app.txt'), 'fixed\n');
  git(workspace, ['commit', '-qam', 'Fix app.txt']);
  return workspace;
}

const noIssue = (): string => `${id} is no longer available: its issue was deleted`;
const noProject = (): string => `${id} is no longer available: its project is private or was deleted`;

const ISSUE = 'Its issue was deleted';
const PROJECT = 'Its project is private or was deleted';

it('the website names nothing of the project', () => {
  expect(JSON.stringify([...kept.values()])).not.toMatch(/owner\/project|parser/);
});

describe('a solver\'s status', { timeout: 120000 }, () => {
  it.each([
    ['its issue deleted, owed', deleteIssue, false, () => `${id} accepted, you earned $45 from @owner. ${ISSUE}`],
    ['its project private, owed', goPrivate, false, () => `${id} accepted, you earned $45 from @owner. ${PROJECT}`],
    ['its issue deleted, paid', deleteIssue, true, () => `${id} paid $45 through Stripe. ${ISSUE}`],
    ['its project private, paid', goPrivate, true, () => `${id} paid $45 through Stripe. ${PROJECT}`]
  ])('%s: the payment, then why no more can be done', (_name, change, paid, says) => world(context => {
    takeAndCommit(context);
    submitTakenResult(id);
    change(context);
    keptOnTheSite(paid);
    expect(attemptStatus(id)).toBe(says());
  }));

  it('of a solver who was not chosen: whose was accepted', () => world(context => {
    takeAndCommit(context);
    context.update({ account: 'other' });
    goPrivate(context);
    keptOnTheSite();
    expect(attemptStatus(id)).toBe(`${id} not accepted, #1 was. ${PROJECT}`);
  }));

  it('without the work folder: the payment too', () => world(context => {
    context.update({ account: 'solver' });
    keptOnTheSite();
    expect(submittedStatus(id)).toBe(`${id} accepted, you earned $45 from @owner. Its project is private, or its issue was deleted`);
  }));

  it('without the work folder, to another account: nothing', () => world(context => {
    context.update({ account: 'other' });
    keptOnTheSite();
    // Each run is a command of its own: the signed-in account is read again.
    expect(asOneCommand(() => submittedStatus(id))).toBeNull();
  }));
});

describe('take and submit', { timeout: 120000 }, () => {
  it('take: refused with why, and nothing is made', () => world(context => {
    context.update({ account: 'solver' });
    keptOnTheSite();
    expect(() => takeBounty(id)).toThrow(expect.objectContaining({ reason: 'bounty-not-open', message: `${id} is no longer available: its project is private, or its issue was deleted; nothing changed` }));
    expect(existsSync(workFolder(id))).toBe(false);
    expect(loadTaken(id)).toBeNull();
  }));

  it.each([['its issue deleted', deleteIssue, noIssue], ['its project private', goPrivate, noProject]])('submit, %s: refused with which', (_name, change, says) => world(context => {
    takeAndCommit(context);
    const before = context.state().prs.length;
    change(context);
    keptOnTheSite();
    expect(() => submitTakenResult(id)).toThrow(expect.objectContaining({ reason: 'bounty-not-open', message: `${says()}; nothing changed` }));
    expect(context.state().prs.length).toBe(before);
  }));
});

describe('the poster', { timeout: 120000 }, () => {
  it('with the project private: what is owed, and why the page shows only that', () => world(({ repo, update }) => {
    update({ private: true, visibility: 'private' });
    keptOnTheSite();
    const shown = renderStatus(repo, { id });
    expect(shown).toContain(`Omakase Box: its page shows only the payment, because the project is private · ${board}/b/${id}/`);
    expect(shown).toMatch(/\$45/);
    expect(shown).toContain('solver');
    expect(statusDocument(repo, { id }, () => {})).toMatchObject({ bounties: [{ board: { kind: 'listed', gone: true, projectPrivate: true, payment: 'owed', to: 'solver', amount: 45 } }] });
  }));
});
