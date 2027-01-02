// SR1: changes on GitHub are found by the circle's question each run, and by the tool's own call. The stand-in GitHub only.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { refresh } from '../../packages/box-platform/src/refresh.js';
import type { StandinIssue, StandinPull } from '../../packages/box-platform/standin/standin.js';
import { byCommand, MINUTE, NOW, recordByHand, refreshUntilDone, rig, type Rig } from './support.js';

const A = 'bt-aaaaaaaaaaaa';
const B = 'bt-bbbbbbbbbbbb';
const REPOSITORY = 'example-tidepool/ledger';
const OTHER = 'example-tidepool/charts';
const DAY = 24 * 60 * MINUTE;
const issue = (over: Partial<StandinIssue> = {}): StandinIssue => ({
  id: A, repository: REPOSITORY, number: 44, title: 'Skip no months', // Two open bounties of one poster cannot have one task (DK1).
  task: over.number === undefined ? 'Fix the 31st.' : `Fix the 31st. (${over.number})`,
  poster: 'example-mara', amount: 45, createdAt: new Date(NOW - 4 * DAY).toISOString(), pulls: [], ...over
});
const iso = (at: number) => new Date(at).toISOString();
const solution = (number: number, over: Partial<StandinPull> = {}): StandinPull => ({ number, author: 'example-fern', state: 'open', created_at: iso(NOW - DAY), ...over });
const acceptOf = (id: string, number: number, at: number) => ({ login: 'example-mara', association: 'OWNER', body: `omakase accept ${id} #${number} ${'a'.repeat(40)}`, created_at: iso(at), updated_at: iso(at) });

let r: Rig;
beforeEach(async () => {
  r = await rig();
  for (const name of [REPOSITORY, OTHER]) r.standin.repositories.set(name, { language: 'Go', visibility: 'public' });
});
afterEach(async () => { await r.close(); });

/** The bounties listed and read once, with the clock where it was. */
async function listed(...issues: StandinIssue[]): Promise<void> {
  r.standin.issues.push(...(issues.length > 0 ? issues : [issue()]));
  await refreshUntilDone(r);
}
const rows = async (table: string) => (await r.env.DB.prepare(`SELECT * FROM ${table}`).all()).results;
/** The bounty's mark: blank when the next run reads it whatever GitHub says. */
const mark = async (id = A): Promise<string | null | undefined> => (await r.env.DB.prepare('SELECT mark FROM bounties WHERE id = ?').bind(id).first<{ mark: string | null }>())?.mark;
const held = async () => (await r.env.DB.prepare('SELECT number, state, head_sha FROM pull_requests ORDER BY number').all<{ number: number; state: string; head_sha: string }>()).results;
const asked = (path: string) => r.standin.requests.filter(one => one === path).length;
const tick = async (minutes = 1) => { r.clock.at += minutes * MINUTE; return refresh(r.env); };
const changed = (id: string) => handle(new Request(`http://board.test/api/bounties/${id}/refresh`, { method: 'POST' }), r.env);

describe('a change to a pull request', () => {
  it('a pull request opened, updated, closed, reopened and merged is on the bounty after the next run', async () => {
    await listed();
    const pull = solution(45);
    const steps: [Partial<StandinPull>, string, string][] = [
      [{}, 'open', 'b'.repeat(40)],
      [{ head: 'c'.repeat(40) }, 'open', 'c'.repeat(40)],
      [{ state: 'closed' }, 'closed', 'c'.repeat(40)],
      [{ state: 'open' }, 'open', 'c'.repeat(40)],
      [{ state: 'closed' }, 'closed', 'c'.repeat(40)],
      [{ state: 'closed', merged_at: iso(NOW + 5 * MINUTE) }, 'open', 'c'.repeat(40)]
    ];
    pull.head = 'b'.repeat(40);
    r.standin.issues[0]!.pulls!.push(pull);
    for (const [change, state, head] of steps) {
      Object.assign(pull, change);
      expect((await tick()).state).toBe('done');
      expect(await held()).toEqual([{ number: 45, state, head_sha: head }]);
    }
  });
});

describe('the question and the budget', () => {
  // With the deployed Worker's 6 reads a run.
  it('with 6 reads a run and 30 open bounties: one request asks about them all, and nothing changed costs no more', async () => {
    // With a token, so the hour's budget does not stand in for the run's.
    r.env = { ...r.env, tickReads: 6, GITHUB_TOKEN: 'standin-token' } as Rig['env'];
    const ids = Array.from({ length: 30 }, (_, n) => `bt-${String(n + 1).padStart(12, '0')}`);
    await listed(...ids.map((id, n) => issue({ id, number: 100 + n })));
    r.standin.questions.length = 0;
    expect((await tick()).requests).toBe(1);
    expect(ids.filter(id => r.standin.questions[0]!.includes(`box-bounty/${id}`))).toHaveLength(30);
  });
});

describe('an accept comment the website was never told of', () => {
  it.each([3, 20])('is recorded by no run, %s minutes later, though the issue changed', async minutes => {
    await listed(issue({ pulls: [solution(45)] }));
    r.standin.issues[0]!.comments = [acceptOf(A, 45, NOW + 10000)];
    await tick(minutes);
    for (let run = 0; run < 3; run++) await tick(61);
    expect(await rows('acceptances')).toEqual([]);
    expect(r.standin.requests.filter(path => path.includes('/comments'))).toEqual([]);
  });
});

describe('a change made while GitHub did not answer', () => {
  it.each([12, 40])('a pull request merged during an outage of %s minutes is found by the first run back', async minutes => {
    // The poster's own pull request: its merge is what turns it from open to closed here.
    await listed(issue({ pulls: [solution(45, { author: 'example-mara' })] }));
    r.standin.question = () => ({ status: 500 });
    Object.assign(r.standin.issues[0]!.pulls![0]!, { state: 'closed', merged_at: iso(NOW + 30000) });
    for (let n = 0; n < minutes; n++) expect((await tick()).state).toBe('github-unavailable');
    expect(await held()).toEqual([expect.objectContaining({ state: 'open' })]);
    r.standin.question = null;
    await tick();
    expect(await held()).toEqual([expect.objectContaining({ state: 'closed' })]);
  });
});

describe('POST /api/bounties/<id>/refresh', () => {
  it('saves an edited title and task, a close, a reopening and a new pull request, and answers 204', async () => {
    await listed();
    const at = r.standin.issues[0]!;
    const row = () => r.env.DB.prepare('SELECT title, task, issue_state FROM bounties').first<Record<string, string>>();
    const told = async () => { r.clock.at += MINUTE; const answer = await changed(A); expect([answer.status, await answer.text()]).toEqual([204, '']); };
    Object.assign(at, { title: 'Skip no years', task: 'Fix the 29th.' });
    await told();
    expect(await row()).toEqual({ title: 'Skip no years', task: 'Fix the 29th.', issue_state: 'open' });
    Object.assign(at, { state: 'closed', closedAt: iso(r.clock.at) });
    await told();
    expect((await row())!['issue_state']).toBe('closed');
    delete at.closedAt;
    at.state = 'open';
    await told();
    expect((await row())!['issue_state']).toBe('open');
    at.pulls!.push(solution(45));
    await told();
    expect(await held()).toEqual([expect.objectContaining({ number: 45, state: 'open' })]);
    expect(asked(`/repos/${REPOSITORY}/issues/44/comments`)).toBe(0); // No list of comments is read.
  });

  it('after 10 readings in a minute answers 202 and blanks the mark, asking GitHub nothing', async () => {
    const ids = Array.from({ length: 11 }, (_, n) => `bt-${String(n + 1).padStart(12, '0')}`);
    await listed(...ids.map((id, n) => issue({ id, number: 100 + n })));
    for (const id of ids.slice(0, 10)) expect((await changed(id)).status).toBe(204);
    const requests = r.standin.requests.length;
    const answer = await changed(ids[10]!);
    expect([answer.status, await answer.json()]).toEqual([202, {}]);
    expect(r.standin.requests).toHaveLength(requests);
    expect(await mark(ids[10])).toBe('');
    r.clock.at += MINUTE;
    expect((await changed(ids[10]!)).status).toBe(204);
  });

  it.each(['rate limit', 'server error'])('GitHub not answering (%s): 202, and the mark is blank', async how => {
    await listed();
    if (how === 'rate limit') r.standin.rateLimitAfter = 0;
    else r.env = { ...r.env, GITHUB_API: 'http://127.0.0.1:9' };
    const answer = await changed(A);
    expect([answer.status, await answer.json()]).toEqual([202, {}]);
    expect(await mark()).toBe('');
  });

  it('a list of pull requests longer than the call reads: 202, and the mark is blank', async () => {
    await listed();
    r.standin.issues[0]!.pulls!.push(...Array.from({ length: 250 }, (_, n) => solution(1000 + n)));
    expect((await changed(A)).status).toBe(202);
    expect(await mark()).toBe('');
  });

  it('a malformed id is 400; an unknown or unlisted bounty 404, with no read of GitHub and nothing written', async () => {
    await listed(issue(), issue({ id: B, number: 46 }));
    await r.env.DB.prepare('UPDATE bounties SET gone_at = ? WHERE id = ?').bind(iso(NOW), B).run();
    const before = await Promise.all(['bounties', 'to_do', 'meta'].map(rows));
    const requests = r.standin.requests.length;
    for (const id of ['nope', 'bt-AAAAAAAAAAAA', `${A}0`]) expect((await changed(id)).status).toBe(400);
    for (const id of ['bt-cccccccccccc', B]) expect((await changed(id)).status).toBe(404);
    expect(r.standin.requests).toHaveLength(requests);
    expect(await Promise.all(['bounties', 'to_do', 'meta'].map(rows))).toEqual(before);
  });

  it('an accepted and a paid bounty keep their deal', async () => {
    await listed(issue({ pulls: [solution(45)], comments: [byCommand(acceptOf(A, 45, NOW - MINUTE))] }), issue({ id: B, number: 46, pulls: [solution(47)] }));
    await recordByHand(r.env.DB, B, 'example-fern', iso(NOW));
    const deal = async () => [await rows('acceptances'), await rows('charges'), await rows('paid_clicks'), await r.env.DB.prepare('SELECT id, amount FROM bounties ORDER BY id').all()];
    const before = await deal();
    expect((before[0] as unknown[]).length).toBe(1);
    for (const one of r.standin.issues) {
      one.comments = [...(one.comments ?? []), acceptOf(one.id, one.pulls![0]!.number, r.clock.at)];
      Object.assign(one, { state: 'closed', closedAt: iso(r.clock.at), amount: 900 });
    }
    r.clock.at += MINUTE;
    for (const id of [A, B]) expect((await changed(id)).status).toBe(204);
    expect(await deal()).toEqual(before);
  });

  it('a solution handed in after the bounty is paid is saved, and the deal stays', async () => {
    await listed(issue({ pulls: [solution(45)], comments: [byCommand(acceptOf(A, 45, NOW - MINUTE))] }));
    await recordByHand(r.env.DB, A, 'example-fern', iso(NOW));
    const deal = async () => [await rows('acceptances'), await rows('charges'), await rows('paid_clicks')];
    const before = await deal();
    r.standin.issues[0]!.pulls!.push(solution(46));
    r.clock.at += MINUTE;
    expect((await changed(A)).status).toBe(204);
    expect((await r.env.DB.prepare('SELECT number FROM pull_requests WHERE bounty_id = ? ORDER BY number').bind(A).all()).results).toEqual([{ number: 45 }, { number: 46 }]);
    expect(await deal()).toEqual(before);
  });

  it('a closed bounty with nothing owed stays listed when its issue is gone', async () => {
    await listed(issue({ state: 'closed', closedAt: iso(NOW - DAY) }));
    r.standin.issues.length = 0;
    r.clock.at += MINUTE;
    expect((await changed(A)).status).toBe(204);
    expect(await rows('bounties')).toHaveLength(1);
  });
});
