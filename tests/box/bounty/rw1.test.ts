// RW1: every amount the tool prints or compares for a listed bounty is the website's. Posted at $45, the issue is then
// edited by another account, before or after the accept, down to $3 or up to $90; or the website's database holds a
// `reward_changed` mark that an earlier version left. Against the stand-in GitHub, and the website's own answer for each
// state of payment (website-answer.ts) served by the stand-in website.
import { setBoardAddress } from './test-env.js';
import childProcess, { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  acceptBounty, closeBounty, lookBounty, loadRecord, mergeMeaningLine, metaSet, postBounty, renderStatus, statusDocument
} from '../../../packages/box-bounty/index.js';
import { submittedStatus } from '../../../packages/box-bounty/attempt.js';
import { readFormat, renderFormat } from '../../../packages/box-bounty/format.js';
import { postedFixture, type GhState } from './github-fixture.js';
import { CLI_DIST, git, runRoot } from './support.js';
import { scratchHomePerTest } from './scratch-home.js';
import { postedRow, pullRow, websiteAnswer, type Run } from './website-answer.js';
scratchHomePerTest('rw1');

const STANDIN = fileURLToPath(new URL('./board-standin.cjs', import.meta.url));
let folder: string;
let board: string;
let server: ChildProcess;

beforeAll(async () => {
  folder = runRoot('rw1-board');
  mkdirSync(folder, { recursive: true });
  server = spawn(process.execPath, [STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
});
afterAll(() => { server.kill(); });

const STATES = ['listed', 'owed', 'stripe by the run', 'stripe by the owner', 'paypal', 'by hand'] as const;
type State = typeof STATES[number];
type Answers = Readonly<Record<State, Record<string, unknown>>>;

/** The website's answers for one posted world, listed at $45, with solver1's pull request and each state of its payment. */
async function answersFor(id: string, base: string, head: string, mark: number | null): Promise<Answers> {
  const at = '2026-11-05T01:00:00.000Z';
  const seed = (state: State) => async (run: Run): Promise<void> => {
    await postedRow(run, id, base);
    await pullRow(run, id, 1, 'solver1', 'open');
    if (mark !== null) await run('INSERT INTO meta (key, value) VALUES (?, ?)', `reward_changed/${id}`, String(mark));
    if (state === 'listed') return;
    await run('INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES (?, 1, ?, 1, ?)', id, head, at);
    if (state === 'by hand') await run(`INSERT INTO paid_clicks (bounty_id, by_login, to_login, amount, withdrawn, at) VALUES (?, 'solver1', 'solver1', 45, 0, ?)`, id, at);
    else if (state !== 'owed') await run(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, at, provider, origin) VALUES (?, 'paid', 1, 'solver1', 'acct', 45, ?, ?, ?)`,
      id, Date.parse(at), state === 'paypal' ? 'paypal' : null, state === 'stripe by the run' ? 'merge' : 'owner');
  };
  return Object.fromEntries(await Promise.all(STATES.map(async state => [state, await websiteAnswer(id, seed(state))] as const))) as Answers;
}

/** The website now answers this; null: it does not list the bounty. */
function serve(id: string, answer: Record<string, unknown> | null, onAccept?: Record<string, unknown>): void {
  writeFileSync(join(folder, 'routes.json'), JSON.stringify(answer === null ? {} : { [`/bounties/${id}.json`]: { status: 200, body: answer },
    ...onAccept === undefined ? {} : { [`/api/bounties/${id}/accepted`]: { status: 200, body: onAccept } } }));
  setBoardAddress(board);
}

/** Another account rewrites the reward in the issue. */
function edit(state: () => GhState, update: (change: Partial<GhState>) => void, amount: number): void {
  update({ issues: state().issues.map((issue, index) => {
    if (index !== 0) return issue;
    const read = readFormat(issue.body);
    if (read.kind !== 'present') throw new Error('the fixture issue has no format block');
    return { ...issue, body: issue.body.slice(0, read.start) + renderFormat({ ...read.value, reward: { amount, currency: 'USD' } }), editedBy: ['owner', 'collaborator'] };
  }) });
}

const paymentLines = (text: string): string[] => text.split('\n').map(line => line.trim()).filter(line => line.startsWith('Payment:'));
const posted = { reward: 45, prAuthor: 'solver1' };
/** The same world is built for each test, so its id and commits are read once. */
let world: { id: string; base: string; head: string } | undefined;
function worldFacts(): { id: string; base: string; head: string } {
  if (world === undefined) postedFixture(({ bare, id, waitingPr }) => { world = { id, base: git(bare, ['rev-parse', `refs/heads/box-bounty/${id}`]), head: waitingPr }; }, posted);
  return world!;
}

describe.each([
  ['edited to $3 before accept', 'before', 3], ['edited to $3 after accept', 'after', 3],
  ['edited to $90 before accept', 'before', 90], ['edited to $90 after accept', 'after', 90],
  ['with an old reward_changed mark, the issue at $3', 'before', 3]
] as const)('RW1: posted at 45 dollars, %s', (name, when, edited) => {
  // @guards PY2
  it('every command states $45, as the website does', { timeout: 180000 }, async () => {
    const { id, base, head } = worldFacts();
    const answers = await answersFor(id, base, head, name.startsWith('with an old') ? edited : null);
    for (const answer of Object.values(answers)) expect((answer as any).bounty.reward).toEqual({ amount: 45, currency: 'USD' });
    postedFixture(({ repo, waitingPr, state, update }) => {
      serve(id, answers.listed);
      if (when === 'before') edit(state, update, edited);

      const look = lookBounty(repo, id, 1);
      expect(mergeMeaningLine(repo, loadRecord(repo, id), look.solution)).toBe(`If you accept #1 at ${waitingPr.slice(0, 7)}, @solver1 earns $45.`);
      const again = (reward: string) => postBounty({ root: repo, taskPath: join(repo, 'TASK.md'), reward });
      expect(() => again(String(edited))).toThrow(`${id} is already open for $45`);
      expect(again('45')).toMatchObject({ outcome: 'already-open', found: { reward: 45 } });

      // Told of the accept, the website answers with its record: accepted, and owed.
      serve(id, answers.listed, answers.owed);
      const accepted = acceptBounty(repo, id, 1, waitingPr);
      expect(accepted.amount).toBe(45);
      serve(id, answers.owed);
      expect(paymentLines(accepted.lines.join('\n'))).toEqual([expect.stringContaining('$45')]);
      if (when === 'after') edit(state, update, edited);
      // For the solver's own `status`, the pull request as GitHub lists it: with its address and its head branch.
      update({ prs: state().prs.map(pr => ({ ...pr, headRef: 'fix', html_url: 'https://github.com/owner/project/pull/1' })) });

      for (const paid of STATES.slice(1)) {
        serve(id, answers[paid]);
        // Each command is a process of its own in real use: nothing the last one read is kept.
        metaSet(repo, `board_read:${id}`, null);
        const line = paid === 'owed' ? `Payment: $45 to @solver1. Pay: ${board}/b/${id}/` : 'Payment: $45 to @solver1, paid.';
        expect(paymentLines(renderStatus(repo, { id })), paid).toEqual([line]);
        const entry = (statusDocument(repo, { id }, () => {}) as any).bounties[0];
        expect(entry.reward, paid).toBe(45);
        expect(entry.owed_now.amount, paid).toBe(45);
        expect(entry.payment, paid).toEqual(paid === 'owed' ? { owed: 45, solver: 'solver1' } : null);
        update({ account: 'solver1' });
        expect(submittedStatus(id), paid).toMatch(paid === 'by hand' ? /marked as paid/ : /\$45\b/);
        update({ account: 'owner' });
      }

      serve(id, answers.owed);
      const closed = closeBounty(repo, id);
      expect(paymentLines(closed.lines.join('\n'))).toEqual([expect.stringContaining('$45')]);
    }, posted);
  });
});

describe('RW1: without the website\'s answer the issue\'s reward is used', () => {
  // @guards PY2
  it.each(['not listed', 'no website set'] as const)('%s', { timeout: 180000 }, how => postedFixture(({ repo, id, waitingPr, state, update }) => {
    if (how === 'not listed') serve(id, null); else setBoardAddress('');
    edit(state, update, 3);
    // A website that does not list the bounty records no acceptance, so the accept is refused; with none set it goes on.
    if (how === 'not listed') expect(() => acceptBounty(repo, id, 1, waitingPr)).toThrow(`Not accepted: Omakase Box does not list ${id}`);
    else expect(acceptBounty(repo, id, 1, waitingPr).amount).toBe(3);
    expect((statusDocument(repo, { id }, () => {}) as any).bounties[0].reward).toBe(3);
  }, posted));
});

describe('RW1: accept takes no reward', () => {
  // @guards PY2
  it('--reward is refused as any unknown option is', { timeout: 180000 }, () => postedFixture(({ repo, id, waitingPr, state }) => {
    const run = (option: string) => spawnSync(process.execPath, [CLI_DIST, 'bounty', 'accept', id, '1', waitingPr, option, '45', '--repo', repo], { encoding: 'utf8', env: process.env });
    const [reward, unknown] = [run('--reward'), run('--nonsense')];
    expect(reward.status).toBe(unknown.status);
    expect(reward.stderr).toBe(unknown.stderr.replaceAll('--nonsense', '--reward'));
    expect(reward.status).not.toBe(0);
    expect(state().comments).toEqual([]);
  }, posted));
});

/** Makes the world hold twelve open bounties: eleven copies of the posted one, each with its own id, issue, branch and the
    amount `amountOf` gives its issue. Returns their ids and issue numbers, the posted one first. */
function twelve(bare: string, id: string, state: () => GhState, update: (change: Partial<GhState>) => void, amountOf: (n: number) => number) {
  const own = state().issues[0]!;
  const tip = git(bare, ['rev-parse', `refs/heads/box-bounty/${id}`]);
  const bounties = Array.from({ length: 12 }, (_, n) => ({ id: n === 0 ? id : `bt-${n.toString(16).padStart(12, '0')}`, number: n === 0 ? own.number : 100 + n }));
  update({ issues: bounties.map((bounty, n) => {
    if (n > 0) git(bare, ['update-ref', `refs/heads/box-bounty/${bounty.id}`, tip]);
    const body = own.body.replaceAll(id, bounty.id);
    const read = readFormat(body);
    if (read.kind !== 'present') throw new Error('the fixture issue has no format block');
    return { ...own, number: bounty.number, title: own.title.replaceAll(id, bounty.id), html_url: own.html_url.replace(/\d+$/, String(bounty.number)),
      body: body.slice(0, read.start) + renderFormat({ ...read.value, reward: { amount: amountOf(n), currency: 'USD' } }) };
  }) });
  return bounties;
}

/** `status --json`, with the number of child processes it started to call the website. */
function statusCountingCalls(repo: string): { rewards: Map<string, unknown>; calls: number } {
  const real = childProcess.spawnSync;
  let calls = 0;
  childProcess.spawnSync = ((command: string, args: readonly string[], options: never) => {
    if (args?.[0] === '-e' && args[1]!.includes('fetch(')) calls += 1;
    return real(command, args, options);
  }) as typeof real;
  syncBuiltinESMExports();
  try {
    const document = statusDocument(repo, {}, () => {}) as { bounties: { id: string; reward: unknown }[] };
    return { rewards: new Map(document.bounties.map(entry => [entry.id, entry.reward])), calls };
  } finally {
    childProcess.spawnSync = real;
    syncBuiltinESMExports();
  }
}

describe('RW1: status asks the website once for all the open bounties', () => {
  // @guards PY2
  it('a website that accepts connections and never answers: one call, and no reward is stated', { timeout: 180000 }, () => postedFixture(({ bare, repo, id, state, update }) => {
    const bounties = twelve(bare, id, state, update, n => 10 + n);
    writeFileSync(join(folder, 'routes.json'), JSON.stringify(Object.fromEntries(bounties.map(bounty => [`/bounties/${bounty.id}.json`, { silent: true }]))));
    setBoardAddress(board);
    const { rewards, calls } = statusCountingCalls(repo);
    expect(rewards).toEqual(new Map(bounties.map(bounty => [bounty.id, null])));
    expect(calls).toBe(1);
  }, posted));

  // @guards PY2
  it('twelve edited issues: every reward is the website\'s', { timeout: 180000 }, () => postedFixture(({ bare, repo, id, state, update }) => {
    const bounties = twelve(bare, id, state, update, () => 3);
    writeFileSync(join(folder, 'routes.json'), JSON.stringify(Object.fromEntries(bounties.map((bounty, n) => [`/bounties/${bounty.id}.json`, { status: 200, body: { bounty: {
      id: bounty.id, repository: { name: 'owner/project' }, links: { issue: `https://github.com/owner/project/issues/${bounty.number}` }, reward: { amount: 45 + n, currency: 'USD' }
    } } }]))));
    setBoardAddress(board);
    const { rewards, calls } = statusCountingCalls(repo);
    expect(rewards).toEqual(new Map(bounties.map((bounty, n) => [bounty.id, 45 + n])));
    expect(calls).toBe(1);
  }, posted));
});

describe('RW1: a reward nobody states', () => {
  // @guards PY2
  it('status --json says null, never 0', { timeout: 180000 }, () => postedFixture(({ repo, state, update }) => {
    setBoardAddress('');
    update({ issues: state().issues.map(issue => ({ ...issue, body: issue.body.slice(0, readFormat(issue.body).kind === 'present' ? (readFormat(issue.body) as { start: number }).start : undefined) })) });
    expect((statusDocument(repo, {}, () => {}) as any).bounties[0].reward).toBeNull();
  }, posted));
});
