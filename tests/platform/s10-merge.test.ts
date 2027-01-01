// S10 and P6: what a merge into the bounty branch counts for: nothing by itself. Owed: the poster's accept, and that alone.
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { decide, decidePay, payeeFacts, settleCharges, type ChargeFacts, type Owed } from '../../packages/box-platform/src/charge.js';
import { loadPayments, paymentOf } from '../../packages/box-platform/src/payments.js';
import { commitFor, type StandinIssue, type StandinPull } from '../../packages/box-platform/standin/standin.js';
import { sideState } from '../../packages/box-platform/components/side-state.js';
import { byCommand, MINUTE, NOW, recordByHand, refreshUntilDone, rig, schemaAt, schemaFileAt, type Rig } from './support.js';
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
const facts = async () => (await (await handle(new Request(`https://board.test/api/b/${ID}`), r.env)).json() as any).bounty;

// ---- the rule --------------------------------------------------------------------------------------------------------

type Seed = { number: number; who: typeof SOLVER; authorId?: number | null };
const single = (over: Partial<Seed> = {}): Seed => ({ number: 1, who: SOLVER, ...over });

async function seed(id: string, issueNumber: number, pulls: Seed[], accepted: number | null = null, charging = false) {
  await run('INSERT OR IGNORE INTO repositories (name, default_branch, read_at) VALUES (?, ?, ?)', REPO, 'main', NOW);
  await run(`INSERT INTO bounties (id, repository, issue_number, title, task, poster, poster_id, issue_state, amount, created_at, work_commit) VALUES (?, ?, ?, 't', 't', 'owner', 8001, 'closed', 45, ?, ?)`, id, REPO, issueNumber, at(-10), 'e'.repeat(40));
  if (charging) await run("INSERT INTO charges (bounty_id, state, at) VALUES (?, 'charging', 0)", id);
  for (const one of pulls) {
    await run(`INSERT INTO pull_requests (bounty_id, number, author, author_id, state, opened_at, head_sha) VALUES (?, ?, ?, ?, 'open', ?, ?)`,
      id, one.number, one.who.login, one.authorId === undefined ? one.who.github_id : one.authorId, at(1), 'a'.repeat(40));
  }
  if (accepted !== null) await run('INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES (?, ?, ?, 1, ?)', id, accepted, 'a'.repeat(40), at(20));
}

/** The page and the charge, both from the stored rows. */
async function readings(id: string) {
  const shown = paymentOf((await loadPayments(r.env.DB, 'b.id = ?', id))[0] ?? { id, title: 't', repository: REPO, amount: 45, poster: 'owner', pulls: [], click: null, receipt: null });
  const due = await payeeFacts(r.env, id, true);
  const decision = decide({ amount: 45, poster: 'owner', on_at: at(-1000), card: { payment_method: 'pm_owner', customer: 'cus_owner', limit: 100 }, row: null, ...due } as ChargeFacts, NOW + 30 * MINUTE);
  return { shown, landed: due.landed.map((one: Owed) => one.number), decision };
}

describe('the rule', () => {
  // @guards BD2
  it('for one and two merged pull requests, the page and the charge owe the accepted one and nobody else', async () => {
    await paying();
    const scenarios = [[SOLVER], [SOLVER, OTHER]].flatMap(who => [null, ...who.map((_, index) => index + 1)].map(accepted => ({ who, accepted })));
    let index = 0;
    // With and without a charge under way.
    for (const charging of [false, true]) for (const { who, accepted } of scenarios) {
      const id = `bt-${(++index + 1000).toString(16).padStart(12, '0')}`;
      const name = `${who.length} merged, accepted ${accepted}, charging ${charging}`;
      await seed(id, index + 100, who.map((one, position) => single({ who: one, number: position + 1 })), accepted, charging);
      const { shown, landed } = await readings(id);
      expect(landed, name).toEqual(accepted === null ? [] : [accepted]);
      expect(shown, name).toMatchObject(accepted === null ? { state: 'nothing-owed', owed: null } : { state: 'owed', owed: { to: who[accepted - 1]!.login } });
    }
  }, 120000);

  it.each<[string, Seed[], number | null, string, string]>([
    ['merged, not accepted', [single()], null, 'nothing', 'nothing-owed'],
    ['merged and accepted', [single()], 1, 'charge', 'owed'],
    ['two merged, none accepted', [single(), single({ number: 2, who: OTHER })], null, 'nothing', 'nothing-owed'],
    ['two merged, one accepted', [single(), single({ number: 2, who: OTHER })], 2, 'charge', 'owed']
  ])('%s', async (_name, pulls, accepted, act, state) => {
    await paying();
    await seed(ID, 12, pulls, accepted);
    const { shown, decision } = await readings(ID);
    expect(decision.act).toBe(act);
    expect(shown.state).toBe(state);
  });

  it('an accept dated before the poster turned automatic payment on is never charged', async () => {
    await paying();
    await run('UPDATE automatic_payment SET on_at = ?', at(30));
    await seed(ID, 12, [single()], 1);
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

  /** The poster's accept comment, written now: GitHub moves the issue's updated_at with it, and the search names the issue. */
  async function accept(issue: StandinIssue, number = 41) {
    issue.comments = [byCommand({ ...acceptComment(number), created_at: new Date(r.clock.at).toISOString() })];
    await read(issue);
  }

  it('a merged and accepted solution is paid once', async () => {
    const issue = posted([pull()]);
    await read(issue);
    await accept(issue);
    await settle();
    expect(stripe.charged()).toHaveLength(1);
    expect((await page()).owed?.to).toBe(SOLVER.login);
  });

  it('a second merge after the payment changes nothing about it', async () => {
    const issue = posted([pull()]);
    await read(issue);
    await accept(issue);
    await settle();
    const paid = await charge();
    issue.pulls!.push(pull({ number: 42, author: OTHER.login, merged_at: at(30) }));
    await read(issue);
    await settle();
    expect(stripe.charged()).toHaveLength(1);
    expect(await charge()).toEqual(paid);
    expect(await page()).toMatchObject({ state: 'recorded', owed: { to: SOLVER.login } });
  });

  it('the poster\'s own merged pull request leaves the bounty open and listed', async () => {
    await read(stillOpen([pull({ author: OWNER.login })]));
    expect((await facts()).state).toBe('open');
    expect(await openBoard()).toBe(1);
  });

  it.each(['open', 'closed'] as const)('pushed by hand, then accepted on a %s issue: owed, and paid once', async state => {
    const issue = (state === 'open' ? stillOpen : posted)([pull({ pushed: true })]);
    await read(issue);
    await accept(issue);
    await settle();
    await read(issue);
    await settle();
    expect(stripe.charged()).toHaveLength(1);
    expect(await charge()).toMatchObject({ state: 'paid', pull_number: 41 });
    expect((await facts()).solutions[0].state).toBe('open');
  });

  it.each([
    ['one merged', [pull()]],
    ['several merged', [pull(), pull({ number: 42, author: OTHER.login })]]
  ])('with %s and none accepted, a solver is not offered "I got paid"', async (_name, pulls) => {
    await read(posted(pulls));
    expect(await paymentView(SOLVER)).toMatchObject({ viewer: SOLVER.login, role: 'other', can_answer: false });
    expect(await saysReceived(SOLVER)).toBe(403);
    expect(sideState(await paymentView(OWNER), { poster: OWNER.login, solutions: [], accepted: null, approval: null }, 45, 'open')).toEqual({ kind: 'open', label: 'Reward', sub: 'For the solution that is accepted.' });
  });

  it('by hand, several merged and one accepted: a normal debt the solver can confirm', async () => {
    await run('DELETE FROM automatic_payment');
    await run("INSERT INTO methods (github_id, login, position, kind, value, chain, visibility) VALUES (?, ?, 0, 'wise-email', 'solver@example.com', NULL, 'owner-only')", SOLVER.github_id, SOLVER.login);
    const issue = posted([pull(), pull({ number: 42, author: OTHER.login })]);
    await read(issue);
    expect((await paymentView(OWNER)).payees).toEqual([]);
    expect(await saysReceived(SOLVER)).toBe(403);
    await accept(issue);
    const after = await paymentView(OWNER);
    expect(after).toMatchObject({ payee: SOLVER.login, payment: { state: 'owed', owed: { to: SOLVER.login } } });
    expect(after.payees).toMatchObject([{ login: SOLVER.login, methods: [{ kind: 'wise-email' }] }]);
    expect(await paymentView(SOLVER)).toMatchObject({ role: 'payee', can_answer: true });
    expect(await saysReceived(SOLVER)).toBe(200);
  });

  it('a board that still has the columns pf76.sql drops is read and paid the same way', async () => {
    await r.close();
    r = await rig('standin-read', schemaFileAt('e7aa201e'));
    await r.env.DB.batch(readFileSync(new URL('../../packages/box-platform/migrations/pf78.sql', import.meta.url), 'utf8').replace(/^--.*$/gm, '').split(';').filter(sql => sql.trim()).map(sql => r.env.DB.prepare(sql)));
    await r.env.DB.batch(readFileSync(new URL('../../packages/box-platform/migrations/pf80.sql', import.meta.url), 'utf8').replace(/^--.*$/gm, '').split(';').filter(sql => sql.trim()).map(sql => r.env.DB.prepare(sql)));
    await r.env.DB.batch(readFileSync(new URL('../../packages/box-platform/migrations/pf81.sql', import.meta.url), 'utf8').replace(/^--.*$/gm, '').split(';').filter(sql => sql.trim()).map(sql => r.env.DB.prepare(sql)));
    await r.env.DB.batch(readFileSync(new URL('../../packages/box-platform/migrations/cr1.sql', import.meta.url), 'utf8').replace(/^--.*$/gm, '').split(';').filter(sql => sql.trim()).map(sql => r.env.DB.prepare(sql)));
    await r.env.DB.batch(readFileSync(new URL('../../packages/box-platform/migrations/dk1.sql', import.meta.url), 'utf8').replace(/^--.*$/gm, '').split(';').filter(sql => sql.trim()).map(sql => r.env.DB.prepare(sql)));
    Object.assign(r.env, { STRIPE_SECRET_KEY: 'standin', STRIPE_API: await stripe.start() });
    r.standin.repositories.set(REPO, { visibility: 'public', language: 'TypeScript' });
    for (const who of [OWNER, SOLVER, OTHER]) r.standin.accountIds.set(who.login, who.github_id);
    await run("DELETE FROM pay_settings");
    await run("DELETE FROM automatic_payment");
    await run("DELETE FROM stripe_accounts");
    await paying();
    const issue = posted([pull()]);
    await read(issue);
    await accept(issue);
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
    await run('ALTER TABLE pull_requests ADD COLUMN head_on_default_at_sight INTEGER');
    await run('ALTER TABLE pull_requests ADD COLUMN on_default INTEGER');
    await run('ALTER TABLE pull_requests ADD COLUMN merged_at TEXT');
    await run("DELETE FROM migrations WHERE name = 'pf73.sql'");
    await run('INSERT INTO repositories (name, default_branch, read_at) VALUES (?, ?, ?)', REPO, 'main', NOW);
    for (const [index, entry] of old.entries()) {
      const id = idOf(index);
      const pulls = entry.pulls.map((over, position) => pull({ number: (index + 1) * 100 + position, author: SOLVER.login, ...over, ...(over.number === 42 ? { number: (index + 1) * 100 + 1 } : {}) }));
      r.standin.issues.push(posted(pulls, { id, number: 200 + index }));
      await run(`INSERT INTO bounties (id, repository, issue_number, title, task, poster, poster_id, issue_state, amount, created_at, work_commit) VALUES (?, ?, ?, 't', 't', 'owner', 8001, 'closed', 45, ?, ?)`, id, REPO, 200 + index, at(-10), commitFor(id));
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
      expect(after.find(one => one.bounty_id === row.bounty_id), row.state).toEqual(row);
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
    // The older table needs seen_at; the schema no longer has it.
    const seen = db.prepare("SELECT 1 FROM pragma_table_info('bounties') WHERE name = 'seen_at'").get() === undefined ? ['', ''] : [', seen_at', ', 1'];
    // The read is of the older table, which kept a merge as a state of its own.
    if (db.prepare("SELECT 1 FROM pragma_table_info('pull_requests') WHERE name = 'merged_at'").get() === undefined) db.exec('ALTER TABLE pull_requests ADD COLUMN merged_at TEXT');
    db.exec(`INSERT INTO bounties (id, repository, issue_number, title, task, poster, poster_id, issue_state, amount, created_at, work_commit${seen[0]}) VALUES ('bt-1', 'a/b', 1, 't', 't', 'owner', 8001, 'closed', 45, '2026-01-01', 'c'${seen[1]});
      INSERT INTO pull_requests (bounty_id, number, author, author_id, state, opened_at, merged_at) VALUES ('bt-1', 1, 'owner', 8001, 'merged', '2026-01-01', '2026-01-02')`);
    expect(check()).toEqual([]);
    db.exec(`INSERT INTO pull_requests (bounty_id, number, author, author_id, state, opened_at, merged_at) VALUES ('bt-1', 2, 'solver', 7001, 'merged', '2026-01-01', '2026-01-02')`);
    expect(check()).toEqual([{ bounty: 'bt-1', pull_requests: '2', automatic_payment: 'off', charge_state: null, merge_payment_off: null }]);
    db.exec(`INSERT INTO paid_clicks (bounty_id, by_login, to_login, amount, withdrawn, at) VALUES ('bt-1', 'solver', 'Solver', 45, 0, '2026-01-03')`);
    expect(check()).toEqual([]);
    db.close();
  });
});
