// PF68: a bounty posted with the tool whose reward is above its owner's automatic-payment maximum is not listed. Its address
// answers 404 with the same error as any unknown id, plus `not_listed` naming the issue. Every case runs through the search
// (refresh) and through a look (lookNow), since both store an issue.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { listIssue } from '../../packages/box-platform/src/listing.js';
import { lookNow, refresh } from '../../packages/box-platform/src/refresh.js';
import type { StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { settleCharges } from '../../packages/box-platform/src/charge.js';
import { StripeStandin } from './stripe-standin.js';
import { askJson, MINUTE, refreshUntilDone, rig, type Rig } from './support.js';

const ORIGIN = 'http://board.test';
const REPO = 'example-org/ledger';
const OTHER = 'example-org/other';
const OWNER = { github_id: 8001, login: 'example-mara' };
const MISSING = 'bt-000000000fff';
const idOf = (n: number): string => `bt-${n.toString(16).padStart(12, '0')}`;
const at = (minutes: number) => new Date(Date.parse('2026-10-31T12:00:00.000Z') + minutes * MINUTE).toISOString();
async function signIn(who: { github_id: number; login: string }): Promise<string> {
  const token = `session-${who.github_id}`;
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  await r.env.DB.prepare('INSERT OR REPLACE INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)').bind(digest, who.github_id, who.login, Date.parse('2026-10-31T12:00:00.000Z') + 864000000).run();
  return token;
}

const KEYS = "SELECT key FROM meta WHERE key LIKE 'above_maximum/%' ORDER BY key";

let r: Rig;

beforeEach(async () => {
  r = await rig();
  // The real default: the testing allowance for the default maximum is off in this file.
  delete (r.env as unknown as Record<string, unknown>)['DEFAULT_MAXIMUM_FOR_TESTING'];
  for (const name of [REPO, OTHER]) r.standin.repositories.set(name, { visibility: 'public', language: 'TypeScript' });
  r.standin.accountIds.set(OWNER.login, OWNER.github_id);
});
afterEach(async () => { await r.close(); });

/** An open bounty posted with the tool by the owner, at the reward given. */
function post(n: number, amount: number, over: Partial<StandinIssue> = {}): void {
  r.standin.issues.push({ id: idOf(n), repository: REPO, number: n, title: `Task ${n}`, task: `Task ${n}.`, poster: OWNER.login, amount, createdAt: at(-10), ...over });
}
const issueOf = (n: number): StandinIssue => r.standin.issues.find(issue => issue.number === n && issue.repository === REPO)!;

/** The owner's maximum; on false the maximum stays saved and automatic payment is off. */
async function maximum(value: number, on = true): Promise<void> {
  await r.env.DB.prepare(`INSERT INTO automatic_payment (github_id, maximum, on_at) VALUES (?, ?, ?)
    ON CONFLICT (github_id) DO UPDATE SET maximum = excluded.maximum, on_at = excluded.on_at`).bind(OWNER.github_id, value, on ? at(-100) : null).run();
}

/** One read of every held issue, as the owner's bounty is read: by the search, or by a look at this one address. */
async function read(by: 'search' | 'look', n: number, repository = REPO, id = idOf(n)): Promise<void> {
  r.clock.at += 20 * MINUTE;
  if (by === 'search') await refreshUntilDone(r);
  else await lookNow(r.env, repository, n, id, r.clock.at);
}

const listed = async (id: string): Promise<boolean> => (await r.env.DB.prepare('SELECT COUNT(*) AS n FROM bounties WHERE id = ?').bind(id).first<{ n: number }>())!.n === 1;
const amountOf = async (id: string): Promise<number | null> => (await r.env.DB.prepare('SELECT amount FROM bounties WHERE id = ?').bind(id).first<{ amount: number }>())?.amount ?? null;
const keys = async (): Promise<string[]> => (await r.env.DB.prepare(KEYS).all<{ key: string }>()).results.map(row => row.key);
const feedIds = async (): Promise<string[]> => (await askJson(r, handle, '/bounties.json')).body.bounties.map((b: { id: string }) => b.id);
const detail = (n: number) => askJson(r, handle, `/bounties/${idOf(n)}.json`);

describe.each(['search', 'look'] as const)('PF68 through the %s', by => {
  it('1. a reward above the maximum is not listed, and its address says why', async () => {
    await maximum(50);
    post(41, 60);
    await read(by, 41);
    expect(await feedIds()).not.toContain(idOf(41));
    const answer = await detail(41);
    expect(answer.status).toBe(404);
    expect(answer.body.not_listed).toEqual({ reason: 'above-maximum', issues: [`${REPO}#41`] });
    expect(answer.body.error).toBe((await askJson(r, handle, `/bounties/${MISSING}.json`)).body.error);
    expect(await listed(idOf(41))).toBe(false);
    expect(await keys()).toEqual([`above_maximum/${REPO}/${idOf(41)}`]);
  });

  it('2. a reward equal to the maximum is listed', async () => {
    await maximum(50);
    post(42, 50);
    await read(by, 42);
    expect(await feedIds()).toContain(idOf(42));
    const answer = await detail(42);
    expect(answer.status).toBe(200);
    expect(answer.body).not.toHaveProperty('not_listed');
    expect(await keys()).toEqual([]);
  });

  it('3. no maximum, and automatic payment off: the default decides, so 500 is not listed', async () => {
    post(43, 500);
    await read(by, 43);
    expect(await feedIds()).not.toContain(idOf(43));
    await maximum(50, false);
    post(44, 500);
    await read(by, 44);
    expect(await feedIds()).not.toContain(idOf(44));
    expect(await keys()).toHaveLength(2);
  });

  it('4. raising the maximum lists it at the next read, and the key is gone', async () => {
    await maximum(50);
    post(45, 60);
    await read(by, 45);
    expect(await keys()).toHaveLength(1);
    await maximum(100);
    await read(by, 45);
    expect(await feedIds()).toContain(idOf(45));
    expect(await keys()).toEqual([]);
  });

  it('5. lowering the reward to the maximum lists it at the lower reward, and the key is gone', async () => {
    await maximum(50);
    post(46, 60);
    await read(by, 46);
    issueOf(46).amount = 40;
    await read(by, 46);
    expect(await amountOf(idOf(46))).toBe(40);
    expect(await keys()).toEqual([]);
  });

  it('6. a listed bounty stays listed when the maximum falls below it, at the same reward', async () => {
    await maximum(50);
    post(47, 40);
    await read(by, 47);
    expect(await listed(idOf(47))).toBe(true);
    await maximum(20);
    await read(by, 47);
    expect(await listed(idOf(47))).toBe(true);
    expect(await amountOf(idOf(47))).toBe(40);
    expect(await keys()).toEqual([]);
  });

  it('6b. a listed bounty removed, then back under a lower maximum, is listed again at its first reward', async () => {
    await maximum(50);
    post(48, 40);
    await read(by, 48);
    // Removed by a reward under the minimum; the testing allowance is off for this one step.
    const env = r.env as unknown as Record<string, unknown>;
    delete env['ALLOW_ZERO_FOR_TESTING'];
    issueOf(48).amount = 0;
    await read(by, 48);
    expect(await listed(idOf(48))).toBe(false);
    env['ALLOW_ZERO_FOR_TESTING'] = '1';
    issueOf(48).amount = 40;
    await maximum(20);
    await read(by, 48);
    expect(await listed(idOf(48))).toBe(true);
    expect(await amountOf(idOf(48))).toBe(40);
    expect(await keys()).toEqual([]);
  });

  it('7. two passes over an unlisted bounty write its key and its log line once', async () => {
    await maximum(50);
    post(49, 60);
    // A probe on every write to meta: the key may be written by the first pass only.
    await r.env.DB.prepare('CREATE TABLE IF NOT EXISTS probe_meta (key TEXT NOT NULL)').run();
    await r.env.DB.prepare("CREATE TRIGGER IF NOT EXISTS probe_meta_insert AFTER INSERT ON meta BEGIN INSERT INTO probe_meta (key) VALUES (NEW.key); END").run();
    await r.env.DB.prepare("CREATE TRIGGER IF NOT EXISTS probe_meta_update AFTER UPDATE ON meta BEGIN INSERT INTO probe_meta (key) VALUES (NEW.key); END").run();
    await read(by, 49);
    await read(by, 49);
    const writes = await r.env.DB.prepare("SELECT COUNT(*) AS n FROM probe_meta WHERE key LIKE 'above_maximum/%'").first<{ n: number }>();
    expect(writes!.n).toBe(1);
    const lines = await r.env.DB.prepare("SELECT COUNT(*) AS n FROM log WHERE reason = 'reward-above-maximum'").first<{ n: number }>();
    expect(lines!.n).toBe(1);
  });

  it('8. a repository that became private loses its keys', async () => {
    await maximum(50);
    post(50, 60);
    await read(by, 50);
    expect(await keys()).toHaveLength(1);
    r.standin.repositories.set(REPO, { visibility: 'private', language: 'TypeScript' });
    await read(by, 50);
    expect(await keys()).toEqual([]);
  });

  it('9. a copy of a listed bounty id elsewhere, above the maximum, does not touch the real one', async () => {
    await maximum(50);
    post(51, 30);
    await read(by, 51);
    expect(await listed(idOf(51))).toBe(true);
    r.standin.issues.push({ id: idOf(51), repository: OTHER, number: 9, title: 'Copy', task: 'Copy.', poster: OWNER.login, amount: 60, createdAt: at(-5) });
    await read(by, 51, REPO);
    await read(by, 9, OTHER, idOf(51));
    const row = await r.env.DB.prepare('SELECT repository FROM bounties WHERE id = ?').bind(idOf(51)).first<{ repository: string }>();
    expect(row!.repository).toBe(REPO);
    const answer = await detail(51);
    expect(answer.status).toBe(200);
    expect(answer.body).not.toHaveProperty('not_listed');
  });

  it('10. the 404 never carries the maximum or the reward', async () => {
    await maximum(50);
    post(52, 60);
    await read(by, 52);
    const answer = await detail(52);
    expect(answer.status).toBe(404);
    const text = JSON.stringify(answer.body);
    // The reason is named 'above-maximum'; the figures are never there.
    expect(text).not.toMatch(/"(maximum|reward|amount|reward_changed)"/);
    expect(text).not.toMatch(/\b(50|60)\b/);
  });

});

it('11. the 404 lists at most five issues', async () => {
  await maximum(50);
  for (let k = 0; k < 6; k++) {
    const repository = `example-org/copy-${k}`;
    r.standin.repositories.set(repository, { visibility: 'public', language: 'TypeScript' });
    r.standin.issues.push({ id: idOf(53), repository, number: 100 + k, title: 'Copy', task: 'Copy.', poster: OWNER.login, amount: 60, createdAt: at(-5) });
  }
  await read('search', 53);
  const answer = await detail(53);
  expect(answer.status).toBe(404);
  expect(answer.body.not_listed.issues).toHaveLength(5);
});

describe('PF68: the search reads the maximums once a page', () => {
  it('the search reads maximums in one statement per page, not one per issue', async () => {
    await maximum(50);
    for (let n = 60; n < 70; n++) post(n, 60);
    const reads: string[] = [];
    const prepare = r.env.DB.prepare.bind(r.env.DB);
    r.env.DB.prepare = (sql: string) => { if (/FROM automatic_payment .*github_id IN/s.test(sql)) reads.push(sql); return prepare(sql); };
    try {
      await refresh(r.env);
    } finally {
      r.env.DB.prepare = prepare;
    }
    expect(reads).toHaveLength(1);
  });
});

// An import and a prepared bounty are held by the time their issue is read, so the rule leaves them alone: each behaves as it did
// on master, above its author's maximum and listed.
describe('PF68: an import and a prepared bounty are not hidden above the maximum', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('a plain import above the maximum is listed, with its approval, as it is without a maximum', async () => {
    await maximum(50);
    r.standin.issues.push({ id: 'plain-71', plain: true, repository: REPO, number: 71, title: 'Import', task: 'Import.', poster: OWNER.login, amount: 0, createdAt: at(-10), state: 'open', pulls: [] });
    const { id } = await listIssue(r.env, null, `https://github.com/${REPO}/issues/71`, 60, r.clock.at, undefined, true) as { id: string };
    r.standin.issues.at(-1)!.comments = [{ login: OWNER.login, body: `omakase approve ${id} $60`, association: 'OWNER', created_at: new Date(r.clock.at + MINUTE).toISOString() }];
    await read('search', 71, REPO, id);
    expect(await listed(id)).toBe(true);
    expect(await amountOf(id)).toBe(60);
    expect(await feedIds()).toContain(id);
    expect(await keys()).toEqual([]);
  });

  it('a prepared bounty above its author\'s maximum is listed, and its address shows no not_listed', async () => {
    const author = { login: 'example-pike', id: 7200 };
    const commit = 'a'.repeat(40);
    const tree = 'b'.repeat(40);
    const blob = 'c'.repeat(40);
    const head = { sha: commit, commit: { tree: { sha: tree } } };
    const trees = { truncated: false, tree: [{ path: 'src', mode: '040000', type: 'tree', sha: tree }, { path: 'src/parser.ts', mode: '100644', type: 'blob', sha: blob }] };
    const content = { encoding: 'base64', content: Buffer.from('private/\n').toString('base64') };
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation((request, init) => {
      const url = new URL(typeof request === 'string' || request instanceof URL ? request : request.url);
      if (url.origin === new URL(r.env.GITHUB_API).origin) {
        if (url.pathname.startsWith(`/repos/${REPO}/commits/box-bounty`)) return Promise.resolve(Response.json(head));
        if (url.pathname === `/repos/${REPO}/git/trees/${tree}`) return Promise.resolve(Response.json(trees));
        if (url.pathname === `/repos/${REPO}/git/blobs/${blob}`) return Promise.resolve(Response.json(content));
      }
      return realFetch(request, init);
    });
    r.standin.accountIds.set(author.login, author.id);
    await r.env.DB.prepare('INSERT INTO automatic_payment (github_id, maximum, on_at) VALUES (?, 50, ?)').bind(author.id, at(-100)).run();
    const response = await handle(new Request(`${ORIGIN}/api/agents/prepare`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://elsewhere.test' },
      body: JSON.stringify({ repository: REPO, commit, title: 'Fix parser', task: 'Keep the export order.', note: 'Tried a smaller parser.', reward: 60, paths: ['src/parser.ts'] }) }), r.env);
    expect(response.status).toBe(200);
    const prepared = await response.json() as { id: string; issue: { title: string; body: string } };
    r.standin.issues.push({ id: prepared.id, repository: REPO, number: 14, title: prepared.issue.title, task: 'Keep the export order.', poster: author.login, amount: 60,
      createdAt: at(0), rawBody: prepared.issue.body, comments: [], pulls: [] });
    // The import is what holds the bounty; the issue is read after that, as the search would read it.
    const imported = await handle(new Request(`${ORIGIN}/api/agents/import`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://elsewhere.test', cookie: '__Host-board_session=ignored' },
      body: JSON.stringify({ issue: `https://github.com/${REPO}/issues/14`, reward: 60 }) }), r.env);
    expect(imported.status).toBe(200);
    await read('search', 14, REPO, prepared.id);
    expect(await listed(prepared.id)).toBe(true);
    expect(await amountOf(prepared.id)).toBe(60);
    expect(await keys()).toEqual([]);
    const answer = await askJson(r, handle, `/bounties/${prepared.id}.json`);
    expect(answer.body).not.toHaveProperty('not_listed');
  });
});

// PF68, the default: every owner has a maximum per bounty, $1 until they change it. Listing uses it; charging does not.
describe.each(['search', 'look'] as const)('PF68 default through the %s', by => {
  it('1. with no maximum row, 1 is listed and 2 is not, and the address names the issue', async () => {
    post(81, 1); post(82, 2);
    await read(by, 81); await read(by, 82);
    expect(await feedIds()).toContain(idOf(81));
    expect(await feedIds()).not.toContain(idOf(82));
    expect((await detail(82)).body.not_listed).toEqual({ reason: 'above-maximum', issues: [`${REPO}#82`] });
  });

  it('2. with automatic payment off and a maximum of 50, 60 is not listed and 50 is', async () => {
    await maximum(50, false);
    post(83, 60); post(84, 50);
    await read(by, 83); await read(by, 84);
    expect(await feedIds()).not.toContain(idOf(83));
    expect(await feedIds()).toContain(idOf(84));
  });
});

describe('PF68 default: the owner sets it, saves it, and charging is untouched', () => {
  let stripe: StripeStandin;
  let token: string;
  const at2 = (minutes: number) => new Date(Date.parse('2026-10-31T12:00:00.000Z') + minutes * MINUTE).toISOString();
  const send = async (path: string, body: unknown, session: string | null = token) => {
    const response = await handle(new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', ...(session === null ? {} : { cookie: `__Host-board_session=${session}` }) }, body: JSON.stringify(body) }), r.env);
    return { status: response.status, body: await response.json() as any };
  };
  const payPost = (body: unknown) => send('/api/me/pay', body);
  const setupNow = async () => (await get('/api/me', token)).pay.automatic as { state: string; maximum: number; chosen?: boolean };
  const row = async () => r.env.DB.prepare('SELECT maximum, on_at FROM automatic_payment WHERE github_id = ?').bind(OWNER.github_id).first<{ maximum: number | null; on_at: string | null }>();
  const get = async (path: string, session?: string) => (await handle(new Request(`${ORIGIN}${path}`, { headers: session ? { cookie: `__Host-board_session=${session}` } : {} }), r.env)).json() as Promise<any>;

  /** The owner's card is saved through the routes, with the maximum given (or none). */
  async function saveCard(maximum?: number): Promise<{ status: number; body: any }> {
    expect((await send('/api/me/card', {}, token)).status).toBe(200);
    stripe.sessionCustomer = (await r.env.DB.prepare('SELECT customer_id FROM pay_settings WHERE github_id = ?').bind(OWNER.github_id).first<{ customer_id: string }>())!.customer_id;
    return send('/api/me/card/saved', { session: 'cs_test_1', ...(maximum === undefined ? {} : { maximum }) }, token);
  }

  beforeEach(async () => {
    stripe = new StripeStandin();
    Object.assign(r.env, { STRIPE_SECRET_KEY: 'standin', STRIPE_API: await stripe.start() });
    await r.env.DB.prepare(`UPDATE meta SET value = ? WHERE key = 'pf52_deployed_at'`).bind(at2(-1000)).run();
    token = await signIn(OWNER);
  });
  afterEach(async () => { await stripe.stop(); });

  it('3. an owner with no saved method sets 200 on the page; a 150 bounty is then listed, and automatic payment is still off', async () => {
    expect((await payPost({ maximum: 200 })).status).toBe(200);
    expect(await row()).toEqual({ maximum: 200, on_at: null });
    post(85, 150);
    await read('search', 85);
    expect(await feedIds()).toContain(idOf(85));
    expect((await setupNow()).state).toBe('none');
  });

  it('4. saving a maximum while off never turns it on; while on, it stays on with its date', async () => {
    expect((await saveCard(25)).status).toBe(200);
    const on = await row();
    expect(on?.on_at).not.toBeNull();
    expect((await payPost({ maximum: 30 })).status).toBe(200);
    expect(await row()).toEqual({ maximum: 30, on_at: on!.on_at });
    expect((await payPost({ automatic: false })).status).toBe(200);
    expect((await payPost({ maximum: 40 })).status).toBe(200);
    expect(await row()).toEqual({ maximum: 40, on_at: null });
    expect((await setupNow()).state).toBe('off');
  });

  it('5. an owner with a saved card who never chose a maximum is charged nothing for a $1 bounty that merges', async () => {
    await r.env.DB.prepare(`INSERT INTO pay_settings (github_id, customer_id, payment_method, card_label) VALUES (?, 'cus_default', 'pm_default', 'visa ending 1111')`).bind(OWNER.github_id).run();
    await r.env.DB.prepare(`INSERT INTO stripe_accounts (github_id, account_id, ready, ready_at) VALUES (7001, 'acct_solver', 1, ?)`).bind(at2(-60)).run();
    stripe.accounts.set('acct_solver', { charges_enabled: true });
    post(86, 1);
    await read('search', 86);
    const issue = r.standin.issues.find(one => one.number === 86)!;
    Object.assign(issue, { state: 'closed', closedAt: at2(0), pulls: [{ number: 186, author: 'example-quill', state: 'closed', merged_at: at2(0), created_at: at2(-5) }] });
    await read('search', 86);
    await settleCharges(r.env);
    expect(stripe.intents).toEqual([]);
    expect(await r.env.DB.prepare('SELECT COUNT(*) AS n FROM charges').first<{ n: number }>()).toEqual({ n: 0 });
  });

  it('6. after a first card, the last step shows 1 filled in, and saving it turns automatic payment on', async () => {
    expect((await setupNow()).maximum).toBe(1);
    expect((await saveCard(1)).status).toBe(200);
    expect(await row()).toMatchObject({ maximum: 1 });
    expect((await setupNow()).state).toBe('on');
  });

  it('7. {automatic: true} with no saved method is refused, and with no chosen maximum asks for one', async () => {
    expect((await payPost({ automatic: true })).status).toBe(409);
    await r.env.DB.prepare(`INSERT INTO pay_settings (github_id, customer_id, payment_method, card_label) VALUES (?, 'cus_default', 'pm_default', 'visa ending 1111')`).bind(OWNER.github_id).run();
    const asked = await payPost({ automatic: true });
    expect(asked.status).toBe(400);
    expect(await row()).toBeNull();
  });

  it('8. wrangler.toml does not carry the default maximum testing allowance', () => {
    const config = readFileSync(fileURLToPath(new URL('../../packages/box-platform/wrangler.toml', import.meta.url)), 'utf8');
    expect(config).not.toContain('DEFAULT_MAXIMUM_FOR_TESTING');
  });
});
