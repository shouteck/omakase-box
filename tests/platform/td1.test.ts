// TD1: the minute run reads a to-do list, and a payment starts right after the accept. Real routes, real reads and the
// real run against the GitHub and Stripe stand-ins.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { recordRefund, settleCharges, startPayment } from '../../packages/box-platform/src/charge.js';
import { freePages } from '../../packages/box-platform/src/free-page.js';
import { settlePayPal } from '../../packages/box-platform/src/paypal-pay.js';
import { refresh } from '../../packages/box-platform/src/refresh.js';
import { removeBounty } from '../../packages/box-platform/src/store.js';
import { fillToDo, PASS_KEY } from '../../packages/box-platform/src/to-do.js';
import type { StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { PayPalStandin } from './paypal-standin.js';
import { StripeStandin } from './stripe-standin.js';
import { byCommand, MINUTE, NOW, refreshUntilDone, rig, schemaFileAt, tellAccepts, type Rig, asSent } from './support.js';

type Comment = NonNullable<StandinIssue['comments']>[number];
type Who = { id: number; login: string };
const ORIGIN = 'https://board.test';
const REPOSITORY = 'example-org/ledger';
const DAY = 86400000;
const HOUR = 3600000;
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();
const idOf = (n: number) => `bt-${String(n).padStart(12, '0')}`;
const sha = (n: number) => n.toString(16).padStart(40, 'a');
const OWNER: Who = { id: 8001, login: 'example-mara' };
const SOLVER: Who = { id: 7001, login: 'example-quill' };

let r: Rig;
let s: StripeStandin;
let env: Rig['env'];

const one = <T>(sql: string, ...values: (string | number)[]) => env.DB.prepare(sql).bind(...values).first<T>();
const all = async <T>(sql: string, ...values: (string | number)[]) => (await env.DB.prepare(sql).bind(...values).all<T>()).results;
const exec = (sql: string, ...values: (string | number | null)[]) => env.DB.prepare(sql).bind(...values).run();
const line = (n: number, what: 'pay' | 'read' | 'refund') => one<{ due_at: number }>('SELECT due_at FROM to_do WHERE bounty_id = ? AND what = ?', idOf(n), what);
const stateOf = async (n: number) => (await one<{ state: string }>('SELECT state FROM charges WHERE bounty_id = ?', idOf(n)))?.state ?? null;
const accepted = async (n: number) => await one('SELECT 1 AS yes FROM acceptances WHERE bounty_id = ?', idOf(n)) !== null;

async function signIn(who: Who): Promise<string> {
  const token = `session-${who.id}`;
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  await exec('INSERT OR REPLACE INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)', digest, who.id, who.login, NOW + DAY * 100);
  return token;
}
const post = async (path: string, token: string, body: unknown = {}) => {
  const response = await handle(new Request(`${ORIGIN}${path}`, { ...asSent(path, body), headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: `__Host-board_session=${token}` } }), env);
  return { status: response.status, body: await response.json() as any };
};
/** A card saved through the route. `method`: what Stripe says was saved. */
async function saveCard(owner: Who, method = 'pm_saved', maximum?: number): Promise<void> {
  const token = await signIn(owner);
  expect((await post('/api/me/card', token)).status).toBe(200);
  s.sessionCustomer = (await one<{ customer_id: string }>('SELECT customer_id FROM pay_settings WHERE github_id = ?', owner.id))!.customer_id;
  s.savedCard = method;
  expect((await post('/api/me/card', token, { session: 'cs_test_1', ...(maximum === undefined ? {} : { maximum }) })).status).toBe(200);
}
/** A saved card, then the switch on. */
async function ownerOn(owner = OWNER, maximum = 45): Promise<void> {
  await saveCard(owner, 'pm_saved', maximum);
  expect((await post('/api/me/payment-settings', await signIn(owner), { automatic: true, maximum })).status).toBe(200);
}
async function solverReady(solver = SOLVER, ready = true): Promise<void> {
  const token = await signIn(solver);
  expect((await post('/api/me/stripe', token, { country: 'US' })).status).toBe(200);
  const { account_id } = (await one<{ account_id: string }>('SELECT account_id FROM stripe_accounts WHERE github_id = ?', solver.id))!;
  s.accounts.get(account_id)!.charges_enabled = ready;
  await post('/api/me/stripe/refresh', token);
}

const issueOf = (n: number) => r.standin.issues.find(entry => entry.number === n)!;
/** An open posted bounty `n` with one open solution, number 100 + n. */
function add(n: number, owner = OWNER, solver = SOLVER, over: Partial<StandinIssue> = {}): void {
  r.standin.accountIds.set(owner.login, owner.id);
  r.standin.accountIds.set(solver.login, solver.id);
  r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
  r.standin.issues.push({ id: idOf(n), repository: REPOSITORY, number: n, title: 'Fix it', task: `Fix it. ${n}`, poster: owner.login, amount: 45, createdAt: at(-30), state: 'open',
    pulls: [{ number: 100 + n, author: solver.login, state: 'open', created_at: at(-20), commits: [sha(100 + n)] }], comments: [], ...over });
}
/** The board reads GitHub. Never pays. */
async function read(after = 20 * MINUTE): Promise<void> { r.clock.at += after; await refreshUntilDone(r); }
/** The poster comments that they accept; GitHub moves the issue's updated_at with it. */
function accept(n: number, id = 500 + n): number {
  const issue = issueOf(n);
  const now = new Date(r.clock.at).toISOString();
  issue.comments!.push(byCommand({ id, login: issue.poster, association: 'OWNER', body: `omakase accept ${idOf(n)} #${100 + n} ${sha(100 + n)}`, created_at: now, updated_at: now } as Comment));
  return id;
}
/** Merged on GitHub and, unless `accepted` is false, accepted by the poster at the same moment. */
function merge(n: number, accepted = true): void {
  const target = issueOf(n).pulls!.find(pull => pull.number === 100 + n)!;
  Object.assign(target, { state: 'closed', merged: true, merged_at: new Date(r.clock.at).toISOString() });
  if (accepted && !issueOf(n).comments!.some(comment => comment.body.startsWith('omakase accept'))) accept(n);
}
/** The minute runs' payment step, over `minutes`. */
async function settle(minutes = 30): Promise<void> {
  for (let passed = 0; passed < minutes; passed += 3) { await settleCharges(env); r.clock.at += 3 * MINUTE; }
}
/** The tool's accepted call. */
const tell = async (n: number, comment: number) => {
  const response = await handle(new Request(`${ORIGIN}/api/bounties/${idOf(n)}/acceptance`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ comment_id: comment }) }), { ...env, GITHUB_TOKEN: 'standin-token' });
  return { status: response.status, body: await response.json() as any };
};
const chargedFor = (n: number) => s.charged().filter(intent => intent.metadata.bounty === idOf(n)).map(intent => intent.amount);

/** Requests to Stripe's payment list wait until released; everything else passes. */
function holdStripe(match = /./) {
  const real = globalThis.fetch;
  let release!: () => void;
  let arrived!: () => void;
  const gate = new Promise<void>(done => { release = done; });
  const reached = new Promise<void>(done => { arrived = done; });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith(env.STRIPE_API!) && match.test(url)) { arrived(); await gate; }
    return real(input, init);
  });
  return { release, reached };
}

beforeEach(async () => {
  r = await rig();
  s = new StripeStandin();
  env = { ...r.env, STRIPE_SECRET_KEY: 'standin-key', STRIPE_API: await s.start() };
  r.clock.at = NOW + MINUTE;
});
afterEach(async () => { vi.restoreAllMocks(); await s.stop(); await r.close(); });

/** An open bounty, listed and read, with everything in place for an accept to be paid. */
async function ready(n = 1): Promise<void> {
  await ownerOn(); await solverReady();
  add(n); await read();
}

// ---- 1: the same bounties, the same amounts ----------------------------------------------------------------------------

/** The conditions of a due charge as the run selected by them before the list, kept here word for word. */
const DUE_BEFORE = `SELECT b.id, b.amount FROM bounties b
  LEFT JOIN automatic_payment auto ON auto.github_id = b.poster_id
  LEFT JOIN pay_settings s ON s.github_id = b.poster_id
  LEFT JOIN charges c ON c.bounty_id = b.id
  WHERE b.gone_at IS NULL AND b.amount > 0 AND s.payment_method IS NOT NULL AND auto.on_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM meta WHERE key = 'merge_payment_off/' || b.id)
    AND EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = b.id AND julianday(a.accepted_at) >= julianday((SELECT value FROM meta WHERE key = 'pf52_deployed_at')))
    AND (c.state IS NULL OR c.state NOT IN ('paid', 'refunded', 'disputed', 'owner-must-authenticate', 'owner-paying', 'solver-not-ready', 'solver-disconnected'))
    AND NOT (c.state = 'charging' AND c.provider IS 'paypal')
    AND (c.at IS NULL OR c.at <= ?)`;

describe('TD1 rule 1: with the list, the same bounties are charged the same amounts', () => {
  const owner = (n: number): Who => ({ id: 8000 + n, login: `example-owner-${n}` });
  const solver = (n: number): Who => ({ id: 7000 + n, login: `example-solver-${n}` });
  /** `due`: what the run charges once everything has happened. */
  const cases = [
    { n: 1, name: 'accepted', due: true },
    { n: 2, name: 'merged', due: true },
    { n: 3, name: 'accepted and merged', due: true },
    { n: 4, name: 'switch off', due: false },
    { n: 5, name: 'merged above the maximum', due: false },
    { n: 6, name: 'solver not ready', due: false },
    { n: 7, name: 'declined, the same card', due: false },
    { n: 8, name: 'declined, a new card', due: true },
    { n: 9, name: 'refunded', due: false },
    { n: 10, name: 'disputed', due: false },
    { n: 11, name: 'paid by hand', due: false },
    { n: 12, name: 'paid by hand, taken back', due: true },
    { n: 13, name: 'two merged', due: false },
    { n: 14, name: 'accepted above the maximum, then the maximum raised', due: false },
    { n: 15, name: 'merged above the maximum, then the maximum raised', due: false }
  ] as const;
  /** The one listed difference: an accepted solution above the maximum of that time no longer comes due when it is raised. */
  const DIFFERENT = idOf(14);

  it('over every situation, against the conditions kept here', async () => {
    for (const { n } of cases) {
      await ownerOn(owner(n), 45);
      await solverReady(solver(n), n !== 6);
      add(n, owner(n), solver(n));
    }
    await read();
    const token = (n: number) => signIn(owner(n));
    // The ones whose situation has a history: merged and tried first, alone.
    for (const n of [7, 8, 9, 10]) merge(n);
    s.card = 'declined';
    for (const n of [7, 8]) { await read(); await startPayment(env, idOf(n)); }
    s.card = 'ok';
    for (const n of [9, 10]) await startPayment(env, idOf(n));
    expect([await stateOf(7), await stateOf(8), await stateOf(9), await stateOf(10)]).toEqual(['declined', 'declined', 'paid', 'paid']);
    const intentOf = async (n: number) => (await one<{ payment_intent: string }>('SELECT payment_intent FROM charges WHERE bounty_id = ?', idOf(n)))!.payment_intent;
    await recordRefund(env, await intentOf(9), null, r.clock.at);
    await exec(`UPDATE charges SET state = 'disputed' WHERE bounty_id = ?`, idOf(10));
    const alreadyCharged = s.charged().length;
    await saveCard(owner(8), 'pm_new');
    expect((await post('/api/me/payment-settings', await token(4), { automatic: false })).status).toBe(200);
    for (const n of [5, 14, 15]) expect((await post('/api/me/payment-settings', await token(n), { maximum: 40 })).status).toBe(200);
    for (const n of [1, 3, 14]) accept(n);
    for (const n of [2, 4, 5, 6, 11, 12, 15]) merge(n);
    merge(3);
    issueOf(13).pulls!.push({ number: 213, author: SOLVER.login, state: 'closed', merged: true, merged_at: new Date(r.clock.at).toISOString(), created_at: at(-10) });
    r.standin.accountIds.set(SOLVER.login, SOLVER.id);
    merge(13, false);
    await read();
    await read();
    for (const n of [11, 12]) expect((await post(`/api/bounties/${idOf(n)}/receipt`, await signIn(solver(n)), { says: 'received' })).status).toBe(200);
    expect((await post(`/api/bounties/${idOf(12)}/receipt`, await signIn(solver(12)), { says: null })).status).toBe(200);
    for (const n of [14, 15]) expect((await post('/api/me/payment-settings', await token(n), { maximum: 100 })).status).toBe(200);
    r.clock.at += 10 * MINUTE;

    // What the conditions of before select, with the marker as it was written then: not for an acceptance without a merge.
    const marker = await one<{ value: string }>('SELECT value FROM meta WHERE key = ?', `merge_payment_off/${DIFFERENT}`);
    expect(marker).toEqual({ value: 'before-setup' });
    await exec('DELETE FROM meta WHERE key = ?', `merge_payment_off/${DIFFERENT}`);
    const before = await all<{ id: string; amount: number }>(DUE_BEFORE, r.clock.at - 5 * MINUTE);
    await exec('INSERT INTO meta (key, value) VALUES (?, ?)', `merge_payment_off/${DIFFERENT}`, marker!.value);

    await settle(120);
    const now = s.charged().slice(alreadyCharged).map(intent => `${intent.metadata.bounty} ${intent.amount}`).sort();
    expect(now).toEqual(cases.filter(entry => entry.due).map(entry => `${idOf(entry.n)} 4500`).sort());
    // Every one charged was selected by the conditions of before, and the only one they would charge that is not is the listed difference.
    const selected = new Map(before.map(row => [row.id, row.amount]));
    for (const entry of cases) if (entry.due) expect(selected.get(idOf(entry.n)), entry.name).toBe(45);
    // Selected and then not charged is the run's own decision, which has not changed: above the maximum (5), the solver not
    // ready (6), the same card (7), paid by hand (11). And the listed difference (14). Two merged and none accepted (13) is not selected.
    expect([...selected.keys()].sort()).toEqual([1, 2, 3, 5, 6, 7, 8, 11, 12, 14].map(idOf).sort());
    expect(await all(`SELECT bounty_id FROM to_do WHERE what = 'pay'`)).toEqual([]);
  });
});

// ---- 2 to 5: the payment after the accept ------------------------------------------------------------------------------

describe('TD1 rules 2 to 5: a payment due after an accept starts at once', () => {
  let deferred: Promise<unknown>[];
  beforeEach(() => { deferred = []; env = { ...env, defer: work => { deferred.push(work); } }; });

  it('rule 2: the answer comes first, the payment follows in the same call with no minute run, once', async () => {
    await ready();
    const comment = accept(1);
    const stripeHeld = holdStripe();
    const answer = await tell(1, comment);
    expect([answer.status, answer.body.bounty.accepted.pull_request]).toEqual([201, 101]);
    expect(chargedFor(1)).toEqual([]);
    expect(deferred).toHaveLength(1);
    stripeHeld.release();
    await Promise.all(deferred);
    expect(chargedFor(1)).toEqual([4500]);
    // A call that records nothing starts nothing.
    r.clock.at += MINUTE;
    expect((await tell(1, comment)).status).toBe(200);
    expect(deferred).toHaveLength(1);
    await settle();
    expect(chargedFor(1)).toEqual([4500]);
    expect(await line(1, 'pay')).toBeNull();
  });

  /** The process stops once a statement holding `words` has run: every statement and every request after it fails. */
  function stopAfter(words: string): () => boolean {
    const db = env.DB;
    let stopped = false;
    const dead = () => { if (stopped) throw new Error('stopped'); };
    const real = new WeakMap<object, ReturnType<typeof db.prepare>>();
    type S = ReturnType<typeof db.prepare>;
    const wrap = (statement: S, sql: string): S => {
      const after = async <T>(work: () => Promise<T>): Promise<T> => { dead(); const out = await work(); if (sql.includes(words)) stopped = true; return out; };
      const wrapped: S = {
        bind: (...values) => wrap(statement.bind(...values), sql),
        all: <T>() => after(() => statement.all<T>()), first: <T>() => after(() => statement.first<T>()), run: () => after(() => statement.run())
      };
      real.set(wrapped, statement);
      sqlOf.set(wrapped, sql);
      return wrapped;
    };
    const sqlOf = new WeakMap<object, string>();
    const stoppable: typeof db = {
      prepare: sql => wrap(db.prepare(sql), sql),
      batch: async statements => { dead(); const out = await db.batch(statements.map(statement => real.get(statement)!)); if (statements.some(statement => sqlOf.get(statement)!.includes(words))) stopped = true; return out; }
    };
    env = { ...env, DB: stoppable };
    const fetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => { if (String(input).startsWith(env.STRIPE_API!)) dead(); return fetch(input, init); });
    return () => stopped;
  }

  it.each([
    ['the acceptance is saved', 'INSERT INTO acceptances'],
    ['the line is taken', `AND what = 'pay' AND due_at = ? RETURNING`],
    ['the claim', `INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, provider`]
  ])('rule 3: the run stops after %s: the next minute runs finish it, and Stripe has one charge', async (_name, words) => {
    await ready();
    const comment = accept(1);
    const whole = env;
    const stopped = stopAfter(words);
    await tell(1, comment).catch(() => undefined);
    await Promise.allSettled(deferred);
    expect(stopped()).toBe(true);
    env = whole; vi.restoreAllMocks(); // A new process.
    expect(await accepted(1)).toBe(true);
    expect(chargedFor(1)).toEqual([]);
    await settle(60);
    expect(chargedFor(1)).toEqual([4500]);
    expect(await stateOf(1)).toBe('paid');
  });

  it('rule 4: the accepted call and the minute run at the same moment make one charge', async () => {
    await ready();
    accept(1);
    await read();
    r.clock.at += MINUTE;
    await Promise.all([startPayment(env, idOf(1)), settleCharges(env), startPayment(env, idOf(1)), settleCharges(env)]);
    await settle();
    expect(chargedFor(1)).toEqual([4500]);
    expect(s.calls.filter(call => call.startsWith('POST /v1/payment_intents '))).toHaveLength(1);
  });

  it('rule 4: the accepted call and a click on the saved card make one charge', async () => {
    await ready();
    const comment = accept(1);
    const stripeHeld = holdStripe();
    await tell(1, comment);
    await stripeHeld.reached;
    const clicked = post(`/api/bounties/${idOf(1)}/payment`, await signIn(OWNER), { method: 'saved_card', reward: 45 });
    stripeHeld.release();
    const answer = await clicked;
    await Promise.all(deferred);
    await settle();
    expect(['coming', 'paid']).toContain(answer.body.state);
    expect(chargedFor(1)).toEqual([4500]);
    expect(s.calls.filter(call => call.startsWith('POST /v1/payment_intents '))).toHaveLength(1);
  });

  /** Neither claim runs until two have been asked: both sides have then read the bounty as unclaimed. */
  function meetAtTheClaim(): void {
    const db = env.DB;
    let asked = 0;
    let meet!: () => void;
    const both = new Promise<void>(done => { meet = done; });
    type S = ReturnType<typeof db.prepare>;
    const held = (statement: S): S => ({ ...statement, bind: (...values) => held(statement.bind(...values)), first: async <T>() => { if (++asked === 2) meet(); await both; return statement.first<T>(); } });
    env = { ...env, DB: { prepare: sql => sql.includes('INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, provider') ? held(db.prepare(sql)) : db.prepare(sql), batch: statements => db.batch(statements) } };
  }

  // @guards BD5
  it('rule 4: the run after the accept and a click that both reach the claim make one charge', async () => {
    await ready();
    accept(1);
    await read();
    const token = await signIn(OWNER);
    meetAtTheClaim();
    const [, clicked] = await Promise.all([startPayment(env, idOf(1)), post(`/api/bounties/${idOf(1)}/payment`, token, { method: 'saved_card', reward: 45 })]);
    expect(['coming', 'paid']).toContain(clicked.body.state);
    expect(chargedFor(1)).toEqual([4500]);
    expect(s.calls.filter(call => call.startsWith('POST /v1/payment_intents '))).toHaveLength(1);
  });

  it('rule 5: Stripe down at the accept: nothing is lost, and it is paid when Stripe is back', async () => {
    await ready();
    const comment = accept(1);
    const fetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => { if (String(input).startsWith(env.STRIPE_API!)) throw new Error('down'); return fetch(input, init); });
    expect((await tell(1, comment)).status).toBe(201);
    await Promise.all(deferred);
    await settle(9);
    expect(await accepted(1)).toBe(true);
    expect(chargedFor(1)).toEqual([]);
    vi.restoreAllMocks();
    await settle(60);
    expect(chargedFor(1)).toEqual([4500]);
  });

  it('a second fact between taking the line and removing it keeps the line: a new card saved while the old one is declined', async () => {
    await ready();
    accept(1);
    await read();
    s.card = 'declined';
    const fetch = globalThis.fetch;
    let saved = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (saved || init?.method !== 'POST' || !String(input).endsWith('/v1/payment_intents')) return fetch(input, init);
      saved = true;
      const answer = await fetch(input, init);
      await saveCard(OWNER, 'pm_new');
      return answer;
    });
    await settleCharges(env);
    expect(await stateOf(1)).toBe('declined');
    expect(await line(1, 'pay')).toEqual({ due_at: r.clock.at });
    s.card = 'ok';
    await settle();
    expect(chargedFor(1)).toEqual([4500]);
  });

  // @guards BD4
  it('an acceptance is never saved without its line', async () => {
    await ready();
    const comment = accept(1);
    await exec(`CREATE TRIGGER no_line BEFORE INSERT ON to_do WHEN NEW.what = 'pay' BEGIN SELECT RAISE(ABORT, 'no line'); END`);
    r.clock.at += 20 * MINUTE;
    await expect(tell(1, comment)).rejects.toThrow('no line');
    expect(await accepted(1)).toBe(false);
    await exec('DROP TRIGGER no_line');
    await read();
    expect(await accepted(1)).toBe(true);
    expect(await line(1, 'pay')).not.toBeNull();
  });
});

describe('TD1 rule 6: the daily pass', () => {
  it('a missing line is added once a day, and paid', async () => {
    await ready();
    accept(1); await read();
    await exec('DELETE FROM to_do');
    await settle();
    expect(chargedFor(1)).toEqual([]);
    r.clock.at += DAY;
    await refresh(env);
    expect(await line(1, 'pay')).toEqual({ due_at: r.clock.at });
    await settle();
    expect(chargedFor(1)).toEqual([4500]);
  });

  it('an unneeded line charges nothing and goes', async () => {
    await ready();
    await exec(`INSERT INTO to_do (bounty_id, what, due_at) VALUES (?, 'pay', 0), ('bt-00000000ffff', 'pay', 0)`, idOf(1));
    await settle(6);
    expect(s.charged()).toEqual([]);
    expect(await all(`SELECT bounty_id FROM to_do WHERE what = 'pay'`)).toEqual([]);
    accept(1); await read(); await settle();
    await exec(`INSERT INTO to_do (bounty_id, what, due_at) VALUES (?, 'pay', 0)`, idOf(1));
    await settle(6);
    expect(chargedFor(1)).toEqual([4500]);
    expect(await line(1, 'pay')).toBeNull();
  });
});

// ---- 8: who the circle asks about --------------------------------------------------------------------------------------

describe('TD1 rule 8: the paces of a read', () => {
  const inCircle = async (n: number) => (await one<{ yes: number }>('SELECT mark IS NOT NULL AS yes FROM bounties WHERE id = ?', idOf(n)))!.yes === 1;
  const changed = async (n: number) => { r.clock.at += MINUTE; return (await handle(new Request(`${ORIGIN}/api/bounties/${idOf(n)}/refresh`, { method: 'POST' }), env)).status; };

  it('open, accepted and closed for at most 30 days are asked about; closed longer is not', async () => {
    await ready(); add(2); add(3, OWNER, SOLVER, { state: 'closed', closedAt: at(-5) }); add(4, OWNER, SOLVER, { state: 'closed', closedAt: new Date(NOW - 31 * DAY).toISOString() });
    await read();
    expect([await inCircle(2), await inCircle(3), await inCircle(4)]).toEqual([true, true, false]);
    accept(1); await read();
    expect([await inCircle(1), await inCircle(2)]).toEqual([true, true]);
    // The 30 days end.
    r.clock.at += 31 * DAY; await refreshUntilDone(r);
    expect(await inCircle(3)).toBe(false);
  });

  it('a bounty reopened after its 30 days is back when the changed call says so', async () => {
    await ready(); issueOf(1).state = 'closed'; issueOf(1).closedAt = new Date(NOW - 31 * DAY).toISOString();
    await read(); await read(); // The first saves the closing, the next round takes it out.
    expect(await inCircle(1)).toBe(false);
    Object.assign(issueOf(1), { state: 'open', closedAt: undefined });
    expect(await changed(1)).toBe(204);
    r.clock.at += MINUTE; await refresh(env);
    expect(await inCircle(1)).toBe(true);
  });

  it('paid: not asked about; a payment taken back, by the solver or by Stripe, brings it back', async () => {
    await ready();
    merge(1); await read();
    expect((await post(`/api/bounties/${idOf(1)}/receipt`, await signIn(SOLVER), { says: 'received' })).status).toBe(200);
    await read(HOUR);
    expect(await inCircle(1)).toBe(false);
    expect((await post(`/api/bounties/${idOf(1)}/receipt`, await signIn(SOLVER), { says: null })).status).toBe(200);
    expect(await inCircle(1)).toBe(true);
    await settle();
    expect(chargedFor(1)).toEqual([4500]);
    await read(HOUR);
    expect(await inCircle(1)).toBe(false);
    await recordRefund(env, (await one<{ payment_intent: string }>('SELECT payment_intent FROM charges'))!.payment_intent, null, r.clock.at);
    expect(await inCircle(1)).toBe(true);
    await refresh(env);
    expect(await inCircle(1)).toBe(true); // Accepted and unpaid.
  });

  it.each([
    ['its issue is deleted', () => { r.standin.issues = []; }, true],
    ['its label is taken off', () => { issueOf(1).unlabelled = true; }, false]
  ])('a paid bounty is not asked about; after the changed call, because %s, it stays paid', async (_name, change, gone) => {
    await ready();
    merge(1); await read(); await settle(); await read(HOUR);
    expect([await stateOf(1), await inCircle(1)]).toEqual(['paid', false]);
    change();
    await read(); await read();
    expect(await one('SELECT 1 AS yes FROM bounties WHERE id = ?', idOf(1))).not.toBeNull();
    expect(await changed(1)).toBe(204);
    expect((await one('SELECT gone_at FROM bounties WHERE id = ?', idOf(1)))!['gone_at'] !== null).toBe(gone);
    expect([await stateOf(1), await inCircle(1)]).toEqual(['paid', false]);
  });
});

// ---- 7: no statement of a minute run reads a whole table ----------------------------------------------------------------

const GROWING = ['bounties', 'pull_requests', 'acceptances', 'charges', 'repositories', 'to_do'];
/** Indexes over only the rows that still need something: reading one through is not reading the table. */
const PARTIAL = /USING (?:COVERING )?INDEX (bounties_gone|bounties_circle)\b/;

/** The names, aliases included, by which a plan may speak of a table that grows. */
function namesIn(sql: string): Set<string> {
  const names = new Set(GROWING);
  for (const match of sql.matchAll(new RegExp(`\\b(?:${GROWING.join('|')})\\b(?:\\s+AS)?\\s+([a-z_]+)\\b`, 'g'))) {
    if (!['WHERE', 'ON', 'SET', 'as'].includes(match[1]!)) names.add(match[1]!);
  }
  return names;
}
async function wholeReads(sql: string, values: readonly (string | number | null)[]): Promise<string[]> {
  const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...values).all<{ detail: string }>();
  const names = namesIn(sql);
  return plan.results.map(row => row.detail).filter(detail => {
    const scanned = /^SCAN (\S+)/.exec(detail)?.[1];
    return scanned !== undefined && names.has(scanned) && !PARTIAL.test(detail);
  });
}

describe('TD1 rule 7: no statement of a minute run reads a whole table that grows', () => {
  it('with 2,000 finished bounties and their payments', { timeout: 60000 }, async () => {
    const paypal = new PayPalStandin();
    Object.assign(env, { PAYPAL_CLIENT_ID: 'standin', PAYPAL_SECRET: 'standin', PAYPAL_API: await paypal.start(), UNLISTED_REPOSITORIES: 'example-org/sandbox', GITHUB_TOKEN: 'standin-token' });
    await ownerOn(); await solverReady();
    for (let n = 1; n <= 10; n++) add(n);
    await read();
    const finished: ReturnType<typeof env.DB.prepare>[] = [];
    for (let n = 1000; n < 3000; n++) {
      const id = idOf(n); const repository = `example-org/done-${n % 200}`;
      finished.push(
        env.DB.prepare(`INSERT OR IGNORE INTO repositories (name, default_branch, read_at, languages) VALUES (?, 'main', ?, '[]')`).bind(repository, r.clock.at),
        env.DB.prepare(`INSERT INTO bounties (id, repository, issue_number, title, task, poster, poster_id, issue_state, closed_at, amount, created_at, work_commit, mark) VALUES (?, ?, ?, 't', 't', ?, ?, 'closed', ?, 45, ?, 'c', NULL)`)
          .bind(id, repository, n, OWNER.login, OWNER.id, at(-5), at(-30)),
        env.DB.prepare(`INSERT INTO pull_requests (bounty_id, number, author, author_id, state, opened_at) VALUES (?, 1, ?, ?, 'open', ?)`).bind(id, SOLVER.login, SOLVER.id, at(-20)),
        env.DB.prepare(`INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES (?, 1, 'c', 1, ?)`).bind(id, at(1)),
        env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_intent, at, provider) VALUES (?, 'paid', 1, ?, 'acct_done', 45, ?, ?, ?)`)
          .bind(id, SOLVER.login, `done_${n}`, r.clock.at, n % 2 === 0 ? 'paypal' : null));
    }
    await env.DB.batch(finished);
    await fillToDo(env.DB, r.clock.at);
    // Something for each step to do: a merge to pay, a stale claim, a page left open at each provider, a refund look due.
    merge(1); accept(2); merge(3);
    await read(MINUTE);
    await exec(`INSERT OR REPLACE INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, at) VALUES (?, 'charging', 103, ?, 'acct_x', 45, 'pm_saved', 0)`, idOf(3), SOLVER.login);
    await exec(`INSERT INTO charges (bounty_id, state, account_id, amount, payment_intent, at, provider) VALUES (?, 'owner-paying', 'a', 45, 'cs_x', 0, NULL), (?, 'owner-paying', 'a', 45, 'ORDER', ?, 'paypal')`, idOf(4), idOf(5), r.clock.at - 2 * MINUTE);
    await exec(`UPDATE to_do SET due_at = 0 WHERE what = 'refund' AND bounty_id = ?`, idOf(1000));

    const seen = new Map<string, readonly (string | number | null)[]>();
    const db = env.DB;
    const record = (sql: string, statement: ReturnType<typeof db.prepare>): ReturnType<typeof db.prepare> => ({
      ...statement, bind: (...values) => { seen.set(sql, values); return statement.bind(...values); },
      all: <T>() => { if (!seen.has(sql)) seen.set(sql, []); return statement.all<T>(); },
      first: <T>() => { if (!seen.has(sql)) seen.set(sql, []); return statement.first<T>(); },
      run: () => { if (!seen.has(sql)) seen.set(sql, []); return statement.run(); }
    });
    env = { ...env, DB: { prepare: sql => record(sql, db.prepare(sql)), batch: statements => db.batch(statements) } };
    // Bound statements are the database's own, so a batch takes them as they are.
    const minute = async () => { await refresh(env).catch(() => undefined); for (const step of [settleCharges, settlePayPal, freePages]) await step(env).catch(() => undefined); };
    r.clock.at += MINUTE; await minute();
    r.clock.at += MINUTE; await minute();
    env = { ...env, DB: db };

    // The pass ran before, so none of its statements is among these.
    expect((await one<{ value: string }>('SELECT value FROM meta WHERE key = ?', PASS_KEY))!.value).not.toBe(String(r.clock.at));
    for (const words of ['gone_at IS NOT NULL', 'FROM repositories WHERE read_at', 'INDEXED BY bounties_circle', `t.what = 'pay'`, `t.what = 'refund'`,
      `c.state = 'charging'`, `c.state IN ('owner-paying'`, `state = 'owner-paying' AND provider = 'paypal'`, 'page_looked', 'repository = ?']) {
      expect([...seen.keys()].some(sql => sql.includes(words)), words).toBe(true);
    }
    const found: string[] = [];
    for (const [sql, values] of seen) for (const detail of await wholeReads(sql, values)) found.push(`${detail}: ${sql.replace(/\s+/g, ' ').slice(0, 160)}`);
    expect(found).toEqual([]);
    // The check sees a whole read when there is one.
    expect(await wholeReads('SELECT id FROM bounties b WHERE b.title = ?', ['x'])).toHaveLength(1);
    await paypal.stop();
  });
});

// ---- 9: the migration --------------------------------------------------------------------------------------------------

describe('TD1 rule 9: a database from before the list', () => {
  const migration = readFileSync(new URL('../../packages/box-platform/migrations/pf78.sql', import.meta.url), 'utf8').replace(/^--.*$/gm, '').split(';').filter(sql => sql.trim());
  const apply = () => env.DB.batch(migration.map(sql => env.DB.prepare(sql)));
  const lines = () => all<{ bounty_id: string; what: string; due_at: number }>('SELECT bounty_id, what, due_at FROM to_do ORDER BY bounty_id, what');

  it('the migration and one run give the right list, and a second time changes nothing', async () => {
    await r.close();
    r = await rig(undefined, schemaFileAt('78c6c1c069f755ce5424701fd987a22e4dc3c4cb'));
    env = { ...r.env, STRIPE_SECRET_KEY: 'standin-key', STRIPE_API: env.STRIPE_API! };
    const read = NOW - 10 * MINUTE;
    await exec(`INSERT INTO pay_settings (github_id, customer_id, payment_method) VALUES (8001, 'cus', 'pm')`);
    await exec(`INSERT INTO automatic_payment (github_id, maximum, on_at) VALUES (8001, 100, ?)`, at(-100));
    const bounty = (n: number, state: string, closed: string | null) => exec(`INSERT INTO bounties (id, repository, issue_number, title, task, poster, poster_id, issue_state, closed_at, amount, created_at, work_commit, seen_at, details_read_at)
      VALUES (?, 'example-org/ledger', ?, 't', 't', 'example-mara', 8001, ?, ?, 45, ?, 'c', ?, ?)`, idOf(n), n, state, closed, at(-200), NOW, read);
    const merged = async (n: number) => {
      await exec(`INSERT INTO pull_requests (bounty_id, number, author, author_id, state, opened_at) VALUES (?, 1, 'example-quill', 7001, 'open', ?)`, idOf(n), at(1));
      await exec(`INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES (?, 1, 'c', 1, ?)`, idOf(n), at(2));
    };
    await bounty(1, 'open', null);                                    // open
    await bounty(2, 'closed', at(-5)); await merged(2);              // owed
    await bounty(3, 'closed', at(-5)); await merged(3);              // paid by PayPal
    await exec(`INSERT INTO charges (bounty_id, state, amount, payment_intent, at, provider) VALUES (?, 'paid', 45, 'CAPTURE', ?, 'paypal')`, idOf(3), NOW - DAY * 3);
    await bounty(4, 'closed', at(-5));                                // closed with nothing
    await bounty(5, 'closed', new Date(NOW - 40 * DAY).toISOString()); // closed long ago

    await apply();
    await env.DB.batch(readFileSync(new URL('../../packages/box-platform/migrations/cr1.sql', import.meta.url), 'utf8').replace(/^--.*$/gm, '').split(';').filter(sql => sql.trim()).map(sql => env.DB.prepare(sql)));
    r.standin.rateLimitAfter = 0; // The run's pass, with GitHub not answering: the list as filled.
    r.clock.at = NOW;
    expect((await refresh(env)).state).toBe('github-unavailable');
    const filled = [
      { bounty_id: idOf(2), what: 'pay', due_at: NOW },
      { bounty_id: idOf(3), what: 'refund', due_at: NOW - DAY * 2 }
    ];
    expect(await lines()).toEqual(filled);
    // Open, owed and lately closed are in the circle; paid and long closed are not.
    expect((await all<{ id: string }>('SELECT id FROM bounties WHERE mark IS NOT NULL ORDER BY id')).map(row => row.id)).toEqual([idOf(1), idOf(2), idOf(4)]);
    await apply();
    await fillToDo(env.DB, NOW + MINUTE);
    expect(await lines()).toEqual(filled);
  });

  it('a removed bounty leaves only the look for a refund and the picture to delete', async () => {
    await ready(); accept(1); await read();
    await exec(`INSERT INTO to_do (bounty_id, what, due_at) VALUES (?, 'refund', ?)`, idOf(1), NOW + DAY);
    await exec(`DELETE FROM acceptances`);
    expect(await removeBounty(env.DB, idOf(1))).toBe(true);
    expect((await lines()).map(entry => entry.what)).toEqual(['picture', 'refund']);
  });
});
