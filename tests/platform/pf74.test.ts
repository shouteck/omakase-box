// PF74: payment and GitHub reading fixes, on the real routes, refresh and settle run, against both stand-ins.
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { settleCharges } from '../../packages/box-platform/src/charge.js';
import { refresh } from '../../packages/box-platform/src/refresh.js';
import { type StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { listDirect, MINUTE, NOW, rig, type Rig, refreshUntilDone, SCHEMA } from './support.js';
import { StripeStandin } from './stripe-standin.js';

const ORIGIN = 'https://board.test';
const OWNER = 'example-mara';
const OWNER_ID = 8001;
const SOLVER = 'example-quill';
const SOLVER_ID = 7001;
const REPOSITORY = 'example-org/ledger';
const ID = 'bt-00000000000a';
const after = new Date(NOW + 5 * MINUTE).toISOString();

let r: Rig;
let s: StripeStandin;
let env: Rig['env'];

const issue = (over: Partial<StandinIssue> = {}): StandinIssue => ({
  id: ID, repository: REPOSITORY, number: 1, title: 'Secret title words', task: 'Secret task words.', poster: OWNER, amount: 45, createdAt: new Date(NOW - MINUTE).toISOString(), state: 'closed', closedAt: after,
  pulls: [{ number: 7, author: SOLVER, state: 'closed', merged_at: after, created_at: new Date(NOW).toISOString() }], ...over
});

/** The same issue still open: no closing time. */
const stillOpen = (over: Partial<StandinIssue> = {}): StandinIssue => { const { closedAt: _closed, ...rest } = issue({ ...over, state: 'open' }); return rest; };

async function signIn(github_id: number, login: string): Promise<string> {
  const token = `session-${github_id}`;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  await env.DB.prepare('INSERT OR REPLACE INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)').bind([...digest].map(byte => byte.toString(16).padStart(2, '0')).join(''), github_id, login, NOW + 90 * 24 * 60 * MINUTE).run();
  return token;
}
const headers = (token: string | null): Record<string, string> => ({ origin: ORIGIN, 'content-type': 'application/json', ...(token === null ? {} : { cookie: `__Host-board_session=${token}` }) });
const post = async (path: string, token: string | null, body: unknown = {}) => {
  const response = await handle(new Request(`${ORIGIN}${path}`, { method: 'POST', headers: headers(token), body: JSON.stringify(body) }), env);
  return { status: response.status, body: await response.json() as any };
};
const get = async (path: string, token: string | null = null) => {
  const response = await handle(new Request(`${ORIGIN}${path}`, { headers: headers(token) }), env);
  return { status: response.status, text: await response.text() };
};
const chargeRow = (id = ID) => env.DB.prepare('SELECT state, amount, account_id, at FROM charges WHERE bounty_id = ?').bind(id).first<{ state: string; amount: number; account_id: string; at: number }>();
const stateOf = async (id = ID) => (await chargeRow(id))?.state ?? null;
const bountyRow = (id = ID) => env.DB.prepare('SELECT * FROM bounties WHERE id = ?').bind(id).first<Record<string, any>>();
const metaOf = async (key: string) => (await env.DB.prepare('SELECT value FROM meta WHERE key = ?').bind(key).first<{ value: string }>())?.value ?? null;

async function cardSaved(token: string): Promise<void> {
  expect((await post('/api/me/card', token)).status).toBe(200);
  s.sessionCustomer = (await env.DB.prepare('SELECT customer_id FROM pay_settings WHERE github_id = ?').bind(OWNER_ID).first<{ customer_id: string }>())!.customer_id;
  expect((await post('/api/me/card/saved', token, { session: 'cs_test_1', maximum: 100 })).status).toBe(200);
}
async function ownerOn(): Promise<string> {
  const token = await signIn(OWNER_ID, OWNER);
  await cardSaved(token);
  expect((await post('/api/me/pay', token, { automatic: true, maximum: 100 })).status).toBe(200);
  return token;
}
async function solverReady(): Promise<string> {
  const token = await signIn(SOLVER_ID, SOLVER);
  expect((await post('/api/me/stripe/connect', token, { country: 'US' })).status).toBe(200);
  const { account_id } = (await env.DB.prepare('SELECT account_id FROM stripe_accounts WHERE github_id = ?').bind(SOLVER_ID).first<{ account_id: string }>())!;
  s.accounts.get(account_id)!.charges_enabled = true;
  await post('/api/me/stripe/read', token);
  return account_id;
}
/** Listed while open, then merged: the merge is read after the owner's settings are in place. */
async function merged(...issues: StandinIssue[]): Promise<void> {
  r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
  const closed = issues.length === 0 ? [issue()] : issues;
  r.standin.issues = closed.map(one => ({ ...one, state: 'open' as const, closedAt: undefined, pulls: one.pulls?.map(pull => ({ ...pull, state: 'open' as const, merged_at: undefined })) }) as unknown as StandinIssue);
  r.clock.at = NOW - 20 * MINUTE;
  await refreshUntilDone(r);
  r.standin.issues = closed;
  r.clock.at = NOW + 10 * MINUTE;
  await refreshUntilDone(r);
}
/** The next hour's search and reads. */
async function nextRead(): Promise<void> {
  r.clock.at += 90 * MINUTE;
  await refreshUntilDone(r);
}

beforeEach(async () => {
  r = await rig();
  s = new StripeStandin();
  r.standin.accountIds.set(OWNER, OWNER_ID);
  env = { ...r.env, STRIPE_SECRET_KEY: 'standin-key', STRIPE_API: await s.start(), STRIPE_WEBHOOK_SECRET: 'standin-webhook-word' };
});
afterEach(async () => { await s.stop(); await r.close(); });

const migration = (name: string) => readFileSync(fileURLToPath(new URL(`../../packages/box-platform/migrations/${name}`, import.meta.url)), 'utf8');

describe('the migration files', () => {
  /** The schema as it was before PF74: no gone_at column and no record of these files. */
  const before = () => {
    const db = new DatabaseSync(':memory:');
    db.exec(readFileSync(SCHEMA, 'utf8').replace(', gone_at TEXT);', ');').replace(/,\n  \('pf74[^\n]*\)(?=[,;])/g, ''));
    return db;
  };
  const all = (db: DatabaseSync, sql: string) => db.prepare(sql).all().map(row => ({ ...row }));

  it('pf74.sql turns automatic payment off only without a saved card, keeps the maximum, and runs twice', () => {
    const db = before();
    db.exec(`INSERT INTO automatic_payment (github_id, maximum, on_at) VALUES (1, 50, 'then'), (2, 60, 'then'), (3, 70, 'then');
      INSERT INTO pay_settings (github_id, customer_id, payment_method) VALUES (2, 'cus_2', 'pm_2'), (3, 'cus_3', NULL);
      INSERT INTO charges (bounty_id, state, provider, at) VALUES ('a', 'choose-rail', NULL, 1), ('b', 'declined', 'paypal', 1), ('c', 'paid', 'paypal', 1), ('d', 'declined', NULL, 1);`);
    db.exec(migration('pf74-gone.sql'));
    db.exec(migration('pf74.sql'));
    db.exec(migration('pf74.sql'));
    expect(all(db, 'SELECT github_id, maximum, on_at FROM automatic_payment ORDER BY 1')).toEqual([{ github_id: 1, maximum: 50, on_at: null }, { github_id: 2, maximum: 60, on_at: 'then' }, { github_id: 3, maximum: 70, on_at: null }]);
    expect(all(db, `SELECT key, value FROM meta WHERE key LIKE 'merge_payment_off/%' ORDER BY 1`)).toEqual([{ key: 'merge_payment_off/a', value: 'former-rule' }, { key: 'merge_payment_off/b', value: 'former-rule' }]);
    expect(() => db.exec(migration('pf74-gone.sql'))).toThrow(/duplicate column/);
  });

  it('pf74.sql drops a record commit stored without a type once, only on a bounty not paid, and reads it again', () => {
    const db = before();
    db.exec(`INSERT INTO bounties (id, repository, issue_number, title, task, poster, issue_state, amount, created_at, work_commit, seen_at, events_read_at)
      VALUES ('a', 'o/r', 1, 't', 't', 'p', 'open', 5, 'now', 'c', 0, 99), ('b', 'o/r', 2, 't', 't', 'p', 'open', 5, 'now', 'c', 0, 99);
      INSERT INTO events (bounty_id, sha, type) VALUES ('a', 's1', NULL), ('b', 's2', NULL);
      INSERT INTO charges (bounty_id, state, at) VALUES ('b', 'paid', 1);`);
    db.exec(migration('pf74-gone.sql'));
    db.exec(migration('pf74.sql'));
    expect(all(db, 'SELECT bounty_id FROM events')).toEqual([{ bounty_id: 'b' }]);
    expect(all(db, 'SELECT id, events_read_at FROM bounties ORDER BY 1')).toEqual([{ id: 'a', events_read_at: 0 }, { id: 'b', events_read_at: 99 }]);
    db.exec(`INSERT INTO events (bounty_id, sha, type) VALUES ('a', 's3', NULL)`);
    db.exec(migration('pf74.sql'));
    expect(all(db, `SELECT COUNT(*) AS n FROM events WHERE sha = 's3'`)).toEqual([{ n: 1 }]);
  });
});

describe('the switch and the saved card', () => {
  const onAt = async () => (await env.DB.prepare('SELECT on_at FROM automatic_payment WHERE github_id = ?').bind(OWNER_ID).first<{ on_at: string | null }>())?.on_at ?? null;

  it('saving a card never leaves automatic payment on from before there was one', async () => {
    const token = await signIn(OWNER_ID, OWNER);
    await env.DB.prepare(`INSERT INTO automatic_payment (github_id, maximum, on_at) VALUES (?, 100, 'before')`).bind(OWNER_ID).run();
    await cardSaved(token);
    expect(await onAt()).toBeNull();
  });

  it('removing the card turns the switch off', async () => {
    const token = await ownerOn();
    expect(await onAt()).not.toBeNull();
    expect((await post('/api/me/pay', token, { remove_card: true })).status).toBe(200);
    expect(await onAt()).toBeNull();
  });
});

/** A merge charged while Stripe answers "busy": the claim stays charging with no payment made. */
async function stuck(): Promise<{ account: string; token: string }> {
  const token = await ownerOn();
  const account = await solverReady();
  await merged();
  s.card = 'busy';
  await settleCharges(env).catch(() => {});
  s.card = 'ok';
  expect(await stateOf()).toBe('charging');
  return { account, token };
}
const later = async (minutes: number) => { r.clock.at += minutes * MINUTE; await settleCharges(env); };
const intent = (account: string, status: string) => ({ id: `pi_seen_${status}`, account, amount: 4500, status, metadata: { bounty: ID }, application: 'ca_platform', created: Math.floor(Date.now() / 1000) });

describe('a claim that did not finish is settled from what it holds', () => {
  const removeCard = async (token: string) => expect((await post('/api/me/pay', token, { remove_card: true })).status).toBe(200);

  it('Stripe holds a succeeded payment: paid, though the card is gone', async () => {
    const { account, token } = await stuck();
    await removeCard(token);
    s.intents.push(intent(account, 'succeeded'));
    await later(2);
    expect(await stateOf()).toBe('paid');
  });

  it.each(['processing', 'requires_action', 'requires_confirmation', 'requires_capture'])('a payment %s: stays charging, however long', async status => {
    const { account, token } = await stuck();
    await removeCard(token);
    s.intents.push(intent(account, status));
    await later(60);
    expect(await stateOf()).toBe('charging');
  });

  it('none: held for 15 minutes, then released, and the solver can say they were paid', async () => {
    const { token } = await stuck();
    await removeCard(token);
    await later(10);
    expect(await stateOf()).toBe('charging');
    await later(10);
    expect(await stateOf()).toBe('looked');
    const solver = await signIn(SOLVER_ID, SOLVER);
    expect((await post(`/api/b/${ID}/receipt`, solver, { says: 'received' })).status).toBe(200);
    expect(await env.DB.prepare('SELECT withdrawn FROM paid_clicks WHERE bounty_id = ?').bind(ID).first()).toEqual({ withdrawn: 0 });
  });

  it('released, the owner can pay it with a card again', async () => {
    const { token } = await stuck();
    await removeCard(token);
    await later(20);
    await cardSaved(token);
    expect((await post(`/api/b/${ID}/pay-saved`, token, { amount: 45 })).body.state).toBe('paid');
  });

  it('a list that does not answer is no answer: nothing is released', async () => {
    const { token } = await stuck();
    await removeCard(token);
    s.keyRefused = true;
    r.clock.at += 20 * MINUTE;
    await settleCharges(env).catch(() => {});
    expect(await stateOf()).toBe('charging');
  });
});

describe('a claim that names a payment is asked about it first', () => {
  const named = async (status: string | null) => {
    const held = await stuck();
    const id = 'pi_named';
    if (status !== null) s.intents.push({ ...intent(held.account, status), id });
    await env.DB.prepare('UPDATE charges SET payment_intent = ? WHERE bounty_id = ?').bind(id, ID).run();
    expect((await post('/api/me/pay', held.token, { remove_card: true })).status).toBe(200);
    return held;
  };
  const logged = () => env.DB.prepare(`SELECT COUNT(*) AS n FROM log WHERE reason = 'claimed-payment-not-found'`).first<{ n: number }>().then(found => found!.n);
  const read = () => s.calls.filter(call => call.includes('/v1/payment_intents/pi_named')).length;

  it('succeeded: paid', async () => {
    await named('succeeded');
    await later(20);
    expect(await stateOf()).toBe('paid');
    expect(read()).toBe(1);
  });

  it.each(['processing', 'requires_action', 'requires_confirmation', 'requires_capture'])('%s: stays charging, though the list would not show it', async status => {
    await named(status);
    s.intents.at(-1)!.metadata = {};
    await later(60);
    expect(await stateOf()).toBe('charging');
  });

  it.each(['canceled', 'requires_payment_method'])('%s: took nothing, so the list and the 15 minutes decide', async status => {
    await named(status);
    await later(10);
    expect(await stateOf()).toBe('charging');
    await later(10);
    expect(await stateOf()).toBe('looked');
    expect(read()).toBeGreaterThan(0);
  });

  it('not found: not released, logged once under its own name', async () => {
    await named(null);
    await later(20);
    await later(20);
    expect(await stateOf()).toBe('charging');
    expect(await logged()).toBe(1);
  });

  it.each([400, 500])('a read answered %i: not released, asked again later', async status => {
    await named('canceled');
    s.intentReadStatus = status;
    await later(20);
    expect(await stateOf()).toBe('charging');
    expect(await logged()).toBe(0);
    s.intentReadStatus = null;
    await later(20);
    expect(await stateOf()).toBe('looked');
  });
});

describe('one claim that cannot move holds up nothing', () => {
  it('three such claims and one due bounty: the due one is charged in the first run', async () => {
    await ownerOn();
    const account = await solverReady();
    await merged(...[1, 2, 3, 4].map(n => issue({ id: `bt-0000000000b${n}`, number: n, pulls: [{ number: 10 + n, author: SOLVER, state: 'closed', merged_at: after, created_at: new Date(NOW).toISOString() }] })));
    s.card = 'busy';
    for (let run = 0; run < 3; run += 1) await settleCharges(env).catch(() => {});
    s.card = 'ok';
    // Their card is no longer the one on file: none of the three can be charged again.
    await env.DB.prepare(`UPDATE charges SET payment_method = 'pm_former' WHERE state = 'charging'`).run();
    r.clock.at += 5 * MINUTE;
    await settleCharges(env);
    expect(s.charged(account)).toHaveLength(1);
  });
});

const GONE_TITLE = 'Bounty no longer on GitHub';
const me = async (token: string) => JSON.parse((await get('/api/me', token)).text) as any;

describe('what is owed stays', () => {
  async function owed(): Promise<{ owner: string; solver: string }> {
    const owner = await signIn(OWNER_ID, OWNER);
    const solver = await signIn(SOLVER_ID, SOLVER);
    await merged();
    return { owner, solver };
  }
  const deleted = async () => { r.standin.issues = []; await env.DB.prepare(`UPDATE bounties SET issue_state = 'open', details_read_at = 0 WHERE id = ?`).bind(ID).run(); await nextRead(); };
  const goPrivate = async () => { r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'private' }); await nextRead(); r.clock.at += 24 * 60 * MINUTE; await refreshUntilDone(r); };

  it.each([['the issue is deleted', deleted], ['the repository is private', goPrivate]] as const)('%s: kept without any text, and on the two people\'s pages only', async (_name, happen) => {
    const { owner, solver } = await owed();
    await happen();
    const row = (await bountyRow())!;
    expect(row).toMatchObject({ title: '', task: '', repository: '', issue_author: null, amount: 45, poster: OWNER });
    expect(row.gone_at).not.toBeNull();
    expect(JSON.stringify(row)).not.toMatch(/Secret|example-org/);
    expect((await me(owner)).you_owe).toMatchObject([{ id: ID, title: GONE_TITLE, amount: 45, to: SOLVER, gone: 7 }]);
    expect((await me(solver)).solutions.list).toMatchObject([{ id: ID, title: GONE_TITLE, from: OWNER, reward: 45, stage: 'due', gone: 7 }]);
    expect((await get(`/api/b/${ID}/payment`, owner)).status).toBe(200);
    expect((await get(`/api/b/${ID}/payment`, solver)).status).toBe(200);
  });

  it('no public address shows its id or its people', async () => {
    const { owner } = await owed();
    await goPrivate();
    expect((await bountyRow())!.gone_at).not.toBeNull();
    const paths = ['/api/bounties', '/api/bounties?show=completed', '/api/bounties?query=example', '/api/board', '/api/board?show=completed', '/api/board?query=Secret', '/bounties.json', '/bounties.json?since=start', `/bounties/${ID}.json`, `/api/b/${ID}`, `/api/b/${ID}/payment`, `/b/${ID}.json`, '/sitemap.xml', '/llms.txt', '/api/me'];
    const asked = async (path: string) => { try { return (await get(path)).text; } catch { return ''; } };
    const mcp = async (name: string, args: unknown) => (await (await handle(new Request(`${ORIGIN}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }), env)).text());
    const answers = [...await Promise.all(paths.map(asked)), await mcp('find_bounties', {}), await mcp('get_bounty', { id: ID })];
    for (const [index, text] of answers.entries()) {
      // An answer that says the asked address is not there may repeat what was asked.
      const shown = text.replace(/"(error|asked)":"[^"]*"/g, '');
      expect([index, shown.includes(SOLVER), shown.includes(OWNER), /"id":"bt-00000000000a"/.test(shown), shown.includes('Secret')]).toEqual([index, false, false, false, false]);
    }
    expect((await get(`/api/b/${ID}`, owner)).status).toBe(404);
  });

  it('never charged automatically while gone, and the owner pays it from their page', async () => {
    const owner = await ownerOn();
    const account = await solverReady();
    await merged();
    await deleted();
    await settleCharges(env);
    expect(s.charged(account)).toHaveLength(0);
    expect((await post(`/api/b/${ID}/pay-saved`, owner, { amount: 45 })).body.state).toBe('paid');
    expect(s.charged(account)).toHaveLength(1);
    await nextRead();
    expect(await bountyRow()).toBeNull();
    expect(await stateOf()).toBe('paid');
  });

  it('a claim the owner asked for is not sent again for a bounty that is gone', async () => {
    const owner = await ownerOn();
    const account = await solverReady();
    await merged();
    s.card = 'busy';
    await post(`/api/b/${ID}/pay-saved`, owner, { amount: 45 }).catch(() => {});
    s.card = 'ok';
    expect(await stateOf()).toBe('charging');
    await deleted();
    await settleCharges(env);
    expect(s.charged(account)).toHaveLength(0);
  });

  it('the solver says they were paid: what is left of the row goes', async () => {
    const { solver } = await owed();
    await deleted();
    expect((await post(`/api/b/${ID}/receipt`, solver, { says: 'received' })).status).toBe(200);
    await nextRead();
    expect(await bountyRow()).toBeNull();
  });

  it('the Stripe page returns to Your page', async () => {
    const { owner } = await owed();
    await solverReady();
    await deleted();
    expect((await post(`/api/b/${ID}/pay`, owner)).status).toBe(200);
    expect(s.sent.filter(call => call.path === '/v1/checkout/sessions').at(-1)!.form.get('success_url')).toBe(`${ORIGIN}/me/`);
  });

  it('public again with the same issue: the mark is cleared and the texts come back', async () => {
    await owed();
    await goPrivate();
    r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
    await nextRead();
    expect(await bountyRow()).toMatchObject({ gone_at: null, title: 'Secret title words', repository: REPOSITORY, issue_number: 1, amount: 45 });
  });

  it.each([
    ['the reward lowered under the minimum', issue({ amount: 1 })],
    ['the block removed', issue({ rawBody: 'no block any more' })]
  ])('%s: the page stays with the locked reward, and nothing is charged by itself', async (_name, edited) => {
    await ownerOn();
    const account = await solverReady();
    await merged();
    Object.assign(r.env, { ALLOW_ZERO_FOR_TESTING: '0' });
    r.standin.issues = [edited];
    await env.DB.prepare(`UPDATE bounties SET issue_state = 'open' WHERE id = ?`).bind(ID).run();
    // Out of the search's sight, the issue is read directly.
    await nextRead();
    expect(await bountyRow()).toMatchObject({ gone_at: null, amount: 45, title: 'Secret title words' });
    await settleCharges(env);
    expect(s.charged(account)).toHaveLength(0);
  });

  it.each([['merged only: removed', false], ['accepted: kept', true]] as const)('a listed bounty whose issue is deleted, %s', async (_name, accepted) => {
    r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
    r.standin.issues = [{ ...issue(), plain: true, state: 'open' }];
    const { id } = await listDirect(env, { github_id: OWNER_ID, login: OWNER }, `https://github.com/${REPOSITORY}/issues/1`, 45, NOW);
    for (let run = 0; run < 3; run += 1) await nextRead();
    expect(await env.DB.prepare('SELECT state FROM pull_requests WHERE bounty_id = ?').bind(id).first()).toEqual({ state: 'merged' });
    if (accepted) await env.DB.prepare('INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES (?, 7, ?, 1, ?)').bind(id, 'a'.repeat(40), after).run();
    r.standin.issues = [];
    for (let run = 0; run < 4; run += 1) await nextRead();
    const row = await bountyRow(id);
    if (accepted) expect(row!.gone_at).not.toBeNull();
    else expect(row).toBeNull();
  });

  it('nothing merged or accepted: removed as before', async () => {
    r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
    r.standin.issues = [stillOpen({ pulls: [] })];
    await refreshUntilDone(r);
    r.standin.issues = [];
    await nextRead();
    expect(await bountyRow()).toBeNull();
  });
});

describe('a read that fails is not an answer', () => {
  const recorded = () => env.DB.prepare('SELECT type FROM events WHERE bounty_id = ?').bind(ID).all<{ type: string | null }>().then(found => found.results);

  it.each([403, 422])('an event answered %i is not stored, and is read again', async status => {
    r.standin.contentStatus = status;
    r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
    r.standin.issues = [stillOpen({ pulls: [], events: [{ type: 'posted', at: after }] as unknown as NonNullable<StandinIssue['events']> })];
    await refreshUntilDone(r);
    expect(await recorded()).toEqual([]);
    r.standin.contentStatus = null;
    await nextRead();
    expect(await recorded()).toHaveLength(1);
  });

  it('a list of more than a hundred pull requests is read to its last page, two reads a run', async () => {
    env = { ...env, tickReads: 2 } as Rig['env'];
    Object.assign(r.env, { tickReads: 2 });
    r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
    const pulls = Array.from({ length: 230 }, (_, index) => ({ number: index + 1, author: `solver-${index}`, state: 'closed' as const, created_at: new Date(NOW).toISOString() }));
    r.standin.issues = [stillOpen({ pulls })];
    for (let run = 0; run < 40; run += 1) { r.clock.at += MINUTE; await env.DB.prepare("DELETE FROM meta WHERE key LIKE 'budget_%'").run(); await refresh(r.env); }
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM pull_requests WHERE bounty_id = ?').bind(ID).first()).toEqual({ n: 230 });
    expect(await metaOf(`pulls_pages/${ID}`)).toBeNull();
  });
});

describe('a list of several pages', () => {
  const many = Array.from({ length: 130 }, (_, index) => ({ number: index + 1, author: `solver-${index}`, state: 'closed' as const, created_at: new Date(NOW).toISOString() }));
  const runs = async () => { for (let run = 0; run < 60; run += 1) { r.clock.at += MINUTE; await env.DB.prepare("DELETE FROM meta WHERE key LIKE 'budget_%'").run(); await refresh(r.env); } };
  const held = (id: string) => env.DB.prepare('SELECT COUNT(*) AS n FROM pull_requests WHERE bounty_id = ?').bind(id).first<{ n: number }>().then(found => found!.n);

  it('a page that fails: the whole list gives no answer', async () => {
    Object.assign(r.env, { tickReads: 2 });
    r.standin.failPage = 2;
    r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
    r.standin.issues = [stillOpen({ pulls: many })];
    await runs();
    expect(await held(ID)).toBe(0);
  });

  it('an issue timeline of more than a hundred entries is read to its last page', async () => {
    Object.assign(r.env, { tickReads: 2 });
    r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
    r.standin.issues = [{ ...stillOpen({ pulls: many }), plain: true }];
    const { id } = await listDirect(env, { github_id: OWNER_ID, login: OWNER }, `https://github.com/${REPOSITORY}/issues/1`, 45, NOW);
    await runs();
    expect(await held(id)).toBe(130);
  });
});

describe('a pay comment stopped between its marker and its claim', () => {
  it('nothing is charged by it afterwards, and the owner can still pay', async () => {
    const owner = await signIn(OWNER_ID, OWNER);
    await cardSaved(owner);
    const account = await solverReady();
    const comments = [{ login: OWNER, body: `omakase pay ${ID} $45 to @${SOLVER}`, association: 'OWNER', created_at: new Date(NOW + 6 * MINUTE).toISOString() }];
    await merged();
    const real = r.env.DB;
    let stopped = 0;
    Object.assign(r.env, { DB: { batch: statements => real.batch(statements), prepare: sql => { if (stopped === 0 && sql.startsWith('INSERT INTO charges')) { stopped += 1; throw new Error('stopped'); } return real.prepare(sql); } } satisfies Rig['env']['DB'], STRIPE_SECRET_KEY: env.STRIPE_SECRET_KEY, STRIPE_API: env.STRIPE_API });
    r.standin.issues = [issue({ comments })];
    await nextRead().catch(error => { expect(String(error)).toContain('stopped'); });
    expect(stopped).toBe(1);
    Object.assign(r.env, { DB: real });
    await nextRead();
    await settleCharges(env);
    expect(s.charged(account)).toHaveLength(0);
    expect((await me(owner)).you_owe).toMatchObject([{ id: ID, amount: 45 }]);
    expect((await post(`/api/b/${ID}/pay-saved`, owner, { amount: 45 })).body.state).toBe('paid');
  });
});

describe('the pay page asked for twice', () => {
  it('a stop between making the page and saving it: the next click gets the same page', async () => {
    const owner = await signIn(OWNER_ID, OWNER);
    await solverReady();
    await merged();
    const real = env.DB;
    env = { ...env, DB: { batch: statements => real.batch(statements), prepare: sql => { if (sql.startsWith('UPDATE charges SET payment_intent')) throw new Error('stopped'); return real.prepare(sql); } } };
    await expect(post(`/api/b/${ID}/pay`, owner)).rejects.toThrow('stopped');
    env = { ...env, DB: real };
    r.clock.at += 11 * MINUTE;
    const again = await post(`/api/b/${ID}/pay`, owner);
    expect(again.status).toBe(200);
    expect(again.body.url).toBeDefined();
    expect(s.sessions.size).toBe(1);
  });
});

describe('the former rule, in words', () => {
  const WORDS = 'Not paid automatically: this reward was owed before the current payment rules.';

  it('a marked bounty says why while it is owed, and no longer once it is paid', async () => {
    const owner = await ownerOn();
    await solverReady();
    await merged();
    await env.DB.prepare(`INSERT INTO meta (key, value) VALUES (?, 'former-rule')`).bind(`merge_payment_off/${ID}`).run();
    expect((await get(`/api/b/${ID}`)).text).toContain(WORDS);
    expect((await post(`/api/b/${ID}/pay-saved`, owner, { amount: 45 })).body.state).toBe('paid');
    expect((await get(`/api/b/${ID}`)).text).not.toContain(WORDS);
  });

  it('the poster is not named as the solver before the merge has been read', async () => {
    await merged(issue({ state: 'open', pulls: [{ number: 7, author: SOLVER, state: 'open', created_at: new Date(NOW).toISOString() }] }));
    await env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, amount, at) VALUES (?, 'not-counted', 7, ?, 45, ?)`).bind(ID, SOLVER, NOW).run();
    expect((await get(`/api/b/${ID}`)).text).not.toContain('the solver is the poster');
  });

  it('a row not counted under the former rule is shown as owed with the reason', async () => {
    const owner = await ownerOn();
    await solverReady();
    await merged();
    await env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, amount, at) VALUES (?, 'not-counted', 7, ?, 45, ?)`).bind(ID, SOLVER, NOW).run();
    const view = await get(`/api/b/${ID}`, owner);
    expect(view.text).toContain(WORDS);
    expect(view.text).not.toContain('the solver is the poster');
    expect((await me(owner)).you_owe).toMatchObject([{ id: ID, amount: 45 }]);
  });
});

// S13: the owner's list shows a gone bounty they owe, once, as due, beside their other bounties.
describe('the owner\'s list with a gone bounty owed', () => {
  const OTHER = 'bt-00000000000b';
  const other = () => issue({ id: OTHER, number: 2, title: 'Other words', amount: 20, pulls: [{ number: 8, author: SOLVER, state: 'closed', merged_at: after, created_at: new Date(NOW).toISOString() }] });
  const dueSum = (rows: readonly { stage: string; reward: number }[]) => rows.filter(row => row.stage === 'due').reduce((sum, row) => sum + row.reward, 0);
  /** Only ID's issue is gone: OTHER stays on GitHub. */
  const goneOnly = async () => { r.standin.issues = [other()]; await env.DB.prepare(`UPDATE bounties SET issue_state = 'open', details_read_at = 0 WHERE id = ?`).bind(ID).run(); await nextRead(); };

  it('both are listed, each once, as due; the due sum is the sum of what is owed', async () => {
    const owner = await signIn(OWNER_ID, OWNER);
    await signIn(SOLVER_ID, SOLVER);
    await merged(issue(), other());
    await goneOnly();
    const body = await me(owner);
    expect(body.you_owe).toHaveLength(2);
    const listed = body.bounties.list.filter((row: { id: string }) => row.id === ID || row.id === OTHER);
    expect(listed.map((row: { id: string }) => row.id).sort()).toEqual([ID, OTHER].sort());
    expect(listed.find((row: { id: string }) => row.id === ID)).toMatchObject({ stage: 'due', reward: 45, title: GONE_TITLE, gone: 7, merged: SOLVER, repository: '', issue_number: 0 });
    expect(listed.find((row: { id: string }) => row.id === OTHER)).toMatchObject({ stage: 'due', reward: 20 });
    expect(listed.find((row: { id: string }) => row.id === OTHER).gone).toBeUndefined();
    expect(dueSum(body.bounties.list)).toBe(body.you_owe.reduce((sum: number, row: { amount: number }) => sum + row.amount, 0));
  });

  it('once the gone one is paid it is not in the list; the other one still is, once', async () => {
    const owner = await ownerOn();
    const account = await solverReady();
    await merged(issue(), other());
    await goneOnly();
    expect((await post(`/api/b/${ID}/pay-saved`, owner, { amount: 45 })).body.state).toBe('paid');
    expect(s.charged(account)).toHaveLength(1);
    await nextRead();
    const ids = (await me(owner)).bounties.list.map((row: { id: string }) => row.id);
    expect(ids.filter((id: string) => id === ID)).toHaveLength(0);
    expect(ids.filter((id: string) => id === OTHER)).toHaveLength(1);
  });
});
