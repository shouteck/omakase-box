import { readFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../../packages/box-platform/src/worker.js';
import { automaticTo } from '../../packages/box-platform/src/charge.js';
import { commitFor, type StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { tellAccepts, accepting, MINUTE, rig, schemaFileAt, type Rig } from './support.js';
import { StripeStandin } from './stripe-standin.js';
import { PayPalStandin } from './paypal-standin.js';

const ID = 'bt-00000000000a';
const REPO = 'owner/migrated';
const HEAD = 'd'.repeat(40);
let NOW = Date.now();
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();
const migration = readFileSync(new URL('../../packages/box-platform/migrations/pf52.sql', import.meta.url), 'utf8');
let r: Rig;
let stripe: StripeStandin;
let paypal: PayPalStandin;

beforeEach(async () => {
  NOW = Date.now();
  // Built on the live site's schema: the code under test works there, before pf75.sql has run.
  const live = schemaFileAt('78bd22e8');
  r = await rig('standin-read', live);
  rmSync(dirname(live), { recursive: true, force: true });
  stripe = new StripeStandin(); paypal = new PayPalStandin();
  Object.assign(r.env, { STRIPE_SECRET_KEY: 'standin', STRIPE_API: await stripe.start(), PAYPAL_CLIENT_ID: 'standin', PAYPAL_SECRET: 'standin', PAYPAL_API: await paypal.start() });
  const fetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error(`Migration test refused non-local host: ${url.hostname}`);
    return fetch(input, init);
  });
  for (const column of ['approval_at', 'approved_amount', 'merge_consent', 'merge_rail']) await r.env.DB.prepare(`ALTER TABLE bounties DROP COLUMN ${column}`).run();
  await r.env.DB.prepare('ALTER TABLE charges DROP COLUMN origin').run();
  await r.env.DB.prepare('DROP TRIGGER stripe_ready_changed').run();
  await r.env.DB.prepare('ALTER TABLE stripe_accounts DROP COLUMN ready_at').run();
  await r.env.DB.prepare('ALTER TABLE stripe_accounts DROP COLUMN ready_version').run();
  await r.env.DB.prepare("DELETE FROM meta WHERE key = 'pf52_deployed_at'").run();
  for (const table of ['payment_preferences', 'paypal_vault', 'paypal_vault_setup']) await r.env.DB.prepare(`DROP TABLE ${table}`).run();
  await r.env.DB.prepare("DELETE FROM migrations WHERE name = 'pf52.sql'").run();
  // The list and indexes the code works from go on before it, whatever else is still to be applied.
  await r.env.DB.batch(readFileSync(new URL('../../packages/box-platform/migrations/pf78.sql', import.meta.url), 'utf8').replace(/^--.*$/gm, '').split(';').filter(sql => sql.trim()).map(sql => r.env.DB.prepare(sql)));
  await r.env.DB.batch(readFileSync(new URL('../../packages/box-platform/migrations/pf80.sql', import.meta.url), 'utf8').replace(/^--.*$/gm, '').split(';').filter(sql => sql.trim()).map(sql => r.env.DB.prepare(sql)));
  await r.env.DB.batch(readFileSync(new URL('../../packages/box-platform/migrations/pf81.sql', import.meta.url), 'utf8').replace(/^--.*$/gm, '').split(';').filter(sql => sql.trim()).map(sql => r.env.DB.prepare(sql)));
  await r.env.DB.batch(readFileSync(new URL('../../packages/box-platform/migrations/cr1.sql', import.meta.url), 'utf8').replace(/^--.*$/gm, '').split(';').filter(sql => sql.trim()).map(sql => r.env.DB.prepare(sql)));
  await r.env.DB.batch(readFileSync(new URL('../../packages/box-platform/migrations/dk1.sql', import.meta.url), 'utf8').replace(/^--.*$/gm, '').split(';').filter(sql => sql.trim()).map(sql => r.env.DB.prepare(sql)));
  const columns = (await r.env.DB.prepare('PRAGMA table_info(bounties)').all<{ name: string }>()).results.map(row => row.name);
  expect(columns.filter(name => ['approval_at', 'approved_amount', 'merge_consent', 'merge_rail'].includes(name))).toEqual([]);
  expect((await r.env.DB.prepare('PRAGMA table_info(charges)').all<{ name: string }>()).results.map(row => row.name)).not.toContain('origin');
  expect(await r.env.DB.prepare("SELECT name FROM sqlite_master WHERE name IN ('payment_preferences', 'paypal_vault', 'paypal_vault_setup')").all()).toEqual({ results: [] });
});
afterEach(async () => { vi.restoreAllMocks(); await stripe.stop(); await paypal.stop(); await r.close(); });

type Scenario = {
  name: string;
  lateSwitch?: boolean;
  lateSolver?: boolean;
  refused?: boolean;
  postDeployMerge?: boolean;
  inFlight?: boolean;
};
const scenarios: Scenario[] = [
  { name: 'legacy posted merge before the repository switch stays uncharged', lateSwitch: true },
  { name: 'legacy solver-not-ready stays terminal after the solver connects', refused: true, lateSolver: true },
  { name: 'pre-existing automatic Stripe claim cannot create a charge while reconciling', inFlight: true },
  { name: 'already authorized legacy posted merge is excluded by the deployment cutoff' },
  { name: 'never-evaluated legacy posted merge cannot use readiness acquired after deployment' , lateSolver: true },
  { name: 'migrated authorization and readiness still pay a new post-deploy merge', postDeployMerge: true }
];

describe.each(['stripe'] as const)('PF52 migrated pre-PF52 data: %s scheduled worker', rail => {
  it.each(scenarios)('$name', async scenario => {
    r.standin.repositories.set(REPO, { visibility: 'public', language: 'TypeScript' });
    r.standin.accountIds.set('owner', 8001); r.standin.accountIds.set('solver', 7001);
    const issue: StandinIssue = { id: ID, repository: REPO, number: 12, title: 'Old merge', task: 'A pre-PF52 bounty', poster: 'owner', amount: 45, createdAt: at(-120),
      state: 'closed', closedAt: at(-60),
      pulls: [{ number: 41, author: 'solver', state: scenario.postDeployMerge ? 'open' : 'closed', ...(scenario.postDeployMerge ? {} : { merged_at: at(-60) }), created_at: at(-90), head: HEAD }] };
    r.standin.issues.push(accepting(issue));
    await r.env.DB.prepare("INSERT INTO repositories (name, default_branch, read_at) VALUES (?, 'main', ?)").bind(REPO, NOW).run();
    await r.env.DB.prepare(`INSERT INTO bounties (id, repository, issue_number, title, task, poster, poster_id, issue_state, amount, created_at, work_commit, seen_at, listed_seq)
      VALUES (?, ?, 12, 'Old merge', 'A pre-PF52 bounty', 'owner', 8001, 'closed', 45, ?, ?, ?, 1)`)
      .bind(ID, REPO, at(-120), commitFor(ID), NOW).run();
    await r.env.DB.prepare(`INSERT INTO pull_requests (bounty_id, number, author, author_id, state, opened_at, merged_at, association, head_sha)
      VALUES (?, 41, 'solver', 7001, ?, ?, ?, 'NONE', ?)`).bind(ID, scenario.postDeployMerge ? 'open' : 'merged', at(-90), scenario.postDeployMerge ? null : at(-60), HEAD).run();
    await r.env.DB.prepare('INSERT INTO automatic_payment (github_id, maximum, on_at) VALUES (8001, 45, ?)').bind(at(scenario.lateSwitch ? -30 : -110)).run();
    stripe.accounts.set('acct_solver', { charges_enabled: !scenario.lateSolver });
    await r.env.DB.prepare("INSERT INTO stripe_accounts (github_id, account_id, ready) VALUES (7001, 'acct_solver', ?)").bind(scenario.lateSolver ? 0 : 1).run();
    if (!scenario.lateSolver) await r.env.DB.prepare("INSERT INTO paypal_accounts (github_id, payer_id, at) VALUES (7001, 'SOLVERPAYPAL1', ?)").bind(NOW - 115 * MINUTE).run();
    await r.env.DB.prepare("INSERT INTO pay_settings (github_id, customer_id, payment_method, limit_per_bounty) VALUES (8001, 'cus_owner', 'pm_owner', 50)").run();
    if (scenario.refused) await r.env.DB.prepare("INSERT INTO charges (bounty_id, state, at) VALUES (?, 'solver-not-ready', ?)").bind(ID, NOW - 55 * MINUTE).run();
    if (scenario.inFlight) await r.env.DB.prepare("INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, at) VALUES (?, 'charging', 41, 'solver', 'acct_solver', 45, 'pm_owner', ?)").bind(ID, NOW - 55 * MINUTE).run();

    await r.env.DB.batch(migration.split(/;(?!\s*END\b)/).filter(sql => sql.trim()).map(sql => r.env.DB.prepare(sql)));
    const cutoff = (await r.env.DB.prepare("SELECT value FROM meta WHERE key = 'pf52_deployed_at'").first<{ value: string }>())!.value;
    r.clock.at = Date.parse(cutoff);
    expect(r.clock.at).toBeGreaterThanOrEqual(NOW);
    expect(await r.env.DB.prepare('SELECT ready_at FROM stripe_accounts WHERE github_id = 7001').first()).toEqual({ ready_at: scenario.lateSolver ? null : cutoff });
    expect(await r.env.DB.prepare('SELECT ready_version FROM stripe_accounts WHERE github_id = 7001').first()).toEqual({ ready_version: Math.floor(Date.parse(cutoff) / 1000) * 2 + (scenario.lateSolver ? 1 : 0) });
    await r.env.DB.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('pf52_deployed_at', '2099-01-01T00:00:00.000Z')").run();
    expect(await r.env.DB.prepare("SELECT value FROM meta WHERE key = 'pf52_deployed_at'").first()).toEqual({ value: cutoff });
    expect(await r.env.DB.prepare('SELECT approval_at, approved_amount, merge_consent, merge_rail FROM bounties WHERE id = ?').bind(ID).first())
      .toEqual({ approval_at: null, approved_amount: null, merge_consent: 0, merge_rail: null });
    expect(await r.env.DB.prepare('SELECT pushed FROM pull_requests WHERE bounty_id = ?').bind(ID).first()).toEqual({ pushed: null });
    expect(await r.env.DB.prepare("SELECT name FROM migrations WHERE name = 'pf52.sql'").first()).toEqual({ name: 'pf52.sql' });
    if (scenario.refused) expect(await r.env.DB.prepare('SELECT value FROM meta WHERE key = ?').bind(`merge_payment_off/${ID}`).first()).toEqual({ value: 'solver-not-ready' });
    if (scenario.lateSolver) {
      stripe.accounts.set('acct_solver', { charges_enabled: true });
      await r.env.DB.prepare('UPDATE stripe_accounts SET ready = 1 WHERE github_id = 7001').run();
      await r.env.DB.prepare("INSERT INTO paypal_accounts (github_id, payer_id, at) VALUES (7001, 'SOLVERPAYPAL1', ?)").bind(NOW).run();
    }
    if (scenario.postDeployMerge) {
      await r.env.DB.prepare('UPDATE stripe_accounts SET ready = 0 WHERE github_id = 7001').run();
      expect(await r.env.DB.prepare('SELECT ready_at FROM stripe_accounts WHERE github_id = 7001').first()).toEqual({ ready_at: null });
      await r.env.DB.prepare('UPDATE stripe_accounts SET ready = 1 WHERE github_id = 7001').run();
      const ready = (await r.env.DB.prepare('SELECT ready_at FROM stripe_accounts WHERE github_id = 7001').first<{ ready_at: string }>())!;
      expect(Date.parse(ready.ready_at)).toBeGreaterThanOrEqual(Date.parse(cutoff));
      await r.env.DB.prepare('UPDATE stripe_accounts SET ready = 1 WHERE github_id = 7001').run();
      expect(await r.env.DB.prepare('SELECT ready_at FROM stripe_accounts WHERE github_id = 7001').first()).toEqual(ready);
      r.clock.at += 5 * MINUTE;
      issue.pulls![0]!.state = 'closed'; issue.pulls![0]!.merged_at = new Date(r.clock.at).toISOString(); accepting(issue);
    }

    await tellAccepts(r.env, r.standin); // `accept` tells the website of its comment.
    for (let tick = 0; tick < 360; tick++) { r.clock.at += MINUTE; await worker.scheduled({}, r.env); }

    expect(await r.env.DB.prepare('SELECT id FROM bounties WHERE id = ?').bind(ID).first()).toEqual({ id: ID });
    expect(await r.env.DB.prepare('SELECT pushed FROM pull_requests WHERE bounty_id = ?').bind(ID).first()).toEqual({ pushed: null }); // Not written.
    expect(stripe.charged()).toHaveLength(scenario.postDeployMerge ? 1 : 0);
    expect(stripe.calls.filter(call => call.startsWith('POST /v1/payment_intents'))).toHaveLength(scenario.postDeployMerge ? 1 : 0);
    expect(await r.env.DB.prepare("SELECT COUNT(*) AS n FROM charges WHERE state = 'paid'").first()).toEqual({ n: scenario.postDeployMerge ? 1 : 0 });
    // The in-flight claim kept the accept from being read so far, so its solver is named as any solution's author is.
    if (!scenario.postDeployMerge) expect(await automaticTo(r.env, ID, r.clock.at)).toEqual(scenario.inFlight ? ['solver'] : []);
    if (scenario.refused) expect(await r.env.DB.prepare('SELECT state FROM charges WHERE bounty_id = ?').bind(ID).first()).toEqual({ state: 'solver-not-ready' });
    if (scenario.inFlight) expect(await r.env.DB.prepare('SELECT state FROM charges WHERE bounty_id = ?').bind(ID).first()).toEqual({ state: 'looked' });
  });
});

it('records schema creation as an immutable cutoff on an empty fresh board', () => {
  const fresh = new DatabaseSync(':memory:');
  try {
    const schema = readFileSync(new URL('../../packages/box-platform/schema.sql', import.meta.url), 'utf8');
    const before = Date.now(); fresh.exec(schema);
    const after = Date.now();
    const cutoff = fresh.prepare("SELECT value FROM meta WHERE key = 'pf52_deployed_at'").get() as { value: string };
    const timestamp = Date.parse(cutoff.value);
    expect(Number.isFinite(timestamp)).toBe(true);
    expect(timestamp).toBeGreaterThanOrEqual(before - 1000); expect(timestamp).toBeLessThanOrEqual(after + 1000);
    fresh.function('strftime', { varargs: true }, () => new Date(after + 60000).toISOString());
    fresh.exec(schema); expect(fresh.prepare("SELECT value FROM meta WHERE key = 'pf52_deployed_at'").get()).toEqual(cutoff);
  } finally { fresh.close(); }
});
