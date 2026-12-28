import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { MINUTE, NOW, refreshUntilDone, rig, type Rig } from './support.js';

const ORIGIN = 'https://board.test';
const REPO = 'example-org/tools';
const AUTHOR = { id: 7200, login: 'example-pike' };
const ID = 'bt-000000005151';
let r: Rig;
const send = (path: string, init?: RequestInit) => handle(new Request(`${ORIGIN}${path}`, init), r.env);
async function tick() { r.clock.at += 20 * MINUTE; await refreshUntilDone(r); }

beforeEach(async () => {
  r = await rig('standin-read');
  r.standin.repositories.set(REPO, { language: 'TypeScript', visibility: 'public', default_branch: 'develop', owner: { login: 'example-org', type: 'Organization' } });
  r.standin.accountIds.set(AUTHOR.login, AUTHOR.id);
  r.standin.issues.push({ id: ID, repository: REPO, number: 14, title: 'Export order', task: 'Keep the export order.', poster: AUTHOR.login, amount: 50, createdAt: new Date(NOW).toISOString(), pulls: [] });
});
afterEach(async () => { await r.close(); });

describe('PF52', () => {
  it('names the branch to answer on in the detail and MCP, a draft shown only once ready', async () => {
    const issue = r.standin.issues[0]!;
    issue.pulls = [{ number: 41, author: 'example-solver', state: 'open', draft: true, created_at: new Date(NOW + MINUTE).toISOString() }];
    await tick();
    const detail = await (await send(`/bounties/${ID}.json`)).json() as any;
    expect(detail.bounty.answer).toEqual({ branch: `box-bounty/${ID}`, base_commit: expect.any(String) });
    expect(detail.bounty.solution_list).toEqual([]);
    const mcp = await (await send('/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_bounty', arguments: { id: ID } } }) })).json() as any;
    expect(mcp.result.structuredContent.bounty.answer).toEqual(detail.bounty.answer);
    issue.pulls[0]!.draft = false;
    await tick();
    const submitted = await (await send(`/bounties/${ID}.json`)).json() as any;
    expect(submitted.bounty.solution_list).toMatchObject([{ number: 41, state: 'open' }]);
  });
});
