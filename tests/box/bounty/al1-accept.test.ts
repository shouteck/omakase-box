// AL1: only the `accept` command accepts. With a website set, its record alone says what is accepted, and `accept`
// succeeds only once that record holds the solution. Against the GitHub stand-in and the stand-in board; the command
// line is run for the exit codes.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { acceptText } from '../../../packages/box-bounty/accept.js';
import { acceptBounty, closeBounty, loadRecord, mergeMeaningLine, renderStatus } from '../../../packages/box-bounty/index.js';
import { fixture, refused, type GithubFixture } from './github-fixture.js';
import { git, runRoot } from './support.js';
import { setBoardAddress } from './test-env.js';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const BOARD_STANDIN = join(ROOT, 'tests', 'box', 'bounty', 'board-standin.cjs');
const CLI_DIST = join(ROOT, 'packages', 'box-cli', 'dist', 'cli.js');
const box = (repo: string, args: readonly string[]) =>
  spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args, '--repo', repo], { encoding: 'utf8', env: process.env, timeout: 60000 });

async function startBoard(): Promise<{ readonly url: string; readonly folder: string; readonly stop: () => void }> {
  const folder = runRoot('al1-board');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'routes.json'), '{}');
  const server = spawn(process.execPath, [BOARD_STANDIN, folder], { stdio: ['ignore', 'pipe', 'inherit'] });
  const url = await new Promise<string>(done => server.stdout!.once('data', chunk => done(`http://127.0.0.1:${/listening (\d+)/.exec(String(chunk))![1]}`)));
  return { url, folder, stop: () => server.kill() };
}
let board: Awaited<ReturnType<typeof startBoard>>;
afterAll(() => board?.stop());

function withBoard(routes: Record<string, unknown>, run: () => void): void {
  setBoardAddress(board.url);
  writeFileSync(join(board.folder, 'routes.json'), JSON.stringify(routes));
  try { run(); } finally { setBoardAddress(''); }
}
const told = (): string[] => {
  try {
    return readFileSync(join(board.folder, 'requests.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { method: string; path: string })
      .filter(request => request.method === 'PUT' && request.path.endsWith('/acceptance')).map(request => request.path);
  } catch { return []; }
};

/** The website's answer for this bounty's issue: what it holds as accepted, or nothing. */
const detail = (g: GithubFixture, accepted: { n: number; commit: string } | null, over: { refunded?: boolean } = {}) => ({ bounty: {
  id: g.id, poster: 'owner', repository: { name: 'owner/project' }, links: { issue: `https://github.com/owner/project/issues/${g.state().issues[0]!.number}` },
  solutions: { open: 1, total: 1 }, payment: { state: accepted === null ? 'nothing-owed' : 'owed', ...over.refunded === true ? { refunded: true } : {} },
  accepted: accepted === null ? null : { pull_request: accepted.n, commit: accepted.commit, author: 'solver', at: '2026-11-05T00:00:00Z' }
} });
const lists = (g: GithubFixture, accepted: { n: number; commit: string } | null = null, over: { refunded?: boolean } = {}) =>
  ({ [`/bounties/${g.id}.json`]: { status: 200, body: detail(g, accepted, over) } });
const answers = (g: GithubFixture, route: object) => ({ [`/api/bounties/${g.id}/acceptance`]: route });

const commentsOf = (g: GithubFixture) => g.state().comments.map(comment => comment.body);
const comment = (body: string, at: string) => ({ body, user: { login: 'owner' }, created_at: at, updated_at: at });
const tip = (g: GithubFixture) => git(g.bare, ['for-each-ref', '--format=%(objectname)', `refs/heads/box-bounty/${g.id}`]);

describe('AL1 — only the accept command accepts', { timeout: 120000 }, () => {
  it('a hand-written accept comment: status and look show nothing accepted, and close records none', async () => {
    board ??= await startBoard();
    fixture(g => {
      const { repo, id } = g;
      const sha = g.pr('solver');
      g.update({ comments: [comment(acceptText(id, 1, sha), '2026-11-05T00:00:00Z')] });
      const before = told().length;
      withBoard(lists(g), () => {
        expect(renderStatus(repo, { id })).not.toContain('accepted:');
        expect(mergeMeaningLine(repo, loadRecord(repo, id), { n: 1, commit: sha, author: 'solver' })).toBe(`If you accept #1 at ${sha.slice(0, 7)}, @solver earns $5.`);
        expect(closeBounty(repo, id)).toMatchObject({ outcome: 'closed', accepted: null });
      });
      expect(told()).toHaveLength(before);
    }, 'Repair app', undefined, 5);
  });

  it('the website down before the comment: refused with no comment on GitHub and a failing exit code', async () => {
    board ??= await startBoard();
    fixture(g => {
      const { repo, id } = g;
      const sha = g.pr('solver');
      withBoard({ [`/bounties/${id}.json`]: { status: 500, body: {} } }, () => {
        const run = box(repo, ['accept', id, '1', sha]);
        expect(run.status).not.toBe(0);
        expect(`${run.stdout}${run.stderr}`).toContain('Not accepted: Omakase Box could not be reached');
        refused(() => acceptBounty(repo, id, 1, sha), 'board-unread');
      });
      expect(commentsOf(g)).toEqual([]);
    });
  });

  it('a bounty the website does not list: refused with nothing written', async () => {
    board ??= await startBoard();
    fixture(g => {
      const { repo, id } = g;
      const sha = g.pr('solver');
      withBoard({}, () => {
        expect(() => acceptBounty(repo, id, 1, sha)).toThrow(`Not accepted: Omakase Box does not list ${id}`);
        refused(() => acceptBounty(repo, id, 1, sha), 'not-listed');
      });
      expect(commentsOf(g)).toEqual([]);
    });
  });

  it.each([['no answer', { drop: true }], ['503', { status: 503, body: {} }]])('the website fails after the comment (%s): refused, and the second run posts no second comment and records it', async (_name, failure) => {
    board ??= await startBoard();
    fixture(g => {
      const { repo, id } = g;
      const sha = g.pr('solver');
      withBoard({ ...lists(g), ...answers(g, failure) }, () => {
        const run = box(repo, ['accept', id, '1', sha]);
        expect(run.status).not.toBe(0);
        expect(`${run.stdout}${run.stderr}`).toContain('Not accepted: Omakase Box did not record it; try again');
      });
      expect(commentsOf(g)).toEqual([acceptText(id, 1, sha)]);
      const before = told().length;
      withBoard({ ...lists(g), ...answers(g, { status: 200, body: detail(g, { n: 1, commit: sha }) }) }, () => {
        expect(acceptBounty(repo, id, 1, sha)).toMatchObject({ posted: false, recorded: true });
      });
      expect(told()).toHaveLength(before + 1);
      expect(commentsOf(g)).toEqual([acceptText(id, 1, sha)]);
    });
  });

  it('a comment from an earlier try for another solution is ignored and blocks nothing', async () => {
    board ??= await startBoard();
    fixture(g => {
      const { repo, id } = g;
      const first = g.pr('solver');
      const second = g.pr('other');
      withBoard({ ...lists(g), ...answers(g, { status: 503, body: {} }) }, () => refused(() => acceptBounty(repo, id, 1, first), 'accept-not-recorded'));
      withBoard({ ...lists(g), ...answers(g, { status: 200, body: detail(g, { n: 2, commit: second }) }) }, () => {
        expect(acceptBounty(repo, id, 2, second).posted).toBe(true);
      });
      expect(commentsOf(g)).toEqual([acceptText(id, 1, first), acceptText(id, 2, second)]);
    });
  });

  it('after a full refund, a comment older than the refunded record is not taken again: a new one is posted', async () => {
    board ??= await startBoard();
    fixture(g => {
      const { repo, id } = g;
      const first = g.pr('solver');
      const second = g.pr('other');
      g.update({ comments: [comment(acceptText(id, 2, second), '2026-11-01T00:00:00Z')] });
      withBoard({ ...lists(g, { n: 1, commit: first }, { refunded: true }), ...answers(g, { status: 200, body: detail(g, { n: 2, commit: second }) }) }, () => {
        expect(acceptBounty(repo, id, 2, second).posted).toBe(true);
      });
      expect(commentsOf(g)).toHaveLength(2);
    });
  });

  it('close goes by the website\'s record, tells it of no accept, and posts nothing', async () => {
    board ??= await startBoard();
    fixture(g => {
      const { repo, id } = g;
      const sha = g.pr('solver');
      const before = told().length;
      withBoard(lists(g, { n: 1, commit: sha }), () => {
        expect(closeBounty(repo, id)).toMatchObject({ outcome: 'accepted', accepted: { n: 1, commit: sha }, recorded: true });
      });
      expect(told()).toHaveLength(before);
      expect(commentsOf(g)).toEqual([]);
    });
  });

  it('close with the website unreachable: refused, the issue and the branch as they were', async () => {
    board ??= await startBoard();
    fixture(g => {
      const { repo, id } = g;
      g.pr('solver');
      const held = tip(g);
      withBoard({ [`/bounties/${id}.json`]: { status: 500, body: {} } }, () => {
        expect(() => closeBounty(repo, id)).toThrow('Omakase Box could not be reached; nothing changed');
      });
      expect(g.state().issues[0]!.state).toBe('open');
      expect(tip(g)).toBe(held);
    });
  });

  it('with no website the comment is the acceptance, hand-written or not', () => fixture(g => {
    const { repo, id } = g;
    const sha = g.pr('solver');
    g.update({ comments: [comment(acceptText(id, 1, sha), '2026-11-05T00:00:00Z')] });
    expect(renderStatus(repo, { id })).toContain('accepted: #1 by @solver');
    expect(acceptBounty(repo, id, 1, sha)).toMatchObject({ posted: false, recorded: null });
    expect(commentsOf(g)).toHaveLength(1);
  }));
});
