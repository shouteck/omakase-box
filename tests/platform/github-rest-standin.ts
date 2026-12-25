// BT108: a GitHub REST stand-in for the calls the sandbox script makes itself (closing issues and pull requests, deleting branches).
// On localhost, answered as GitHub answers them. A path listed in `refuse` answers 500, so a test can check what cannot be closed.
import { createServer, type Server } from 'node:http';

export class GitHubRestStandin {
  /** Each call: the method, the path, and the token it came with. */
  calls: { method: string; path: string; token: string }[] = [];
  closed = new Set<string>();
  deleted = new Set<string>();
  refuse = new Set<string>();
  /** Repositories that exist as forks (`owner/name`): a GET of one answers 200, any other 404. */
  forks = new Set<string>();
  private server: Server | null = null;

  async start(): Promise<string> {
    this.server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const path = (request.url ?? '/').split('?')[0]!;
      const method = request.method ?? 'GET';
      const token = String(request.headers.authorization ?? '').replace(/^Bearer /, '');
      this.calls.push({ method, path, token });
      const send = (status: number, json: unknown) => { response.writeHead(status, { 'content-type': 'application/json' }).end(status === 204 ? '' : JSON.stringify(json)); };
      if (this.refuse.has(path)) { send(500, { message: 'refused by the stand-in' }); return; }
      let match = /^\/repos\/([^/]+\/[^/]+)\/(issues|pulls)\/(\d+)$/.exec(path);
      if (match && method === 'PATCH') {
        const body = JSON.parse(Buffer.concat(chunks).toString() || '{}') as { state?: string };
        if (body.state !== 'closed') { send(422, { message: 'Validation Failed' }); return; }
        this.closed.add(path);
        send(200, { number: Number(match[3]), state: 'closed' });
        return;
      }
      match = /^\/repos\/([^/]+\/[^/]+)$/.exec(path);
      if (match && method === 'GET') { if (this.forks.has(match[1]!)) send(200, { full_name: match[1] }); else send(404, { message: 'Not Found' }); return; }
      match = /^\/repos\/([^/]+\/[^/]+)\/git\/refs\/heads\/(.+)$/.exec(path);
      if (match && method === 'DELETE') { this.deleted.add(`${match[1]}:${match[2]}`); send(204, null); return; }
      send(404, { message: 'Not Found' });
    });
    await new Promise<void>(done => this.server!.listen(0, '127.0.0.1', done));
    const address = this.server.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    return `http://127.0.0.1:${address.port}`;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise(done => this.server?.close(done));
  }
}
