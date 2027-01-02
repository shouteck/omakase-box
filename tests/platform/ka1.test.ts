// KA1: once a solution is accepted the bounty stays on the website, whatever happens to its issue, project or branch; before
// that it leaves. On the real routes and refresh, against the GitHub stand-in.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { type StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { accepting, MINUTE, NOW, recordByHand, refreshUntilDone, rig, type Rig } from './support.js';

const ID = 'bt-00000000000a';
const REPOSITORY = 'example-org/ledger';
const OWNER = 'example-mara';
const SOLVER = 'example-quill';
let r: Rig;
beforeEach(async () => { r = await rig(); r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' }); });
afterEach(async () => { await r.close(); });

const issue = (amount: number): StandinIssue => ({
  id: ID, repository: REPOSITORY, number: 1, title: 'Secret title words', task: 'Secret task words.', poster: OWNER, amount, createdAt: new Date(NOW - MINUTE).toISOString(), state: 'open',
  pulls: [{ number: 7, author: SOLVER, state: 'open', created_at: new Date(NOW).toISOString() }]
});
const next = async (minutes = 2) => { r.clock.at += minutes * MINUTE; await refreshUntilDone(r); };
const row = () => r.env.DB.prepare('SELECT title, task, repository, gone_at FROM bounties WHERE id = ?').bind(ID).first<Record<string, unknown>>();
const ask = async (path: string, init: RequestInit = {}) => {
  const response = await handle(new Request(`https://board.test${path}`, init), r.env);
  return { status: response.status, body: await response.json() as any };
};
async function list(amount = 45): Promise<void> { r.standin.issues = [issue(amount)]; await next(); expect(await row()).toMatchObject({ title: 'Secret title words' }); }

const close = () => { Object.assign(r.standin.issues[0]!, { state: 'closed', closedAt: new Date(r.clock.at).toISOString() }); };
const accept = () => {
  const one = r.standin.issues[0]!;
  const at = new Date(r.clock.at).toISOString();
  r.standin.issues = [accepting({ ...one, pulls: [{ ...one.pulls![0]!, state: 'closed', merged_at: at }] })];
};
const STATES: Record<string, () => Promise<void>> = {
  Open: async () => {},
  Closed: async () => { close(); await next(); },
  Owed: async () => { accept(); await next(); },
  'Being paid': async () => {
    accept(); await next();
    await r.env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, payment_intent, at) VALUES (?, 'owner-paying', 7, ?, 'acct_x', 45, NULL, 'cs_x', ?)`).bind(ID, SOLVER, r.clock.at).run();
  },
  Paid: async () => { accept(); await next(); await recordByHand(r.env.DB, ID, SOLVER, new Date(r.clock.at).toISOString()); },
  Disputed: async () => {
    accept(); await next();
    await r.env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, payment_intent, at) VALUES (?, 'disputed', 7, ?, 'acct_x', 45, NULL, 'pi_x', ?)`).bind(ID, SOLVER, r.clock.at).run();
  }
};
const PAYMENT: Record<string, string> = { Owed: 'owed', 'Being paid': 'owed', Paid: 'confirmed', Disputed: 'disputed' };
const GONE: Record<string, () => Promise<void>> = {
  // A paid one is no longer asked about: the tool tells of the change.
  'the issue deleted': async () => { r.standin.issues = []; await next(); await handle(new Request(`https://board.test/api/bounties/${ID}/refresh`, { method: 'POST' }), r.env); await next(); },
  'the project private': async () => { r.standin.repositories.get(REPOSITORY)!.visibility = 'private'; await next(70); await next(70); }
};

describe.each(Object.keys(GONE))('%s', how => {
  it.each(['Open', 'Closed'])('%s: it leaves the website', async state => {
    await list(); await STATES[state]!(); await GONE[how]!();
    if (state === 'Closed' && how === 'the issue deleted') {
      // The circle asks about a closed one for 30 days.
      await r.env.DB.prepare(`UPDATE bounties SET mark = '' WHERE id = ?`).bind(ID).run(); await next();
    }
    expect(await row()).toBeNull();
    expect((await ask(`/bounties/${ID}.json`)).status).toBe(404);
  });

  it.each(Object.keys(PAYMENT))('%s: its page stays in its state, with the payment and no text', async state => {
    await list(); await STATES[state]!();
    const before = (await ask(`/bounties/${ID}.json`)).body.bounty;
    expect(before.gone).toBeUndefined();
    await GONE[how]!();
    expect(await row()).toMatchObject({ title: '', task: '', repository: '', gone_at: expect.any(String) });
    const { status, body } = await ask(`/bounties/${ID}.json`);
    expect(status).toBe(200);
    expect(body.bounty).toMatchObject({
      gone: true, state: 'accepted', poster: OWNER, reward: { amount: 45 }, poster_says: { title: '', task: '' }, repository: { name: '', language: null, url: '' },
      links: { issue: '' }, solution_list: [], accepted: { pull_request: 7, author: SOLVER }
    });
    expect(body.bounty.payment).toEqual(before.payment);
    expect(body.bounty.payment.state).toBe(PAYMENT[state]);
    const page = await ask(`/api/bounties/${ID}`);
    expect(page.body.bounty).toMatchObject({ gone: true, title: 'Bounty no longer on GitHub', task: '', repository: '', links: { issue: null }, solutions: [], accepted: { pull_request: 7 } });
    expect(JSON.stringify([body, page.body])).not.toMatch(/Secret|example-org/);
    for (const path of ['/bounties.json', '/api/bounties', '/api/bounties?show=completed']) expect(JSON.stringify((await ask(path)).body), path).not.toContain(ID);
  });
});

it('the branch deleted: an accepted bounty stays as it was, its texts too', async () => {
  await list(); await STATES['Owed']!();
  r.standin.issues[0]!.branchGone = true;
  await next(); await next();
  expect(await row()).toMatchObject({ title: 'Secret title words', repository: REPOSITORY, gone_at: null });
});

it('accepted with no reward: it stays too', async () => {
  Object.assign(r.env, { ALLOW_ZERO_FOR_TESTING: '1' });
  await list(0); await STATES['Owed']!(); await GONE['the project private']!();
  expect((await ask(`/bounties/${ID}.json`)).body.bounty).toMatchObject({ gone: true, state: 'accepted', payment: { state: 'no-reward' } });
});

it('told of the accept again, it answers what stands and reads nothing', async () => {
  await list(); await STATES['Owed']!(); await GONE['the project private']!();
  const { status, body } = await ask(`/api/bounties/${ID}/acceptance`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"comment_id":5}' });
  expect([status, body.bounty.gone, body.bounty.accepted.pull_request]).toEqual([200, true, 7]);
});

it('found private while its page is asked for: that same answer has no text', async () => {
  await list(); await STATES['Owed']!();
  r.standin.repositories.get(REPOSITORY)!.visibility = 'private';
  r.clock.at += 15 * MINUTE;
  const { status, body } = await ask(`/api/bounties/${ID}`);
  expect([status, body.bounty.gone]).toEqual([200, true]);
  expect(JSON.stringify(body)).not.toMatch(/Secret|example-org/);
});
