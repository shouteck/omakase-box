// Records of money outlive a bounty's place on the board: whatever takes it off, its return finds them, and nothing is
// taken twice. Only GitHub's 404, or its word that a repository is private, takes a repository off. Both stand-ins.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { settleCharges } from '../../packages/box-platform/src/charge.js';
import { listIssue, removeListed } from '../../packages/box-platform/src/listing.js';
import { settlePayPal } from '../../packages/box-platform/src/paypal-pay.js';
import { refresh } from '../../packages/box-platform/src/refresh.js';
import type { StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { PayPalStandin } from './paypal-standin.js';
import { StripeStandin } from './stripe-standin.js';
import { MINUTE, NOW, refreshUntilDone, rig, type Rig } from './support.js';

const REPO = 'owner/project';
const POSTED = 'bt-aaaaaaaaaaaa';
const OWNER = { github_id: 8001, login: 'owner' };
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();
let r: Rig;
let stripe: StripeStandin;
let paypal: PayPalStandin;
let issue: StandinIssue;
/** While set, GitHub answers this status to every path it matches. */
let fault: { status: number; path: RegExp } | null;

beforeEach(async () => {
  fault = null;
  r = await rig('standin-read'); stripe = new StripeStandin(); paypal = new PayPalStandin();
  Object.assign(r.env, { STRIPE_SECRET_KEY: 'standin', STRIPE_API: await stripe.start(), PAYPAL_CLIENT_ID: 'standin', PAYPAL_SECRET: 'standin', PAYPAL_API: await paypal.start() });
  r.standin.repositories.set(REPO, { visibility: 'public', language: 'TypeScript' });
  r.standin.accountIds.set('owner', 8001); r.standin.accountIds.set('solver', 7001);
  issue = { id: POSTED, repository: REPO, number: 20, title: 'Posted', task: 'Do it', poster: 'owner', amount: 45, createdAt: at(1), state: 'open', events: [],
    pulls: [{ number: 41, author: 'solver', state: 'closed', merged_at: at(5), created_at: at(2) }] };
  r.standin.issues.push(issue);
  const native = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return fault !== null && url.href.startsWith(r.env.GITHUB_API) && fault.path.test(url.pathname) ? Response.json({ message: 'no' }, { status: fault.status }) : native(input, init);
  });
});
afterEach(async () => { vi.restoreAllMocks(); await stripe.stop(); await paypal.stop(); await r.close(); });

const ticks = async (count: number) => { for (let turn = 0; turn < count; turn += 1) { r.clock.at += MINUTE; await refresh(r.env); await settleCharges(r.env); await settlePayPal(r.env); } };
const held = async (id = POSTED) => await r.env.DB.prepare('SELECT 1 AS yes FROM bounties WHERE id = ?').bind(id).first() !== null;

describe.each(['stripe', 'paypal'] as const)('payment history: %s', rail => {
  const count = () => (rail === 'stripe' ? stripe.charged() : paypal.captures).length;
  /** Every request id and stored payment the provider could refuse a repeat by is forgotten: only the board's own record is left. */
  const forget = () => { (stripe as unknown as { keys: Map<string, unknown> }).keys.clear(); (paypal as unknown as { byRequest: Map<string, unknown> }).byRequest.clear(); };
  const charge = (id = POSTED) => r.env.DB.prepare('SELECT * FROM charges WHERE bounty_id = ?').bind(id).first<Record<string, unknown>>();
  const click = (id = POSTED) => r.env.DB.prepare('SELECT * FROM paid_clicks WHERE bounty_id = ?').bind(id).first();
  const save = async () => {
    if (rail === 'stripe') {
      stripe.accounts.set('acct_solver', { charges_enabled: true });
      await r.env.DB.prepare(`INSERT INTO pay_settings (github_id, customer_id, payment_method, limit_per_bounty) VALUES (8001, 'cus_owner', 'pm_owner', 45)`).run();
      await r.env.DB.prepare(`INSERT INTO stripe_accounts (github_id, account_id, ready, ready_at) VALUES (7001, 'acct_solver', 1, ?)`).bind(at(0)).run();
    } else {
      await r.env.DB.prepare(`INSERT INTO paypal_vault (github_id, payment_token, label, limit_per_bounty) VALUES (8001, 'VAULT1', 'Saved PayPal', 45)`).run();
      await r.env.DB.prepare(`INSERT INTO paypal_accounts (github_id, payer_id, at) VALUES (7001, 'SOLVERPAYPAL1', ?)`).bind(NOW).run();
    }
    await r.env.DB.prepare('INSERT INTO pay_repositories (github_id, repository, on_at, limit_per_bounty) VALUES (8001, ?, ?, 45)').bind(REPO, at(0)).run();
  };
  const readOnce = async () => { r.clock.at = NOW + 20 * MINUTE; await refreshUntilDone(r); await ticks(3); };
  const faults = {
    401: { on: () => { fault = { status: 401, path: /./ }; }, stays: true },
    403: { on: () => { fault = { status: 403, path: /./ }; }, stays: true },
    'a 403 for this repository': { on: () => { fault = { status: 403, path: /^\/repos\// }; }, stays: true },
    500: { on: () => { fault = { status: 500, path: /./ }; }, stays: true },
    503: { on: () => { fault = { status: 503, path: /./ }; }, stays: true },
    404: { on: () => { r.standin.repositories.delete(REPO); }, stays: false },
    private: { on: () => { r.standin.repositories.get(REPO)!.visibility = 'private'; }, stays: false }
  };
  const names = Object.keys(faults) as (keyof typeof faults)[];
  const mend = () => { fault = null; r.standin.repositories.set(REPO, { visibility: 'public', language: 'TypeScript' }); };

  it.each(names)('a paid bounty is not charged again after GitHub answers: %s', async name => {
    await save(); await readOnce();
    const before = await charge(); expect(before).toMatchObject({ state: 'paid' }); expect(count()).toBe(1);
    r.clock.at += 7 * 60 * MINUTE; forget(); faults[name].on(); await ticks(20);
    expect(await held()).toBe(faults[name].stays); expect(await charge()).toEqual(before);
    mend(); await ticks(40);
    expect(await held()).toBe(true); expect(await charge()).toEqual(before); expect(count()).toBe(1);
  });

  it.each(names)('a payment recorded by hand still stops the charge after GitHub answers: %s', async name => {
    await readOnce();
    await r.env.DB.prepare(`INSERT INTO paid_clicks (bounty_id, by_login, to_login, amount, withdrawn, at) VALUES (?, 'owner', 'solver', 45, 0, ?)`).bind(POSTED, new Date(r.clock.at).toISOString()).run();
    await r.env.DB.prepare(`INSERT INTO receipts (bounty_id, payee, says, record_at, at) VALUES (?, 'solver', 'received', ?, ?)`).bind(POSTED, new Date(r.clock.at).toISOString(), at(30)).run();
    await r.env.DB.prepare(`INSERT INTO events (bounty_id, sha, at, type, amount, withdrawn) VALUES (?, ?, ?, 'paid', 45, 0)`).bind(POSTED, 'e'.repeat(40), at(20)).run();
    const before = await click(); await save();
    r.clock.at += 7 * 60 * MINUTE; faults[name].on(); await ticks(20); mend(); await ticks(40);
    expect(await held()).toBe(true); expect(await click()).toEqual(before); expect(count()).toBe(0);
    for (const table of ['receipts', "events WHERE type = 'paid' AND 1"]) expect(await r.env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table.includes('WHERE') ? table : `${table} WHERE 1`}`).first()).toEqual({ n: 1 });
  });

  it('a bounty taken off by its own issue and put back is still paid', async () => {
    await save(); await readOnce(); const before = await charge(); forget();
    issue.rawBody = 'No block here.'; await ticks(40); expect(await held()).toBe(false); expect(await charge()).toEqual(before);
    delete issue.rawBody; await ticks(40);
    expect(await held()).toBe(true); expect(await charge()).toEqual(before); expect(count()).toBe(1);
  });

  it('a listed bounty removed and listed again keeps its payment, and its old approval is a record only', async () => {
    await save(); Object.assign(issue, { id: 'plain-20', plain: true, amount: 0, comments: [] });
    const list = async () => (await listIssue(r.env, OWNER, `https://github.com/${REPO}/issues/20`, 45, r.clock.at, undefined, true) as { id: string }).id;
    const say = (body: string) => { r.clock.at += MINUTE; issue.comments!.push({ login: 'owner', association: 'OWNER', body, created_at: new Date(r.clock.at).toISOString() }); };
    r.clock.at = NOW + 20 * MINUTE; const id = await list();
    say(`omakase approve ${id} $45 on merge`); await ticks(40); say(`omakase pay ${id} $45 to @solver`); await ticks(60);
    const before = await charge(id); expect(before).toMatchObject({ state: 'paid' }); expect(count()).toBe(1);
    r.standin.issues.length = 0; await ticks(40); expect(await held(id)).toBe(false); expect(await charge(id)).toEqual(before);
    expect(JSON.parse((await r.env.DB.prepare('SELECT value FROM meta WHERE key = ?').bind(`removed_approval/${id}`).first<{ value: string }>())!.value))
      .toEqual({ comment: 'issuecomment-1', poster_id: 8001, at: issue.comments![0]!.created_at, amount: 45, on_merge: 1, rail: null });
    forget(); r.standin.issues.push(issue); expect(await list()).toBe(id);
    say(`omakase approve ${id} $45 on merge`); await ticks(40); say(`omakase pay ${id} $45 to @solver`); await ticks(60);
    expect(await charge(id)).toEqual(before); expect(count()).toBe(1);
    expect(await removeListed(r.env, OWNER, id)).toMatchObject({ status: 409 });
  });

  it.each(['paid', 'charging'] as const)('another repository cannot take the id of a removed bounty whose charge is %s, and its own issue can return', async state => {
    await save(); await readOnce(); expect(count()).toBe(1);
    if (state === 'charging') await r.env.DB.prepare(`UPDATE charges SET state = 'charging', origin = 'agent', at = ? WHERE bounty_id = ?`).bind(r.clock.at, POSTED).run();
    forget(); const taken = count(); r.clock.at += 7 * 60 * MINUTE; faults.private.on(); await ticks(20); expect(await held()).toBe(false);
    const claim = (await r.env.DB.prepare('SELECT value FROM meta WHERE key = ?').bind(`removed_claim/${POSTED}`).first<{ value: string }>())!.value;
    expect(claim).toMatch(/^[a-f\d]{64}$/);
    const copy = { ...issue, repository: 'other/copy', number: 1, poster: 'other' };
    r.standin.repositories.set('other/copy', { visibility: 'public', language: 'Go' }); r.standin.accountIds.set('other', 9001); r.standin.issues.push(copy);
    await ticks(40);
    // The notice asks for the same issue by name, and is refused as the search is.
    await handle(new Request('https://board.example/api/hint', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ issue: 'https://github.com/other/copy/issues/1' }) }), r.env);
    await ticks(5); expect(await held()).toBe(false); expect(count()).toBe(taken);
    expect(await r.env.DB.prepare(`SELECT COUNT(*) AS n FROM log WHERE reason = 'id-claimed-by-another-issue'`).first()).not.toEqual({ n: 0 });
    mend(); await ticks(40);
    expect(await r.env.DB.prepare('SELECT repository, issue_number FROM bounties WHERE id = ?').bind(POSTED).first()).toEqual({ repository: REPO, issue_number: 20 });
    if (state === 'paid') { expect(await charge()).toMatchObject({ state: 'paid' }); expect(count()).toBe(taken); }
  });

  it('a charge still in flight when its bounty leaves is looked up, never made', async () => {
    await save(); issue.pulls = []; await readOnce();
    await r.env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, provider, at, origin) VALUES (?, 'charging', 41, 'solver', ?, 45, ?, ?, ?, 'agent')`)
      .bind(POSTED, rail === 'stripe' ? 'acct_solver' : 'SOLVERPAYPAL1', rail === 'stripe' ? 'pm_owner' : 'VAULT1', rail === 'stripe' ? null : 'paypal', r.clock.at).run();
    faults.private.on(); await r.env.DB.prepare('UPDATE repositories SET read_at = 0').run(); await ticks(20);
    expect(await held()).toBe(false); expect(await charge()).toMatchObject({ state: 'charging' }); expect(count()).toBe(0);
  });
});

it('one repository GitHub gives no answer about does not hold up the others', async () => {
  const other = { ...issue, id: 'bt-bbbbbbbbbbbb', repository: 'owner/other', number: 1 };
  r.standin.repositories.set('owner/other', { visibility: 'public', language: 'Go' }); r.standin.issues.push(other);
  r.clock.at = NOW + 20 * MINUTE; await refreshUntilDone(r);
  fault = { status: 451, path: /^\/repos\/owner\/project/ };
  other.title = 'A new title'; r.env = { ...r.env, tickReads: 2 }; await ticks(40);
  expect(await held()).toBe(true);
  expect(await r.env.DB.prepare('SELECT title FROM bounties WHERE id = ?').bind(other.id).first()).toEqual({ title: 'A new title' });
});
