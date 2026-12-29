// BT105: accept and unaccept, against the GitHub stand-in and the stand-in board. The state is the poster's comment on the
// issue; a refusal sends nothing; a repeat or a stop halfway never posts twice; a closed issue with an accepted solution is
// read as open bounty, never as an ending.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it, onTestFinished } from 'vitest';
import { acceptBounty, applyBounty, closeBounty, loadRecord, postBounty, renderStatus, unacceptBounty } from '../../../packages/box-bounty/index.js';
import { answerOf, acceptText, formOf, unacceptText, type Decision, type PullFacts } from '../../../packages/box-bounty/decisions.js';
import { takeBounty } from '../../../packages/box-bounty/index.js';
import { CHARGE_WORDS, type ChargeState } from '../../../packages/box-platform/src/charge-words.js';
import { git } from './support.js';
import { fixture, refused, type GithubFixture } from './github-fixture.js';
import { runRoot } from './support.js';
import { scratchHome } from './scratch-home.js';
import { setBoardAddress } from './test-env.js';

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

/** Points the tool at the stand-in board for the duration of `run`. */
function withBoard(url: string, routes: Record<string, unknown>, run: () => void): void {
  setBoardAddress(url);
  writeFileSync(join(board.folder, 'routes.json'), JSON.stringify(routes));
  try { run(); } finally { setBoardAddress(''); }
}
let board: Awaited<ReturnType<typeof startBoard>>;
afterAll(() => board?.stop());

const commentsOf = (g: GithubFixture) => g.state().comments.map(comment => comment.body);
const issueState = (g: GithubFixture) => g.state().issues[0]!.state;
const reopen = (g: GithubFixture) => g.update({ issues: g.state().issues.map(issue => ({ ...issue, state: 'open' })) });

describe('BT105 — accept and unaccept', { timeout: 60000 }, () => {
  it('accept posts the exact comment, closes the issue, keeps the bounty open, and prints the acceptance', () => fixture(g => {
    const { repo, id } = g;
    const sha = g.pr('solver');
    const result = acceptBounty(repo, id, 1, sha.slice(0, 7));
    expect(result.lines[0]).toBe('Accepted: #1 by @solver.');
    expect(commentsOf(g)).toEqual([acceptText(id, 1, sha)]);
    expect(issueState(g)).toBe('closed');
    expect(loadRecord(repo, id).stage).toBe('posted');
  }));

  it('a repeat of the same accept sends nothing; a stop after the comment finishes the close and never posts twice', () => fixture(g => {
    const { repo, id } = g;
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
    const first = g.pr('solver');
    const second = g.pr('other');
    acceptBounty(repo, id, 1, first);
    refused(() => acceptBounty(repo, id, 2, second), 'already-accepted');
    expect(commentsOf(g)).toEqual([acceptText(id, 1, first)]);
  }));

  it('the decision the tool reads is the first valid accept after the latest unaccept, as the website reads it', () => {
    const first = 'a'.repeat(40);
    const second = 'b'.repeat(40);
    const pull = (number: number): PullFacts => ({ number, author: { login: `solver${number}` }, intoBranch: true, mergedAt: null, byGitHub: false });
    const read = (...decisions: Array<[number, string] | 'unaccept'>) => answerOf(decisions.map((decision, index): Decision => {
      const comment = { id: index + 1, at: `2026-01-01T00:0${index}:00Z` };
      return decision === 'unaccept' ? { ...comment, kind: 'unaccept' } : { ...comment, kind: 'accept', number: decision[0], commit: decision[1] };
    }), [pull(1), pull(2)], { login: 'owner' });
    expect(read([1, first], [2, second])).toMatchObject({ kind: 'accepted', number: 1, commit: first });
    expect(read([1, first], 'unaccept', [2, second])).toMatchObject({ kind: 'accepted', number: 2, commit: second });
    expect(read([1, first], 'unaccept')).toEqual({ kind: 'none' });
  });

  it('the exact comment texts are the forms both readers take', () => {
    const id = 'bt-00000000000a';
    const sha = 'a'.repeat(40);
    expect(acceptText(id, 62, sha)).toBe(`omakase accept ${id} #62 ${sha}`);
    expect(unacceptText(id)).toBe(`omakase unaccept ${id}`);
    expect(formOf(acceptText(id, 62, sha), id)).toEqual({ kind: 'accept', number: 62, commit: sha });
    expect(formOf(`  OMAKASE ACCEPT ${id} #62 ${sha.toUpperCase()}\n`, id)).toEqual({ kind: 'accept', number: 62, commit: sha });
    expect(formOf(unacceptText(id), id)).toEqual({ kind: 'unaccept' });
    for (const other of [`${acceptText(id, 62, sha)} please`, `omakase accept ${id} #62 ${sha.slice(1)}`, `omakase accept ${id}`, `${unacceptText(id)} #62 ${sha}`, unacceptText('bt-00000000000b')]) {
      expect(formOf(other, id), other).toBeNull();
    }
  });

  it('unaccept withdraws the acceptance through the board; the bounty is open again, and a later accept stands', async () => {
    board ??= await startBoard();
    try {
      fixture(g => {
        const { repo, id, scratch } = g;
        const first = g.pr('solver');
        acceptBounty(repo, id, 1, first);
        withBoard(board.url, { [`/bounties/${id}.json`]: { status: 200, body: { bounty: { id, payment: { state: 'owner-decides' } } } } }, () => {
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
      const sha = g.pr('solver');
      acceptBounty(repo, id, 1, sha);
      withBoard(board.url, { [`/bounties/${id}.json`]: { status: 200, body: { bounty: { id, payment: { state: 'owed', charge: { state: 'charging' } } } } } }, () => {
        refused(() => unacceptBounty(repo, id), 'payment-started');
      });
      expect(commentsOf(g)).toEqual([acceptText(id, 1, sha)]);
    });
  }, 60000);

  it('unaccept goes on in every charge state where nothing was paid, and refuses in every other; a recorded payment refuses', async () => {
    board ??= await startBoard();
    fixture(g => {
      const { repo, id, scratch } = g;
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
        withBoard(board.url, { [`/bounties/${id}.json`]: { status: 200, body: { bounty: { id, payment } } } }, () => {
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

  it('unaccept goes on when the website does not list this issue for being above the maximum, and refuses any other missing answer', async () => {
    board ??= await startBoard();
    fixture(g => {
      const { repo, id } = g;
      const sha = g.pr('solver');
      acceptBounty(repo, id, 1, sha);
      const issue = `owner/project#${g.state().issues[0]!.number}`;
      const answers: [string, unknown][] = [
        ['another issue of the id', { status: 404, body: { not_listed: { reason: 'above-maximum', issues: ['owner/project#9999'] } } }],
        ['another reason', { status: 404, body: { not_listed: { reason: 'something-else', issues: [issue] } } }],
        ['not listed and no reason', { status: 404, body: {} }],
        ['a server error', { status: 500, body: {} }]
      ];
      for (const [label, answer] of answers) {
        withBoard(board.url, { [`/bounties/${id}.json`]: answer }, () => refused(() => unacceptBounty(repo, id), 'board-unreachable'));
        expect(commentsOf(g), label).toEqual([acceptText(id, 1, sha)]);
      }
      withBoard(board.url, { [`/bounties/${id}.json`]: { status: 404, body: { not_listed: { reason: 'above-maximum', issues: [issue] } } } }, () => {
        expect(unacceptBounty(repo, id).lines).toEqual(['Withdrawn: #1. The bounty is open again.']);
      });
      expect(commentsOf(g).at(-1)).toBe(unacceptText(id));
    });
  }, 120000);

  it('the poster\'s own pull request is no solution: accept and apply refuse, and nothing is sent', () => fixture(g => {
    const { repo, id } = g;
    const sha = g.pr('owner');
    refused(() => acceptBounty(repo, id, 1, sha), 'pull-request-not-on-bounty');
    refused(() => applyBounty(repo, id, 1, { commit: sha }), 'pull-request-not-on-bounty');
    expect(commentsOf(g)).toEqual([]);
    expect(issueState(g)).toBe('open');
  }), 60000);

  it('take on an accepted bounty refuses as for a closed one, and asks GitHub nothing', async () => {
    board ??= await startBoard();
    // BT117: a take's folder would be under the home folder; this test only refuses, and points the home at a scratch folder anyway.
    onTestFinished(scratchHome('bt105-take'));
    fixture(g => {
      const { repo, id, scratch, bare } = g;
      acceptBounty(repo, id, 1, g.pr('solver'));
      const base = git(bare, ['rev-parse', `refs/heads/box-bounty/${id}`]);
      const detail = (state: string) => ({ [`/bounties/${id}.json`]: { status: 200, body: { bounty: { id, poster_says: { title: 'Fix the parser' }, state, reward: { amount: 45 }, automatic_payment: true, poster: 'owner', repository: { name: 'owner/project' }, answer: { branch: `box-bounty/${id}`, base_commit: base } } } } });
      const pulls = g.state().prs.length;
      // The website shows the bounty closed once the accept hint has been sent; a bounty closed with no solution shows the same state.
      const reasons = ['closed', 'closed-none'].map(state => {
        let reason = '';
        withBoard(board.url, detail(state), () => {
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
    const sha = g.pr('solver');
    acceptBounty(repo, id, 1, sha);
    g.update({ comments: [...g.state().comments, { body: unacceptText(id), user: { login: 'owner' }, created_at: new Date().toISOString() }] });
    expect(unacceptBounty(repo, id).lines).toEqual(['Withdrawn: #1. The bounty is open again.']);
    expect(commentsOf(g).filter(body => body === unacceptText(id))).toHaveLength(1);
    expect(issueState(g)).toBe('open');
  }));

  it('apply still merges the accepted solution while the issue is closed', () => fixture(g => {
    const { repo, id } = g;
    const sha = g.pr('solver');
    acceptBounty(repo, id, 1, sha);
    applyBounty(repo, id, 1, { commit: sha });
    expect(loadRecord(repo, id).stage).toBe('closed');
  }), 60000);

  it('close refuses while a solution is accepted and names unaccept', () => fixture(g => {
    const { repo, id } = g;
    const sha = g.pr('solver');
    acceptBounty(repo, id, 1, sha);
    refused(() => closeBounty(repo, id), 'accepted');
    expect(loadRecord(repo, id).stage).toBe('closed');
  }));

  it('status on the same computer shows the acceptance read from GitHub, and no ending', () => fixture(g => {
    const { repo, id } = g;
    const sha = g.pr('solver');
    acceptBounty(repo, id, 1, sha);
    const text = renderStatus(repo, { id });
    expect(text).toContain('accepted: #1 by @solver');
    expect(text).not.toContain('withdrawn');
    expect(text).not.toContain('closed by hand');
  }), 60000);

  it('a second computer that never made the bounty reads the acceptance from GitHub: open with the solution named, no ending', () => fixture(g => {
    const { repo, id, bare } = g;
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
      const sha = g.pr('solver');
      withBoard(board.url, { [`/bounties/${id}.json`]: { status: 200, body: { bounty: { id, poster: 'owner', accepted: { pull_request: 1 }, payment: { state: 'owed', owed: { to: 'solver', amount: 5 } }, automatic_payment: true, automatic_payment_to: ['solver'] } } } }, () => {
        const result = acceptBounty(repo, id, 1, sha);
        expect(result.lines[0]).toBe('Accepted: #1 by @solver.');
        expect(result.lines[1]).toMatch(/^Payment: \$\d+ to @solver, automatic\.$/);
      });
    }, 'Repair app', undefined, 5);
  }, 60000);
  it('with a reward and no website, the payment line says it is not known whether paid', () => fixture(g => {
    const { repo, id } = g;
    const sha = g.pr('solver');
    expect(acceptBounty(repo, id, 1, sha).lines).toEqual(['Accepted: #1 by @solver.', 'Payment: $5 to @solver, not known whether paid.']);
  }, 'Repair app', undefined, 5), 60000);

  it('accept and unaccept print one JSON document each with --json, and a refusal is one document too', () => fixture(g => {
    const { repo, id } = g;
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
