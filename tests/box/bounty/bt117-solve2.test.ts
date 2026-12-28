// BT117 (SOLVE2): what a solver's take, submit and status say, read from GitHub and from the website's own answer. The answer
// is made by the website's function from made-up rows (website-answer.ts), then served by the stand-in board; GitHub is the
// stand-in. Every check here is about a line or a place a solver sees.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attemptStatus, submitTakenResult, takenOverview } from '../../../packages/box-bounty/attempt.js';
import { BountyRefused } from '../../../packages/box-bounty/errors.js';
import { defaultWorkspace, loadTaken, takeBounty } from '../../../packages/box-bounty/take.js';
import { setBoardAddress } from './owner-settings.js';
import { postedFixture, type GhState } from './github-fixture.js';
import { postedRow, pullRow, websiteAnswer, type Run } from './website-answer.js';
import { git, runRoot } from './support.js';
import { scratchHomePerTest } from './scratch-home.js';
scratchHomePerTest('bt117-solve2');

const STANDIN = fileURLToPath(new URL('./board-standin.cjs', import.meta.url));
let folder: string;
let board: string;
let server: ChildProcess;
beforeAll(async () => {
  folder = runRoot('bt117-solve2-board');
  mkdirSync(folder, { recursive: true });
  server = spawn(process.execPath, [STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  board = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
});
afterAll(() => { server.kill(); });

/** The stand-in board serves this answer for the bounty; `makes` makes a folder and a file while the board is read. */
function serve(id: string, answer: Record<string, unknown>, makes?: { folder: string; file: string; text: string }): void {
  writeFileSync(join(folder, 'routes.json'), JSON.stringify({ [`/bounties/${id}.json`]: { status: 200, body: answer, ...(makes === undefined ? {} : { makes }) } }));
}

/** A posted fixture in which the tool reads the stand-in board: the board's address is set inside the fixture's settings. */
type FixtureRun = Parameters<typeof postedFixture>[0];
function withBoard(run: FixtureRun, options: Parameters<typeof postedFixture>[1] = {}): void {
  postedFixture(context => { setBoardAddress(board); run(context); }, options);
}

/** The bounty's id and commit, read from a posted fixture: the same posted world is built again for each test, so both are the same. */
let posted: { id: string; base: string } | undefined;
function postedWorld(): { id: string; base: string } {
  if (posted === undefined) postedFixture(({ bare, id }) => { posted = { id, base: git(bare, ['rev-parse', `refs/heads/box-bounty/${id}`]) }; });
  return posted!;
}

const SHA = 'a'.repeat(40);
/** The solver's take, with one commit that changes a file. */
function takeAndCommit(update: (change: Partial<GhState>) => void, id: string): { workspace: string } {
  update({ account: 'solver' });
  const taken = takeBounty(id);
  if (taken.kind !== 'taken') throw new Error('not taken');
  writeFileSync(join(taken.taken.workspace!, 'app.txt'), 'fixed\n');
  git(taken.taken.workspace!, ['commit', '-qam', 'Fix app.txt']);
  return { workspace: taken.taken.workspace! };
}
const prsOf = (state: () => GhState): GhState['prs'] => state().prs;
const githubReads = (calls: string[][], since: number): string[] => calls.slice(since).map(call => call.join(' '));

describe('take (BT117)', { timeout: 120000 }, () => {
  it('the title is the poster\'s words on the website (poster_says), and the pull request says Solution: <title>', async () => {
    const { id, base } = postedWorld();
    serve(id, await websiteAnswer(id, async (run: Run) => { await postedRow(run, id, base, 'Repair the parser'); }));
    withBoard(({ id: fixtureId, state, update }) => {
      expect(fixtureId).toBe(id);
      const { workspace } = takeAndCommit(update, id);
      expect(existsSync(workspace)).toBe(true);
      submitTakenResult(id);
      expect(prsOf(state).map(pr => (pr as Record<string, unknown>)['title']).filter(title => typeof title === 'string' && title.startsWith('Solution: '))).toEqual(['Solution: Repair the parser']);
    });
  });

  it('a website answer whose title is empty is refused as board-unread, and nothing is taken', async () => {
    const { id, base } = postedWorld();
    serve(id, await websiteAnswer(id, async (run: Run) => { await postedRow(run, id, base, ''); }));
    withBoard(() => {
      expect(() => takeBounty(id)).toThrow(expect.objectContaining({ reason: 'board-unread' }));
      expect(existsSync(defaultWorkspace(id))).toBe(false);
      expect(loadTaken(id)).toBeNull();
    });
  });

  it('a take makes the checkout in the home folder, at <home>/omakase-box/<id>, the clone itself with no work folder inside', async () => {
    const { id, base } = postedWorld();
    serve(id, await websiteAnswer(id, async (run: Run) => { await postedRow(run, id, base); }));
    withBoard(() => {
      const taken = takeBounty(id);
      if (taken.kind !== 'taken') throw new Error('not taken');
      expect(taken.taken.workspace).toBe(join(process.env['HOME']!, 'omakase-box', id));
      expect(existsSync(join(taken.taken.workspace!, '.git'))).toBe(true);
      expect(existsSync(join(taken.taken.workspace!, 'work'))).toBe(false);
    });
  });

  it('a folder that appears between the board read and the checkout is refused as workspace-exists, and a file in it is kept', async () => {
    const { id, base } = postedWorld();
    const place = defaultWorkspace(id);
    serve(id, await websiteAnswer(id, async (run: Run) => { await postedRow(run, id, base); }), { folder: place, file: 'keep.txt', text: 'theirs\n' });
    withBoard(() => {
      expect(() => takeBounty(id)).toThrow(expect.objectContaining({ reason: 'workspace-exists', message: expect.stringContaining(place) }));
      expect(readFileSync(join(place, 'keep.txt'), 'utf8')).toBe('theirs\n');
      expect(loadTaken(id)).toBeNull();
      rmSync(place, { recursive: true, force: true });
    });
  });

  it('--into a relative folder makes the checkout in that folder itself, recorded as a full path, with no work folder inside', async () => {
    const { id, base } = postedWorld();
    serve(id, await websiteAnswer(id, async (run: Run) => { await postedRow(run, id, base); }));
    const before = process.cwd();
    const scratch = runRoot('bt117-into');
    mkdirSync(scratch, { recursive: true });
    process.chdir(scratch);
    try {
      withBoard(() => {
        const taken = takeBounty(id, { into: 'mine' });
        if (taken.kind !== 'taken') throw new Error('not taken');
        const expected = join(process.cwd(), 'mine');
        expect(taken.taken.workspace).toBe(expected);
        expect(existsSync(join(expected, '.git'))).toBe(true);
        expect(existsSync(join(expected, 'work'))).toBe(false);
        expect(loadTaken(id)?.workspace).toBe(expected);
      });
    } finally {
      process.chdir(before);
    }
  });

  it('a take that fails halfway leaves nothing it made: the home folder stays as it was', async () => {
    const { id, base } = postedWorld();
    serve(id, await websiteAnswer(id, async (run: Run) => { await postedRow(run, id, base); }));
    withBoard(({ bare }) => {
      // The bounty's branch is gone from GitHub: the clone fails before any checkout exists.
      git(bare, ['update-ref', '-d', `refs/heads/box-bounty/${id}`]);
      expect(() => takeBounty(id)).toThrow();
      expect(existsSync(defaultWorkspace(id))).toBe(false);
      expect(existsSync(join(process.env['HOME']!, 'omakase-box'))).toBe(false);
      expect(loadTaken(id)).toBeNull();
    });
  });

  it('an existing folder at the default place is refused as workspace-exists, naming it, and nothing in it is touched', async () => {
    const { id, base } = postedWorld();
    serve(id, await websiteAnswer(id, async (run: Run) => { await postedRow(run, id, base); }));
    withBoard(() => {
      mkdirSync(defaultWorkspace(id), { recursive: true });
      writeFileSync(join(defaultWorkspace(id), 'keep.txt'), 'mine\n');
      expect(() => takeBounty(id)).toThrow(expect.objectContaining({ reason: 'workspace-exists', message: expect.stringContaining(defaultWorkspace(id)) }));
      expect(readFileSync(join(defaultWorkspace(id), 'keep.txt'), 'utf8')).toBe('mine\n');
      expect(loadTaken(id)).toBeNull();
      rmSync(defaultWorkspace(id), { recursive: true, force: true });
    });
  });

  it('a folder that is gone, with nothing submitted, is given up: not in the overview, and status and submit answer as for a bounty never taken', async () => {
    const { id, base } = postedWorld();
    serve(id, await websiteAnswer(id, async (run: Run) => { await postedRow(run, id, base); }));
    withBoard(({ state, update }) => {
      const { workspace } = takeAndCommit(update, id);
      expect(takenOverview().join('\n')).toContain(id);
      rmSync(workspace, { recursive: true, force: true });
      expect(takenOverview()).toEqual([]);
      expect(() => attemptStatus(id)).toThrow(expect.objectContaining({ reason: 'not-taken' }));
      expect(() => submitTakenResult(id)).toThrow(expect.objectContaining({ reason: 'not-taken' }));
      // Reading deletes nothing, and a take writes over the record and makes the folder again.
      expect(loadTaken(id)).toBeNull();
      const again = takeBounty(id);
      expect(again.kind).toBe('taken');
    });
  });
});

describe('status of a taken bounty with nothing submitted (BT117)', { timeout: 120000 }, () => {
  it('the website names an accepted solution: "closed, #<n> was accepted"', async () => {
    const { id, base } = postedWorld();
    serve(id, await websiteAnswer(id, async (run: Run) => { await postedRow(run, id, base); }));
    const ended = await websiteAnswer(id, async (run: Run) => {
      await postedRow(run, id, base);
      await pullRow(run, id, 3, 'someone', 'merged', '2026-11-05T00:00:00.000Z');
      await run('INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES (?, 3, ?, 1, ?)', id, SHA, '2026-11-05T01:00:00.000Z');
    });
    withBoard(({ state, update }) => {
      const { workspace } = takeAndCommit(update, id);
      serve(id, ended);
      expect(attemptStatus(id)).toBe(`${id} closed, #3 was accepted`);
      expect(workspace).toBeTruthy();
    });
  });

  it('the issue is open on GitHub: "in progress in <folder>; next: omakase-box submit <id>", and GitHub is read for it', async () => {
    const { id, base } = postedWorld();
    serve(id, await websiteAnswer(id, async (run: Run) => { await postedRow(run, id, base); }));
    withBoard(({ state, update }) => {
      const { workspace } = takeAndCommit(update, id);
      const before = state().calls.length;
      expect(attemptStatus(id)).toBe(`${id} in progress in ${workspace}; next: omakase-box submit ${id}`);
      expect(githubReads(state().calls, before).some(call => call.includes('repos/owner/project/issues/1'))).toBe(true);
    });
  });

  it('the issue is closed on GitHub and the website names no accepted solution: "closed, nothing accepted"', async () => {
    const { id, base } = postedWorld();
    serve(id, await websiteAnswer(id, async (run: Run) => { await postedRow(run, id, base); }));
    withBoard(({ state, update }) => {
      takeAndCommit(update, id);
      update({ issues: state().issues.map(issue => ({ ...issue, state: 'closed' })) });
      expect(attemptStatus(id)).toBe(`${id} closed, nothing accepted`);
    });
  });

  it('closed on GitHub, accepted by an owner comment, the website not yet knowing: "closed, #<n> was accepted"', async () => {
    const { id, base } = postedWorld();
    serve(id, await websiteAnswer(id, async (run: Run) => { await postedRow(run, id, base); }));
    withBoard(({ waitingPr, state, update }) => {
      const number = state().prs[0]!.number;
      takeAndCommit(update, id);
      update({
        issues: state().issues.map(issue => ({ ...issue, state: 'closed' })),
        comments: [...state().comments, { body: `omakase accept ${id} #${number} ${waitingPr}`, user: { login: 'owner' }, created_at: '2026-11-05T01:00:00Z' }],
      });
      expect(attemptStatus(id)).toBe(`${id} closed, #${number} was accepted`);
    });
  });

  it('closed on GitHub, merged into the bounty branch with no comment, the website not yet knowing: "closed, #<n> was accepted"', async () => {
    const { id, base } = postedWorld();
    serve(id, await websiteAnswer(id, async (run: Run) => { await postedRow(run, id, base); }));
    withBoard(({ bare, waitingPr, state, update }) => {
      const number = state().prs[0]!.number;
      takeAndCommit(update, id);
      // The solver's pull request, not the owner's own, merged by a merge commit of its own (a head named as the merge is unconfirmed,
      // and only an accept comment chooses that one).
      update({ prs: state().prs.map(pr => ({ ...pr, user: { login: 'someone' }, merge_commit_sha: 'b'.repeat(40) })), issues: state().issues.map(issue => ({ ...issue, state: 'closed' })) });
      git(bare, ['update-ref', `refs/heads/box-bounty/${id}`, waitingPr]);
      expect(attemptStatus(id)).toBe(`${id} closed, #${number} was accepted`);
    });
  });

  it('closed on GitHub, no accepted solution, the website not yet knowing: "closed, nothing accepted"', async () => {
    const { id, base } = postedWorld();
    serve(id, await websiteAnswer(id, async (run: Run) => { await postedRow(run, id, base); }));
    withBoard(({ state, update }) => {
      takeAndCommit(update, id);
      update({ issues: state().issues.map(issue => ({ ...issue, state: 'closed' })) });
      expect(attemptStatus(id)).toBe(`${id} closed, nothing accepted`);
    });
  });

  it('neither the website nor GitHub can be read: "in progress in <folder>; GitHub could not be read"', async () => {
    const { id, base } = postedWorld();
    serve(id, await websiteAnswer(id, async (run: Run) => { await postedRow(run, id, base); }));
    withBoard(({ state, update }) => {
      const { workspace } = takeAndCommit(update, id);
      update({ ghFailure: { on: 'issues/1', stderr: 'HTTP 503: Service Unavailable', exit: 1 } });
      expect(attemptStatus(id)).toBe(`${id} in progress in ${workspace}; GitHub could not be read`);
    });
  });
});

describe('submit reads the issue on GitHub before anything is pushed (BT117)', { timeout: 120000 }, () => {
  it('a closed issue is refused as bounty-not-open, with the next step, and nothing is pushed or opened', async () => {
    const { id, base } = postedWorld();
    serve(id, await websiteAnswer(id, async (run: Run) => { await postedRow(run, id, base); }));
    withBoard(({ bare, state, update }) => {
      takeAndCommit(update, id);
      update({ issues: state().issues.map(issue => ({ ...issue, state: 'closed' })) });
      const pulls = prsOf(state).length;
      expect(() => submitTakenResult(id)).toThrow(expect.objectContaining({
        reason: 'bounty-not-open', message: expect.stringContaining(`${id} is closed on GitHub; nothing changed; next: omakase-box status ${id}`),
      }));
      expect(prsOf(state)).toHaveLength(pulls);
      expect(git(bare, ['for-each-ref', '--format=%(refname)', 'refs/heads/box-solve/'])).toBe('');
    });
  });

  it('a GitHub read that fails refuses with GitHub\'s own reason, before anything is pushed', async () => {
    const { id, base } = postedWorld();
    serve(id, await websiteAnswer(id, async (run: Run) => { await postedRow(run, id, base); }));
    withBoard(({ bare, state, update }) => {
      takeAndCommit(update, id);
      update({ ghFailure: { on: 'issues/1', stderr: 'HTTP 503: Service Unavailable', exit: 1 } });
      const pulls = prsOf(state).length;
      expect(() => submitTakenResult(id)).toThrow(BountyRefused);
      expect(prsOf(state)).toHaveLength(pulls);
      expect(git(bare, ['for-each-ref', '--format=%(refname)', 'refs/heads/box-solve/'])).toBe('');
    });
  });
});

describe('the payment line for each ending (BT117)', { timeout: 120000 }, () => {
  it('merged into the bounty branch with nothing read as paid: "accepted; the website has not read it yet" once the website says merged-not-on-default', async () => {
    const { id, base } = postedWorld();
    serve(id, await websiteAnswer(id, async (run: Run) => { await postedRow(run, id, base); }));
    const ended = await websiteAnswer(id, async (run: Run) => {
      await postedRow(run, id, base);
      await pullRow(run, id, 2, 'solver', 'merged', '2026-11-05T00:00:00.000Z');
    });
    withBoard(({ bare, state, update }) => {
      update({ account: 'solver' });
      const taken = takeBounty(id);
      if (taken.kind !== 'taken') throw new Error('not taken');
      writeFileSync(join(taken.taken.workspace!, 'app.txt'), 'fixed\n');
      git(taken.taken.workspace!, ['commit', '-qam', 'Fix app.txt']);
      const number = Number(/^Submitted: #(\d+)/.exec(submitTakenResult(id).text)![1]);
      git(bare, ['update-ref', `refs/heads/box-bounty/${id}`, `refs/heads/box-solve/${id}-solver`]);
      expect(number).toBeGreaterThan(0);
      serve(id, ended);
      expect(attemptStatus(id)).toBe(`${id} accepted; the website has not read it yet`);
    });
  });

  it('merged into the bounty branch and owed: "accepted, @owner owes you $45"', async () => {
    const { id, base } = postedWorld();
    // The number of the pull request the solver opens is the first one after the issue, as in the stand-in.
    serve(id, await websiteAnswer(id, async (run: Run) => { await postedRow(run, id, base); }));
    const ended = await websiteAnswer(id, async (run: Run) => {
      await postedRow(run, id, base);
      await pullRow(run, id, 2, 'solver', 'merged', '2026-11-05T00:00:00.000Z');
      await run('UPDATE pull_requests SET on_default = 1 WHERE bounty_id = ?', id);
      await run('INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES (?, 2, ?, 1, ?)', id, SHA, '2026-11-05T01:00:00.000Z');
    });
    withBoard(({ bare, state, update }) => {
      takeAndCommit(update, id);
      submitTakenResult(id);
      git(bare, ['update-ref', `refs/heads/box-bounty/${id}`, `refs/heads/box-solve/${id}-solver`]);
      serve(id, ended);
      expect(attemptStatus(id)).toBe(`${id} accepted, @owner owes you $45`);
    });
  });

  it('paid through Stripe: "paid $45 through Stripe"', async () => {
    const { id, base } = postedWorld();
    serve(id, await websiteAnswer(id, async (run: Run) => { await postedRow(run, id, base); }));
    const ended = await websiteAnswer(id, async (run: Run) => {
      await postedRow(run, id, base);
      await pullRow(run, id, 2, 'solver', 'merged', '2026-11-05T00:00:00.000Z');
      await run('UPDATE pull_requests SET on_default = 1 WHERE bounty_id = ?', id);
      await run('INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES (?, 2, ?, 1, ?)', id, SHA, '2026-11-05T01:00:00.000Z');
      await run(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, payment_intent, at, provider, origin) VALUES (?, 'paid', 2, 'solver', 'acct_1', 45, 'card', 'pi_1', ?, NULL, 'merge')`, id, Date.parse('2026-11-06T00:00:00Z'));
    });
    withBoard(({ bare, state, update }) => {
      takeAndCommit(update, id);
      submitTakenResult(id);
      git(bare, ['update-ref', `refs/heads/box-bounty/${id}`, `refs/heads/box-solve/${id}-solver`]);
      serve(id, ended);
      expect(attemptStatus(id)).toBe(`${id} paid $45 through Stripe`);
    });
  });

  it('paid by hand and confirmed by the solver: "paid $45; you said you received it"', async () => {
    const { id, base } = postedWorld();
    serve(id, await websiteAnswer(id, async (run: Run) => { await postedRow(run, id, base); }));
    const ended = await websiteAnswer(id, async (run: Run) => {
      await postedRow(run, id, base);
      await pullRow(run, id, 2, 'solver', 'merged', '2026-11-05T00:00:00.000Z');
      await run('UPDATE pull_requests SET on_default = 1 WHERE bounty_id = ?', id);
      await run('INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES (?, 2, ?, 1, ?)', id, SHA, '2026-11-05T01:00:00.000Z');
      await run(`INSERT INTO paid_clicks (bounty_id, by_login, to_login, amount, withdrawn, at) VALUES (?, 'solver', 'solver', 45, 0, '2026-11-06T00:00:00.000Z')`, id);
      await run(`INSERT INTO receipts (bounty_id, payee, says, record_at, at) VALUES (?, 'solver', 'received', '2026-11-06T00:00:00.000Z', '2026-11-07T00:00:00.000Z')`, id);
    });
    withBoard(({ bare, state, update }) => {
      takeAndCommit(update, id);
      submitTakenResult(id);
      git(bare, ['update-ref', `refs/heads/box-bounty/${id}`, `refs/heads/box-solve/${id}-solver`]);
      serve(id, ended);
      expect(attemptStatus(id)).toBe(`${id} paid $45; you said you received it`);
    });
  });

  it('passed over: a different solution was accepted, and the line names it', async () => {
    const { id, base } = postedWorld();
    serve(id, await websiteAnswer(id, async (run: Run) => { await postedRow(run, id, base); }));
    const ended = await websiteAnswer(id, async (run: Run) => {
      await postedRow(run, id, base);
      await pullRow(run, id, 3, 'someone', 'open');
      await run('INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES (?, 3, ?, 1, ?)', id, SHA, '2026-11-05T01:00:00.000Z');
    });
    withBoard(({ state, update }) => {
      takeAndCommit(update, id);
      submitTakenResult(id);
      serve(id, ended);
      expect(attemptStatus(id)).toBe(`${id} not accepted, #3 was`);
    });
  });
});
