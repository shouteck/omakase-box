// SR1: changes on GitHub are found by two searches each run, and by the tool's own call. The stand-in GitHub only.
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
  id: A, repository: REPOSITORY, number: 44, title: 'Skip no months', task: 'Fix the 31st.',
  poster: 'example-mara', amount: 45, createdAt: new Date(NOW - 4 * DAY).toISOString(), pulls: [], ...over
});
const iso = (at: number) => new Date(at).toISOString();
const solution = (number: number, over: Partial<StandinPull> = {}): StandinPull => ({ number, author: 'example-fern', state: 'open', created_at: iso(NOW - DAY), ...over });
const acceptOf = (id: string, number: number, at: number) => ({ login: 'example-mara', association: 'OWNER', body: `omakase accept ${id} #${number} ${'a'.repeat(40)}`, created_at: iso(at), updated_at: iso(at) });
const linkTo = (id: string) => `[See the bounty on Omakase Box](https://omakasebox.dev/b/${id}/)`;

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
const due = async (id = A): Promise<number | null> => (await r.env.DB.prepare("SELECT due_at FROM to_do WHERE bounty_id = ? AND what = 'read'").bind(id).first<{ due_at: number }>())?.due_at ?? null;
const held = async () => (await r.env.DB.prepare('SELECT number, state, head_sha FROM pull_requests ORDER BY number').all<{ number: number; state: string; head_sha: string }>()).results;
const asked = (path: string) => r.standin.requests.filter(one => one === path).length;
const pullReads = (repository = REPOSITORY) => asked(`/repos/${repository}/pulls`);
const searches = () => asked('/search/issues');
const tick = async (minutes = 1) => { r.clock.at += minutes * MINUTE; return refresh(r.env); };
const changed = (id: string) => handle(new Request(`http://board.test/api/bounties/${id}/changed`, { method: 'POST' }), r.env);

describe('the search for pull requests', () => {
  it('a pull request opened, updated, closed, reopened and merged is on the bounty after the next run, its regular read not due', async () => {
    await listed();
    const pull = solution(45);
    const steps: [Partial<StandinPull>, string, string][] = [
      [{}, 'open', 'b'.repeat(40)],
      [{ head: 'c'.repeat(40) }, 'open', 'c'.repeat(40)],
      [{ state: 'closed' }, 'closed', 'c'.repeat(40)],
      [{ state: 'open' }, 'open', 'c'.repeat(40)],
      [{ state: 'closed', merged_at: iso(NOW + 5 * MINUTE) }, 'merged', 'c'.repeat(40)]
    ];
    pull.head = 'b'.repeat(40);
    r.standin.issues[0]!.pulls!.push(pull);
    for (const [change, state, head] of steps) {
      Object.assign(pull, change, { updated_at: iso(r.clock.at + MINUTE - 5000) });
      expect(await due()).toBeGreaterThan(r.clock.at + MINUTE);
      expect((await tick()).state).toBe('done');
      expect(await held()).toEqual([{ number: 45, state, head_sha: head }]);
    }
  });

  it('an item naming a bounty of another repository, an unknown id, no link or a hostile body writes nothing and reads nothing', async () => {
    await listed(issue(), issue({ id: B, number: 46, repository: OTHER }));
    const at = iso(r.clock.at + MINUTE);
    const from = (body: unknown, repository = REPOSITORY) => ({ repository_url: `https://api.github.com/repos/${repository}`, body, updated_at: at });
    r.standin.pullSearchExtra = [
      from(linkTo(A), OTHER), from(linkTo(B)), from(linkTo('bt-cccccccccccc')), from('See the bounty on Omakase Box'), from(`https://omakasebox.dev/b/${A}/`),
      from(`[See the bounty on Omakase Box](https://omakasebox.dev/b/${A}'; DROP TABLE bounties; --/)`), from(`[See the bounty on Omakase Box](${'/b/'.repeat(30000)}`),
      from('See the bounty on Omakase Box '.repeat(3000)), from(null), from(7), null, 'text', [], {}, { body: linkTo(A), updated_at: at },
      { ...from(linkTo(A)), updated_at: 'soon' }, { ...from(linkTo(A)), repository_url: 7 }
    ];
    const before = await Promise.all(['bounties', 'pull_requests', 'to_do', 'acceptances'].map(rows));
    const reads = [pullReads(), pullReads(OTHER)];
    expect((await tick()).state).toBe('done');
    expect(await Promise.all(['bounties', 'pull_requests', 'to_do', 'acceptances'].map(rows))).toEqual(before);
    expect([pullReads(), pullReads(OTHER)]).toEqual(reads);
  });

  it('several items of one bounty read it once, and one already read since its change is not read again', async () => {
    await listed();
    r.standin.issues[0]!.pulls!.push(solution(45, { updated_at: iso(r.clock.at) }), solution(46, { updated_at: iso(r.clock.at + 1000) }));
    const reads = pullReads();
    await tick();
    expect(pullReads()).toBe(reads + 1);
    for (let n = 0; n < 5; n++) await tick();
    expect(pullReads()).toBe(reads + 1);
  });

  it('the letter case of the repository does not matter', async () => {
    await listed();
    r.standin.pullSearchExtra = [{ repository_url: 'https://api.github.com/repos/Example-Tidepool/Ledger', body: linkTo(A), updated_at: iso(r.clock.at + MINUTE) }];
    const reads = pullReads();
    await tick();
    expect(pullReads()).toBe(reads + 1);
  });

  it.each([500, 422])('when it answers %s the rest of the run is done', async status => {
    await listed();
    r.standin.pullSearchStatus = status;
    r.standin.issues[0]!.pulls!.push(solution(45));
    expect((await tick(10)).state).toBe('github-unavailable');
    expect(await held()).toEqual([expect.objectContaining({ number: 45 })]);
    expect((await r.env.DB.prepare("SELECT value FROM meta WHERE key = 'last_error'").first<{ value: string }>())?.value).toContain(`answered ${status}`);
  });

  it('runs only while an open bounty is held', async () => {
    await listed(issue({ state: 'closed', closedAt: iso(NOW - DAY) }));
    let before = searches();
    await tick();
    expect(searches()).toBe(before + 1);
    r.standin.issues[0]!.state = 'open';
    r.standin.issues[0]!.updatedAt = iso(r.clock.at);
    await tick();
    before = searches();
    await tick();
    expect(searches()).toBe(before + 2);
  });
});

describe('the pull request search and the budget', () => {
  it('is skipped when the full issue search leaves one read: a due bounty is read, and the next run finds what changed meanwhile', async () => {
    await listed();
    // 401 labelled issues, five pages: the others state no bounty.
    r.standin.issues.push(...Array.from({ length: 400 }, (_, n) => issue({ id: `bt-${String(n + 1).padStart(12, '0')}`, number: 1000 + n, rawBody: 'Not a bounty.' })));
    r.env = { ...r.env, tickReads: 6 } as Rig['env'];
    r.clock.at += 15 * MINUTE;
    await r.env.DB.prepare('UPDATE repositories SET read_at = ?').bind(r.clock.at).run();
    let before = [searches(), pullReads()];
    expect((await refresh(r.env)).requests).toBe(6);
    expect([searches(), pullReads()]).toEqual([before[0]! + 5, before[1]! + 1]);
    r.standin.issues[0]!.pulls!.push(solution(45, { updated_at: iso(r.clock.at + 30000) }));
    await r.env.DB.prepare("UPDATE to_do SET due_at = ? WHERE what = 'read'").bind(r.clock.at + DAY).run();
    before = [searches(), pullReads()];
    await tick();
    expect([searches(), pullReads()]).toEqual([before[0]! + 2, before[1]! + 1]);
    expect(await held()).toEqual([expect.objectContaining({ number: 45 })]);
  });
});

describe('the pace', () => {
  it('a live bounty is read every ten minutes, so a pull request the search does not name shows then', async () => {
    await listed();
    r.standin.issues[0]!.pulls!.push(solution(45, { body: 'Made by hand.', updated_at: iso(r.clock.at) }));
    const reads = pullReads();
    for (let n = 0; n < 9; n++) await tick();
    expect(pullReads()).toBe(reads);
    await tick();
    expect(pullReads()).toBe(reads + 1);
    expect(await held()).toEqual([expect.objectContaining({ number: 45 })]);
  });

  // With the deployed Worker's 6 reads a run. The numbers are the measure, so they are pinned.
  it('with 6 reads a run and 30 open bounties: the runs until each is read, and the reads of a run with nothing changed', async () => {
    // With a token, so the hour's budget does not stand in for the run's.
    r.env = { ...r.env, tickReads: 6, GITHUB_TOKEN: 'standin-token' } as Rig['env'];
    const ids = Array.from({ length: 30 }, (_, n) => `bt-${String(n + 1).padStart(12, '0')}`);
    await listed(...ids.map((id, n) => issue({ id, number: 100 + n })));
    for (let n = 0; n < 40; n++) await tick();
    await r.env.DB.prepare("UPDATE to_do SET due_at = ? WHERE what = 'read'").bind(r.clock.at).run();
    r.standin.requests.length = 0;
    const read = new Set<string>();
    const from = r.clock.at;
    let runs = 0;
    while (read.size < ids.length && runs < 100) {
      await tick();
      runs += 1;
      const { results } = await r.env.DB.prepare('SELECT id FROM bounties WHERE details_read_at > ?').bind(from).all<{ id: string }>();
      for (const row of results) read.add(row.id);
    }
    expect(runs).toBe(8);
    // A run with no bounty due: the two searches.
    await r.env.DB.prepare("UPDATE to_do SET due_at = ? WHERE what = 'read'").bind(r.clock.at + DAY).run();
    await r.env.DB.prepare('UPDATE repositories SET read_at = ?').bind(r.clock.at).run();
    expect((await tick()).requests).toBe(2);
  });
});

describe('an accept comment the website was never told of', () => {
  it.each([3, 20])('is recorded by no run, %s minutes later, though the issue changed', async minutes => {
    await listed(issue({ pulls: [solution(45)] }));
    await r.env.DB.prepare("UPDATE to_do SET due_at = ? WHERE what = 'read'").bind(NOW + DAY).run();
    r.standin.issues[0]!.comments = [acceptOf(A, 45, NOW + 10000)];
    await tick(minutes);
    for (let run = 0; run < 3; run++) await tick(61);
    expect(await rows('acceptances')).toEqual([]);
    expect(r.standin.requests.filter(path => path.includes('/comments'))).toEqual([]);
  });
});

describe('a search looks back to its own last answer', () => {
  // One run after the listing, so the search for pull requests has answered once; then the regular read is put far off, so
  // only the search can bring the change in.
  const readFarOff = async () => {
    expect((await refresh(r.env)).state).toBe('done');
    await r.env.DB.prepare("UPDATE to_do SET due_at = ? WHERE what = 'read'").bind(NOW + DAY).run();
  };

  it.each([12, 40])('a pull request merged during an outage of %s minutes is found by the first run back', async minutes => {
    await listed(issue({ pulls: [solution(45)] }));
    await readFarOff();
    Object.assign(r.standin.issues[0]!.pulls![0]!, { state: 'closed', merged_at: iso(NOW + 30000), updated_at: iso(NOW + 30000) });
    await tick(minutes);
    expect(await held()).toEqual([expect.objectContaining({ state: 'merged' })]);
  });

  it('a pull request search that fails for 12 minutes while the rest works finds the change when it answers again', async () => {
    await listed(issue({ pulls: [solution(45)] }));
    await readFarOff();
    r.standin.pullSearchStatus = 500;
    Object.assign(r.standin.issues[0]!.pulls![0]!, { state: 'closed', updated_at: iso(NOW + 30000) });
    for (let n = 0; n < 12; n++) expect((await tick()).state).toBe('github-unavailable');
    expect(await held()).toEqual([expect.objectContaining({ state: 'open' })]);
    r.standin.pullSearchStatus = null;
    await tick();
    expect(await held()).toEqual([expect.objectContaining({ state: 'closed' })]);
  });
});

describe('POST /api/bounties/<id>/changed', () => {
  it('saves an edited title and task, a close, a reopening and a new pull request, and answers 200 {}', async () => {
    await listed();
    const at = r.standin.issues[0]!;
    const row = () => r.env.DB.prepare('SELECT title, task, issue_state FROM bounties').first<Record<string, string>>();
    const told = async () => { r.clock.at += MINUTE; const answer = await changed(A); expect([answer.status, await answer.json()]).toEqual([200, {}]); };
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

  it('after 10 readings in a minute answers 202 and makes the read due, asking GitHub nothing', async () => {
    const ids = Array.from({ length: 11 }, (_, n) => `bt-${String(n + 1).padStart(12, '0')}`);
    await listed(...ids.map((id, n) => issue({ id, number: 100 + n })));
    for (const id of ids.slice(0, 10)) expect((await changed(id)).status).toBe(200);
    const requests = r.standin.requests.length;
    const answer = await changed(ids[10]!);
    expect([answer.status, await answer.json()]).toEqual([202, {}]);
    expect(r.standin.requests).toHaveLength(requests);
    expect(await due(ids[10])).toBe(r.clock.at);
    r.clock.at += MINUTE;
    expect((await changed(ids[10]!)).status).toBe(200);
  });

  it.each(['rate limit', 'server error'])('GitHub not answering (%s): 202, and the read is due', async how => {
    await listed();
    if (how === 'rate limit') r.standin.rateLimitAfter = 0;
    else r.env = { ...r.env, GITHUB_API: 'http://127.0.0.1:9' };
    const answer = await changed(A);
    expect([answer.status, await answer.json()]).toEqual([202, {}]);
    expect(await due()).toBe(r.clock.at);
  });

  it('a list of pull requests longer than the call reads: 202, and the read is due', async () => {
    await listed();
    r.standin.issues[0]!.pulls!.push(...Array.from({ length: 250 }, (_, n) => solution(1000 + n)));
    expect((await changed(A)).status).toBe(202);
    expect(await due()).toBe(r.clock.at);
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
    for (const id of [A, B]) expect((await changed(id)).status).toBe(200);
    expect(await deal()).toEqual(before);
  });

  it('a closed bounty with nothing owed stays listed when its issue is gone', async () => {
    await listed(issue({ state: 'closed', closedAt: iso(NOW - DAY) }));
    r.standin.issues.length = 0;
    r.clock.at += MINUTE;
    expect((await changed(A)).status).toBe(200);
    expect(await rows('bounties')).toHaveLength(1);
  });
});
