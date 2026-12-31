// reads: scripts/sandbox-relay.mjs, scripts/sandbox-live.mjs
// BT108, one GitHub account: the relay changes exactly this run's pull requests and nothing else, and stops the run on any answer it cannot rewrite.
// Stand-ins only: a local HTTP server plays GitHub. Nothing here calls GitHub.
import { createServer } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PRETEND_SOLVER, rewriteAnswer, rewritePull, startRelay } from '../../scripts/sandbox-relay.mjs';

const REPO = 'shouteck/box-bounty-sandbox';
const OWNER = { login: 'shouteck', id: 42, type: 'User', html_url: 'https://github.com/shouteck' };
const pull = (number: number, head: string, extra: Record<string, unknown> = {}) => ({
  number, head: { ref: head, sha: `sha-${number}` }, user: OWNER, author_association: 'OWNER', state: 'open', html_url: `https://github.com/${REPO}/pull/${number}`, ...extra,
});
const ours = { isOurs: (p: any) => ['box-solve/bt-a'].includes(p.head?.ref), isOursNumber: (n: number) => n === 7 };

describe('the pretend solver', () => {
  it('is a login GitHub does not allow, and the rewritten pull request shows an outsider', () => {
    expect(PRETEND_SOLVER.login).not.toMatch(/^[A-Za-z\d]+(-[A-Za-z\d]+)*$/);
    const rewritten = rewritePull(pull(7, 'box-solve/bt-a'));
    expect(rewritten.user.login).toBe(PRETEND_SOLVER.login);
    expect(rewritten.user.id).toBe(PRETEND_SOLVER.id);
    expect(rewritten.author_association).toBe('NONE');
    expect(rewritten.number).toBe(7);
  });
});

describe('rewriteAnswer changes exactly this run\'s pull requests', () => {
  it('a pull list: the run\'s pull request is rewritten, another pull request keeps its real author', () => {
    const list = [pull(7, 'box-solve/bt-a'), pull(8, 'feature')];
    const { body, problem } = rewriteAnswer(`/repos/${REPO}/pulls?state=all&per_page=100`, list, ours, REPO);
    expect(problem).toBeNull();
    expect(body[0].user.login).toBe(PRETEND_SOLVER.login);
    expect(body[1]).toEqual(list[1]);
  });

  it('a single pull request: rewritten when it is the run\'s, unchanged otherwise', () => {
    expect(rewriteAnswer(`/repos/${REPO}/pulls/7`, pull(7, 'box-solve/bt-a'), ours, REPO).body.user.login).toBe(PRETEND_SOLVER.login);
    expect(rewriteAnswer(`/repos/${REPO}/pulls/8`, pull(8, 'feature'), ours, REPO).body.user).toEqual(OWNER);
  });

  it('the answer to the board\'s question: only the pull requests of this run change their author', () => {
    const node = (number: number) => ({ number, author: { __typename: 'User', login: 'sandbox-owner', databaseId: 5 } });
    const answer = { data: { b0: { nameWithOwner: REPO, pullRequests: { totalCount: 2, nodes: [node(7), node(8)] } }, r0: { nameWithOwner: REPO } } };
    const { body, problem } = rewriteAnswer('/graphql', answer, ours, REPO);
    expect(problem).toBeNull();
    expect(body.data.b0.pullRequests.nodes[0].author).toEqual({ __typename: 'User', login: PRETEND_SOLVER.login, databaseId: PRETEND_SOLVER.id });
    expect(body.data.b0.pullRequests.nodes[1]).toEqual(node(8));
    expect(body.data.r0).toEqual(answer.data.r0);
  });

  it('a shape the relay does not rewrite that names this run\'s pull request stops the run', () => {
    const timeline = { number: 7, body: 'cross-referenced' };
    const { problem } = rewriteAnswer(`/repos/${REPO}/issues/7/timeline`, timeline, ours, REPO);
    expect(problem).toContain('pull request #7');
  });

  it('a shape that names no pull request of this run passes through unchanged (commits, compare, checks)', () => {
    const commits = [{ sha: 'sha-7', author: OWNER }];
    expect(rewriteAnswer(`/repos/${REPO}/pulls/7/commits`, commits, ours, REPO)).toEqual({ body: commits, problem: null });
    const compare = { status: 'ahead', ahead_by: 1, commits: [{ sha: 'x' }] };
    expect(rewriteAnswer(`/repos/${REPO}/compare/a...main`, compare, ours, REPO)).toEqual({ body: compare, problem: null });
  });

  it('a pull list that does not read as a list stops the run', () => {
    expect(rewriteAnswer(`/repos/${REPO}/pulls`, { message: 'Not Found' }, ours, REPO).problem).toContain('did not read as a list');
  });
});

describe('the relay on 127.0.0.1, in front of a stand-in GitHub', () => {
  let upstream: { url: string; close: () => Promise<void>; requests: string[] };
  let relay: { url: string; problems: string[]; stop: () => Promise<void> };
  const journal = { branches: ['box-solve/bt-a'], pulls: [] as number[] };

  beforeAll(async () => {
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(`${request.method} ${request.url}`);
      const path = request.url ?? '';
      const send = (body: unknown) => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      if (path.startsWith(`/repos/${REPO}/pulls?`)) return send([pull(7, 'box-solve/bt-a'), pull(8, 'feature')]);
      if (path === `/repos/${REPO}/pulls/7/commits`) return send([{ sha: 'sha-7' }]);
      if (path === `/repos/${REPO}/issues/9`) return send({ number: 9, body: 'the issue' });
      if (path === `/repos/${REPO}/issues/7/timeline`) return send({ number: 7 });
      response.writeHead(404).end('{}');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    const port = (server.address() as { port: number }).port;
    upstream = { url: `http://127.0.0.1:${port}`, requests, close: () => new Promise<void>(done => server.close(() => done())) };
    relay = await startRelay({ upstream: upstream.url, repository: REPO, journal: () => journal });
  });

  afterAll(async () => {
    await relay.stop();
    await upstream.close();
  });

  const get = async (path: string, method = 'GET') => {
    const response = await fetch(`${relay.url}${path}`, { method, headers: { authorization: 'token T' } });
    return { status: response.status, text: await response.text() };
  };

  it('passes a pull list through with the run\'s pull request rewritten and the other unchanged', async () => {
    const answer = await get(`/repos/${REPO}/pulls?state=all`);
    expect(answer.status).toBe(200);
    const list = JSON.parse(answer.text);
    expect(list[0].user.login).toBe(PRETEND_SOLVER.login);
    expect(list[1].user).toEqual(OWNER);
    expect(relay.problems).toEqual([]);
  });

  it('answers only the sandbox repository and only GET: another repository, another path and a POST are refused', async () => {
    expect((await get('/repos/other/project/pulls')).status).toBe(403);
    expect((await get('/user')).status).toBe(403);
    expect((await get(`/repos/${REPO}/pulls`, 'POST')).status).toBe(405);
    expect(upstream.requests.some(line => line.includes('/repos/other/'))).toBe(false);
  });

  it('passes a question about the sandbox repository on, and refuses one about another repository or one that changes', async () => {
    const ask = async (query: string) => (await fetch(`${relay.url}/graphql`, { method: 'POST', body: JSON.stringify({ query }) })).status;
    const about = (owner: string, name: string) => `query{b0:repository(owner:"${owner}",name:"${name}"){nameWithOwner}}`;
    const [owner, name] = REPO.split('/') as [string, string];
    expect(await ask(about(owner, name))).toBe(404); // the stand-in upstream has no such path: it was passed on
    expect(await ask(about('other', 'project'))).toBe(403);
    expect(await ask('mutation{addStar(input:{}){clientMutationId}}')).toBe(403);
    expect(upstream.requests.filter(line => line === 'POST /graphql')).toHaveLength(1);
  });

  it('a commit list of the run\'s pull request passes through unchanged, since it names no pull request', async () => {
    const answer = await get(`/repos/${REPO}/pulls/7/commits`);
    expect(JSON.parse(answer.text)).toEqual([{ sha: 'sha-7' }]);
  });

  it('an answer the relay cannot rewrite that names this run\'s pull request stops the run: the answer is refused and the problem is recorded', async () => {
    journal.pulls.push(7);
    const answer = await get(`/repos/${REPO}/issues/7/timeline`);
    expect(answer.status).toBe(502);
    expect(answer.text).toContain('pull request #7');
    expect(relay.problems.length).toBeGreaterThan(0);
  });

  it('a relay that has recorded a problem keeps saying so for the rest of the run', () => {
    expect(relay.problems.some(problem => problem.includes('pull request #7'))).toBe(true);
  });
});
