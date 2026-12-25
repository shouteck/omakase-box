import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { refresh } from '../../packages/box-platform/src/refresh.js';
import { metaStatement } from '../../packages/box-platform/src/store.js';
import { MINUTE, NOW, refreshUntilDone, rig, type Rig, listDirect } from './support.js';

const ORIGIN = 'https://board.test';
const REPO = 'example-org/tools';
const AUTHOR = { id: 7200, login: 'example-pike' };
const DAY = 24 * 60 * MINUTE;
let r: Rig;
const issueUrl = (number = 14) => `https://github.com/${REPO}/issues/${number}`;
const send = (path: string, init?: RequestInit) => handle(new Request(`${ORIGIN}${path}`, init), r.env);
const post = (body: unknown, headers: Record<string, string> = {}) => send('/api/agents/import', {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body)
});
const row = (id: string) => r.env.DB.prepare('SELECT poster_id, approval, listed_by_id, listed_by FROM bounties WHERE id = ?').bind(id).first<any>();
async function imported(number = 14) {
  const body = await listDirect(r.env, null, issueUrl(number), 50, r.clock.at, true);
  return { listed: body.id, approve_with: body.approve_with };
}
async function tick() { r.clock.at += 20 * MINUTE; await refreshUntilDone(r); }

beforeEach(async () => {
  r = await rig('standin-read');
  r.standin.repositories.set(REPO, { language: 'TypeScript', visibility: 'public', owner: { login: 'example-org', type: 'Organization' } });
  r.standin.accountIds.set(AUTHOR.login, AUTHOR.id);
  for (const number of [14, 15, 16, 17]) r.standin.issues.push({
    id: `plain-${number}`, repository: REPO, number, title: `Plain issue ${number}`, task: 'Keep the export order.',
    poster: AUTHOR.login, amount: 0, createdAt: new Date(NOW).toISOString(), plain: true, pulls: [], comments: []
  });
});
afterEach(async () => { await r.close(); });

describe('PF52 pending imports', () => {
  it('expires only sessionless pending imports at 14 days, even when GitHub is paused', async () => {
    const expired = await imported();
    const approved = await imported(15);
    await r.env.DB.prepare("UPDATE bounties SET approval = 'comment' WHERE id = ?").bind(approved.listed).run();
    const session = await listDirect(r.env, { github_id: 7400, login: 'example-importer' }, issueUrl(16), 50, NOW, true);
    expect('id' in session).toBe(true);
    r.clock.at = NOW + MINUTE;
    const recent = await imported(17);
    r.clock.at = NOW + 14 * DAY - 1;
    await r.env.DB.batch([metaStatement(r.env.DB, 'paused_until', String(r.clock.at + DAY))]);
    await refresh(r.env);
    expect(await row(expired.listed)).not.toBeNull();
    r.clock.at += 1;
    await refresh(r.env);
    expect(await row(expired.listed)).toBeNull();
    expect(await row(approved.listed)).not.toBeNull();
    expect(await row(recent.listed)).not.toBeNull();
    expect(await row('id' in session ? session.id : '')).toMatchObject({ approval: 'pending', listed_by_id: 7400 });
    expect(await r.env.DB.prepare("SELECT reason, issue FROM log WHERE reason = 'agent-import-expired'").all()).toMatchObject({ results: [{ reason: 'agent-import-expired', issue: issueUrl() }] });
  });

  it.each(['listed', 'posted'])('exposes the PR target and take/submit instructions in both %s detail forms and MCP, reflecting draft changes', async source => {
    let id: string;
    const issue = r.standin.issues.find(i => i.number === 14)!;
    r.standin.repositories.get(REPO)!.default_branch = 'develop';
    if (source === 'listed') {
      const body = await imported();
      id = body.listed;
      issue.comments!.push({ login: AUTHOR.login, body: body.approve_with!, association: 'OWNER', created_at: new Date(NOW + MINUTE).toISOString() });
    } else {
      id = 'bt-000000005151';
      issue.id = id;
      issue.plain = false;
      issue.amount = 50;
    }
    issue.pulls = [{ number: 41, author: 'example-solver', state: 'open', draft: true, created_at: new Date(NOW + MINUTE).toISOString() }];
    await tick();
    const detail = await (await send(`/bounties/${id}.json`)).json() as any;
    expect(detail.bounty.attempt).toEqual({ repository: REPO,
      pull_request_base: source === 'listed' ? 'develop' : `box-bounty/${id}`,
      body_must_include: source === 'listed' ? 'Fixes #14' : null,
      take: expect.stringContaining('Open a draft pull request'), reserves: false,
      submit: expect.stringContaining('Mark the pull request ready for review') });
    expect(detail.bounty.attempt.submit).toContain('reserves nothing');
    expect(detail.bounty.attempts_in_progress.count).toBe(1);
    const site = await (await send(`/api/b/${id}`)).json() as any;
    expect(site.bounty.attempt).toEqual(detail.bounty.attempt);
    const mcp = await (await send('/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_bounty', arguments: { id } } }) })).json() as any;
    expect(mcp.result.structuredContent.bounty.attempt).toEqual(detail.bounty.attempt);
    issue.pulls[0]!.draft = false;
    await tick();
    const submitted = await (await send(`/bounties/${id}.json`)).json() as any;
    expect(submitted.bounty.attempts_in_progress.count).toBe(0);
    expect(submitted.bounty.solution_list).toMatchObject([{ number: 41, state: 'open' }]);
  });
});
