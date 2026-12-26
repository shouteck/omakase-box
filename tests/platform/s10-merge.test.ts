// S10: a merge into the bounty branch counts.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { decide, decidePay, payeeFacts, settleCharges, type ChargeFacts, type Merged } from '../../packages/box-platform/src/charge.js';
import { countMerges, verdictOf, type Verdict } from '../../packages/box-platform/src/merge-counts.js';
import { landedWhere, loadPayments, paymentOf } from '../../packages/box-platform/src/payments.js';
import { dueNeeds } from '../../packages/box-platform/src/needs.js';
import { refresh } from '../../packages/box-platform/src/refresh.js';
import { commitFor, type StandinIssue, type StandinPull } from '../../packages/box-platform/standin/standin.js';
import { sideState } from '../../packages/box-platform/components/side-state.js';
import { MINUTE, NOW, recordByHand, refreshUntilDone, rig, type Rig } from './support.js';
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
const arrived = (when: string) => run("UPDATE meta SET value = ? WHERE key = 'merge_counts_since'", when);
const pull = (over: Partial<StandinPull> = {}): StandinPull => ({ number: 41, author: SOLVER.login, state: 'closed', created_at: at(1), merged_at: at(5), ...over });
const posted = (pulls: StandinPull[], over: Partial<StandinIssue> = {}): StandinIssue => ({ id: ID, repository: REPO, number: 12, title: 'Fix it', task: 'Fix it.', poster: OWNER.login, amount: 45, createdAt: at(-10), state: 'closed', closedAt: at(6), pulls, ...over });
async function read(issue: StandinIssue) {
  if (!r.standin.issues.includes(issue)) r.standin.issues.push(issue);
  r.clock.at = Math.max(r.clock.at + 20 * MINUTE, NOW + 20 * MINUTE);
  await refreshUntilDone(r);
}
async function settle() { for (let i = 0; i < 3; i++) { r.clock.at += 10 * MINUTE; await settleCharges(r.env); } }
const page = async (id = ID) => paymentOf((await loadPayments(r.env.DB, 'b.id = ?', id))[0]!);
const charge = async () => r.env.DB.prepare('SELECT state, pull_number, solver FROM charges WHERE bounty_id = ?').bind(ID).first<{ state: string; pull_number: number | null; solver: string | null }>();
const row = async (number = 41) => r.env.DB.prepare('SELECT pushed, pushed_new, head_on_default_at_sight AS sight FROM pull_requests WHERE bounty_id = ? AND number = ?').bind(ID, number).first<{ pushed: number | null; pushed_new: number | null; sight: number | null }>();
const facts = async () => (await (await handle(new Request(`https://board.test/api/b/${ID}`), r.env)).json() as any).bounty;
const compares = () => r.standin.requests.filter(path => path.includes(`/compare/${commitFor(ID)}...`)).length;

// ---- the table -------------------------------------------------------------------------------------------------------

const PUSHED = [0, 1, null] as const;
const NEW = [1, 0, 2, null] as const;
const SIGHT = [0, 1, null] as const;
/** The rule, written out. */
function expected(pushed: number | null, fresh: number | null, sight: number | null): Verdict {
  if (sight === 1) return 'never';
  if (pushed === 0) return 'counts';
  if (pushed === null) return 'unknown';
  if (fresh === 0) return 'never';
  if (fresh === null) return 'unknown';
  if (fresh === 2) return 'decides';
  return sight === 0 ? 'counts' : 'decides';
}
type Seed = { number: number; who: typeof SOLVER; pushed: number | null; fresh: number | null; sight: number | null; onDefault: number; merged: string };
const seeds: Seed[] = PUSHED.flatMap(pushed => NEW.flatMap(fresh => SIGHT.map(sight => ({ number: 1, who: SOLVER, pushed, fresh, sight, onDefault: 0, merged: at(5) }))));

async function seed(id: string, issueNumber: number, pulls: Seed[], approvedAt: string | null = null, charging = false) {
  await run('INSERT OR IGNORE INTO repositories (name, default_branch, read_at) VALUES (?, ?, ?)', REPO, 'main', NOW);
  await run(`INSERT INTO bounties (id, repository, issue_number, title, task, poster, poster_id, issue_state, amount, created_at, work_commit, seen_at) VALUES (?, ?, ?, 't', 't', 'owner', 8001, 'closed', 45, ?, ?, ?)`, id, REPO, issueNumber, at(-10), 'e'.repeat(40), NOW);
  if (approvedAt !== null) await run("UPDATE bounties SET approval = 'comment', approval_at = ?, approved_amount = amount WHERE id = ?", approvedAt, id);
  if (charging) await run("INSERT INTO charges (bounty_id, state, at) VALUES (?, 'charging', 0)", id);
  for (const one of pulls) {
    await run(`INSERT INTO pull_requests (bounty_id, number, author, author_id, state, opened_at, merged_at, on_default, head_on_default_at_sight, head_sha, pushed, pushed_new) VALUES (?, ?, ?, ?, 'merged', ?, ?, ?, ?, ?, ?, ?)`,
      id, one.number, one.who.login, one.who.github_id, at(1), one.merged, one.onDefault, one.sight, 'a'.repeat(40), one.pushed, one.fresh);
  }
}

/** The page, the charge and the query, all from the stored rows. */
async function readings(id: string) {
  const shown = paymentOf((await loadPayments(r.env.DB, 'b.id = ?', id))[0]!);
  const due = await payeeFacts(r.env, id, undefined, true);
  const sql = (await r.env.DB.prepare(`SELECT number FROM pull_requests WHERE bounty_id = ? AND ${landedWhere()} ORDER BY number`).bind(id).all<{ number: number }>()).results.map(one => one.number);
  const decision = decide({ amount: 45, poster: 'owner', on_at: at(-1000), card: { payment_method: 'pm_owner', customer: 'cus_owner', limit: 100 }, row: null, ...due } as ChargeFacts, NOW + 30 * MINUTE);
  const commented = await r.env.DB.prepare('SELECT 1 FROM bounties WHERE id = ? AND approval IS NOT NULL').bind(id).first() !== null;
  return { shown, landed: due.landed.map((one: Merged) => one.number), sql, decision: commented ? decide({ amount: 45, poster: 'owner', on_at: at(-1000), card: { payment_method: 'pm_owner', customer: 'cus_owner', limit: 100 }, row: null, commented, ...due } as ChargeFacts, NOW + 30 * MINUTE) : decision };
}

describe('the rule, as a table', () => {
  it.each(seeds)('row $pushed / $fresh / $sight', async ({ pushed, fresh, sight }) => {
    expect(verdictOf({ pushed, pushed_new: fresh, head_on_default_at_sight: sight })).toBe(expected(pushed, fresh, sight));
  });

  it('for one and two merged pull requests, the page, the charge and the query agree', async () => {
    await paying();
    await arrived(at(0));
    // One representative row for each verdict, alone and in pairs, plus the poster's own and rows from before the rule.
    const kinds: Record<string, Partial<Seed>> = {
      counts: { pushed: 0 }, decides: { pushed: 1, fresh: 1, sight: null }, unknown: { pushed: null }, never: { pushed: 1, fresh: 0 },
      own: { pushed: 0, who: OWNER }, oldOnDefault: { pushed: 0, merged: at(-5), onDefault: 1 }, oldBranchOnly: { pushed: 0, merged: at(-5) }, oldHeadOnDefault: { pushed: 1, fresh: 1, sight: null, merged: at(-5), onDefault: 1 }
    };
    const one = (name: string, number: number, who = SOLVER): Seed => ({ number, who, pushed: null, fresh: null, sight: null, onDefault: 0, merged: at(5), ...kinds[name] });
    const scenarios = [
      ...seeds.map((entry, index) => ({ name: `single ${index}`, pulls: [entry] })),
      ...Object.keys(kinds).flatMap(first => [{ name: first, pulls: [one(first, 1)] }, ...Object.keys(kinds).map(second => ({ name: `${first}+${second}`, pulls: [one(first, 1), one(second, 2, OTHER)] }))])
    ];
    // Posted by the tool alone, or approved by a comment before, between or after these merges; with and without a charge under way.
    let charged = 0;
    let index = 0;
    for (const approvedAt of [null, at(-20), at(0), at(10)]) for (const charging of [false, true]) for (const scenario of scenarios) {
      const id = `bt-${(++index + 1000).toString(16).padStart(12, '0')}`;
      const name = `${scenario.name}, approved ${approvedAt}, charging ${charging}`;
      await seed(id, index + 100, scenario.pulls, approvedAt, charging);
      const { shown, landed, sql, decision } = await readings(id);
      // The query does not know of approval times; without one it is the charge's own set.
      if (approvedAt === null) expect(sql, `query and charge: ${name}`).toEqual(landed);
      if (decision.act !== 'charge') continue;
      charged++;
      expect(landed, `never two: ${name}`).toHaveLength(1);
      expect(shown, `page owes the same solver: ${name}`).toMatchObject({ state: 'owed', owed: { to: decision.pull.author } });
      expect(decision.pull.author, `never the poster: ${name}`).not.toBe('owner');
      // Merged before the rule arrived: the older rule, approval time included, picks exactly this one.
      if (Date.parse(decision.pull.merged_at) < Date.parse(at(0))) {
        const older = scenario.pulls.filter(one => one.onDefault === 1 && one.sight !== 1 && (approvedAt === null || (Date.parse(one.merged) > Date.parse(approvedAt) && one.who !== OWNER)));
        expect(older.map(one => one.number), `not charged before: ${name}`).toEqual([decision.pull.number]);
      }
    }
    expect(charged).toBeGreaterThan(0);
  }, 120000);

  const single = (over: Partial<Seed>): Seed => ({ number: 1, who: SOLVER, pushed: 0, fresh: null, sight: null, onDefault: 0, merged: at(5), ...over });
  it.each<[string, Seed[], string, string | null]>([
    ['merged, and the default branch already has it: owed', [single({ onDefault: 1 })], 'charge', 'owed'],
    ['two merged', [single({}), single({ number: 2, who: OTHER })], 'settle', 'owner-decides'],
    ['one counted beside one only the poster can confirm', [single({}), single({ number: 2, who: OTHER, pushed: 1, fresh: 1 })], 'settle', 'owner-decides'],
    ['one counted beside one not read yet', [single({}), single({ number: 2, who: OTHER, pushed: null })], 'nothing', 'merged-not-on-default'],
    ['the poster\'s own', [single({ who: OWNER })], 'nothing', 'nothing-owed'],
    ['the poster\'s own beside a solver\'s', [single({ who: OWNER }), single({ number: 2 })], 'charge', 'owed']
  ])('%s', async (_name, pulls, act, state) => {
    await paying();
    await seed(ID, 12, pulls);
    const { shown, decision } = await readings(ID);
    expect(decision.act).toBe(act);
    expect(shown.state).toBe(state);
  });

  it('approved by a comment between two merges: the page and the charge both leave the choice to the poster', async () => {
    await paying();
    await seed(ID, 12, [single({ merged: at(-5) }), single({ number: 2, who: OTHER })], at(0));
    const { shown, decision } = await readings(ID);
    expect(shown.state).toBe('owner-decides');
    expect(decision).toMatchObject({ act: 'settle', state: 'owner-decides' });
  });

  it.each<[string, Seed[], string]>([
    ['the poster\'s own only', [single({ who: OWNER })], 'Nothing is owed. When a solution is merged, its author is owed $45 by the owner, paid directly.'],
    ['one unread', [single({ who: OWNER }), single({ number: 2, pushed: null })], 'GitHub shows #2 as merged. Omakase Box is still checking it.'],
    ['seen on the default branch, after the poster\'s own', [single({ who: OWNER }), single({ number: 2, sight: 1 })], '#2 was merged without new work. Nothing is owed.']
  ])('nothing owed, %s', async (_name, pulls, note) => {
    await seed(ID, 12, pulls);
    expect(await page()).toMatchObject({ owed: null, note });
  });

  it('a listed bounty keeps its own rule', () => {
    const merged = { author: 'solver', merged_at: at(5), on_default: 0, pushed: 0 };
    const context = { listed: true, poster: 'owner', since: at(0), kept: false };
    expect(countMerges([merged], context)).toEqual([]);
    expect(countMerges([{ ...merged, on_default: 1, pushed: null }], context)).toHaveLength(1);
  });
});

// ---- the board's own reads -------------------------------------------------------------------------------------------

describe('read from GitHub', () => {
  beforeEach(paying);

  it('a merge into the bounty branch that the default branch does not have is paid once', async () => {
    await read(posted([pull({ landed: false })]));
    await settle();
    expect(await row()).toMatchObject({ pushed: 0, pushed_new: null });
    expect(compares()).toBe(0);
    expect(stripe.charged()).toHaveLength(1);
    expect((await page()).owed?.to).toBe(SOLVER.login);
  });

  it.each(['identical', 'behind'] as const)('case A (%s)', async sinceWork => {
    await read(posted([pull({ pushed: true, sinceWork })]));
    await settle();
    expect(await row()).toMatchObject({ pushed: 1, pushed_new: 0 });
    expect(stripe.charged()).toHaveLength(0);
    expect(await page()).toMatchObject({ state: 'nothing-owed', owed: null, note: '#41 was merged without new work. Nothing is owed.' });
  });

  it('case B', async () => {
    const reading = pull({ state: 'open', pushed: true });
    delete reading.merged_at;
    const issue = posted([reading], { state: 'open' });
    delete issue.closedAt;
    await read(issue);
    Object.assign(reading, { state: 'closed', merged_at: at(25) });
    await read(issue);
    await read(issue);
    await settle();
    expect(await row()).toMatchObject({ pushed: 1, pushed_new: 1, sight: 0 });
    expect(compares()).toBe(1);
    expect(stripe.charged()).toHaveLength(1);
  });

  it('case C', async () => {
    await read(posted([pull({ pushed: true })]));
    await settle();
    expect(stripe.charged()).toHaveLength(0);
    expect(await charge()).toEqual({ state: 'owner-decides', pull_number: 41, solver: SOLVER.login });
    const shown = await page();
    expect(shown).toMatchObject({ state: 'owner-decides', owed: null, confirm: { number: 41 }, charge: { words: '#41 was not merged on GitHub itself, so nothing was charged. The poster decides.' } });
    expect((await dueNeeds(r.env, [ID], r.clock.at)).get(ID)?.need).toBe('pay');
    const bounty = { poster: OWNER.login, solutions: [], accepted: null, approval: null };
    expect(sideState({ role: 'owner', payees: [], payment: shown }, bounty, 45, 'merged')).toEqual({ kind: 'confirm', label: 'Did you use #41?', sub: 'GitHub shows it as merged, but nobody merged it there. Pay if it is the solution you used.' });
    expect(sideState({ role: 'other', payees: [], payment: shown }, bounty, 45, 'merged')).toEqual({ kind: 'confirm', label: 'Waiting for the poster', sub: 'owner has to confirm #41.' });
    expect((await facts()).pay_on_merge.reasons).toContain('Pull request #41 is marked merged, but nobody merged it on GitHub. The poster decides whether it is the solution.');
    expect(decidePay({ amount: 45, poster: OWNER.login, state: null, ...(await payeeFacts(r.env, ID, SOLVER.login)) })).toMatchObject({ act: 'open', pull: { number: 41 } });
    await recordByHand(r.env.DB, ID, SOLVER.login, new Date(r.clock.at).toISOString());
    expect(await page()).toMatchObject({ state: 'recorded', owed: { to: SOLVER.login } });
  });

  it.each([404, 422])('case D (%s)', async status => {
    const issue = posted([pull({ pushed: true, sinceWork: status })]);
    await read(issue);
    await read(issue);
    expect(await row()).toMatchObject({ pushed: 1, pushed_new: 2 });
    expect(compares()).toBe(1);
    expect((await page()).state).toBe('owner-decides');
  });

  it.each([500, 403])('case E (%s)', async status => {
    const reading = pull({ pushed: true, sinceWork: status });
    const issue = posted([reading]);
    r.standin.issues.push(issue);
    r.clock.at = NOW + 20 * MINUTE;
    for (let i = 0; i < 3; i++) await refresh(r.env);
    expect(await row()).toMatchObject({ pushed: 1, pushed_new: null });
    expect(compares()).toBe(1);
    await settle();
    expect(stripe.charged()).toHaveLength(0);
    expect(await page()).toMatchObject({ owed: null, note: 'GitHub shows #41 as merged. Omakase Box is still checking it.' });
    reading.sinceWork = 'identical';
    await read(issue);
    expect(await row()).toMatchObject({ pushed_new: 0 });
  });

  it('case F', async () => {
    const reading = pull({ pushed: true, sinceWork: 'behind' });
    const issue = posted([reading]);
    await read(issue);
    Object.assign(reading, { head: 'c'.repeat(40), pushed: false });
    await read(issue);
    expect(await row()).toMatchObject({ pushed: 0, pushed_new: null });
  });

  it.each([
    ['one only the poster can confirm', [pull({ pushed: true })]],
    ['several merged', [pull(), pull({ number: 42, author: OTHER.login })]]
  ])('with %s, a solver is not offered "I got paid"', async (_name, pulls) => {
    await read(posted(pulls));
    const token = 'solver-session';
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))].map(byte => byte.toString(16).padStart(2, '0')).join('');
    await run('INSERT INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)', digest, SOLVER.github_id, SOLVER.login, NOW + 86400000);
    const headers = { cookie: `__Host-board_session=${token}`, origin: 'https://board.test', 'content-type': 'application/json' };
    const view = await (await handle(new Request(`https://board.test/api/b/${ID}/payment`, { headers }), r.env)).json() as any;
    expect(view).toMatchObject({ viewer: SOLVER.login, role: 'other', can_answer: false });
    const answer = await handle(new Request(`https://board.test/api/b/${ID}/receipt`, { method: 'POST', headers, body: JSON.stringify({ says: 'received' }) }), r.env);
    expect(answer.status).toBe(403);
  });

  const signedIn = async (who: typeof OWNER) => {
    const token = `session-${who.login}`;
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))].map(byte => byte.toString(16).padStart(2, '0')).join('');
    await run('INSERT OR IGNORE INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)', digest, who.github_id, who.login, NOW + 86400000);
    return { cookie: `__Host-board_session=${token}`, origin: 'https://board.test', 'content-type': 'application/json' };
  };
  const get = async (path: string, who?: typeof OWNER) => await (await handle(new Request(`https://board.test${path}`, { headers: who ? await signedIn(who) : {} }), r.env)).json() as any;
  const paymentView = (who?: typeof OWNER) => get(`/api/b/${ID}/payment`, who);
  const saysReceived = async (who: typeof OWNER) => (await handle(new Request(`https://board.test/api/b/${ID}/receipt`, { method: 'POST', headers: await signedIn(who), body: JSON.stringify({ says: 'received' }) }), r.env)).status;

  it.each([
    ['one only the poster can confirm', [pull({ pushed: true })], 1],
    ['several merged', [pull(), pull({ number: 42, author: OTHER.login })], 2]
  ])('by hand, %s: accept first, then a normal debt the solver can confirm', async (_name, pulls, count) => {
    await run('DELETE FROM automatic_payment');
    await run("INSERT INTO methods (github_id, login, position, kind, value, chain, visibility) VALUES (?, ?, 0, 'wise-email', 'solver@example.com', NULL, 'owner-only')", SOLVER.github_id, SOLVER.login);
    const issue = posted(pulls);
    await read(issue);
    const before = await paymentView(OWNER);
    expect(before.payee).toBeNull();
    expect(before.payees).toHaveLength(count);
    for (const one of before.payees) expect(one.accept).toMatch(new RegExp(`^omakase-box accept ${ID} ${one.number} [0-9a-f]{12}$`));
    // Nobody else is handed a command, and the owner-only way stays hidden until that solver is owed.
    expect((await paymentView(SOLVER)).payees.some((one: any) => 'accept' in one)).toBe(false);
    expect(before.payees[0].methods).toEqual([]);
    expect(await saysReceived(SOLVER)).toBe(403);

    // What the tool posts for that command: the same pull request, the full commit.
    const [, , , number, short] = before.payees[0].accept.split(' ');
    const full = Number(number).toString(16).padStart(40, 'a');
    expect(full.startsWith(short)).toBe(true);
    issue.comments = [{ login: OWNER.login, body: `omakase accept ${ID} #${number} ${full}`, association: 'OWNER', created_at: at(30) }];
    await read(issue);

    const after = await paymentView(OWNER);
    expect(after).toMatchObject({ payee: SOLVER.login, payment: { state: 'owed', owed: { to: SOLVER.login } } });
    expect(after.payees).toMatchObject([{ login: SOLVER.login, methods: [{ kind: 'wise-email' }] }]);
    expect('accept' in after.payees[0]).toBe(false);
    expect(await paymentView(SOLVER)).toMatchObject({ role: 'payee', can_answer: true });
    expect(await saysReceived(SOLVER)).toBe(200);
  });

  it('still checking: said to everyone, nothing offered to solve, and the rows say so', async () => {
    await read(posted([pull({ pushed: true, sinceWork: 500 })]));
    const note = 'GitHub shows #41 as merged. Omakase Box is still checking it.';
    const bounty = { poster: OWNER.login, solutions: [], accepted: null, approval: null };
    for (const who of [OWNER, SOLVER, OTHER, undefined]) {
      expect(sideState(await paymentView(who), bounty, 45, 'merged')).toEqual({ kind: 'checking', label: 'Reward', sub: note });
    }
    expect((await get('/api/me', OWNER)).bounties.list[0]).toMatchObject({ stage: 'solutions', checking: 41 });
    expect((await get('/api/me', SOLVER)).solutions.list[0]).toMatchObject({ stage: 'progress', pr_merged: true, note });
  });

  it('merged without new work: still open, and the poster and that solver are told why', async () => {
    await read(posted([pull({ pushed: true, sinceWork: 'behind' })]));
    const bounty = { poster: OWNER.login, solutions: [], accepted: null, approval: null };
    for (const who of [OWNER, SOLVER]) {
      expect(sideState(await paymentView(who), bounty, 45, 'merged')).toEqual({ kind: 'open', label: 'Reward', sub: '#41 was merged without new work. Nothing is owed.' });
    }
    for (const who of [OTHER, undefined]) {
      expect(sideState(await paymentView(who), bounty, 45, 'merged')).toEqual({ kind: 'open', label: 'Reward', sub: 'Paid when a solution is accepted.' });
    }
    expect((await get('/api/me', OWNER)).bounties.list[0]).toMatchObject({ stage: 'solutions', no_new_work: 41 });
  });

  it('apply with its accept comment: paid once', async () => {
    const comment = { login: OWNER.login, body: `omakase accept ${ID} #41 ${(41).toString(16).padStart(40, 'a')}`, association: 'OWNER', created_at: at(7) };
    const issue = posted([pull({ pushed: true })], { comments: [comment] });
    await read(issue);
    await settle();
    await read(issue);
    await settle();
    expect(stripe.charged()).toHaveLength(1);
    expect(await charge()).toMatchObject({ state: 'paid', pull_number: 41 });
  });
});

// ---- the migration ---------------------------------------------------------------------------------------------------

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
    { name: 'bounty branch only', pulls: [{ landed: false }] },
    { name: 'two, left to the owner', pulls: [{}, { number: 42, author: OTHER.login, pushed: true, sinceWork: 'identical' }], charge: 'owner-decides' },
    { name: 'the poster\'s own beside a solver\'s', pulls: [{}, { number: 42, author: OWNER.login }], charge: 'owner-decides' },
    { name: 'picked by the old rule too', pulls: [{}] }
  ];
  const idOf = (index: number) => `bt-${(index + 1).toString(16).padStart(12, 'b')}`;
  const snapshot = async () => (await r.env.DB.prepare('SELECT bounty_id, state, pull_number, solver, account_id, amount, payment_method, payment_intent, provider, origin FROM charges ORDER BY bounty_id').all()).results;

  it('changes no paid, charged or in-flight row, and starts no charge the older rule would not', async () => {
    await paying();
    for (const column of ['pushed', 'pushed_new']) await run(`ALTER TABLE pull_requests DROP COLUMN ${column}`);
    await run("DELETE FROM meta WHERE key = 'merge_counts_since'");
    await run("DELETE FROM migrations WHERE name = 'pf73.sql'");
    await run('INSERT INTO repositories (name, default_branch, read_at) VALUES (?, ?, ?)', REPO, 'main', NOW);
    for (const [index, entry] of old.entries()) {
      const id = idOf(index);
      const pulls = entry.pulls.map((over, position) => pull({ number: (index + 1) * 100 + position, author: SOLVER.login, ...over, ...(over.number === 42 ? { number: (index + 1) * 100 + 1 } : {}) }));
      r.standin.issues.push(posted(pulls, { id, number: 200 + index }));
      await run(`INSERT INTO bounties (id, repository, issue_number, title, task, poster, poster_id, issue_state, amount, created_at, work_commit, seen_at) VALUES (?, ?, ?, 't', 't', 'owner', 8001, 'closed', 45, ?, ?, ?)`, id, REPO, 200 + index, at(-10), commitFor(id), NOW);
      for (const one of pulls) {
        await run(`INSERT INTO pull_requests (bounty_id, number, author, author_id, state, opened_at, merged_at, on_default, head_on_default_at_sight, head_sha) VALUES (?, ?, ?, ?, 'merged', ?, ?, ?, 0, ?)`,
          id, one.number, one.author, r.standin.idOf(one.author), one.created_at, one.merged_at!, one.landed === false ? 0 : 1, one.number.toString(16).padStart(40, 'a'));
      }
      if (entry.charge !== undefined) await run(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, payment_intent, at, origin) VALUES (?, ?, ?, 'solver', 'acct_solver', 45, 'pm_owner', 'pi_old', ?, 'merge')`, id, entry.charge, (index + 1) * 100, NOW);
      if (entry.paidByHand) await recordByHand(r.env.DB, id, SOLVER.login, at(8));
    }
    const before = await snapshot();
    await r.env.DB.batch(migration.split(';').filter(sql => sql.trim()).map(sql => r.env.DB.prepare(sql)));
    expect(await snapshot()).toEqual(before);
    const since = (await r.env.DB.prepare("SELECT value FROM meta WHERE key = 'merge_counts_since'").first<{ value: string }>())!.value;
    expect(Number.isFinite(Date.parse(since))).toBe(true);
    // The migration stamps the real clock; the test's merges are on the test's clock.
    await arrived(at(100));

    r.clock.at = NOW + 200 * MINUTE;
    await refreshUntilDone(r);
    for (let i = 0; i < old.length * 2; i++) { r.clock.at += 10 * MINUTE; await settleCharges(r.env); }

    const started = stripe.charged().map(intent => intent.metadata['bounty']);
    expect(started).toEqual([idOf(old.length - 1)]);
    const after = await snapshot() as { bounty_id: string }[];
    for (const row of before as { bounty_id: string; state: string }[]) {
      if (row.state !== 'owner-decides') expect(after.find(one => one.bounty_id === row.bounty_id), row.state).toEqual(row);
    }
    // The older merges that only the new rule counts are shown as owed, for the owner to pay.
    expect((await page(idOf(6))).owed?.to).toBe(SOLVER.login);
    // What was paid or recorded reads as it did.
    for (const index of [0, 5]) expect((await page(idOf(index))).state, old[index]!.name).toBe('recorded');
  });
});
