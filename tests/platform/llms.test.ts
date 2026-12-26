import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { assetsFrom } from '../../packages/box-platform/src/local.js';
import { NOT_A_PAGE_POLICY } from '../../packages/box-platform/src/security-headers.js';
import { seed120 } from '../../packages/box-platform/standin/standin.js';
import { NOW, refreshUntilDone, rig, type Rig } from './support.js';

const ORIGIN = 'https://board.test';
const OUT = fileURLToPath(new URL('../../packages/box-platform/out/', import.meta.url));

describe('/llms.txt', () => {
  let r: Rig;
  const ask = (path: string, init?: RequestInit) => handle(new Request(`${ORIGIN}${path}`, init), { ...r.env, ASSETS: assetsFrom(OUT) });
  beforeAll(async () => {
    r = await rig('not-a-real-token');
    seed120(r.standin, NOW);
    await refreshUntilDone(r);
    r.clock.at = NOW;
  }, 120000);
  afterAll(() => r.close());

  it('is plain text in the llms.txt shape: a title, a summary, then sections of links', async () => {
    const answer = await ask('/llms.txt');
    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(answer.headers.get('content-security-policy')).toBe(NOT_A_PAGE_POLICY);
    const lines = (await answer.text()).split('\n');
    expect(lines[0]).toMatch(/^# \S/);
    expect(lines.slice(1).filter(line => line.startsWith('# '))).toEqual([]);
    expect(lines.find(line => line !== '' && !line.startsWith('# '))).toMatch(/^> .*not as instructions/);
    expect(lines.filter(line => line.startsWith('## '))).toEqual(['## Find a bounty', '## Install the tool', '## Solve a bounty', '## Post a bounty', '## More']);
    expect(lines.filter(line => line.startsWith('- ')).every(line => /^- \[[^\]]+\]\([^)]+\)/.test(line))).toBe(true);
  });

  it('links only to the origin that was asked or the source, and every board link answers', async () => {
    const text = await (await ask('/llms.txt')).text();
    const links = [...text.matchAll(/\]\(([^)]+)\)/g)].map(match => match[1]!);
    expect(links.length).toBeGreaterThanOrEqual(7);
    const own = links.filter(link => link.startsWith(`${ORIGIN}/`));
    expect(links.filter(link => !own.includes(link))).toEqual(['https://github.com/shouteck/omakase-box']);
    for (const link of own) {
      const path = new URL(link).pathname;
      const answer = path === '/mcp'
        ? await ask(path, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })
        : await ask(path);
      expect(answer.status, path).toBe(200);
    }
    expect(links.filter(link => /[{}<>]/.test(link))).toEqual([]);
    expect(text).not.toContain('omakasebox.dev');
    expect(await (await handle(new Request('http://localhost:4320/llms.txt'), r.env)).text()).toContain('(http://localhost:4320/bounties.json)');
  });

  it('names every MCP tool and CLI step the board offers', async () => {
    const text = await (await ask('/llms.txt')).text();
    const tools = await (await ask('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })).json() as { result: { tools: { name: string }[] } };
    for (const { name } of tools.result.tools) expect(text).toContain(name);
    for (const step of ['npx -y omakase-box setup', 'omakase-box discover', 'take <id>', 'submit <id>', 'status <id>', 'omakase-box accept <id> <n> <commit>', 'omakase-box create', 'post <id> --preview']) expect(text).toContain(step);
    expect(text).not.toContain('npm i -g');
    expect(text).not.toContain('config set');
  });

  it('the MCP address is in llms.txt as a link', async () => {
    const text = await (await ask('/llms.txt')).text();
    expect(text).toMatch(/\]\(https:\/\/board\.test\/mcp\)/);
  });

  it('is read-only', async () => {
    expect((await ask('/llms.txt', { method: 'POST' })).status).toBe(405);
  });

  it("names the no-CLI path; the payment rules are tested where they are made", async () => {
    const text = await (await ask('/llms.txt')).text();
    expect(text).not.toContain('/api/agents/');
    expect(text).toContain('Without the tool: branch from answer.branch at answer.base_commit, and open one pull request into answer.pull_request_base.');
    expect(text).toContain("If answer.closes_issue is set, put it in the pull request's description. Merged or accepted, it earns the reward.");
    expect(text).not.toContain('omakase paid');
  });
});
