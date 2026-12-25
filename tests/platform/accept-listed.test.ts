// Accepting a solution on a listed (imported) bounty (PF71 with PF73): an accepted solution is owed to its author, as on a
// posted bounty, whether the pull request is open or closed unmerged. Through handle() against the stand-in, with the owner's
// comment read by the board on refresh.
import { beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import type { StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { listDirect, MINUTE, NOW, rig, type Rig, refreshUntilDone } from './support.js';

const ORIGIN = 'https://board.test';
const REPO = 'example-mara/notes';
const MARA = { id: 7100, login: 'example-mara' };
const QUILL = { id: 7001, login: 'example-quill' };
const PIKE = { id: 7200, login: 'example-pike' };
const SHA = 'a'.repeat(40);

type Jar = Map<string, string>;
let r: Rig;
const env = () => ({ ...r.env, GITHUB_WEB: r.env.GITHUB_API, GITHUB_OAUTH_CLIENT_ID: r.standin.oauthClientId, GITHUB_OAUTH_CLIENT_SECRET: r.standin.oauthClientSecret });
async function send(jar: Jar | null, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (jar !== null && jar.size > 0) headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
  const response = await handle(new Request(`${ORIGIN}${path}`, { ...init, headers }), env());
  if (jar !== null) for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const at = pair!.indexOf('=');
    if (/Max-Age=0/.test(line)) jar.delete(pair!.slice(0, at)); else jar.set(pair!.slice(0, at), pair!.slice(at + 1));
  }
  return response;
}
const post = (jar: Jar | null, path: string, body: unknown) => send(jar, path, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify(body) });
async function signIn(who: { id: number; login: string }): Promise<Jar> {
  r.standin.signInAs = who;
  const jar: Jar = new Map();
  const start = await send(jar, '/auth/github');
  const atGitHub = await fetch(start.headers.get('location')!, { redirect: 'manual' });
  const back = new URL(atGitHub.headers.get('location')!);
  await send(jar, `${back.pathname}${back.search}`);
  return jar;
}
const issueOf = (number: number) => `https://github.com/${REPO}/issues/${number}`;
const issue = (): StandinIssue => r.standin.issues.find(entry => entry.number === 12 && entry.repository === REPO)!;

beforeEach(async () => {
  r = await rig('standin-read');
  r.standin.repositories.set(REPO, { language: 'TypeScript', visibility: 'public' });
  for (const [login, id] of [[MARA.login, MARA.id], [PIKE.login, PIKE.id], [QUILL.login, QUILL.id]] as const) r.standin.accountIds.set(login, id);
  r.standin.issues.push({ id: 'plain-12', repository: REPO, number: 12, title: 'Plain issue 12', task: 'Make the export keep its order.', poster: PIKE.login, amount: 0, createdAt: new Date(NOW).toISOString(), plain: true, pulls: [], comments: [] });
}, 120000);

describe('an accepted solution on a listed bounty', () => {
  it('is owed to its author while the pull request is open, and the solver is owed it', async () => {
    const mara = await signIn(MARA);
    const id = (await listDirect(r.env, { github_id: MARA.id, login: MARA.login }, issueOf(12), 50, r.clock.at)).id;
    issue().pulls = [{ number: 41, author: QUILL.login, state: 'open', created_at: new Date(NOW).toISOString(), commits: [SHA] }];
    issue().comments!.push({ login: MARA.login, association: 'OWNER', body: `omakase accept ${id} #41 ${SHA}`, created_at: new Date(NOW + MINUTE).toISOString(), updated_at: new Date(NOW + MINUTE).toISOString() });
    r.clock.at += 20 * MINUTE; await refreshUntilDone(r);

    const payment = (await (await send(mara, `/api/b/${id}/payment`)).json()) as any;
    expect(payment.payment.state).toBe('owed');
    expect(payment.payment.owed).toMatchObject({ to: QUILL.login, amount: 50 });

    expect(((await (await send(mara, '/api/me')).json()) as any).you_owe).toEqual([expect.objectContaining({ id, to: QUILL.login, from: MARA.login, amount: 50 })]);
    const quill = await signIn(QUILL);
    const me = await (await send(quill, '/api/me')).json() as any;
    expect(me.owed_to_you).toEqual([expect.objectContaining({ id, to: QUILL.login, from: MARA.login, amount: 50 })]);
  });

  it('stays owed to its author after the pull request is closed unmerged, and the issue closed too', async () => {
    const mara = await signIn(MARA);
    const id = (await listDirect(r.env, { github_id: MARA.id, login: MARA.login }, issueOf(12), 50, r.clock.at)).id;
    issue().pulls = [{ number: 41, author: QUILL.login, state: 'open', created_at: new Date(NOW).toISOString(), commits: [SHA] }];
    issue().comments!.push({ login: MARA.login, association: 'OWNER', body: `omakase accept ${id} #41 ${SHA}`, created_at: new Date(NOW + MINUTE).toISOString(), updated_at: new Date(NOW + MINUTE).toISOString() });
    r.clock.at += 20 * MINUTE; await refreshUntilDone(r);
    issue().pulls![0] = { ...issue().pulls![0]!, state: 'closed' };
    issue().state = 'closed';
    r.clock.at += 20 * MINUTE; await refreshUntilDone(r);

    const payment = (await (await send(mara, `/api/b/${id}/payment`)).json()) as any;
    expect(payment.payment.state).toBe('owed');
    expect(payment.payment.owed).toMatchObject({ to: QUILL.login, amount: 50 });
    const history = ((await (await send(null, `/api/b/${id}`)).json()) as any).bounty.history.map((line: any) => line.event);
    expect(history).toContain(`accepted: pull request #41`);
    expect(history).not.toContain('closed without a merge');
    expect(((await (await send(mara, '/api/me')).json()) as any).you_owe).toEqual([expect.objectContaining({ id, to: QUILL.login, amount: 50 })]);
  });
});
