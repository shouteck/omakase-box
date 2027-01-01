// BT105: accept, against the GitHub stand-in and the stand-in board. The state is the poster's comment on the
// issue; a refusal sends nothing; a repeat or a stop halfway never posts twice; a closed issue with an accepted solution is
// read as open bounty, never as an ending.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it, onTestFinished } from 'vitest';
import { acceptBounty, closeBounty, loadRecord, postBounty, renderStatus, mergeMeaningLine } from '../../../packages/box-bounty/index.js';
import { acceptOnly, mergeAndAccept } from './finish.js';
import { answerOf, acceptText, formOf, type Decision, type PullFacts } from '../../../packages/box-bounty/decisions.js';
import { takeBounty } from '../../../packages/box-bounty/index.js';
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
/** GitHub marks pull request n merged by a merge commit of its own. */
const markMerged = (g: GithubFixture, n: number, head: string) => g.update({ prs: g.state().prs.map(pr =>
  pr.number === n ? { ...pr, state: 'closed', merged: true, merged_at: '2026-11-06T00:00:00Z', merge_commit_sha: head.replace(/^./, head.startsWith('0') ? '1' : '0') } : pr) });
const closeByHand = (g: GithubFixture) => g.update({ issues: g.state().issues.map(issue => ({ ...issue, state: 'closed' })) });

describe('BT105 — accept', { timeout: 60000 }, () => {
  it('accept posts the exact comment, leaves the issue open, and prints the acceptance', () => fixture(g => {
    const { repo, id } = g;
    const sha = g.pr('solver');
    const result = acceptBounty(repo, id, 1, sha.slice(0, 7));
    expect(result.lines[0]).toBe('Accepted: #1 by @solver.');
    expect(commentsOf(g)).toEqual([acceptText(id, 1, sha)]);
    expect(issueState(g)).toBe('open');
    expect(loadRecord(repo, id).stage).toBe('posted');
  }));

  it('a repeat of the same accept sends nothing and leaves the issue as it is, open or closed by hand', () => fixture(g => {
    const { repo, id } = g;
    const sha = g.pr('solver');
    acceptBounty(repo, id, 1, sha);
    acceptBounty(repo, id, 1, sha);
    expect(commentsOf(g)).toHaveLength(1);
    expect(issueState(g)).toBe('open');
    closeByHand(g);
    expect(acceptBounty(repo, id, 1, sha).posted).toBe(false);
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

  it('a second solution is refused while the first stands; the refusal names the accepted one', () => fixture(g => {
    const { repo, id } = g;
    const first = g.pr('solver');
    const second = g.pr('other');
    acceptBounty(repo, id, 1, first);
    refused(() => acceptBounty(repo, id, 2, second), 'already-accepted');
    expect(() => acceptBounty(repo, id, 2, second)).toThrow(/^#1 is accepted; nothing was sent$/);
    expect(commentsOf(g)).toEqual([acceptText(id, 1, first)]);
  }));

  it('the decision the tool reads is the first valid accept, as the website reads it', () => {
    const first = 'a'.repeat(40);
    const second = 'b'.repeat(40);
    const pull = (number: number): PullFacts => ({ number, author: { login: `solver${number}` }, intoBranch: true });
    const read = (...decisions: Array<[number, string]>) => answerOf(decisions.map(([number, commit], index): Decision =>
      ({ id: index + 1, at: `2026-01-01T00:0${index}:00Z`, number, commit })), [pull(1), pull(2)], { login: 'owner' });
    expect(read([1, first], [2, second])).toMatchObject({ kind: 'accepted', number: 1, commit: first });
    expect(read([9, first], [2, second])).toMatchObject({ kind: 'accepted', number: 2, commit: second });
    expect(read()).toEqual({ kind: 'none' });
  });

  it('the exact comment text is the form both readers take', () => {
    const id = 'bt-00000000000a';
    const sha = 'a'.repeat(40);
    expect(acceptText(id, 62, sha)).toBe(`omakase accept ${id} #62 ${sha}`);
    expect(formOf(acceptText(id, 62, sha), id)).toEqual({ number: 62, commit: sha });
    expect(formOf(`  OMAKASE ACCEPT ${id} #62 ${sha.toUpperCase()}\n`, id)).toEqual({ number: 62, commit: sha });
    for (const other of [`${acceptText(id, 62, sha)} please`, `omakase accept ${id} #62 ${sha.slice(1)}`, `omakase accept ${id}`, `omakase unaccept ${id}`, acceptText('bt-00000000000b', 62, sha)]) {
      expect(formOf(other, id), other).toBeNull();
    }
  });

  it('an accept the poster deletes or edits no longer counts, and another can be accepted on the closed issue', () => fixture(g => {
    const { repo, id } = g;
    const first = g.pr('solver');
    const second = g.pr('other');
    closeByHand(g);
    for (const change of ['deleted', 'edited']) {
      acceptBounty(repo, id, 1, first);
      g.update({ comments: change === 'deleted' ? [] : g.state().comments.map(comment => ({ ...comment, updated_at: '2030-01-01T00:00:00Z' })) });
      expect(issueState(g), change).toBe('closed');
      acceptBounty(repo, id, 2, second);
      expect(commentsOf(g).at(-1), change).toBe(acceptText(id, 2, second));
      g.update({ comments: [] });
    }
  }));

  it('an `omakase unaccept` comment changes nothing', () => fixture(g => {
    const { repo, id } = g;
    const first = g.pr('solver');
    const second = g.pr('other');
    acceptBounty(repo, id, 1, first);
    const at = new Date().toISOString();
    g.update({ comments: [...g.state().comments, { body: `omakase unaccept ${id}`, user: { login: 'owner' }, created_at: at, updated_at: at }] });
    refused(() => acceptBounty(repo, id, 2, second), 'already-accepted');
    expect(issueState(g)).toBe('open');
  }));

  /** The website's answer for this bounty's issue, with its record of an acceptance. */
  const recordedAt = (g: GithubFixture, n: number, commit: string, over: { issue?: number; refunded?: boolean } = {}) => ({
    [`/bounties/${g.id}.json`]: { status: 200, body: { bounty: {
      id: g.id, repository: { name: 'owner/project' }, links: { issue: `https://github.com/owner/project/issues/${over.issue ?? g.state().issues[0]!.number}` },
      solutions: { open: 1, total: 1 }, payment: { state: 'owed', ...over.refunded === true ? { refunded: true } : {} },
      accepted: { pull_request: n, commit, author: 'solver', at: '2026-11-05T00:00:00Z' }
    } } }
  });

  it('the website\'s record wins with every comment gone: status, look, accept and close say the same', async () => {
    board ??= await startBoard();
    fixture(g => {
      const { repo, id } = g;
      const first = g.pr('solver');
      const second = g.pr('other');
      withBoard(board.url, recordedAt(g, 1, first), () => {
        expect(renderStatus(repo, { id })).toContain('accepted: #1 by @solver');
        expect(mergeMeaningLine(repo, loadRecord(repo, id), { n: 2, commit: second })).toBe('#1 is accepted');
        expect(() => acceptBounty(repo, id, 2, second)).toThrow(/^#1 is accepted; nothing was sent$/);
        refused(() => acceptOnly(repo, id, 2, { commit: second }), 'already-accepted');
        mergeAndAccept(repo, id, 1, { commit: first });
        expect(closeBounty(repo, id).accepted?.n).toBe(1);
      });
      expect(commentsOf(g)).toEqual([]);
    });
  }, 120000);

  const telling = (): { method: string; path: string; body: string }[] => readFileSync(join(board.folder, 'requests.jsonl'), 'utf8').trim().split('\n')
    .map(line => JSON.parse(line) as { method: string; path: string; body: string }).filter(request => request.method !== 'GET');

  it('accept tells the website the bounty and the comment and nothing else, and succeeds only once its record holds this solution', async () => {
    board ??= await startBoard();
    fixture(g => {
      const { repo, id } = g;
      const sha = g.pr('solver');
      const path = `/api/bounties/${id}/acceptance`;
      const url = `/bounties/${id}.json`;
      // The website lists the bounty with nothing accepted; `status` and `n` are what it answers when told.
      const answered = (status: number, n: number | null) => {
        const bounty = recordedAt(g, n ?? 1, sha)[url]!.body.bounty;
        return { [url]: { status: 200, body: { bounty: { ...bounty, accepted: null } } }, [path]: { status, body: { bounty: n === null ? { ...bounty, accepted: null } : bounty } } };
      };
      const before = (() => { try { return telling().length; } catch { return 0; } })();
      // Not recorded, not listed any more, no usable answer, another recorded, then recorded: the comment is posted once.
      for (const [routes, message] of [
        [answered(503, null), 'Not accepted: Omakase Box did not record it; try again'],
        [{ [url]: answered(200, null)[url]! }, 'Not accepted: Omakase Box did not record it; try again'],
        [{ ...answered(200, null), [path]: { status: 500, body: {} } }, 'Not accepted: Omakase Box did not record it; try again'],
        [answered(200, 4), '#4 is accepted; nothing was sent']
      ] as const) {
        withBoard(board.url, routes, () => expect(() => acceptBounty(repo, id, 1, sha)).toThrow(message));
      }
      withBoard(board.url, answered(200, 1), () => {
        const result = acceptBounty(repo, id, 1, sha);
        expect(result.lines).toEqual(['Accepted: #1 by @solver.', expect.stringMatching(/^Payment: \$5 to @solver(, not known whether paid\.|\. See )/)]);
        expect(result).toMatchObject({ recorded: true, posted: false });
      });
      const sent = telling().slice(before);
      expect(sent.map(request => [request.path, JSON.parse(request.body)])).toEqual(Array.from({ length: 5 }, () => [path, { comment_id: 1 }]));
      expect(commentsOf(g)).toEqual([acceptText(id, 1, sha)]);
      expect(issueState(g)).toBe('open');
    }, 'Repair app', undefined, 5);
  }, 120000);

  it('after a full refund, an answer still showing the refunded solution fails the command; a recorded one prints the normal lines', async () => {
    board ??= await startBoard();
    fixture(g => {
      const { repo, id } = g;
      const sha = g.pr('solver');
      const path = `/api/bounties/${id}/acceptance`;
      const refunded = recordedAt(g, 4, sha, { refunded: true });
      const [url, old] = Object.entries(refunded)[0]!;
      withBoard(board.url, { ...refunded, [path]: { status: 503, body: old.body } }, () => refused(() => acceptBounty(repo, id, 1, sha), 'accept-not-recorded'));
      // The comment is dated after the refunded record, as GitHub dates one made now (the stand-in stores none).
      g.update({ comments: g.state().comments.map(comment => ({ ...comment, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' })) });
      withBoard(board.url, { ...refunded, [path]: { status: 200, body: recordedAt(g, 1, sha)[url]!.body } }, () => {
        const result = acceptBounty(repo, id, 1, sha);
        expect(result.lines).toEqual(['Accepted: #1 by @solver.', expect.stringMatching(/^Payment: /)]);
        expect(result.recorded).toBe(true);
      });
      expect(commentsOf(g)).toEqual([acceptText(id, 1, sha)]);
    }, 'Repair app', undefined, 5);
  }, 120000);

  it('the website is told before the issue is closed, by accept; close tells it of no accept; with no website `recorded` is null', async () => {
    board ??= await startBoard();
    fixture(g => {
      const { repo, id } = g;
      const sha = g.pr('solver');
      expect(acceptBounty(repo, id, 1, sha).recorded).toBeNull();
      const before = (() => { try { return telling().length; } catch { return 0; } })();
      const url = `/bounties/${id}.json`;
      const bounty = recordedAt(g, 1, sha)[url]!.body.bounty;
      const path = `/api/bounties/${id}/acceptance`;
      withBoard(board.url, { [url]: { status: 200, body: { bounty: { ...bounty, accepted: null } } }, [path]: { status: 200, body: { bounty } } }, () => {
        expect(mergeAndAccept(repo, id, 1, { commit: sha }).recorded).toBe(true);
      });
      withBoard(board.url, recordedAt(g, 1, sha), () => expect(closeBounty(repo, id).recorded).toBe(true));
      expect(telling().slice(before).map(request => request.path.split('/').at(-1))).toEqual(['acceptance', 'refresh']);
      expect(commentsOf(g)).toHaveLength(1);
    });
  }, 120000);

  it('with a website, the comments decide nothing: a record of another issue, or no answer, accepts nothing', async () => {
    board ??= await startBoard();
    fixture(g => {
      const { repo, id } = g;
      const first = g.pr('solver');
      const second = g.pr('other');
      acceptBounty(repo, id, 1, first);
      const url = `/bounties/${id}.json`;
      withBoard(board.url, { [url]: { status: 500, body: {} } }, () => {
        const status = renderStatus(repo, { id });
        expect(status).not.toContain('accepted: #1');
        expect(status).toContain('Omakase Box could not be reached');
        refused(() => acceptBounty(repo, id, 2, second), 'board-unread');
      });
      withBoard(board.url, recordedAt(g, 1, first, { issue: 9999 }), () => {
        expect(renderStatus(repo, { id })).not.toContain('accepted: #1');
        refused(() => acceptBounty(repo, id, 2, second), 'not-listed');
      });
      expect(commentsOf(g)).toEqual([acceptText(id, 1, first)]);
    });
  }, 120000);

  it('a payment in dispute: nothing is accepted', async () => {
    board ??= await startBoard();
    fixture(g => {
      const { repo, id } = g;
      const first = g.pr('solver');
      const second = g.pr('other');
      const answer = recordedAt(g, 1, first);
      const disputed = (body: typeof answer[string]['body']) => ({ [`/bounties/${id}.json`]: { status: 200, body: { bounty: { ...body.bounty, payment: { state: 'disputed' } } } } });
      withBoard(board.url, disputed(answer[`/bounties/${id}.json`]!.body), () => refused(() => acceptBounty(repo, id, 2, second), 'already-accepted'));
      expect(commentsOf(g)).toEqual([]);
    });
  }, 120000);

  it('a refunded record: another solution may be accepted, also when the recorded one is merged', async () => {
    board ??= await startBoard();
    fixture(g => {
      const { repo, id } = g;
      const first = g.pr('solver');
      const second = g.pr('other');
      markMerged(g, 1, first);
      const told = { [`/api/bounties/${id}/acceptance`]: { status: 200, body: recordedAt(g, 2, second)[`/bounties/${id}.json`]!.body } };
      withBoard(board.url, { ...recordedAt(g, 1, first, { refunded: true }), ...told }, () => {
        expect(acceptBounty(repo, id, 2, second).posted).toBe(true);
      });
      expect(commentsOf(g)).toEqual([acceptText(id, 2, second)]);
    });
  }, 120000);

  it('the poster\'s own pull request is no solution: accept refuses, and nothing is sent', () => fixture(g => {
    const { repo, id } = g;
    const sha = g.pr('owner');
    refused(() => acceptBounty(repo, id, 1, sha), 'pull-request-not-on-bounty');
    refused(() => acceptOnly(repo, id, 1, { commit: sha }), 'pull-request-not-on-bounty');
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

  it('accept still ends the accepted solution while the issue is closed', () => fixture(g => {
    const { repo, id } = g;
    const sha = g.pr('solver');
    acceptBounty(repo, id, 1, sha);
    closeBounty(repo, id);
    mergeAndAccept(repo, id, 1, { commit: sha });
    expect(loadRecord(repo, id).stage).toBe('closed');
  }), 60000);

  it('close after an accept that was never merged ends the bounty as accepted and removes the branch', () => fixture(g => {
    const { repo, id } = g;
    const sha = g.pr('solver');
    acceptBounty(repo, id, 1, sha);
    expect(closeBounty(repo, id)).toMatchObject({ outcome: 'accepted', accepted: { n: 1 }, branchKept: null });
    expect(git(g.bare, ['for-each-ref', 'refs/heads/box-bounty/'])).toBe('');
    expect(renderStatus(repo, { id })).toContain('accepted: #1 by @solver');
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
      const { repo, id } = g;
      const sha = g.pr('solver');
      const url = `/bounties/${id}.json`;
      const listed = { ...recordedAt(g, 1, sha)[url]!.body.bounty, poster: 'owner', payment: { state: 'owed', owed: { to: 'solver', amount: 5 } }, automatic_payment: true, automatic_payment_to: ['solver'] };
      withBoard(board.url, { [url]: { status: 200, body: { bounty: { ...listed, accepted: null } } }, [`/api/bounties/${id}/acceptance`]: { status: 200, body: { bounty: listed } } }, () => {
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

  it('accept prints one JSON document with --json, and a refusal is one document too', () => fixture(g => {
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
  }), 60000);
});
