// A stand-in board for PF5, in its own process because the tool's calls block
// the test's. Answers from routes.json (a test rewrites it at will) and appends
// every request it receives to requests.jsonl.
const { appendFileSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { join } = require('node:path');

const folder = process.argv[2];
const server = createServer((request, response) => {
  const chunks = [];
  request.on('data', chunk => chunks.push(chunk));
  request.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8');
    appendFileSync(join(folder, 'requests.jsonl'), `${JSON.stringify({ method: request.method, path: request.url, body, headers: request.headers })}\n`);
    let routes = {};
    try { routes = JSON.parse(readFileSync(join(folder, 'routes.json'), 'utf8')); } catch { routes = {}; }
    // A route named with `*` for the bounty id answers any id; `$ID`, `$REPOSITORY` and `$ISSUE` in its answer are the call's.
    const asked = /bt-[a-f\d]{12}/.exec(request.url)?.[0];
    let route = routes[request.url] ?? (asked === undefined ? undefined : routes[request.url.replace(asked, '*')]) ?? (request.url.startsWith('/api/posting-allowed?') ? routes['/api/posting-allowed'] ?? { status: 200, body: { allowed: true } }
      // A new issue the website is told of is listed, unless a test says otherwise.
      : request.method === 'PUT' && /^\/api\/bounties\/bt-[a-f\d]{12}$/.test(request.url) ? { status: 200, body: { bounty: { id: '$ID', repository: { name: '$REPOSITORY' }, links: { issue: 'https://github.com/$REPOSITORY/issues/$ISSUE' } } } }
      : { status: 404, body: { error: 'no' } });
    if (asked !== undefined && !route.silent && route.body !== undefined && typeof route.body !== 'string') {
      let sent = {};
      try { sent = JSON.parse(body); } catch { sent = {}; }
      route = { ...route, body: JSON.parse(JSON.stringify(route.body).replaceAll('$ID', asked).replaceAll('$REPOSITORY', String(sent.repository)).replaceAll('$ISSUE', String(sent.issue_number))) };
    }
    // A silent route takes the request and never answers it.
    if (route.silent) return;
    // A drop route closes the connection with no answer.
    if (route.drop) return request.socket.destroy();
    // A route may make a folder and a file before it answers: a test uses it to make the checkout folder between the board read and the take's mkdir.
    if (route.makes) {
      mkdirSync(route.makes.folder, { recursive: true });
      writeFileSync(join(route.makes.folder, route.makes.file), route.makes.text);
    }
    response.writeHead(route.status, { 'content-type': 'application/json', ...(route.headers ?? {}) });
    response.end(typeof route.body === 'string' ? route.body : JSON.stringify(route.body));
  });
});
server.listen(0, '127.0.0.1', () => process.stdout.write(`listening ${server.address().port}\n`));
