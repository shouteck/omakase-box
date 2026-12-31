// BT108, one GitHub account. A read-only relay on 127.0.0.1 stands between the local board and api.github.com. It passes every
// read through unchanged (GET, and the board's one GraphQL question, a POST that only asks), except the pull requests in this run's own journal: for those the author becomes the pretend solver and
// the relation to the repository becomes that of an outsider. Only the sandbox repository is answered. Any response
// that names a journal pull request in a shape this file does not rewrite stops the run, so nothing is shown that was not checked.
// Real, not pretend: GitHub, Stripe test, PayPal sandbox, the tool, the website code. Pretend: the solver's GitHub name.
import { createServer, request as httpsRequest } from 'node:http';
import { request as tlsRequest } from 'node:https';

/**
 * The pretend solver. GitHub does not allow a login with two hyphens in a row ("single hyphens" only, and none at either end), so no
 * real account can have this login. The id is fixed for this run only; the login is what the board keys on, and it cannot be a real one.
 */
export const PRETEND_SOLVER = Object.freeze({ login: 'sandbox--solver', id: 1000000001 });

const LOOKS_LIKE_PULL = /"number":\s*(\d+)/g;

/** A pull request as the board reads it, with the pretend solver as its author and an outsider's relation to the repository. */
export function rewritePull(pull) {
  return {
    ...pull,
    user: { login: PRETEND_SOLVER.login, id: PRETEND_SOLVER.id, type: 'User', html_url: `https://github.com/${PRETEND_SOLVER.login}` },
    author_association: 'NONE',
  };
}

/**
 * Rewrites one parsed answer for the request's path. Returns { body, problem }: body is the new answer, problem is null when the
 * answer is certain, and otherwise the reason the run must stop. `isOurs(pull)` says whether a pull request (a GitHub object with
 * a number and, for a pull list or a single pull, a head) is one this run opened; `isOursNumber(n)` says so for a number alone.
 */
export function rewriteAnswer(path, json, { isOurs, isOursNumber }, repository) {
  const repo = repository.toLowerCase();
  const lower = path.toLowerCase();
  if (lower.startsWith(`/repos/${repo}/pulls?`) || lower === `/repos/${repo}/pulls`) {
    if (!Array.isArray(json)) return { body: json, problem: 'the pull list did not read as a list' };
    return { body: json.map(pull => (isOurs(pull) ? rewritePull(pull) : pull)), problem: null };
  }
  const single = new RegExp(`^/repos/${repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/pulls/(\\d+)(\\?|$)`).exec(lower);
  if (single !== null) {
    if (json === null || typeof json !== 'object') return { body: json, problem: 'a pull request did not read as an object' };
    return { body: isOurs(json) ? rewritePull(json) : json, problem: null };
  }
  if (lower === '/graphql') {
    const data = Object.fromEntries(Object.entries(json?.data ?? {}).map(([alias, said]) => {
      const nodes = said?.pullRequests?.nodes;
      if (!Array.isArray(nodes)) return [alias, said];
      const author = { __typename: 'User', login: PRETEND_SOLVER.login, databaseId: PRETEND_SOLVER.id };
      return [alias, { ...said, pullRequests: { ...said.pullRequests, nodes: nodes.map(node => (isOursNumber(node.number) ? { ...node, author } : node)) } }];
    }));
    return { body: json?.data ? { ...json, data } : json, problem: null };
  }
  // Any other shape: pass it through only when it names no pull request of this run. Otherwise stop, since this file cannot rewrite it.
  const text = JSON.stringify(json) ?? '';
  for (const match of text.matchAll(LOOKS_LIKE_PULL)) if (isOursNumber(Number(match[1]))) return { body: json, problem: `GET ${path} names pull request #${match[1]} in a shape the relay does not rewrite` };
  return { body: json, problem: null };
}

const OWN_PATH = /^\/repos\/([^/]+)\/([^/?]+)/;
const ASKED_REPOSITORY = /repository\(owner:"([^"]*)",name:"([^"]*)"\)/g;

/** Why this GraphQL body is refused, or null: only a question, and only about the sandbox repository. */
function refusedQuestion(body, repository) {
  let query;
  try { query = JSON.parse(body).query; } catch { return 'the body did not read as JSON'; }
  if (typeof query !== 'string' || !query.startsWith('query{')) return 'it is not a question';
  const named = [...query.matchAll(ASKED_REPOSITORY)];
  if (named.length !== query.split('repository(').length - 1) return 'it names a repository in a shape the relay does not read';
  const other = named.find(([, owner, name]) => `${owner}/${name}`.toLowerCase() !== repository.toLowerCase());
  return other === undefined ? null : `it names ${other[1]}/${other[2]}`;
}

/**
 * Starts the relay. `journal()` returns { branches, pulls }: the branches and pull request numbers the run opened, read fresh on each request.
 * A pull request is this run's when its head branch is one of the run's branches (known from take, before the pull request exists) or its number is one the run recorded.
 * `upstream` is the GitHub API base (https://api.github.com). The relay records each problem it finds; a problem stops the run.
 */
export function startRelay({ upstream, repository, journal, port = 0 }) {
  const problems = [];
  const numbers = new Set();
  const ours = () => {
    const { branches, pulls } = journal();
    for (const number of pulls) numbers.add(number);
    return { branches: new Set(branches), numbers };
  };
  const oursPull = pull => {
    const { branches } = ours();
    const matched = branches.has(pull?.head?.ref) || numbers.has(pull?.number);
    if (matched && typeof pull?.number === 'number') numbers.add(pull.number);
    return matched;
  };
  const fail = (response, status, message) => { problems.push(message); response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' }).end(message); };
  const server = createServer(async (request, response) => {
    const path = request.url ?? '';
    const asks = request.method === 'POST' && path === '/graphql';
    if (request.method !== 'GET' && !asks) return fail(response, 405, `the relay answers GET and the GraphQL question only; ${request.method} is refused`);
    const own = OWN_PATH.exec(path);
    if (own !== null && `${own[1]}/${own[2]}`.toLowerCase() !== repository.toLowerCase()) return fail(response, 403, `the relay answers the sandbox repository only; ${own[1]}/${own[2]} is refused`);
    if (own === null && !asks) return fail(response, 403, `the relay does not answer ${path}`);
    let body;
    if (asks) {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      body = Buffer.concat(chunks).toString('utf8');
      const refused = refusedQuestion(body, repository);
      if (refused !== null) return fail(response, 403, `the relay does not pass this GraphQL question on: ${refused}`);
    }
    const base = new URL(upstream);
    const send = base.protocol === 'https:' ? tlsRequest : httpsRequest;
    const headers = { ...request.headers, host: base.host };
    delete headers.connection;
    delete headers['accept-encoding']; // the relay reads the answer as text, so GitHub must answer plainly
    const upstreamRequest = send({ method: request.method, hostname: base.hostname, port: base.port === '' ? undefined : base.port, path, headers }, upstreamResponse => {
      const chunks = [];
      upstreamResponse.on('data', chunk => chunks.push(chunk));
      upstreamResponse.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        if (upstreamResponse.statusCode !== 200 || !(upstreamResponse.headers['content-type'] ?? '').includes('json')) {
          response.writeHead(upstreamResponse.statusCode ?? 502, { 'content-type': upstreamResponse.headers['content-type'] ?? 'text/plain' }).end(raw);
          return;
        }
        let json;
        try { json = JSON.parse(raw); } catch { return fail(response, 502, `GitHub's answer to ${path} did not read as JSON`); }
        const { body, problem } = rewriteAnswer(path, json, { isOurs: oursPull, isOursNumber: number => (ours(), numbers.has(number)) }, repository);
        if (problem !== null) return fail(response, 502, problem);
        const out = JSON.stringify(body);
        response.writeHead(200, { 'content-type': upstreamResponse.headers['content-type'] }).end(out);
      });
    });
    upstreamRequest.on('error', error => fail(response, 502, `GitHub could not be reached: ${error.message}`));
    upstreamRequest.end(body);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        problems,
        stop: () => new Promise(done => server.close(() => done())),
      });
    });
  });
}
