// AC1: a bounty stands by its acceptance, not by its issue: what the lists say, and whether the circle asks about it.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { refresh } from '../../packages/box-platform/src/refresh.js';
import type { StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { fillToDo } from '../../packages/box-platform/src/to-do.js';
import { recordRefund } from '../../packages/box-platform/src/charge.js';
import { byCommand, tellAccepts, tellPosted, askJson, MINUTE, NOW, recordByHand, rig, type Rig } from './support.js';

const REPOSITORY = 'example-tidepool/ledger';
const OWNER = 'example-mara';
const DAY = 86400000;
const SHA = 'a'.repeat(40);
const idOf = (n: number) => `bt-${String(n).padStart(12, '0')}`;
const before = (ms: number) => new Date(NOW - ms).toISOString();
const bounty = (n: number): StandinIssue => ({
  id: idOf(n), repository: REPOSITORY, number: n, title: 't', task: `t ${n}`, poster: OWNER, amount: 45, createdAt: before(DAY), comments: [],
  pulls: [{ number: 100 + n, author: 'example-fern', state: 'open', created_at: before(DAY), commits: [SHA] }]
});

describe('AC1 — an accepted bounty whose issue is open', { timeout: 120000 }, () => {
  let r: Rig;
  beforeEach(async () => {
    r = await rig('token');
    r.standin.repositories.set(REPOSITORY, { language: 'Go', visibility: 'public' });
  });
  afterEach(() => r.close());

  const issue = (n: number) => r.standin.issues.find(entry => entry.number === n)!;
  const run = async (after = MINUTE) => { r.clock.at += after; await tellAccepts(r.env, r.standin); await refresh(r.env); };
  const accept = (n: number) => {
    const at = new Date(r.clock.at).toISOString();
    issue(n).comments!.push(byCommand({ login: OWNER, association: 'OWNER', body: `omakase accept ${idOf(n)} #${100 + n} ${SHA}`, created_at: at, updated_at: at }));
    Object.assign(issue(n), { updatedAt: at });
  };
  const merge = (n: number) => {
    const at = new Date(r.clock.at).toISOString();
    Object.assign(issue(n).pulls![0]!, { state: 'closed', merged_at: at });
  };
  const hold = async (...numbers: number[]) => {
    r.standin.issues.push(...numbers.map(bounty));
    await tellPosted(r.env, r.standin);
    await run();
    await run();
  };
  const acceptedRow = async (n: number) => (await r.env.DB.prepare('SELECT pull_number FROM acceptances WHERE bounty_id = ?').bind(idOf(n)).first<{ pull_number: number }>())?.pull_number ?? null;
  /** Whether the next run's question asks about this bounty. */
  const asked = async (n: number): Promise<boolean> => {
    r.standin.questions.length = 0;
    await run();
    return r.standin.questions.some(question => question.includes(`box-bounty/${idOf(n)}`));
  };

  it('is accepted, not in the open list, and in the completed list', async () => {
    await hold(1, 2);
    accept(1);
    await run();
    expect(await acceptedRow(1)).toBe(101);
    expect((await askJson(r, handle, `/bounties/${idOf(1)}.json`)).body.bounty.state).toBe('accepted');
    expect((await r.env.DB.prepare('SELECT issue_state FROM bounties WHERE id = ?').bind(idOf(1)).first())).toEqual({ issue_state: 'open' });
    const ids = async (query: string) => JSON.stringify((await askJson(r, handle, `/api/bounties${query}`)).body);
    expect(await ids('')).not.toContain(idOf(1));
    expect(await ids('')).toContain(idOf(2));
    expect(await ids('?show=completed')).toContain(idOf(1));
  });

  // @guards BD3
  it('is asked about until it is paid, as one with nothing accepted is', async () => {
    await hold(1, 2);
    accept(1);
    await run();
    expect(await asked(1)).toBe(true);
    expect(await asked(2)).toBe(true);
    await recordByHand(r.env.DB, idOf(1), 'example-fern', new Date(r.clock.at).toISOString());
    expect(await asked(1)).toBe(false);
  });

  it('a merged one nobody accepted is asked about until it is paid, and again when the payment is taken back', async () => {
    await hold(1);
    merge(1);
    await run();
    expect(await acceptedRow(1)).toBeNull();
    expect(await asked(1)).toBe(true);
    await recordByHand(r.env.DB, idOf(1), 'example-fern', new Date(r.clock.at).toISOString());
    expect(await asked(1)).toBe(false);
    await r.env.DB.prepare('UPDATE paid_clicks SET withdrawn = 1').run();
    await fillToDo(r.env.DB, r.clock.at); // Written by hand here; the daily pass finds it.
    expect(await asked(1)).toBe(true);
    await r.env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, amount, at) VALUES (?, 'paid', 101, 'example-fern', 45, ?)`).bind(idOf(1), r.clock.at).run();
    expect(await asked(1)).toBe(false);
    await recordByHand(r.env.DB, idOf(1), 'example-fern', new Date(r.clock.at).toISOString());
    await r.env.DB.prepare(`UPDATE paid_clicks SET withdrawn = 1`).run();
    await r.env.DB.prepare(`UPDATE charges SET payment_intent = 'pi_returned'`).run();
    await recordRefund(r.env, 'pi_returned', null, r.clock.at); // The real write: it puts the bounty back in the circle.
    expect(await asked(1)).toBe(true);
  });

  it('a change on its issue is saved by the next run, as on a closed one', async () => {
    await hold(1, 2);
    accept(1);
    await run();
    await run();
    issue(1).title = 'A new title';
    await run();
    expect(await r.env.DB.prepare('SELECT title FROM bounties WHERE id = ?').bind(idOf(1)).first()).toEqual({ title: 'A new title' });
  });
});
