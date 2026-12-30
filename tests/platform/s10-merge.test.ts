// S10 and P6: what a merge into the bounty branch counts for. Owed: the poster's accept, or, with none, a merge GitHub made.
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { decide, decidePay, payeeFacts, settleCharges, type ChargeFacts, type Merged } from '../../packages/box-platform/src/charge.js';
import { counts, countsSql } from '../../packages/box-platform/src/merge-counts.js';
import { loadPayments, paymentOf } from '../../packages/box-platform/src/payments.js';
import { commitFor, type StandinIssue, type StandinPull } from '../../packages/box-platform/standin/standin.js';
import { sideState } from '../../packages/box-platform/components/side-state.js';
import { MINUTE, NOW, recordByHand, refreshUntilDone, rig, schemaAt, schemaFileAt, type Rig } from './support.js';
import { StripeStandin } from './stripe-standin.js';

const OWNER = { github_id: 8001, login: 'owner' };
const SOLVER = { github_id: 7001, login: 'solver' };
const OTHER = { github_id: 7002, login: 'other' };
const REPO = 'owner/project';
const ID = 'bt-0000000000a1';
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();
let r: Rig;
let stripe: StripeStandin;

beforeEach(async () => {
  r = await rig('standin-read');
  stripe = new StripeStandin();
  Object.assign(r.env, { STRIPE_SECRET_KEY: 'standin', STRIPE_API: await stripe.start() });
  r.standin.repositories.set(REPO, { visibility: 'public', language: 'TypeScript' });
  for (const who of [OWNER, SOLVER, OTHER]) r.standin.accountIds.set(who.login, who.github_id);
});
afterEach(async () => { await stripe.stop(); await r.close(); });

const run = (sql: string, ...values: (string | number | null)[]) => r.env.DB.prepare(sql).bind(...values).run();
/** A saved card, automatic payment on long ago, and solvers who could be paid before anything merged. */
async function paying() {
  await run("INSERT INTO pay_settings (github_id, customer_id, payment_method) VALUES (?, 'cus_owner', 'pm_owner')", OWNER.github_id);
  await run('INSERT INTO automatic_payment (github_id, maximum, on_at) VALUES (?, 100, ?)', OWNER.github_id, at(-1000));
  for (const who of [OWNER, SOLVER, OTHER]) {
    stripe.accounts.set(`acct_${who.login}`, { charges_enabled: true });
    await run('INSERT INTO stripe_accounts (github_id, account_id, ready, ready_at) VALUES (?, ?, 1, ?)', who.github_id, `acct_${who.login}`, at(-500));
  }
}
const pull = (over: Partial<StandinPull> = {}): StandinPull => ({ number: 41, author: SOLVER.login, state: 'closed', created_at: at(1), merged_at: at(5), ...over });
const posted = (pulls: StandinPull[], over: Partial<StandinIssue> = {}): StandinIssue => ({ id: ID, repository: REPO, number: 12, title: 'Fix it', task: 'Fix it.', poster: OWNER.login, amount: 45, createdAt: at(-10), state: 'closed', closedAt: at(6), pulls, ...over });
/** An issue still open on GitHub. */
function stillOpen(pulls: StandinPull[]): StandinIssue {
  const issue = posted(pulls, { state: 'open' });
  delete issue.closedAt;
  return issue;
}
async function read(issue: StandinIssue) {
  if (!r.standin.issues.includes(issue)) r.standin.issues.push(issue);
  r.clock.at = Math.max(r.clock.at + 20 * MINUTE, NOW + 20 * MINUTE);
  await refreshUntilDone(r);
}
async function settle() { for (let i = 0; i < 3; i++) { r.clock.at += 10 * MINUTE; await settleCharges(r.env); } }
const page = async (id = ID) => paymentOf((await loadPayments(r.env.DB, 'b.id = ?', id))[0]!);
const charge = async () => r.env.DB.prepare('SELECT state, pull_number, solver FROM charges WHERE bounty_id = ?').bind(ID).first<{ state: string; pull_number: number | null; solver: string | null }>();
const row = async (number = 41) => (await r.env.DB.prepare('SELECT pushed FROM pull_requests WHERE bounty_id = ? AND number = ?').bind(ID, number).first<{ pushed: number | null }>())?.pushed;
const facts = async () => (await (await handle(new Request(`https://board.test/api/b/${ID}`), r.env)).json() as any).bounty;

// ---- the rule --------------------------------------------------------------------------------------------------------

type Seed = { number: number; who: typeof SOLVER; pushed: number | null; merged: string; authorId?: number | null };
const single = (over: Partial<Seed> = {}): Seed => ({ number: 1, who: SOLVER, pushed: 0, merged: at(5), ...over });

async function seed(id: string, issueNumber: number, pulls: Seed[], charging = false) {
  await run('INSERT OR IGNORE INTO repositories (name, default_branch, read_at) VALUES (?, ?, ?)', REPO, 'main', NOW);
  await run(`INSERT INTO bounties (id, repository, issue_number, title, task, poster, poster_id, issue_state, amount, created_at, work_commit, seen_at) VALUES (?, ?, ?, 't', 't', 'owner', 8001, 'closed', 45, ?, ?, ?)`, id, REPO, issueNumber, at(-10), 'e'.repeat(40), NOW);
  if (charging) await run("INSERT INTO charges (bounty_id, state, at) VALUES (?, 'charging', 0)", id);
  for (const one of pulls) {
    await run(`INSERT INTO pull_requests (bounty_id, number, author, author_id, state, opened_at, merged_at, head_sha, pushed) VALUES (?, ?, ?, ?, 'merged', ?, ?, ?, ?)`,
      id, one.number, one.who.login, one.authorId === undefined ? one.who.github_id : one.authorId, at(1), one.merged, 'a'.repeat(40), one.pushed);
  }
}

/** The page, the charge and the query, all from the stored rows. */
async function readings(id: string) {
  const shown = paymentOf((await loadPayments(r.env.DB, 'b.id = ?', id))[0]!);
  const due = await payeeFacts(r.env, id, undefined, true);
  const sql = (await r.env.DB.prepare(`SELECT number FROM pull_requests WHERE bounty_id = ? AND ${countsSql()} ORDER BY number`).bind(id).all<{ number: number }>()).results.map(one => one.number);
  const decision = decide({ amount: 45, poster: 'owner', on_at: at(-1000), card: { payment_method: 'pm_owner', customer: 'cus_owner', limit: 100 }, row: null, ...due } as ChargeFacts, NOW + 30 * MINUTE);
  return { shown, landed: due.landed.map((one: Merged) => one.number), sql, decision };
}

describe('the rule', () => {
  // @guards BD2
  it('the function and its SQL twin read the same rows the same way', async () => {
    const authors = [
      { who: SOLVER, authorId: SOLVER.github_id }, { who: SOLVER, authorId: null }, { who: OWNER, authorId: OWNER.github_id },
      { who: { github_id: OWNER.github_id, login: 'renamed' }, authorId: OWNER.github_id }, { who: { github_id: 1, login: 'OWNER' }, authorId: null }
    ];
    const pulls = [0, 1, null].flatMap(pushed => authors.map(author => single({ ...author, pushed }))).map((one, index) => ({ ...one, number: index + 1 }));
    await seed(ID, 12, pulls);
    const byFunction = pulls.filter(one => counts({ author: one.who.login, author_id: one.authorId!, pushed: one.pushed }, 'owner', OWNER.github_id)).map(one => one.number);
    const byQuery = (await r.env.DB.prepare(`SELECT number FROM pull_requests WHERE bounty_id = ? AND ${countsSql()} ORDER BY number`).bind(ID).all<{ number: number }>()).results.map(one => one.number);
    // Merged by GitHub, and not the poster's own: the first two authors with pushed = 0, and nothing else.
    expect(byFunction).toEqual([1, 2]);
    expect(byQuery).toEqual(byFunction);
  });

  it('for one and two merged pull requests, the page, the charge and the query agree', async () => {
    await paying();
    const kinds: Record<string, Partial<Seed>> = { counts: {}, pushed: { pushed: 1 }, unread: { pushed: null }, own: { who: OWNER } };
    const one = (name: string, number: number, who = SOLVER): Seed => single({ number, who, ...kinds[name] });
    const scenarios = Object.keys(kinds).flatMap(first => [{ name: first, pulls: [one(first, 1)] }, ...Object.keys(kinds).map(second => ({ name: `${first}+${second}`, pulls: [one(first, 1), one(second, 2, OTHER)] }))]);
    let charged = 0;
    let index = 0;
    // With and without a charge under way.
    for (const charging of [false, true]) for (const scenario of scenarios) {
      const id = `bt-${(++index + 1000).toString(16).padStart(12, '0')}`;
      const name = `${scenario.name}, charging ${charging}`;
      await seed(id, index + 100, scenario.pulls, charging);
      const { shown, landed, sql, decision } = await readings(id);
      expect(sql, `query and charge: ${name}`).toEqual(landed);
      if (decision.act !== 'charge') continue;
      charged++;
      expect(landed, `never two: ${name}`).toHaveLength(1);
      expect(shown, `page owes the same solver: ${name}`).toMatchObject({ state: 'owed', owed: { to: decision.pull.author } });
      expect(decision.pull.author, `never the poster: ${name}`).not.toBe('owner');
    }
    expect(charged).toBeGreaterThan(0);
  }, 120000);

  it.each<[string, Seed[], string, string]>([
    ['merged by GitHub', [single()], 'charge', 'owed'],
    ['two merged', [single(), single({ number: 2, who: OTHER })], 'settle', 'owner-decides'],
    ['one merged beside one pushed by hand', [single(), single({ number: 2, who: OTHER, pushed: 1 })], 'charge', 'owed'],
    ['one merged beside one not read yet', [single(), single({ number: 2, who: OTHER, pushed: null })], 'charge', 'owed'],
    ['pushed by hand only', [single({ pushed: 1 })], 'nothing', 'nothing-owed'],
    ['the poster\'s own', [single({ who: OWNER })], 'nothing', 'nothing-owed'],
    ['the poster\'s own beside a solver\'s', [single({ who: OWNER }), single({ number: 2 })], 'charge', 'owed']
  ])('%s', async (_name, pulls, act, state) => {
    await paying();
    await seed(ID, 12, pulls);
    const { shown, decision } = await readings(ID);
    expect(decision.act).toBe(act);
    expect(shown.state).toBe(state);
  });

  it('a merge dated before the poster turned automatic payment on is never charged', async () => {
    await paying();
    await run('UPDATE automatic_payment SET on_at = ?', at(10));
    await seed(ID, 12, [single()]);
    await settle();
    expect(stripe.charged()).toHaveLength(0);
    expect((await page()).state).toBe('owed');
  });
});

// ---- the board's own reads -------------------------------------------------------------------------------------------

describe('read from GitHub', () => {
  beforeEach(paying);

  const signedIn = async (who: typeof OWNER) => {
    const token = `session-${who.login}`;
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))].map(byte => byte.toString(16).padStart(2, '0')).join('');
    await run('INSERT OR IGNORE INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)', digest, who.github_id, who.login, NOW + 86400000);
    return { cookie: `__Host-board_session=${token}`, origin: 'https://board.test', 'content-type': 'application/json' };
  };
  const get = async (path: string, who?: typeof OWNER) => await (await handle(new Request(`https://board.test${path}`, { headers: who ? await signedIn(who) : {} }), r.env)).json() as any;
  const paymentView = (who?: typeof OWNER) => get(`/api/b/${ID}/payment`, who);
  const saysReceived = async (who: typeof OWNER) => (await handle(new Request(`https://board.test/api/b/${ID}/receipt`, { method: 'POST', headers: await signedIn(who), body: JSON.stringify({ says: 'received' }) }), r.env)).status;
  const openBoard = async () => (await get('/api/board')).open_total as number;
  const acceptComment = (number: number) => ({ login: OWNER.login, body: `omakase accept ${ID} #${number} ${number.toString(16).padStart(40, 'a')}`, association: 'OWNER', created_at: at(30) });
  const NOTE = '#41 was pushed to the bounty\'s branch by hand, not merged on GitHub. Nothing is owed until the poster accepts it.';

  it('a merge into the bounty branch is paid once, from the list alone', async () => {
    await read(posted([pull()]));
    await settle();
    expect(await row()).toBe(0);
    expect(r.standin.requests.filter(path => path.includes('/compare/') || path.endsWith('/pulls/41'))).toEqual([]);
    expect(stripe.charged()).toHaveLength(1);
    expect((await page()).owed?.to).toBe(SOLVER.login);
  });

  it('a second real merge after the payment changes nothing about it', async () => {
    const issue = posted([pull()]);
    await read(issue);
    await settle();
    const paid = await charge();
    issue.pulls!.push(pull({ number: 42, author: OTHER.login, merged_at: at(30) }));
    await read(issue);
    await settle();
    expect(stripe.charged()).toHaveLength(1);
    expect(await charge()).toEqual(paid);
    expect(await page()).toMatchObject({ state: 'recorded', owed: { to: SOLVER.login } });
  });

  it('pushed by hand: nothing is charged or owed, and the answer, the list, the page and the feed say so', async () => {
    await read(stillOpen([pull({ pushed: true })]));
    await settle();
    expect(await row()).toBe(1);
    expect(stripe.charged()).toHaveLength(0);
    expect(await charge()).toBeNull();
    const shown = await page();
    expect(shown).toMatchObject({ state: 'nothing-owed', owed: null, by_hand: { number: 41, author: SOLVER.login }, note: NOTE });
    expect(decidePay({ amount: 45, poster: OWNER.login, state: null, ...(await payeeFacts(r.env, ID, SOLVER.login)) })).toMatchObject({ act: 'refuse' });
    const bounty = await facts();
    expect(bounty.state).toBe('open');
    expect(bounty.solutions[0].state).toBe('pushed-by-hand');
    expect(await openBoard()).toBe(1);
    const card = { poster: OWNER.login, solutions: [], accepted: null, approval: null };
    for (const who of [OWNER, SOLVER]) {
      expect(sideState(await paymentView(who), card, 45, 'open')).toEqual({ kind: 'open', label: 'Reward', sub: NOTE });
      expect(sideState(await paymentView(who), card, 45, 'closed-none')).toEqual({ kind: 'closed', label: 'Reward', sub: NOTE });
    }
    for (const who of [OTHER, undefined]) {
      expect(sideState(await paymentView(who), card, 45, 'open')).toMatchObject({ kind: 'open', sub: 'For the solution that is accepted.' });
    }
    expect((await get('/api/me', OWNER)).bounties.list[0]).toMatchObject({ stage: 'solutions', by_hand: 41 });
    expect((await get('/api/me', SOLVER)).solutions.list[0]).toMatchObject({ stage: 'progress', note: 'Waiting for owner to accept it.' });
  });

  it('the poster\'s own merged pull request leaves the bounty open and listed', async () => {
    await read(stillOpen([pull({ author: OWNER.login })]));
    expect((await facts()).state).toBe('open');
    expect(await openBoard()).toBe(1);
  });

  it.each(['open', 'closed'] as const)('pushed by hand, then accepted on a %s issue: owed, and paid once', async state => {
    const issue = (state === 'open' ? stillOpen : posted)([pull({ pushed: true })]);
    await read(issue);
    // Written now, as a comment is: GitHub moves the issue's updated_at with it, and the search names the issue.
    issue.comments = [{ ...acceptComment(41), created_at: new Date(r.clock.at).toISOString() }];
    await read(issue);
    await settle();
    await read(issue);
    await settle();
    expect(stripe.charged()).toHaveLength(1);
    expect(await charge()).toMatchObject({ state: 'paid', pull_number: 41 });
    expect((await facts()).solutions[0].state).toBe('merged');
  });

  it.each([
    ['one pushed by hand', [pull({ pushed: true })]],
    ['several merged', [pull(), pull({ number: 42, author: OTHER.login })]]
  ])('with %s, a solver is not offered "I got paid"', async (_name, pulls) => {
    await read(posted(pulls));
    expect(await paymentView(SOLVER)).toMatchObject({ viewer: SOLVER.login, role: 'other', can_answer: false });
    expect(await saysReceived(SOLVER)).toBe(403);
  });

  it('by hand, several merged: accept first, then a normal debt the solver can confirm', async () => {
    await run('DELETE FROM automatic_payment');
    await run("INSERT INTO methods (github_id, login, position, kind, value, chain, visibility) VALUES (?, ?, 0, 'wise-email', 'solver@example.com', NULL, 'owner-only')", SOLVER.github_id, SOLVER.login);
    const issue = posted([pull(), pull({ number: 42, author: OTHER.login })]);
    await read(issue);
    const before = await paymentView(OWNER);
    expect(before.payee).toBeNull();
    expect(before.payees).toHaveLength(2);
    for (const one of before.payees) expect(one.accept).toMatch(new RegExp(`^omakase-box accept ${ID} ${one.number} [0-9a-f]{12}$`));
    // Nobody else is handed a command, and the owner-only way stays hidden until that solver is owed.
    expect((await paymentView(SOLVER)).payees.some((one: any) => 'accept' in one)).toBe(false);
    expect(before.payees[0].methods).toEqual([]);
    expect(await saysReceived(SOLVER)).toBe(403);

    // What the tool posts for that command: the same pull request, the full commit.
    const [, , , number, short] = before.payees[0].accept.split(' ');
    expect(Number(number).toString(16).padStart(40, 'a').startsWith(short)).toBe(true);
    issue.comments = [acceptComment(Number(number))];
    await read(issue);

    const after = await paymentView(OWNER);
    expect(after).toMatchObject({ payee: SOLVER.login, payment: { state: 'owed', owed: { to: SOLVER.login } } });
    expect(after.payees).toMatchObject([{ login: SOLVER.login, methods: [{ kind: 'wise-email' }] }]);
    expect('accept' in after.payees[0]).toBe(false);
    expect(await paymentView(SOLVER)).toMatchObject({ role: 'payee', can_answer: true });
    expect(await saysReceived(SOLVER)).toBe(200);
  });

  it('a board that still has the columns pf76.sql drops is read and paid the same way', async () => {
    await r.close();
    r = await rig('standin-read', schemaFileAt('e7aa201e'));
    await r.env.DB.batch(readFileSync(new URL('../../packages/box-platform/migrations/pf78.sql', import.meta.url), 'utf8').replace(/^--.*$/gm, '').split(';').filter(sql => sql.trim()).map(sql => r.env.DB.prepare(sql)));
    Object.assign(r.env, { STRIPE_SECRET_KEY: 'standin', STRIPE_API: await stripe.start() });
    r.standin.repositories.set(REPO, { visibility: 'public', language: 'TypeScript' });
    for (const who of [OWNER, SOLVER, OTHER]) r.standin.accountIds.set(who.login, who.github_id);
    await run("DELETE FROM pay_settings");
    await run("DELETE FROM automatic_payment");
    await run("DELETE FROM stripe_accounts");
    await paying();
    await read(posted([pull()]));
    await settle();
    expect(stripe.charged()).toHaveLength(1);
  });
});

// ---- the migrations --------------------------------------------------------------------------------------------------

describe('pf73 on a filled database', () => {
  const migration = readFileSync(new URL('../../packages/box-platform/migrations/pf73.sql', import.meta.url), 'utf8').replace(/^--.*$/gm, '');
  type Old = { name: string; pulls: Partial<StandinPull & { who: string }>[]; charge?: string; paidByHand?: boolean };
  // What a board before this rule holds.
  const old: Old[] = [
    { name: 'paid', pulls: [{}], charge: 'paid' },
    { name: 'refunded', pulls: [{}], charge: 'refunded' },
    { name: 'disputed', pulls: [{}], charge: 'disputed' },
    { name: 'owner paying', pulls: [{}], charge: 'owner-paying' },
    { name: 'owner must authenticate', pulls: [{}], charge: 'owner-must-authenticate' },
    { name: 'recorded by hand', pulls: [{}], paidByHand: true },
    { name: 'bounty branch only', pulls: [{}] },
    { name: 'two, left to the owner', pulls: [{}, { number: 42, author: OTHER.login, pushed: true }], charge: 'owner-decides' },
    { name: 'the poster\'s own beside a solver\'s', pulls: [{}, { number: 42, author: OWNER.login }], charge: 'owner-decides' },
    { name: 'picked by the old rule too', pulls: [{}] }
  ];
  const idOf = (index: number) => `bt-${(index + 1).toString(16).padStart(12, 'b')}`;
  const snapshot = async () => (await r.env.DB.prepare('SELECT bounty_id, state, pull_number, solver, account_id, amount, payment_method, payment_intent, provider, origin FROM charges ORDER BY bounty_id').all()).results;

  it('changes no paid, charged or in-flight row, and what was paid reads as it did', async () => {
    await paying();
    await run('ALTER TABLE pull_requests DROP COLUMN pushed');
    await run('ALTER TABLE pull_requests ADD COLUMN head_on_default_at_sight INTEGER');
    await run('ALTER TABLE pull_requests ADD COLUMN on_default INTEGER');
    await run("DELETE FROM migrations WHERE name = 'pf73.sql'");
    await run('INSERT INTO repositories (name, default_branch, read_at) VALUES (?, ?, ?)', REPO, 'main', NOW);
    for (const [index, entry] of old.entries()) {
      const id = idOf(index);
      const pulls = entry.pulls.map((over, position) => pull({ number: (index + 1) * 100 + position, author: SOLVER.login, ...over, ...(over.number === 42 ? { number: (index + 1) * 100 + 1 } : {}) }));
      r.standin.issues.push(posted(pulls, { id, number: 200 + index }));
      await run(`INSERT INTO bounties (id, repository, issue_number, title, task, poster, poster_id, issue_state, amount, created_at, work_commit, seen_at) VALUES (?, ?, ?, 't', 't', 'owner', 8001, 'closed', 45, ?, ?, ?)`, id, REPO, 200 + index, at(-10), commitFor(id), NOW);
      for (const one of pulls) {
        await run(`INSERT INTO pull_requests (bounty_id, number, author, author_id, state, opened_at, merged_at, on_default, head_on_default_at_sight, head_sha) VALUES (?, ?, ?, ?, 'merged', ?, ?, ?, 0, ?)`,
          id, one.number, one.author, r.standin.idOf(one.author), one.created_at, one.merged_at!, entry.name === 'bounty branch only' ? 0 : 1, one.number.toString(16).padStart(40, 'a'));
      }
      if (entry.charge !== undefined) await run(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, payment_intent, at, origin) VALUES (?, ?, ?, 'solver', 'acct_solver', 45, 'pm_owner', 'pi_old', ?, 'merge')`, id, entry.charge, (index + 1) * 100, NOW);
      if (entry.paidByHand) await recordByHand(r.env.DB, id, SOLVER.login, at(8));
    }
    const before = await snapshot();
    await r.env.DB.batch(migration.split(';').filter(sql => sql.trim()).map(sql => r.env.DB.prepare(sql)));
    expect(await snapshot()).toEqual(before);
    r.clock.at = NOW + 200 * MINUTE;
    await refreshUntilDone(r);
    for (let i = 0; i < old.length * 2; i++) { r.clock.at += 10 * MINUTE; await settleCharges(r.env); }

    const after = await snapshot() as { bounty_id: string }[];
    for (const row of before as { bounty_id: string; state: string }[]) {
      if (row.state !== 'owner-decides') expect(after.find(one => one.bounty_id === row.bounty_id), row.state).toEqual(row);
    }
    // What was paid or recorded reads as it did.
    for (const index of [0, 5]) expect((await page(idOf(index))).state, old[index]!.name).toBe('recorded');
  });
});

describe('checks/pf76.sql', () => {
  const read = (name: string) => readFileSync(new URL(`../../packages/box-platform/${name}`, import.meta.url), 'utf8');
  // The live database before this release's first migration, and a board after its last.
  it.each([['before pf71.sql', () => schemaAt('76819494~1')], ['after pf76.sql', () => read('schema.sql')]] as const)('%s: empty on a clean board, and finds a planted row', (_name, schema) => {
    const db = new DatabaseSync(':memory:');
    db.exec(schema());
    const check = () => db.prepare(read('checks/pf76.sql').replace(/^--.*$/gm, '')).all();
    db.exec(`INSERT INTO bounties (id, repository, issue_number, title, task, poster, poster_id, issue_state, amount, created_at, work_commit, seen_at) VALUES ('bt-1', 'a/b', 1, 't', 't', 'owner', 8001, 'closed', 45, '2026-01-01', 'c', 1);
      INSERT INTO pull_requests (bounty_id, number, author, author_id, state, opened_at, merged_at) VALUES ('bt-1', 1, 'owner', 8001, 'merged', '2026-01-01', '2026-01-02')`);
    expect(check()).toEqual([]);
    db.exec(`INSERT INTO pull_requests (bounty_id, number, author, author_id, state, opened_at, merged_at) VALUES ('bt-1', 2, 'solver', 7001, 'merged', '2026-01-01', '2026-01-02')`);
    expect(check()).toEqual([{ bounty: 'bt-1', pull_requests: '2', automatic_payment: 'off', charge_state: null, merge_payment_off: null }]);
    db.exec(`INSERT INTO paid_clicks (bounty_id, by_login, to_login, amount, withdrawn, at) VALUES ('bt-1', 'solver', 'Solver', 45, 0, '2026-01-03')`);
    expect(check()).toEqual([]);
    db.close();
  });
});
