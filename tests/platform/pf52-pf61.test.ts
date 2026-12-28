import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { seedStates, STATE_IDS } from '../../packages/box-platform/standin/standin.js';
import { emptyPayment, factsOf, loadPayments } from '../../packages/box-platform/src/payments.js';
import { ownerOnlyAllowed, payeeOf, roleOf } from '../../packages/box-platform/src/visibility.js';
import { NOW, refreshUntilDone, rig, type Rig } from './support.js';

const ID = STATE_IDS.owed;
const CANDIDATE = { github_id: 520061, login: 'recorded-candidate' };
let r: Rig;

beforeEach(async () => {
  r = await rig('standin-read');
  seedStates(r.standin, NOW);
  await refreshUntilDone(r);
  await r.env.DB.prepare(`INSERT INTO pull_requests (bounty_id, number, author, author_id, state, opened_at)
    VALUES (?, 901, ?, ?, 'open', ?)`).bind(ID, CANDIDATE.login, CANDIDATE.github_id, new Date(NOW).toISOString()).run();
});
afterEach(async () => { await r.close(); });

describe.each(['stripe', 'paypal', 'manual'] as const)('PF52 records and PF61 identity: %s', provider => {
  const record = async () => {
    if (provider === 'manual') {
      await r.env.DB.prepare(`INSERT INTO paid_clicks (bounty_id, by_login, to_login, amount, withdrawn, at)
        VALUES (?, ?, ?, 45, 0, ?)`).bind(ID, CANDIDATE.login, CANDIDATE.login, new Date(NOW).toISOString()).run();
    } else {
      await r.env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, at, provider, origin)
        VALUES (?, 'paid', 901, ?, 'acct_fixture', 45, ?, ?, 'owner')`).bind(ID, CANDIDATE.login, NOW, provider).run();
    }
  };

  it('keeps the recorded open-PR choice and its numeric payee, not the other landed author', async () => {
    await record();
    const [input] = await loadPayments(r.env.DB, 'b.id = ?', ID);
    expect(input).toBeDefined();
    expect(input!.pulls.some(pull => pull.number === 901)).toBe(true);
    const facts = factsOf(input!);
    expect(payeeOf(facts)).toBe(CANDIDATE.login);
    expect(roleOf(facts, { ...CANDIDATE, login: 'renamed-candidate' })).toBe('payee');
    expect(roleOf(facts, { ...CANDIDATE, github_id: CANDIDATE.github_id + 1 })).toBe('other');
    const other = input!.pulls.find(pull => pull.number !== 901)!;
    expect(roleOf(facts, { github_id: other.author_id!, login: other.author })).toBe('other');
    expect(roleOf(facts, { github_id: input!.poster_id!, login: 'renamed-poster' })).toBe('owner');
    expect(facts.record?.to).toBe(CANDIDATE.login);
    if (provider !== 'manual') expect(input!.charge).toMatchObject({ provider, origin: 'owner' });
  });

  it('loads a standing record even after there are no remaining merged pulls', async () => {
    await record();
    await r.env.DB.prepare("UPDATE pull_requests SET state = 'closed', on_default = NULL, landing_sha = NULL WHERE bounty_id = ? AND number != 901").bind(ID).run();
    const [input] = await loadPayments(r.env.DB, 'b.id = ?', ID);
    expect(input).toBeDefined();
    const facts = factsOf(input!);
    expect(payeeOf(facts)).toBe(CANDIDATE.login);
    expect(roleOf(facts, CANDIDATE)).toBe('payee');
  });

  it('does not grant the recorded login a payee role when GitHub supplied no author ID', async () => {
    await record();
    await r.env.DB.prepare('UPDATE pull_requests SET author_id = NULL WHERE bounty_id = ? AND number = 901').bind(ID).run();
    const [input] = await loadPayments(r.env.DB, 'b.id = ?', ID);
    const facts = factsOf(input!);
    expect(payeeOf(facts)).toBe(CANDIDATE.login);
    expect(roleOf(facts, CANDIDATE)).toBe('other');
    expect(ownerOnlyAllowed(facts, CANDIDATE)).toBe(false);
  });
});

it('keeps numeric ownership in the empty-payment fallback, with no name-based fallback', () => {
  const row = { id: ID, title: 'Not merged', repository: 'example/repository', amount: 45, poster: 'poster', poster_id: 61 };
  const facts = factsOf(emptyPayment(row));
  expect(facts.merged).toEqual([]);
  expect(payeeOf(facts)).toBeNull();
  expect(roleOf(facts, { github_id: 61, login: 'renamed-poster' })).toBe('owner');
  expect(roleOf(facts, { github_id: 62, login: row.poster })).toBe('other');
  expect(roleOf(factsOf(emptyPayment({ ...row, poster_id: null })), { github_id: 61, login: row.poster })).toBe('other');
  expect(roleOf(facts, null)).toBe('other');
});
