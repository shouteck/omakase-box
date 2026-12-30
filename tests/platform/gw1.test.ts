// GW1: a project's webhook message makes a bounty's reading due and nothing else. The stand-in GitHub; no real message.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { refresh } from '../../packages/box-platform/src/refresh.js';
import { purgeRepository } from '../../packages/box-platform/src/store.js';
import type { StandinIssue, StandinPull } from '../../packages/box-platform/standin/standin.js';
import { MINUTE, NOW, recordByHand, refreshUntilDone, rig, type Rig } from './support.js';

const A = 'bt-aaaaaaaaaaaa';
const B = 'bt-bbbbbbbbbbbb';
const REPOSITORY = 'example-tidepool/ledger';
const OTHER = 'example-tidepool/charts';
const DAY = 24 * 60 * MINUTE;
const issue = (over: Partial<StandinIssue> = {}): StandinIssue => ({
  id: A, repository: REPOSITORY, number: 44, title: 'Skip no months', task: 'Fix the 31st.',
  poster: 'example-mara', amount: 45, createdAt: new Date(NOW - 4 * DAY).toISOString(), pulls: [], ...over
});
const solution = (number: number, over: Partial<StandinPull> = {}): StandinPull => ({ number, author: 'example-fern', state: 'open', created_at: new Date(NOW - MINUTE).toISOString(), ...over });
const about = (ref: string, action = 'opened', repository = REPOSITORY, over: Record<string, unknown> = {}) =>
  ({ action, repository: { full_name: repository }, pull_request: { number: 45, base: { ref } }, ...over });
const ping = (repository = REPOSITORY) => ({ zen: 'x', repository: { full_name: repository } });

let r: Rig;
beforeEach(async () => {
  r = await rig();
  for (const name of [REPOSITORY, OTHER]) r.standin.repositories.set(name, { language: 'Go', visibility: 'public' });
});
afterEach(async () => { vi.restoreAllMocks(); await r.close(); });

/** The bounties listed and read once, with the clock where it was. */
async function listed(...issues: StandinIssue[]): Promise<void> {
  r.standin.issues.push(...(issues.length > 0 ? issues : [issue()]));
  await refreshUntilDone(r);
}
const send = (event: string, body: unknown, headers: Record<string, string> = {}) => handle(new Request('http://board.test/api/github/webhook', {
  method: 'POST', headers: { 'x-github-event': event, 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body)
}), r.env);
const due = async (id = A): Promise<number | null> => (await r.env.DB.prepare("SELECT due_at FROM to_do WHERE bounty_id = ? AND what = 'read'").bind(id).first<{ due_at: number }>())?.due_at ?? null;
const rows = async (table: string) => (await r.env.DB.prepare(`SELECT * FROM ${table}`).all()).results;
const messageRows = async () => (await r.env.DB.prepare("SELECT key FROM meta WHERE key LIKE 'github_messages/%'").all<{ key: string }>()).results.map(row => row.key);
const pullReads = (repository = REPOSITORY) => r.standin.requests.filter(path => path === `/repos/${repository}/pulls`).length;
const inOrder = async () => (await r.env.DB.prepare("SELECT bounty_id FROM to_do WHERE what = 'read' ORDER BY due_at, bounty_id").all<{ bounty_id: string }>()).results.map(row => row.bounty_id);
const setDue = (id: string, at: number) => r.env.DB.prepare("UPDATE to_do SET due_at = ? WHERE bounty_id = ? AND what = 'read'").bind(at, id).run();

describe('a message makes a bounty due', () => {
  it.each(['opened', 'closed', 'reopened', 'synchronize', 'ready_for_review', 'converted_to_draft', 'edited'])('%s', async action => {
    await listed();
    expect(await due()).toBe(NOW + MINUTE);
    const answer = await send('pull_request', about(`box-bounty/${A}`, action));
    expect(answer.status).toBe(202);
    expect(await answer.json()).toEqual({});
    expect(await due()).toBe(NOW);
  });

  it('an edit that moves a pull request away from the bounty\'s branch names it by the old base', async () => {
    await listed();
    await send('pull_request', about('main', 'edited', REPOSITORY, { changes: { base: { ref: { from: `box-bounty/${A}` } } } }));
    expect(await due()).toBe(NOW);
  });

  it('the repository\'s letter case does not matter, and one without a line gets one', async () => {
    await listed();
    await r.env.DB.prepare("DELETE FROM to_do WHERE what = 'read'").run();
    await send('pull_request', about(`box-bounty/${A}`, 'opened', 'Example-Tidepool/Ledger'));
    expect(await due()).toBe(NOW);
    expect(await messageRows()).toEqual([`github_messages/${REPOSITORY}`]);
  });

  it.each([
    ['another action', 'pull_request', about(`box-bounty/${A}`, 'labeled')],
    ['another repository\'s name', 'pull_request', about(`box-bounty/${A}`, 'opened', OTHER)],
    ['an unknown bounty', 'pull_request', about('box-bounty/bt-cccccccccccc')],
    ['another base branch', 'pull_request', about('main')],
    ['a branch that only starts like one', 'pull_request', about(`box-bounty/${A}-more`)],
    ['the old base of an action that is not an edit', 'pull_request', about('main', 'closed', REPOSITORY, { changes: { base: { ref: { from: `box-bounty/${A}` } } } })],
    ['another event', 'issues', about(`box-bounty/${A}`)],
    ['no pull request', 'pull_request', { action: 'opened', repository: { full_name: REPOSITORY } }],
    ['nothing at all', 'pull_request', null]
  ] as [string, string, unknown][])('%s: answered 202, nothing due', async (_name, event, body) => {
    await listed();
    expect((await send(event, body)).status).toBe(202);
    expect(await due()).toBe(NOW + MINUTE);
  });

  it('a settled bounty, a long closed one and one gone from GitHub are left alone', async () => {
    await listed(issue(), issue({ id: B, number: 46, state: 'closed', closedAt: new Date(NOW - 31 * DAY).toISOString() }));
    await recordByHand(r.env.DB, A, 'example-fern', new Date(NOW).toISOString());
    await r.env.DB.prepare("DELETE FROM to_do WHERE what = 'read'").run();
    await send('pull_request', about(`box-bounty/${A}`));
    await send('pull_request', about(`box-bounty/${B}`));
    await r.env.DB.prepare('DELETE FROM paid_clicks').run();
    await r.env.DB.prepare('UPDATE bounties SET gone_at = ? WHERE id = ?').bind(new Date(NOW).toISOString(), A).run();
    await send('pull_request', about(`box-bounty/${A}`));
    expect(await rows('to_do')).not.toContainEqual(expect.objectContaining({ what: 'read' }));
  });

  it('not JSON is 400, over 1 MB is 413 and is not parsed', async () => {
    await listed();
    expect((await send('pull_request', '{"action":')).status).toBe(400);
    expect((await send('pull_request', 'x'.repeat(1024 * 1024 + 1))).status).toBe(413);
    expect((await send('pull_request', '{}', { 'content-length': String(1024 * 1024 + 1) })).status).toBe(413);
    expect(await due()).toBe(NOW + MINUTE);
  });

  it('asks GitHub nothing, and a made-up "merged" changes no solution, accept or payment', async () => {
    await listed(issue({ pulls: [solution(45)] }));
    const before = await Promise.all(['bounties', 'pull_requests', 'acceptances', 'charges', 'paid_clicks'].map(rows));
    const requests = r.standin.requests.length;
    await send('ping', ping());
    await send('pull_request', about(`box-bounty/${A}`, 'closed', REPOSITORY, { pull_request: { number: 45, merged: true, merged_at: new Date(NOW).toISOString(), base: { ref: `box-bounty/${A}` } } }));
    expect(r.standin.requests).toHaveLength(requests);
    expect(await Promise.all(['bounties', 'pull_requests', 'acceptances', 'charges', 'paid_clicks'].map(rows))).toEqual(before);
    await refresh(r.env);
    expect(await rows('pull_requests')).toEqual(before[1]);
    expect(await rows('acceptances')).toEqual([]);
    expect(await rows('charges')).toEqual([]);
  });
});

describe('the line\'s place', () => {
  it('two messages in a row: due now, then moved by one', async () => {
    await listed();
    await send('pull_request', about(`box-bounty/${A}`));
    expect(await due()).toBe(NOW);
    await send('pull_request', about(`box-bounty/${A}`));
    expect(await due()).toBe(NOW + 1);
  });

  it('many messages do not put a due bounty behind a later one, nor before one that waited longer', async () => {
    await listed(issue(), issue({ id: B, number: 46 }), issue({ id: 'bt-cccccccccccc', number: 47 }));
    await setDue('bt-cccccccccccc', NOW - 2 * MINUTE);
    await setDue(A, NOW - MINUTE);
    await setDue(B, NOW - MINUTE + 1000);
    for (let n = 0; n < 50; n++) await send('pull_request', about(`box-bounty/${A}`));
    expect(await due()).toBe(NOW - MINUTE + 50);
    expect(await inOrder()).toEqual(['bt-cccccccccccc', A, B]);
  });

  it('one not due yet takes its turn behind those already due', async () => {
    await listed(issue(), issue({ id: B, number: 46 }));
    await setDue(B, NOW - MINUTE);
    await send('pull_request', about(`box-bounty/${A}`));
    expect(await inOrder()).toEqual([B, A]);
  });

  it('a message while a run is reading the bounty leads to another reading', async () => {
    await listed();
    await send('ping', ping());
    r.clock.at += MINUTE;
    const real = globalThis.fetch;
    let sent = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const answer = await real(input, init);
      // GitHub has answered with no solution; one arrives, and its message, before the run is done.
      if (!sent && String(input).includes('/pulls?')) {
        sent = true;
        r.clock.at += 500;
        r.standin.issues[0]!.pulls!.push(solution(45));
        await send('pull_request', about(`box-bounty/${A}`));
      }
      return answer;
    });
    await refresh(r.env);
    expect(sent).toBe(true);
    expect(await rows('pull_requests')).toEqual([]);
    expect(await due()).toBeLessThanOrEqual(r.clock.at);
    r.clock.at += MINUTE;
    await refresh(r.env);
    expect(await rows('pull_requests')).toEqual([expect.objectContaining({ number: 45 })]);
    expect(await due()).toBe(r.clock.at + 10 * MINUTE);
  });
});

describe('the pace', () => {
  it('a live bounty is read every minute, and every ten when its project has sent a message', async () => {
    await listed(issue(), issue({ id: B, number: 46, repository: OTHER }));
    await send('ping', ping());
    r.clock.at += MINUTE;
    await refresh(r.env);
    expect(await due(B)).toBe(r.clock.at + MINUTE);
    await send('pull_request', about(`box-bounty/${A}`));
    await refresh(r.env);
    expect(await due(A)).toBe(r.clock.at + 10 * MINUTE);
    const reads = pullReads();
    expect(reads).toBeGreaterThan(0);
    r.clock.at += 9 * MINUTE;
    await refresh(r.env);
    expect(pullReads()).toBe(reads);
    r.clock.at += MINUTE;
    await refresh(r.env);
    expect(pullReads()).toBe(reads + 1);
  });

  it('the row is written once, only for a repository held, and leaves with it', async () => {
    await listed();
    await send('ping', ping('example-nowhere/unheld'));
    await send('issues', ping());
    expect(await messageRows()).toEqual([]);
    await send('pull_request', about('main'));
    r.clock.at += MINUTE;
    await send('ping', ping());
    expect((await r.env.DB.prepare("SELECT value FROM meta WHERE key = ?").bind(`github_messages/${REPOSITORY}`).first<{ value: string }>())?.value).toBe(String(NOW));
    await purgeRepository(r.env.DB, 'Example-Tidepool/Ledger', r.clock.at);
    expect(await messageRows()).toEqual([]);
  });
});
