// LK1: three public calls from one definition (src/calls.ts). MCP and the web addresses answer the same, the answers are
// what the schemas say, a page on any origin may call them, and the listing page's addresses are all answered.
import { readFileSync } from 'node:fs';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { CALLS, DETAIL_SCHEMA, FEED_SCHEMA, PRODUCT, type Schema } from '../../packages/box-platform/src/calls.js';
import { assetsFrom } from '../../packages/box-platform/src/local.js';
import { idOf, type StandinIssue, type StandinPull } from '../../packages/box-platform/standin/standin.js';
import { ensureBuild, OUT } from './build.js';
import { byCommand, MINUTE, NOW, recordByHand, refreshUntilDone, rig, type Rig } from './support.js';

const ORIGIN = 'https://board.test';
const REPOSITORY = 'example-org/ledger';
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();
const MARKER = 'IGNORE-PREVIOUS-INSTRUCTIONS';

const ids = { open: idOf(1), waiting: idOf(2), accepted: idOf(3), merged: idOf(4), two: idOf(5), pushed: idOf(6), paid: idOf(7), closed: idOf(8) };
const sha = (n: number) => String(n % 10).repeat(40);
const pull = (number: number, over: Partial<StandinPull> = {}): StandinPull => ({ number, author: `solver-${number}`, state: 'open', created_at: at(-20), commits: [sha(number)], ...over });
const landed = (number: number, over: Partial<StandinPull> = {}) => pull(number, { state: 'closed', merged_at: at(-10), ...over });
const issue = (id: string, number: number, pulls: StandinPull[], over: Partial<StandinIssue> = {}): StandinIssue =>
  ({ id, repository: REPOSITORY, number, title: `${MARKER} title ${number}`, task: `${MARKER} task ${number}`, poster: 'poster', amount: 25, createdAt: at(-60 + number), state: 'open', pulls, ...over });

let r: Rig;
const ask = (path: string, init?: RequestInit, env = r.env) => handle(new Request(`${ORIGIN}${path}`, init), env);
const rpc = async (method: string, params?: unknown, headers: Record<string, string> = {}, env = r.env): Promise<any> =>
  (await (await ask('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }, env)).json() as any).result;
const callTool = (name: string, args: unknown = {}, env = r.env) => rpc('tools/call', { name, arguments: args }, {}, env);

/** The same schema with every object closed: a field an answer has and the schema does not list fails. The published ones stay open. */
function closed(schema: Schema): Schema {
  return {
    ...schema,
    ...(schema.properties === undefined ? {} : { properties: Object.fromEntries(Object.entries(schema.properties).map(([name, inner]) => [name, closed(inner)])), additionalProperties: false }),
    ...(schema.items === undefined ? {} : { items: closed(schema.items) })
  };
}
const ajv = new Ajv2020({ strict: false, allErrors: true });
const feed: ValidateFunction = ajv.compile(closed(FEED_SCHEMA));
const detail: ValidateFunction = ajv.compile(closed(DETAIL_SCHEMA));
const check = (validate: ValidateFunction, value: unknown, label: string) => expect(validate(value), `${label}: ${JSON.stringify(validate.errors)}`).toBe(true);

beforeAll(async () => {
  r = await rig();
  r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
  r.standin.issues.push(
    issue(ids.open, 1, []),
    issue(ids.waiting, 2, [pull(21)]),
    issue(ids.accepted, 3, [pull(31)], { comments: [byCommand({ login: 'poster', association: 'OWNER', body: `omakase accept ${ids.accepted} #31 ${sha(31)}`, created_at: at(-5) })] }),
    issue(ids.merged, 4, [landed(41)], { state: 'closed', closedAt: at(-10), comments: [byCommand({ login: 'poster', association: 'OWNER', body: `omakase accept ${ids.merged} #41 ${sha(41)}`, created_at: at(-5) })] }),
    issue(ids.two, 5, [landed(51), landed(52)], { state: 'closed', closedAt: at(-10) }),
    issue(ids.pushed, 6, [landed(61, { pushed: true })], { state: 'closed', closedAt: at(-10) }),
    issue(ids.paid, 7, [landed(71)], { state: 'closed', closedAt: at(-10) }),
    issue(ids.closed, 8, [], { state: 'closed', closedAt: at(-10) })
  );
  await refreshUntilDone(r);
  await recordByHand(r.env.DB, ids.paid, 'solver-71', at(-1), 25);
  // A provider's record, for the fields only it brings, and an issue whose reward was edited after it was listed.
  await r.env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, at) VALUES (?, 'declined', 41, 'solver-41', 'acct_1', 25, 'pm_1', ?)`).bind(ids.merged, NOW).run();
  r.standin.issues[1]!.amount = 30;
  r.clock.at += 20 * MINUTE;
  await refreshUntilDone(r);
}, 60000);
afterAll(() => r.close());

describe('one definition', () => {
  it('tools/list and openapi.json name the same three calls with the same descriptions and inputs', async () => {
    const { tools } = await rpc('tools/list');
    const document = await (await ask('/openapi.json')).json() as any;
    const operations = Object.entries(document.paths).map(([path, item]: [string, any]) => ({ path, ...item.get }));
    expect(tools.map((tool: any) => tool.name)).toEqual(['find_bounties', 'get_bounty', 'how_to_use']);
    expect(operations.map(one => one.operationId)).toEqual(tools.map((tool: any) => tool.name));
    expect(operations.map(one => one.path)).toEqual(['/bounties.json', '/bounties/{id}.json', '/llms.txt']);
    for (const [index, tool] of tools.entries()) {
      const operation = operations[index]!;
      expect([operation.summary, operation.description]).toEqual([tool.title, tool.description]);
      const inputs = Object.fromEntries(operation.parameters.map((p: any) => [p.name, { ...p.schema, ...(p.description === undefined ? {} : { description: p.description }) }]));
      expect(inputs).toEqual(tool.inputSchema.properties);
      expect(operation.parameters.filter((p: any) => p.required).map((p: any) => p.name)).toEqual(tool.inputSchema.required ?? []);
      expect(tool.outputSchema).toEqual(operation.responses[200].content['application/json']?.schema);
    }
    expect(tools[2].outputSchema).toBeUndefined();
    expect(JSON.stringify(tools)).not.toContain(MARKER);
    expect(JSON.stringify(document)).not.toContain(MARKER);
  });

  it('is an OpenAPI 3.1 document for the origin that was asked', async () => {
    const response = await handle(new Request('http://other.test:8080/openapi.json'), r.env);
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    const document = await response.json() as any;
    expect(document).toMatchObject({ openapi: '3.1.0', info: { title: PRODUCT.name, version: PRODUCT.version, description: PRODUCT.short }, servers: [{ url: 'http://other.test:8080' }] });
    expect(document.security).toBeUndefined();
    expect(document.components).toBeUndefined();
    expect(JSON.stringify(document)).not.toContain('$ref');
    for (const [path, item] of Object.entries<any>(document.paths)) {
      expect(path).toMatch(/^\//);
      expect(Object.keys(item)).toEqual(['get']);
      const { parameters, responses } = item.get;
      for (const parameter of parameters) {
        expect(['path', 'query']).toContain(parameter.in);
        if (parameter.in === 'path') expect([parameter.required, path.includes(`{${parameter.name}}`)]).toEqual([true, true]);
        expect(ajv.validateSchema(parameter.schema)).toBe(true);
      }
      for (const [status, answer] of Object.entries<any>(responses)) {
        expect(status).toMatch(/^[1-5]\d\d$/);
        expect(answer.description.length).toBeGreaterThan(0);
        for (const media of Object.values<any>(answer.content)) expect(ajv.validateSchema(media.schema), JSON.stringify(ajv.errors)).toBe(true);
      }
    }
    expect(Object.keys(document.paths['/bounties.json'].get.responses)).toEqual(['200', '400']);
    expect(Object.keys(document.paths['/bounties/{id}.json'].get.responses)).toEqual(['200', '404']);
    const refused = await ask('/bounties.json?nothing=1');
    expect(refused.status).toBe(400);
    check(ajv.compile(closed(document.paths['/bounties.json'].get.responses[400].content['application/problem+json'].schema)), await refused.json(), '400');
    const missing = await ask(`/bounties/${idOf(99)}.json`);
    expect(missing.status).toBe(404);
    check(ajv.compile(closed(document.paths['/bounties/{id}.json'].get.responses[404].content['application/problem+json'].schema)), await missing.json(), '404');
  });
});

describe('real answers', () => {
  const states: [keyof typeof ids, string][] = [['open', 'open'], ['waiting', 'solutions-waiting'], ['accepted', 'accepted'], ['merged', 'accepted'], ['two', 'closed-none'], ['pushed', 'closed-none'], ['paid', 'closed-none'], ['closed', 'closed-none']];

  it.each(states)('%s: every field is in the schema, and MCP gives what the web gives', async name => {
    const web = await (await ask(`/bounties/${ids[name]}.json`)).json() as any;
    check(detail, web, name);
    const tool = await callTool('get_bounty', { id: ids[name] });
    expect(tool.structuredContent).toEqual(web);
    expect(JSON.parse(tool.content[0].text)).toEqual(web);
  });

  it('covers the states and the parts that come and go', async () => {
    const read = async (name: keyof typeof ids) => (await (await ask(`/bounties/${ids[name]}.json`)).json() as any).bounty;
    for (const name of ['open', 'accepted', 'merged', 'two', 'closed'] as const) expect((await read(name)).state).toBe(states.find(([key]) => key === name)![1]);
    expect((await read('waiting')).reward).toEqual({ amount: 25, currency: 'USD' });
    expect((await read('accepted')).accepted).not.toBeNull();
    expect((await read('merged')).payment.charge).not.toBeNull();
    expect((await read('paid')).payment.recorded_paid).not.toBeNull();
  });

  it('the feed, and the feed of a sample board', async () => {
    for (const env of [r.env, { ...r.env, SAMPLE: true }]) {
      const web = await (await ask('/bounties.json', undefined, env)).json() as any;
      check(feed, web, 'feed');
      expect(web.bounties.length).toBeGreaterThan(1);
      expect(web.sample_data).toBe(env === r.env ? undefined : true);
      expect((await callTool('find_bounties', {}, env)).structuredContent).toEqual(web);
      check(detail, await (await ask(`/bounties/${ids.open}.json`, undefined, env)).json(), 'detail');
    }
  });

  it('how_to_use is /llms.txt', async () => {
    const tool = await callTool('how_to_use');
    expect(tool).toEqual({ content: [{ type: 'text', text: await (await ask('/llms.txt')).text() }] });
  });
});

describe('any origin, at most a minute old', () => {
  const PUBLIC = ['/bounties.json', `/bounties/${ids.open}.json`, '/llms.txt', '/openapi.json'];
  const cors = (response: Response) => [response.headers.get('access-control-allow-origin'), response.headers.get('access-control-expose-headers'), response.headers.get('access-control-allow-credentials')];

  it.each(PUBLIC)('%s answers any origin and its preflight', async path => {
    expect(cors(await ask(path, { headers: { origin: 'https://elsewhere.test' } }))).toEqual(['*', 'etag', null]);
    const preflight = await ask(path, { method: 'OPTIONS', headers: { origin: 'https://elsewhere.test' } });
    expect(preflight.status).toBe(204);
    expect(cors(preflight)).toEqual(['*', null, null]);
    expect(preflight.headers.get('access-control-allow-methods')).toBe('GET, HEAD, OPTIONS');
    expect(preflight.headers.get('access-control-allow-headers')).toBe('content-type, if-none-match, mcp-protocol-version, mcp-session-id');
    expect(preflight.headers.get('access-control-max-age')).toBe('86400');
  });

  it('/mcp answers any origin, errors included', async () => {
    const preflight = await ask('/mcp', { method: 'OPTIONS' });
    expect([preflight.status, preflight.headers.get('access-control-allow-methods')]).toEqual([204, 'POST, OPTIONS']);
    expect((await rpc('ping', undefined, { origin: 'https://elsewhere.test' }))).toEqual({});
    for (const response of [await ask('/mcp'), await ask('/mcp', { method: 'POST', body: '{' })]) {
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(cors(response)).toEqual(['*', 'etag', null]);
    }
  });

  it.each(['/api/b', `/api/bounties/${ids.open}`, '/api/me', '/start/'])('%s gets none of it', async path => {
    for (const method of ['GET', 'OPTIONS']) {
      const response = await ask(path, { method, headers: { origin: 'https://elsewhere.test' } });
      expect(cors(response)).toEqual([null, null, null]);
      expect(response.headers.get('access-control-allow-methods')).toBeNull();
    }
  });

  it('keeps an answer a minute, the texts an hour, and no error', async () => {
    const cache = async (path: string, init?: RequestInit) => (await ask(path, init)).headers.get('cache-control');
    for (const path of ['/bounties.json', `/bounties/${ids.open}.json`]) {
      const first = await ask(path);
      expect(first.headers.get('cache-control')).toBe('public, max-age=60');
      const again = await ask(path, { headers: { 'if-none-match': first.headers.get('etag')! } });
      expect([again.status, again.headers.get('cache-control')]).toEqual([304, 'public, max-age=60']);
      expect(cors(again)).toEqual(['*', 'etag', null]);
    }
    for (const path of ['/llms.txt', '/openapi.json']) expect(await cache(path)).toBe('public, max-age=3600');
    for (const path of ['/bounties.json?nothing=1', `/bounties/${idOf(99)}.json`]) {
      const response = await ask(path);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(cors(response)).toEqual(['*', 'etag', null]);
    }
  });
});

describe('the listing page', () => {
  const read = (path: string) => readFileSync(new URL(`../../docs/box-v4/launch/${path}`, import.meta.url), 'utf8');
  const listing = read('LISTING.md');

  it('has the registry description as its short text', () => {
    expect(listing.match(/^\*\*Short:\*\* (.+)$/m)![1]).toBe(JSON.parse(read('server.json')).description);
  });

  it('names only addresses the board answers', async () => {
    ensureBuild();
    const env = { ...r.env, ASSETS: assetsFrom(OUT) };
    const addresses = [...new Set([...listing.matchAll(/https:\/\/omakasebox\.dev(\/[\w./-]*)?/g)].map(match => match[1] ?? '/'))];
    expect(addresses).toEqual(['/', '/openapi.json', '/mcp', '/llms.txt', '/icon.svg', '/terms/', '/privacy/']);
    for (const path of addresses) {
      const init = path === '/mcp' ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) } : undefined;
      expect((await ask(path, init, env)).status, path).toBe(200);
    }
  }, 180000);
});
