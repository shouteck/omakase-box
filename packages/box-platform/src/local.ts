// The board on one machine: the same handle() and refresh() as the Worker, over
// node's HTTP, with node:sqlite for D1 and the stand-in for GitHub. Nothing leaves localhost.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { handle } from './api.js';
import { type Env, GitHub } from './github.js';
import { localDb } from './local-db.js';
import { settleCharges } from './charge.js';
import { freePages } from './free-page.js';
import { settlePayPal } from './paypal-pay.js';
import { makePictures } from './picture.js';
import { listNamedIssue, refresh } from './refresh.js';
import { seedDemo, Standin } from '../standin/standin.js';
import { replayReads } from '../standin/replay.js';
import { StandinBucket } from '../standin/bucket.js';

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png' };

/** What Workers static assets does: a file, a folder's index.html, or the 404 page. */
export function assetsFrom(directory: string): NonNullable<Env['ASSETS']> {
  const root = resolve(directory);
  const found = (path: string): string | null => {
    const target = resolve(root, `.${path}`);
    if (target !== root && !target.startsWith(root + sep)) return null;
    if (existsSync(target) && statSync(target).isFile()) return target;
    const index = join(target, 'index.html');
    return existsSync(index) ? index : null;
  };
  return {
    fetch: async request => {
      let file: string | null = null;
      try { file = found(decodeURIComponent(new URL(request.url).pathname)); } catch { file = null; }
      const page = file ?? join(root, '404.html');
      if (!existsSync(page)) return new Response('Not found.', { status: 404 });
      return new Response(readFileSync(page), { status: file === null ? 404 : 200, headers: { 'content-type': TYPES[extname(page)] ?? 'application/octet-stream' } });
    }
  };
}

// Test-only: one line per answer the board gives, with the method, the path (no query), the status, the time, and a thrown
// error's name and message. Never headers, cookies or bodies. The page tests print these when a page wait times out (page-evidence.ts).
export type BoardRequest = { method: string; path: string; status: number; ms: number; error?: { name: string; message: string } };
let boardRequestListener: ((entry: BoardRequest) => void) | undefined;
export function onBoardRequest(listener: ((entry: BoardRequest) => void) | undefined): void { boardRequestListener = listener; }

export type LocalBoard = { url: string; standin: Standin; env: Env; refresh(): ReturnType<typeof refresh>; settle(): Promise<void>; stop(): Promise<void> };

export async function startLocal(options: { schema: string; out: string; port?: number; now?: () => number; seed?: (standin: Standin) => void; replayDir?: string;
  /** BT108: a database file that survives between runs (default: in memory, as before). */
  file?: string;
  /** BT108: read a real GitHub instead of the stand-in. The token stays in memory; nothing here prints or saves it. */
  github?: { api: string; web: string; token?: string };
  /** BT108: the testing allowances (zero rewards, a default maximum). Default true, as before; a real-GitHub board runs without them. */
  testing?: boolean;
  /** BT108: the provider addresses (the sandbox runs pass the test systems; the tests pass the stand-ins). */
  providers?: { stripe?: { api: string; key: string }; paypal?: { api: string; web?: string; clientId: string; secret: string } };
  /** Master's option: extra environment values for the board (tests and the sandbox pass them). */
  env?: Partial<Env> }): Promise<LocalBoard> {
  const replay = options.replayDir === undefined ? undefined : replayReads(resolve(options.replayDir));
  const standin = new Standin(replay);
  const api = await standin.start();
  if (options.github === undefined) (options.seed ?? (s => seedDemo(s, Date.now())))(standin);
  const db = localDb(options.schema, options.file);
  for (const paid of standin.gotPaid) {
    await db.prepare('INSERT OR IGNORE INTO paid_clicks (bounty_id, by_login, to_login, amount, withdrawn, at) VALUES (?, ?, ?, ?, 0, ?)').bind(paid.bounty, paid.solver, paid.solver, paid.amount, paid.at).run();
  }
  const testing = options.testing ?? true;
  const github = options.github === undefined ? { api, web: api } : { api: options.github.api, web: options.github.web };
  const env: Env = { DB: db, PICTURES: new StandinBucket(), GITHUB_API: github.api, GITHUB_WEB: github.web, GITHUB_OAUTH_CLIENT_ID: standin.oauthClientId, GITHUB_OAUTH_CLIENT_SECRET: standin.oauthClientSecret, ASSETS: assetsFrom(options.out), SAMPLE: options.github === undefined,
    // BT60: this board runs on invented data and is never deployed; its designed states include a bounty with no reward, so it keeps the testing allowance (the live board never has it: wrangler.toml, and a test).
    ...(testing ? { ALLOW_ZERO_FOR_TESTING: '1', DEFAULT_MAXIMUM_FOR_TESTING: '100000' } : {}),
    ...(options.github?.token === undefined ? {} : { GITHUB_TOKEN: options.github.token }),
    ...(options.providers?.stripe === undefined ? {} : { STRIPE_API: options.providers.stripe.api, STRIPE_SECRET_KEY: options.providers.stripe.key }),
    ...(options.providers?.paypal === undefined ? {} : { PAYPAL_API: options.providers.paypal.api, ...(options.providers.paypal.web === undefined ? {} : { PAYPAL_WEB: options.providers.paypal.web }), PAYPAL_CLIENT_ID: options.providers.paypal.clientId, PAYPAL_SECRET: options.providers.paypal.secret }),
    ...(options.now ? { now: options.now } : {}),
    ...(options.env ?? {}) };
  // Nothing lists a bounty but `post` telling of it, so the first read names each of the stand-in's invented issues.
  let toName = options.github === undefined;
  const nameIssues = async (): Promise<void> => {
    if (!toName) return;
    toName = false;
    const spare = async (): Promise<unknown> => db.prepare("DELETE FROM meta WHERE key LIKE 'budget_%'").run();
    for (const issue of standin.issues.filter(issue => issue.unlabelled !== true)) {
      await spare();
      await listNamedIssue(env, new GitHub(env, false), issue.id, issue.repository, issue.number, env.now?.() ?? Date.now());
    }
    await spare();
  };
  // eslint-disable-next-line @typescript-eslint/no-misused-promises -- Node ignores the listener return; this handler sends the response and catches request failures.
  const server = createServer(async (request, response) => {
    const started = performance.now();
    const method = request.method ?? 'GET';
    const path = (request.url ?? '/').split('?')[0] ?? '/';
    let status = 500;
    let thrown: BoardRequest['error'];
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const headers = new Headers(Object.entries(request.headers).flatMap(([name, value]) => typeof value === 'string' ? [[name, value] as [string, string]] : []));
      const answer = await handle(new Request(`http://${request.headers.host ?? 'localhost'}${request.url ?? '/'}`, { method, headers, ...(method === 'GET' || method === 'HEAD' ? {} : { body: Buffer.concat(chunks) }) }), env);
      // Object.fromEntries would keep only one of several set-cookie headers.
      const cookies = answer.headers.getSetCookie();
      status = answer.status;
      response.writeHead(answer.status, { ...Object.fromEntries(answer.headers), ...(cookies.length > 0 ? { 'set-cookie': cookies } : {}) });
      response.end(Buffer.from(await answer.arrayBuffer()));
    } catch (error) {
      thrown = error instanceof Error ? { name: error.name, message: error.message } : { name: 'Error', message: String(error) };
      response.writeHead(500, { 'content-type': 'text/plain' }).end(`Omakase Box failed: ${String(error)}`);
    } finally {
      boardRequestListener?.({ method, path, status, ms: Math.round(performance.now() - started), ...(thrown === undefined ? {} : { error: thrown }) });
    }
  });
  await new Promise<void>(done => server.listen(options.port ?? 0, '127.0.0.1', done));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Omakase Box has no port');
  return {
    url: `http://localhost:${address.port}`, standin, env,
    refresh: async () => { await nameIssues(); return refresh(env); },
    // What the Worker's run does after its read.
    settle: async () => { await settleCharges(env); await settlePayPal(env); await freePages(env); await makePictures(env); },
    stop: async () => {
      server.closeAllConnections();
      await new Promise(done => server.close(done));
      await standin.stop();
      db.close();
    }
  };
}
