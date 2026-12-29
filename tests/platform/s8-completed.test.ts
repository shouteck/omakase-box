// S8: the board's completed list, from its facts. Each fixture is written straight to the store (the same way support.ts seeds a
// listed bounty); no GitHub request is made by any answer, and the page's own payment answer is the reference for every chip.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { chipFor, sideState } from '../../packages/box-platform/components/side-state.js';
import { askJson, NOW, type Rig, recordByHand, rig } from './support.js';

const DAY = 86400000;
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
const ORIGIN = 'http://board.test';

type Seed = { number: number; reward: number; closed?: boolean };
/** One bounty on its own issue, written straight to the store; returns its id. */
async function seed(r: Rig, { number, reward, closed = false }: Seed): Promise<string> {
  const id = `bt-${String(number).padStart(12, '0')}`;
  const repository = 'example-org/repo-s8';
  await r.env.DB.prepare(`INSERT INTO repositories (name, default_branch, read_at) VALUES (?, 'main', ?) ON CONFLICT (name) DO NOTHING`).bind(repository, NOW).run();
  await r.env.DB.prepare(`INSERT INTO bounties (id, repository, issue_number, title, task, poster, poster_id, issue_state, closed_at, amount, created_at, work_commit, seen_at)
    VALUES (?, ?, ?, ?, ?, 'owner', 8001, ?, ?, ?, ?, ?, ?)`)
    .bind(id, repository, number, `Issue #${number}`, `Task for issue #${number}`, closed ? 'closed' : 'open', closed ? ago(20) : null, reward, new Date(NOW).toISOString(), '0'.repeat(40), NOW).run();
  return id;
}
const pull = (r: Rig, id: string, number: number, author: string, merged: string | null) =>
  r.env.DB.prepare(`INSERT INTO pull_requests (bounty_id, number, author, author_id, state, opened_at, merged_at, pushed) VALUES (?, ?, ?, ?, ?, ?, ?, 0)`)
    .bind(id, number, author, 500 + number, merged === null ? 'open' : 'merged', ago(30), merged).run();
const accept = (r: Rig, id: string, number: number, at: string) =>
  r.env.DB.prepare(`INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES (?, ?, ?, ?, ?)`).bind(id, number, 'c'.repeat(40), number, at).run();
const charge = (r: Rig, id: string, state: string, solver: string, number: number, provider: string | null = null) =>
  r.env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, payment_method, payment_intent, at, provider, origin) VALUES (?, ?, ?, ?, 'acct_s8', 10, 'card', 'pi_s8', ?, ?, 'merge')`)
    .bind(id, state, number, solver, NOW, provider).run();

/** The board's answer for a page of the list; the request names the address exactly as the page sends it. */
const board = async (r: Rig, query: string) => (await askJson(r, handle, `/api/board${query}`));
/** The side state a listed row gets from its payment facts, read as a visitor with no account (the board is anonymous). */
const kindOf = (view: { payment: unknown; payees?: unknown[]; role?: string | null }, amount: number) =>
  sideState({ role: null, payees: [], payee_ready: null, ...view }, { poster: 'poster', solutions: [], accepted: null, approval: null }, amount, '').kind;
const chipOf = (item: { payment: unknown; amount: number }) => kindOf({ payment: item.payment }, item.amount);

describe('the completed list: which bounties, in what order, with which words', () => {
  let r: Rig;
  const id: Record<string, string> = {};
  beforeAll(async () => {
    r = await rig();
    r.clock.at = NOW;
    // Open: no solution, nothing settled.
    id.open = await seed(r, { number: 1, reward: 30 });
    // Accepted, with its pull merged; the solver is the one the owner chose.
    id.accepted = await seed(r, { number: 2, reward: 10 });
    await pull(r, id.accepted, 2, 'alice', ago(3));
    await accept(r, id.accepted, 2, ago(2));
    // Merged and counted, no acceptance: the merge time is its completion time.
    id.merged = await seed(r, { number: 3, reward: 20 });
    await pull(r, id.merged, 3, 'bob', ago(5));
    // Paid by hand, recorded by the owner, to a merged author.
    id.byHand = await seed(r, { number: 4, reward: 40 });
    await pull(r, id.byHand, 4, 'carol', ago(6));
    await recordByHand(r.env.DB, id.byHand, 'carol', ago(1), 40);
    // No reward, one merged author: completed, with no chip, and the author named.
    id.noReward = await seed(r, { number: 5, reward: 0 });
    await pull(r, id.noReward, 5, 'dave', ago(7));
    // Two counted merges and no choice yet: no name; the chip says what is due.
    id.twoMerged = await seed(r, { number: 6, reward: 50 });
    await pull(r, id.twoMerged, 6, 'eve', ago(4));
    await pull(r, id.twoMerged, 7, 'frank', ago(3));
    // Accepted, then refunded by Stripe: the page's own word for it.
    id.refunded = await seed(r, { number: 8, reward: 5 });
    await pull(r, id.refunded, 8, 'gina', ago(1.5));
    await accept(r, id.refunded, 8, ago(1));
    await charge(r, id.refunded, 'refunded', 'gina', 8);
    // Paid by Stripe to the solver.
    id.paid = await seed(r, { number: 9, reward: 25 });
    await pull(r, id.paid, 9, 'hank', ago(0.5));
    await charge(r, id.paid, 'paid', 'hank', 9);
    // Disputed by the card's bank, and a payment still charging.
    id.disputed = await seed(r, { number: 10, reward: 15 });
    await pull(r, id.disputed, 10, 'ivy', ago(8));
    await charge(r, id.disputed, 'disputed', 'ivy', 10);
    id.charging = await seed(r, { number: 11, reward: 35 });
    await pull(r, id.charging, 11, 'jay', ago(9));
    await charge(r, id.charging, 'charging', 'jay', 11);
    // Not completed: closed with nothing accepted, a withdrawn record, a merge that does not count.
    id.closedNone = await seed(r, { number: 13, reward: 60, closed: true });
    id.withdrawn = await seed(r, { number: 14, reward: 60 });
    await recordByHand(r.env.DB, id.withdrawn, 'kim', ago(2), 60);
    await r.env.DB.prepare('UPDATE paid_clicks SET withdrawn = 1 WHERE bounty_id = ?').bind(id.withdrawn).run();
    id.notCounted = await seed(r, { number: 15, reward: 60 });
    await pull(r, id.notCounted, 15, 'owner', ago(2)); // the poster's own
    await r.env.DB.prepare('UPDATE pull_requests SET author_id = 8001 WHERE bounty_id = ?').bind(id.notCounted).run(); // one account, one id
  }, 120000);
  afterAll(() => r.close());

  const completedIds = ['byHand', 'noReward', 'twoMerged', 'refunded', 'paid', 'disputed', 'charging', 'merged', 'accepted'];

  it('lists exactly the completed bounties, and the open list is only the open one', async () => {
    const answer = (await board(r, '?show=completed&sort=newest')).body;
    expect(answer.bounties.map((b: { id: string }) => b.id).sort()).toEqual(completedIds.map(name => id[name]).sort());
    expect(answer.completed_total).toBe(9);
    // Open: the bounty with no solution, the one whose recorded payment was withdrawn (still unpaid), and the one whose only
    // merged pull request is the poster's own.
    expect(answer.open_total).toBe(3);
    const open = (await board(r, '')).body;
    expect(open.bounties.map((b: { id: string }) => b.id).sort()).toEqual([id.open, id.withdrawn, id.notCounted].sort());
    expect(open.completed_total).toBe(9);
    expect(open.open_total).toBe(3);
  });

  it('sorts newest by completion: the acceptance time, else the first merge that counts', async () => {
    const answer = (await board(r, '?show=completed')).body;
    // Newest first: paid (merged 0.5 days ago), refunded (accepted 1 day ago), accepted (accepted 2 days ago), twoMerged (first merge 4 days ago),
    // merged (5), byHand (merged 6, its record a day later does not move it), noReward (7), disputed (8), charging (9).
    expect(answer.bounties.map((b: { id: string }) => b.id)).toEqual([
      id.paid, id.refunded, id.accepted, id.twoMerged, id.merged, id.byHand, id.noReward, id.disputed, id.charging
    ]);
  });

  it('sorts by reward on request, newest first within a reward', async () => {
    const answer = (await board(r, '?show=completed&sort=reward')).body;
    expect(answer.bounties.map((b: { amount: number }) => b.amount)).toEqual([50, 40, 35, 25, 20, 15, 10, 5, 0]);
  });

  it('says when each completed bounty completed, and the age in days', async () => {
    const answer = (await board(r, '?show=completed')).body;
    const paid = answer.bounties.find((b: { id: string }) => b.id === id.paid);
    expect(paid.completed_at).toBe(new Date(NOW - 0.5 * DAY).toISOString());
    expect(paid.age_days).toBe(0);
    const twoMerged = answer.bounties.find((b: { id: string }) => b.id === id.twoMerged);
    expect(twoMerged.age_days).toBe(4);
  });

  it('names the solver the payment facts name; none while the owner chooses between several', async () => {
    const answer = (await board(r, '?show=completed')).body;
    const solver = Object.fromEntries(answer.bounties.map((b: { id: string; solver: string | null }) => [b.id, b.solver]));
    expect(solver).toEqual({
      [id.paid as string]: 'hank', [id.refunded as string]: 'gina', [id.accepted as string]: 'alice', [id.twoMerged as string]: null, [id.merged as string]: 'bob', [id.byHand as string]: 'carol',
      [id.noReward as string]: 'dave', [id.disputed as string]: 'ivy', [id.charging as string]: 'jay'
    });
  });

  it.each([
    ['byHand', 'Paid by hand', 'blue'], ['paid', 'Paid', 'green'], ['twoMerged', 'Payment due', 'blue'], ['refunded', 'Payment due', 'blue'],
    ['disputed', 'Payment due', 'blue'], ['charging', 'Payment due', 'blue'], ['merged', 'Payment due', 'blue'], ['accepted', 'Payment due', 'blue']
  ])('the chip of %s is %s (%s)', async (name, text, tone) => {
    const item = (await board(r, '?show=completed')).body.bounties.find((b: { id: string }) => b.id === id[name]);
    expect(chipFor(chipOf(item))).toEqual({ text, tone });
  });

  it('a bounty with no reward has no chip', async () => {
    const item = (await board(r, '?show=completed')).body.bounties.find((b: { id: string }) => b.id === id.noReward);
    expect(chipOf(item)).toBe('none');
    expect(chipFor(chipOf(item))).toBeNull();
  });

  it('the chip on the list is the chip the bounty page gives the same bounty, for every completed bounty', async () => {
    const answer = (await board(r, '?show=completed')).body;
    expect(answer.bounties).toHaveLength(9);
    for (const item of answer.bounties) {
      const page = await askJson(r, handle, `/api/b/${item.id}/payment`);
      expect(page.status).toBe(200);
      expect(chipOf(item)).toBe(kindOf(page.body, item.amount));
    }
  });

  it('a closed bounty is in neither list; a merge that does not count leaves it open; a withdrawn record is open', async () => {
    const completed = (await board(r, '?show=completed&sort=newest')).body.bounties.map((b: { id: string }) => b.id);
    for (const name of ['closedNone', 'withdrawn', 'notCounted']) expect(completed).not.toContain(id[name]);
    const open = (await board(r, '')).body.bounties.map((b: { id: string }) => b.id);
    expect(open).not.toContain(id.closedNone);
    for (const name of ['withdrawn', 'notCounted']) expect(open).toContain(id[name]);
  });

  it('answers the search over titles, tasks and repositories, and counts the matches', async () => {
    const answer = (await board(r, `?show=completed&query=${encodeURIComponent(`Issue #8`)}`)).body;
    expect(answer.count).toBe(1);
    expect(answer.bounties[0].id).toBe(id.refunded);
    expect(answer.completed_total).toBe(9);
    expect((await board(r, '?show=completed&query=%25')).body.count).toBe(0);
  });

  it('refuses a filter, a sort the completed list does not have, and a bad page, by name with a next step', async () => {
    for (const [query, field] of [['?show=completed&language=Go', 'language'], ['?show=completed&sort=fewest', 'sort'], ['?show=completed&page=abc', 'page'], ['?show=later', 'show'], ['?show=completed&solutions=none', 'solutions']]) {
      const { status, body } = await askJson(r, handle, `/api/board${query}`);
      expect(status).toBe(400);
      expect(body.error).toContain(field);
      expect(body.error).toContain('Next:');
    }
  });

  it('shows no private field of a bounty, a solver or a payment', async () => {
    const text = JSON.stringify((await board(r, '?show=completed')).body);
    for (const word of ['maximum', 'payment_method', 'account_id', 'email', 'customer', 'payout', 'payment_intent']) expect(text).not.toContain(word);
  });

  it('bounties.json stays open-only', async () => {
    const feed = await (await handle(new Request(`${ORIGIN}/bounties.json`), r.env)).text();
    for (const name of ['accepted', 'byHand', 'paid']) expect(feed).not.toContain(id[name]);
    expect(feed).toContain(id.open);
  });
});

describe('the completed list pages, reads only the rows it shows, and makes no GitHub request', () => {
  let r: Rig;
  beforeAll(async () => {
    r = await rig();
    r.clock.at = NOW;
    for (let n = 0; n < 25; n++) {
      const bounty = await seed(r, { number: 100 + n, reward: 5 + n });
      await pull(r, bounty, 100 + n, `solver-${n}`, ago(n));
    }
  }, 120000);
  afterAll(() => r.close());

  it('pages twenty at a time and reports the same total on every page', async () => {
    const first = (await board(r, '?show=completed')).body;
    expect(first.count).toBe(25);
    expect(first.pages).toBe(2);
    expect(first.bounties).toHaveLength(20);
    const second = (await board(r, '?show=completed&page=2')).body;
    expect(second.bounties).toHaveLength(5);
    expect(second.completed_total).toBe(25);
  });

  it('reads the payment facts of the rows it shows only, and no other bounty', async () => {
    const reads: string[][] = [];
    const db = r.env.DB;
    const spied = { ...r.env, DB: { ...db, prepare: (sql: string) => {
      const statement = db.prepare(sql);
      return { ...statement, bind: (...values: unknown[]) => {
        if (sql.includes('b.id IN (SELECT value FROM json_each(?))')) reads.push(JSON.parse(values[0] as string) as string[]);
        return statement.bind(...(values as never[]));
      } };
    } } } as unknown as typeof r.env;
    const answer = await handle(new Request(`${ORIGIN}/api/board?show=completed&page=1`), spied);
    expect(answer.status).toBe(200);
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every(ids => ids.length <= 20)).toBe(true);
    const shown = (await answer.json() as { bounties: { id: string }[] }).bounties.map(b => b.id);
    expect(new Set(reads.flat())).toEqual(new Set(shown));
  });

  it('answers with no GitHub request: its address is unreachable and the answer is still whole', async () => {
    const offline = { ...r.env, GITHUB_API: 'http://127.0.0.1:9' };
    const answer = await handle(new Request(`${ORIGIN}/api/board?show=completed`), offline);
    expect(answer.status).toBe(200);
    expect((await answer.json() as { count: number }).count).toBe(25);
    const open = await handle(new Request(`${ORIGIN}/api/board`), offline);
    expect(open.status).toBe(200);
    expect((await open.json() as { completed_total: number }).completed_total).toBe(25);
  });
});

describe('a nothing-completed board', () => {
  let r: Rig;
  beforeAll(async () => {
    r = await rig();
    r.clock.at = NOW;
    await seed(r, { number: 300, reward: 5 });
  }, 60000);
  afterAll(() => r.close());

  it('has no completed bounty, and says so in its totals', async () => {
    const answer = (await board(r, '?show=completed')).body;
    expect(answer.count).toBe(0);
    expect(answer.completed_total).toBe(0);
    expect(answer.open_total).toBe(1);
    expect(answer.bounties).toEqual([]);
  });
});
