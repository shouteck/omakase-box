// BT105: accept and unaccept, against the GitHub stand-in and the stand-in board. The state is the poster's comment on the
// issue; a refusal sends nothing; a repeat or a stop halfway never posts twice; a closed issue with an accepted solution is
// read as open bounty, never as an ending; the hint carries the id, repository and issue only.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it, onTestFinished } from 'vitest';
import { acceptBounty, applyBounty, closeBounty, loadRecord, postBounty, renderStatus, unacceptBounty } from '../../../packages/box-bounty/index.js';
import { acceptText, standingOf, unacceptText } from '../../../packages/box-bounty/accept.js';
import { sendHint } from '../../../packages/box-bounty/board.js';
import { takeBounty } from '../../../packages/box-bounty/index.js';
import { CHARGE_WORDS, type ChargeState } from '../../../packages/box-platform/src/charge-words.js';
import { git } from './support.js';
import { fixture, refused, type GithubFixture } from './github-fixture.js';
import { runRoot } from './support.js';
import { scratchHome } from './scratch-home.js';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const BOARD_STANDIN = join(ROOT, 'tests', 'box', 'bounty', 'board-standin.cjs');
const CLI_DIST = join(ROOT, 'packages', 'box-cli', 'dist', 'cli.js');
const box = (repo: string, args: readonly string[]) =>
  spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args, '--repo', repo], { encoding: 'utf8', env: process.env, timeout: 60000 });

/** The stand-in board: started once per test, its routes written from inside the fixture (it reads them on each request). */
async function startBoard(): Promise<{ readonly url: string; readonly folder: string; readonly stop: () => void }> {
  const folder = runRoot('bt105-board');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'routes.json'), '{}');
  const server = spawn(process.execPath, [BOARD_STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  const url = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
  return { url, folder, stop: () => server.kill() };
}

/** Points the tool at the stand-in board for the duration of `run` (the settings file names the board). */
function withBoard(scratch: string, url: string, routes: Record<string, unknown>, run: () => void): void {
  const folder = join(scratch, 'settings');
  const settings = join(folder, 'settings.json');
  const before = readFileSync(settings, 'utf8');
  writeFileSync(settings, JSON.stringify({ ...JSON.parse(before), board: url }));
  writeFileSync(join(board.folder, 'routes.json'), JSON.stringify(routes));
  try { run(); } finally { writeFileSync(settings, before); }
}
let board: Awaited<ReturnType<typeof startBoard>>;
afterAll(() => board?.stop());

const commentsOf = (g: GithubFixture) => g.state().comments.map(comment => comment.body);
const issueState = (g: GithubFixture) => g.state().issues[0]!.state;
const reopen = (g: GithubFixture) => g.update({ issues: g.state().issues.map(issue => ({ ...issue, state: 'open' })) });

describe('BT105 — accept and unaccept', { timeout: 60000 }, () => {
  it('accept posts the exact comment, closes the issue, keeps the bounty open, and prints the acceptance', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const sha = g.pr('solver');
    const result = acceptBounty(repo, id, 1, sha.slice(0, 7));
    expect(result.lines[0]).toBe('Accepted: #1 by @solver.');
    expect(commentsOf(g)).toEqual([acceptText(id, 1, sha)]);
    expect(issueState(g)).toBe('closed');
    expect(loadRecord(repo, id).stage).toBe('posted');
  }));

  it('a repeat of the same accept sends nothing; a stop after the comment finishes the close and never posts twice', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const sha = g.pr('solver');
    acceptBounty(repo, id, 1, sha);
    acceptBounty(repo, id, 1, sha);
    expect(commentsOf(g)).toHaveLength(1);
    reopen(g); // the comment is there, the issue is open: as if the run stopped before closing it
    acceptBounty(repo, id, 1, sha);
    expect(commentsOf(g)).toHaveLength(1);
    expect(issueState(g)).toBe('closed');
  }));

  it('every refusal sends nothing: a moved commit, a short commit, an unknown pull request, a closed pull request', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const sha = g.pr('solver');
    refused(() => acceptBounty(repo, id, 1, '0000000'), 'pull-request-moved');
    refused(() => acceptBounty(repo, id, 1, 'abc'), 'commit-missing');
    refused(() => acceptBounty(repo, id, 9, sha), 'github-pr-missing');
    g.update({ prs: g.state().prs.map(pr => ({ ...pr, state: 'closed' })) });
    refused(() => acceptBounty(repo, id, 1, sha), 'pull-request-not-open');
    expect(commentsOf(g)).toEqual([]);
    expect(issueState(g)).toBe('open');
  }));

  it('a second solution is refused while the first stands; the refusal names unaccept', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const first = g.pr('solver');
    const second = g.pr('other');
    acceptBounty(repo, id, 1, first);
    refused(() => acceptBounty(repo, id, 2, second), 'already-accepted');
    expect(commentsOf(g)).toEqual([acceptText(id, 1, first)]);
  }));

  it('the decision the tool reads is the first valid accept after the latest unaccept, as the website reads it', () => {
    const first = 'a'.repeat(40);
    const second = 'b'.repeat(40);
    expect(standingOf([{ kind: 'accept', n: 1, commit: first }, { kind: 'accept', n: 2, commit: second }])).toEqual({ kind: 'accept', n: 1, commit: first });
    expect(standingOf([{ kind: 'accept', n: 1, commit: first }, { kind: 'unaccept' }, { kind: 'accept', n: 2, commit: second }])).toEqual({ kind: 'accept', n: 2, commit: second });
    expect(standingOf([{ kind: 'accept', n: 1, commit: first }, { kind: 'unaccept' }])).toBeNull();
  });

  it('the exact comment texts match the website\'s own forms, so the two readers cannot drift apart', () => {
    // A copy of the website's two patterns (packages/box-platform/src/payment-comment.ts, wave/PF73): case-insensitive,
    // one line, nothing before or after. Check it again once wave/PF73 has merged.
    const id = 'bt-00000000000a';
    const sha = 'a'.repeat(40);
    expect(acceptText(id, 62, sha)).toMatch(new RegExp(`^omakase accept ${id} #(\\d+) ([a-f\\d]{40})$`, 'i'));
    expect(unacceptText(id)).toMatch(new RegExp(`^omakase unaccept ${id}$`, 'i'));
    expect(acceptText(id, 62, sha)).toBe(`omakase accept ${id} #62 ${sha}`);
    expect(unacceptText(id)).toBe(`omakase unaccept ${id}`);
  });

  it('unaccept withdraws the acceptance through the board; the bounty is open again, and a later accept stands', async () => {
    board ??= await startBoard();
    try {
      fixture(g => {
        const { repo, id, scratch } = g;
        postBounty(repo, id, 'github');
        const first = g.pr('solver');
        acceptBounty(repo, id, 1, first);
        withBoard(scratch, board.url, { [`/bounties/${id}.json`]: { status: 200, body: { bounty: { id, payment: { state: 'owner-decides' } } } } }, () => {
          expect(unacceptBounty(repo, id).lines).toEqual(['Withdrawn: #1. The bounty is open again.']);
        });
        expect(commentsOf(g)).toEqual([acceptText(id, 1, first), unacceptText(id)]);
        expect(issueState(g)).toBe('open');
        const second = g.pr('other');
        acceptBounty(repo, id, 2, second);
        expect(commentsOf(g).at(-1)).toBe(acceptText(id, 2, second));
      });
    } finally { /* the shared board stops after the file */ }
  }, 60000);

  it('unaccept refuses when the board cannot be read, and when nothing is accepted; nothing is sent', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    refused(() => unacceptBounty(repo, id), 'not-accepted');
    const sha = g.pr('solver');
    acceptBounty(repo, id, 1, sha);
    refused(() => unacceptBounty(repo, id), 'board-unreachable');
    expect(commentsOf(g)).toEqual([acceptText(id, 1, sha)]);
    expect(issueState(g)).toBe('closed');
  }), 60000);

  it('unaccept refuses once payment has started, and sends nothing', async () => {
    board ??= await startBoard();
    fixture(g => {
      const { repo, id, scratch } = g;
      postBounty(repo, id, 'github');
      const sha = g.pr('solver');
      acceptBounty(repo, id, 1, sha);
      withBoard(scratch, board.url, { [`/bounties/${id}.json`]: { status: 200, body: { bounty: { id, payment: { state: 'owed', charge: { state: 'charging' } } } } } }, () => {
        refused(() => unacceptBounty(repo, id), 'payment-started');
      });
      expect(commentsOf(g)).toEqual([acceptText(id, 1, sha)]);
    });
  }, 60000);

  it('unaccept goes on in every charge state where nothing was paid, and refuses in every other; a recorded payment refuses', async () => {
    board ??= await startBoard();
    fixture(g => {
      const { repo, id, scratch } = g;
      postBounty(repo, id, 'github');
      const sha = g.pr('solver');
      acceptBounty(repo, id, 1, sha);
      // Every ChargeState has an answer here: the type makes a missing state a compile error.
      const refuses: Record<ChargeState, boolean> = {
        looked: false, charging: true, 'not-counted': false, 'owner-decides': false, 'no-maximum': false,
        'refused-over-limit': false, 'solver-not-ready': false, 'solver-disconnected': false, declined: false, 'stripe-refused': false,
        'provider-refused': false, 'owner-must-authenticate': true, 'owner-paying': true, paid: true, refunded: true, disputed: true,
      };
      const cases: [string, Record<string, unknown>, boolean][] = [
        ...Object.entries(refuses).map(([state, refused]): [string, Record<string, unknown>, boolean] => [`charge ${state}`, { state: 'owed', charge: { state } }, refused]),
        ['a charge state this tool does not know', { state: 'owed', charge: { state: 'an-unknown-state' } }, true],
        ['a recorded payment', { state: 'recorded' }, true],
        ['a confirmed payment', { state: 'confirmed' }, true],
        ['a payment that says it was not received', { state: 'says-not-received' }, true],
      ];
      for (const [label, payment, refuse] of cases) {
        withBoard(scratch, board.url, { [`/bounties/${id}.json`]: { status: 200, body: { bounty: { id, payment } } } }, () => {
          if (refuse) {
            refused(() => unacceptBounty(repo, id), 'payment-started');
            expect(commentsOf(g).at(-1), `${label}: nothing sent`).toBe(acceptText(id, 1, sha));
          } else {
            expect(unacceptBounty(repo, id).lines, label).toEqual(['Withdrawn: #1. The bounty is open again.']);
            expect(commentsOf(g).at(-1), label).toBe(unacceptText(id));
            acceptBounty(repo, id, 1, sha);
          }
        });
      }
    });
  }, 120000);

  it('take on an accepted bounty refuses as for a closed one, and asks GitHub nothing', async () => {
    board ??= await startBoard();
    // BT117: a take's folder would be under the home folder; this test only refuses, and points the home at a scratch folder anyway.
    onTestFinished(scratchHome('bt105-take'));
    fixture(g => {
      const { repo, id, scratch, bare } = g;
      postBounty(repo, id, 'github');
      acceptBounty(repo, id, 1, g.pr('solver'));
      const base = git(bare, ['rev-parse', `refs/heads/box-bounty/${id}`]);
      const detail = (state: string) => ({ [`/bounties/${id}.json`]: { status: 200, body: { bounty: { id, poster_says: { title: 'Fix the parser' }, state, reward: { amount: 45 }, pays_on_merge: true, owner: { login: 'owner' }, repository: { name: 'owner/project' }, answer: { branch: `box-bounty/${id}`, base_commit: base } } } } });
      const pulls = g.state().prs.length;
      // The website shows the bounty closed once the accept hint has been sent; a bounty closed with no solution shows the same state.
      const reasons = ['closed', 'closed-none'].map(state => {
        let reason = '';
        withBoard(scratch, board.url, detail(state), () => {
          try { takeBounty(id); } catch (error) { reason = String((error as { reason?: string }).reason); }
        });
        return reason;
      });
      expect(reasons).toEqual(['bounty-not-open', 'bounty-not-open']);
      expect(g.state().prs.length).toBe(pulls);
    });
  }, 120000);

  it('a stop halfway through unaccept (comment posted, issue still closed) is finished by the rerun, with no second comment', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const sha = g.pr('solver');
    acceptBounty(repo, id, 1, sha);
    g.update({ comments: [...g.state().comments, { body: unacceptText(id), user: { login: 'owner' }, created_at: new Date().toISOString() }] });
    expect(unacceptBounty(repo, id).lines).toEqual(['Withdrawn: #1. The bounty is open again.']);
    expect(commentsOf(g).filter(body => body === unacceptText(id))).toHaveLength(1);
    expect(issueState(g)).toBe('open');
  }));

  it('apply still merges the accepted solution while the issue is closed', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const sha = g.pr('solver');
    acceptBounty(repo, id, 1, sha);
    applyBounty(repo, id, 1, { commit: sha });
    expect(loadRecord(repo, id).stage).toBe('applied');
  }), 60000);

  it('close refuses while a solution is accepted and names unaccept', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const sha = g.pr('solver');
    acceptBounty(repo, id, 1, sha);
    refused(() => closeBounty(repo, id), 'accepted');
    expect(loadRecord(repo, id).stage).toBe('posted');
  }));

  it('status on the same computer shows the acceptance read from GitHub, and no ending', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const sha = g.pr('solver');
    acceptBounty(repo, id, 1, sha);
    const text = renderStatus(repo, { id });
    expect(text).toContain('accepted: #1 by @solver');
    expect(text).not.toContain('withdrawn');
    expect(text).not.toContain('closed by hand');
  }), 60000);

  it('the hint carries only the id, repository, issue and event, and writes no record event', async () => {
    board ??= await startBoard();
    fixture(g => {
      const { repo, id, scratch } = g;
      postBounty(repo, id, 'github');
      const before = loadRecord(repo, id).events.length;
      // The website's own allow-list for hint kinds (packages/box-platform/src/hint.ts): each hint sent must be one of them.
      const websiteEvents = (/const EVENTS[^=]*= \[([^\]]*)\]/.exec(readFileSync(join(ROOT, 'packages', 'box-platform', 'src', 'hint.ts'), 'utf8'))?.[1] ?? '')
        .split(',').map(word => word.trim().replace(/'/g, '')).filter(Boolean);
      for (const event of ['closed', 'posted'] as const) {
        withBoard(scratch, board.url, {}, () => sendHint('owner/project', 12, id, event));
        const hint = readFileSync(join(board.folder, 'requests.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(entry => entry.path === '/api/hint').at(-1);
        const sent = JSON.parse(hint.body);
        expect(sent.repository).toBe('owner/project');
        expect(sent.issue).toBe(12);
        expect(sent.bounty).toBe(id);
        expect(sent.event).toBe(event);
        expect(websiteEvents, `the website reads ${event}`).toContain(event);
        expect(Object.keys(sent).sort()).toEqual(['bounty', 'event', 'issue', 'repository']);
      }
      expect(loadRecord(repo, id).events.length).toBe(before);
    });
  }, 60000);
  it('a second computer that never made the bounty reads the acceptance from GitHub: open with the solution named, no ending', () => fixture(g => {
    const { repo, id, bare } = g;
    postBounty(repo, id, 'github');
    const sha = g.pr('solver');
    acceptBounty(repo, id, 1, sha);
    const second = join(runRoot('bt105-second'), 'copy');
    const cloned = spawnSync('git', ['clone', '-q', bare, second], { encoding: 'utf8' });
    expect(cloned.status).toBe(0);
    spawnSync('git', ['-C', second, 'remote', 'set-url', 'origin', 'git@github.com:owner/project.git'], { encoding: 'utf8' });
    const text = renderStatus(second, { id });
    expect(text).toContain('accepted: #1 by @solver');
    expect(text).not.toContain('withdrawn');
    expect(text).not.toContain('closed by hand');
    expect(text).not.toContain('cannot confirm how it ended');
  }), 60000);

  it('with the board reachable, the acceptance prints its payment line: owed to the solver, automatic when the board says so', async () => {
    board ??= await startBoard();
    fixture(g => {
      const { repo, id, scratch } = g;
      postBounty(repo, id, 'github');
      const sha = g.pr('solver');
      withBoard(scratch, board.url, { [`/bounties/${id}.json`]: { status: 200, body: { bounty: { id, owner: { login: 'owner' }, accepted: { pull_request: 1 }, payment: { state: 'owed', owed: { to: 'solver', amount: 5 } }, pays_on_merge: true, pay_on_merge: { automatic_charge_off: false, solvers: [{ login: 'solver', can_receive: true }] } } } } }, () => {
        const result = acceptBounty(repo, id, 1, sha);
        expect(result.lines[0]).toBe('Accepted: #1 by @solver.');
        expect(result.lines[1]).toMatch(/^Payment: \$\d+ to @solver, automatic\.$/);
      });
    }, 'Repair app', undefined, undefined, undefined, 5);
  }, 60000);
  it('with a reward and no website, accept prints the first line only: no payment line is guessed', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const sha = g.pr('solver');
    expect(acceptBounty(repo, id, 1, sha).lines).toEqual(['Accepted: #1 by @solver.']);
  }, 'Repair app', undefined, undefined, undefined, 5), 60000);

  it('accept and unaccept print one JSON document each with --json, and a refusal is one document too', () => fixture(g => {
    const { repo, id } = g;
    postBounty(repo, id, 'github');
    const sha = g.pr('solver');
    const accepted = box(repo, ['accept', id, '1', sha.slice(0, 7), '--json']);
    expect(accepted.status).toBe(0);
    const document = JSON.parse(accepted.stdout);
    expect(document).toMatchObject({ id, n: 1, solver: 'solver', posted: true });
    expect(document.lines).toEqual(['Accepted: #1 by @solver.']);
    const again = JSON.parse(box(repo, ['accept', id, '1', sha.slice(0, 7), '--json']).stdout);
    expect(again).toMatchObject({ id, n: 1, posted: false });
    const refusal = box(repo, ['accept', id, '1', '0000000', '--json']);
    expect(refusal.status).not.toBe(0);
    expect(JSON.parse(refusal.stdout)).toBeDefined();
    expect(commentsOf(g)).toEqual([acceptText(id, 1, sha)]);
    // Without a board the unaccept refuses as one JSON document, and nothing is sent.
    const withdrawn = box(repo, ['unaccept', id, '--json']);
    expect(withdrawn.status).toBe(3);
    expect(JSON.parse(withdrawn.stdout)).toMatchObject({ refused: 'board-unreachable', command: 'unaccept' });
    expect(commentsOf(g)).toEqual([acceptText(id, 1, sha)]);
  }), 60000);
});
