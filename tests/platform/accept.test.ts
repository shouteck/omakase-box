// Accepting (PF71), on the real routes, the real comment reader and the real settle, against the Stripe stand-in.
// The owner accepts one solution by comment; accepting starts the payment. Merging counts as accepting. One reward per bounty.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { settleCharges } from '../../packages/box-platform/src/charge.js';
import { refresh } from '../../packages/box-platform/src/refresh.js';
import { removeBounty } from '../../packages/box-platform/src/store.js';
import { type StandinIssue, type StandinPull } from '../../packages/box-platform/standin/standin.js';
import { MINUTE, NOW, recordByHand, rig, type Rig, refreshUntilDone } from './support.js';
import { PayPalStandin } from './paypal-standin.js';
import { StripeStandin } from './stripe-standin.js';

type Comment = NonNullable<StandinIssue['comments']>[number];
const ORIGIN = 'https://board.test';
const OWNER = 'example-mara';
const OWNER_ID = 8001;
const SOLVER = 'example-quill';
const SOLVER_ID = 7001;
const OTHER = 'example-rowan';
const REPOSITORY = 'example-org/ledger';
const WEBHOOK_SECRET = 'standin-webhook-word';
const ID = 'bt-00000000000a';
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const SHA_OTHER = 'c'.repeat(40);
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();

let r: Rig;
let s: StripeStandin;
let env: Rig['env'];

/** An open or merged pull request by the solver. `number` 7 has the commit SHA_A; 8 has SHA_B. */
const pull = (number: number, commit: string, over: Partial<StandinPull> = {}): StandinPull => ({ number, author: SOLVER, state: 'open', created_at: at(-5), commits: [commit], ...over });
const merge = (target: StandinPull, minute: number): Partial<StandinPull> => ({ state: 'closed', merged: true, merged_at: at(minute) });

async function signIn(github_id: number, login: string): Promise<string> {
  const token = `session-${github_id}`;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  await env.DB.prepare('INSERT OR REPLACE INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)').bind([...digest].map(byte => byte.toString(16).padStart(2, '0')).join(''), github_id, login, NOW + 86400000 * 10).run();
  return token;
}
const post = async (path: string, token: string, body: unknown = {}) => {
  const response = await handle(new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: `__Host-board_session=${token}` }, body: JSON.stringify(body) }), env);
  return { status: response.status, body: await response.json() as any };
};

/** The owner saves a card and allows automatic payment up to `maximum` (PF59). */
async function ownerOn(maximum = 45): Promise<void> {
  const token = await signIn(OWNER_ID, OWNER);
  expect((await post('/api/me/card', token)).status).toBe(200);
  s.sessionCustomer = (await env.DB.prepare('SELECT customer_id FROM pay_settings WHERE github_id = ?').bind(OWNER_ID).first<{ customer_id: string }>())!.customer_id;
  expect((await post('/api/me/card/saved', token, { session: 'cs_test_1', maximum })).status).toBe(200);
  expect((await post('/api/me/pay', token, { automatic: true, maximum })).status).toBe(200);
}
/** The solver connects through the route; Stripe then says they are ready. */
async function solverReady(): Promise<string> {
  const token = await signIn(SOLVER_ID, SOLVER);
  expect((await post('/api/me/stripe/connect', token, { country: 'US' })).status).toBe(200);
  const { account_id } = (await env.DB.prepare('SELECT account_id FROM stripe_accounts WHERE github_id = ?').bind(SOLVER_ID).first<{ account_id: string }>())!;
  s.accounts.get(account_id)!.charges_enabled = true;
  await post('/api/me/stripe/read', token);
  return account_id;
}

/** The issue as GitHub has it now, read by the board. Pull requests and comments are changed through `board`. */
const board = () => r.standin.issues[0]!;
async function look(): Promise<void> {
  r.clock.at += 16 * MINUTE; // A bounty's details, and with them its comments, are read again once they are stale (about every 15 minutes).
  await refreshUntilDone(r);
  await settleCharges(env);
}
const say = (body: string, minute: number, login = OWNER, edited = false): Comment => {
  const comment: Comment = { login, association: login === OWNER ? 'OWNER' : 'NONE', body, created_at: at(minute), updated_at: edited ? at(minute + 1) : at(minute) };
  board().comments!.push(comment);
  return comment;
};
const accept = (number: number, sha: string, minute: number, login = OWNER) => say(`omakase accept ${ID} #${number} ${sha}`, minute, login);
const unaccept = (minute: number) => say(`omakase unaccept ${ID}`, minute);
const charged = () => s.charged(accountId);
const acceptance = async () => await env.DB.prepare('SELECT pull_number FROM acceptances WHERE bounty_id = ?').bind(ID).first<{ pull_number: number }>() ?? null;
let accountId = '';

/** An open posted bounty with automatic payment on, the solver ready, and the given pull requests. */
async function open(pulls: StandinPull[], maximum = 45): Promise<void> {
  await ownerOn(maximum);
  accountId = await solverReady();
  r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
  r.standin.issues = [{ id: ID, repository: REPOSITORY, number: 1, title: 'Fix it', task: 'Fix it.', poster: OWNER, amount: 45, createdAt: at(-1), state: 'open', pulls, comments: [] }];
  r.clock.at = NOW + MINUTE;
  await refreshUntilDone(r);
}
/** A pull request merges on GitHub: it is read as merged, then the board looks at it. */
async function mergeOn(number: number, minute: number): Promise<void> {
  const target = board().pulls!.find(entry => entry.number === number)!;
  Object.assign(target, merge(target, minute));
  board().state = board().pulls!.every(entry => entry.state === 'closed') ? 'closed' : 'open';
  if (board().state === 'closed') board().closedAt = at(minute);
  r.clock.at += 16 * MINUTE;
  await refreshUntilDone(r);
}

beforeEach(async () => {
  r = await rig();
  s = new StripeStandin();
  r.standin.accountIds.set(OWNER, OWNER_ID);
  r.standin.accountIds.set(SOLVER, SOLVER_ID);
  env = { ...r.env, STRIPE_SECRET_KEY: 'standin-key', STRIPE_API: await s.start(), STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET };
});
afterEach(async () => { await s.stop(); await r.close(); });

describe('PF71: accepting starts a payment', () => {
  it('accept without a merge charges once', async () => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_A, 3);
    await look(); await look();
    expect(charged()).toMatchObject([{ amount: 4500, metadata: { bounty: ID } }]);
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });

  // A draft is not shown as a solution, but the owner's accept of one stands: it is charged and it is shown.
  it('accepting a draft pays it, and it is shown once accepted', async () => {
    await open([pull(7, SHA_A, { draft: true })]);
    const shown = async () => ((await (await handle(new Request(`${ORIGIN}/bounties/${ID}.json`), env)).json()) as any).bounty.solution_list.map((entry: any) => entry.number);
    expect(await shown()).toEqual([]);
    accept(7, SHA_A, 3);
    await look(); await look();
    expect(charged()).toMatchObject([{ amount: 4500 }]);
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect(await shown()).toEqual([7]);
  });

  it('accept on an issue already closed with nothing accepted is counted and charges once', async () => {
    await open([pull(7, SHA_A)]);
    board().state = 'closed'; board().closedAt = at(3);
    await look();
    expect(await acceptance()).toBeNull();
    accept(7, SHA_A, 5);
    r.clock.at += 60 * MINUTE; // A closed bounty the search does not name is read again after an hour.
    await look();
    await look();
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect(charged()).toHaveLength(1);
  });

  it('accept then merge of the same solution charges once', async () => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_A, 3);
    await look();
    await mergeOn(7, 6); await look();
    expect(charged()).toHaveLength(1);
  });

  it('accept A then merge B pays A only', async () => {
    await open([pull(7, SHA_A), pull(8, SHA_B)]);
    accept(7, SHA_A, 3);
    await look();
    await mergeOn(8, 6); await look();
    expect(charged()).toHaveLength(1);
    expect(await env.DB.prepare('SELECT pull_number FROM charges WHERE bounty_id = ?').bind(ID).first()).toEqual({ pull_number: 7 });
  });

  it('merge A then accept B pays A only', async () => {
    await open([pull(7, SHA_A), pull(8, SHA_B)]);
    await mergeOn(7, 4); await look();
    accept(8, SHA_B, 6); await look();
    expect(await acceptance()).toBeNull();
    expect(charged()).toHaveLength(1);
    expect(await env.DB.prepare('SELECT pull_number FROM charges WHERE bounty_id = ?').bind(ID).first()).toEqual({ pull_number: 7 });
  });

  it('two merged, then accept one: pays that one', async () => {
    await open([pull(7, SHA_A, { state: 'closed', merged: true, merged_at: at(4) }), pull(8, SHA_B, { state: 'closed', merged: true, merged_at: at(5) })]);
    await look();
    expect(charged()).toHaveLength(0);
    accept(8, SHA_B, 6); await look();
    expect(charged()).toHaveLength(1);
    expect(await env.DB.prepare('SELECT pull_number FROM charges WHERE bounty_id = ?').bind(ID).first()).toEqual({ pull_number: 8 });
  });

  it.each([
    ['somebody else', (): void => { accept(7, SHA_A, 3, OTHER); }],
    ['an edited comment', (): void => { say(`omakase accept ${ID} #7 ${SHA_A}`, 3, OWNER, true); }],
    ['an unknown pull request', (): void => { accept(99, SHA_A, 3); }]
  ])('accept by %s: nothing is charged', async (_, act) => {
    await open([pull(7, SHA_A)]);
    act();
    await look(); await look();
    expect(charged()).toHaveLength(0);
    expect(await acceptance()).toBeNull();
  });

  it('an edited comment is said on the page\'s answer, and only then', async () => {
    const page = async () => (await (await handle(new Request(`${ORIGIN}/api/b/${ID}`), env)).json() as any).bounty;
    await open([pull(7, SHA_A)]);
    expect(await page()).not.toHaveProperty('accept_comment_edited');
    say(`omakase accept ${ID} #7 ${SHA_A}`, 3, OWNER, true);
    await look();
    expect((await page()).accept_comment_edited).toBe(true);
  });

  it('an accept dated before automatic payment was on: nobody is named, and nothing is charged', async () => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_A, 3);
    await env.DB.prepare('UPDATE automatic_payment SET on_at = ?').bind(at(10)).run();
    await look(); await look();
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect((await (await handle(new Request(`${ORIGIN}/bounties/${ID}.json`), env)).json() as any).bounty.automatic_payment_to).toEqual([]);
    expect(charged()).toHaveLength(0);
  });

  it('unaccept before a charge: nothing is charged, and accepting B then pays B', async () => {
    await open([pull(7, SHA_A), pull(8, SHA_B)]);
    accept(7, SHA_A, 3); unaccept(4);
    await look(); await look();
    expect(charged()).toHaveLength(0);
    accept(8, SHA_B, 6); await look(); await look();
    expect(charged()).toHaveLength(1);
    expect(await env.DB.prepare('SELECT pull_number FROM charges WHERE bounty_id = ?').bind(ID).first()).toEqual({ pull_number: 8 });
  });

  it('unaccept found by the re-read before the charge: nothing is charged', async () => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_A, 3);
    r.clock.at += 16 * MINUTE;
    await refreshUntilDone(r);
    // The unaccept is posted while the charge is being decided: the comments are read again just before the charge.
    const nativeFetch = globalThis.fetch;
    let posted = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
      if (!posted && url.origin === r.env.GITHUB_API && url.pathname.endsWith('/comments')) { posted = true; unaccept(4); }
      return nativeFetch(input, init);
    });
    await settleCharges(env);
    vi.restoreAllMocks();
    expect(posted).toBe(true);
    expect(charged()).toHaveLength(0);
    expect(await acceptance()).toBeNull();
  });

  it('unaccept after a payment: the payment stands and nobody else is paid', async () => {
    await open([pull(7, SHA_A), pull(8, SHA_B)]);
    accept(7, SHA_A, 3); await look();
    unaccept(6); accept(8, SHA_B, 7); await look(); await look();
    expect(charged()).toHaveLength(1);
    expect(await env.DB.prepare('SELECT pull_number FROM charges WHERE bounty_id = ?').bind(ID).first()).toEqual({ pull_number: 7 });
  });

  it('a payment made by hand after accepting: no charge', async () => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_A, 3); await recordByHand(env.DB, ID, SOLVER, new Date(NOW + 4 * MINUTE).toISOString());
    await look(); await look();
    expect(charged()).toHaveLength(0);
  });

  it('automatic payment off: owed, not charged', async () => {
    await open([pull(7, SHA_A)]);
    await env.DB.prepare('UPDATE automatic_payment SET on_at = NULL, maximum = NULL WHERE github_id = ?').bind(OWNER_ID).run();
    accept(7, SHA_A, 3); await look(); await look();
    expect(charged()).toHaveLength(0);
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });

  it('above the maximum: not charged', async () => {
    await open([pull(7, SHA_A)], 40);
    accept(7, SHA_A, 3); await look(); await look();
    expect(charged()).toHaveLength(0);
  });

  it('reward edited on the issue: not charged', async () => {
    await open([pull(7, SHA_A)]);
    board().amount = 50;
    accept(7, SHA_A, 3); await look(); await look();
    expect(charged()).toHaveLength(0);
  });

  it('solver not connected: owed, not charged', async () => {
    await ownerOn();
    r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
    r.standin.issues = [{ id: ID, repository: REPOSITORY, number: 1, title: 'Fix it', task: 'Fix it.', poster: OWNER, amount: 45, createdAt: at(-1), state: 'open', pulls: [pull(7, SHA_A)], comments: [] }];
    r.clock.at = NOW + MINUTE;
    await refreshUntilDone(r);
    accept(7, SHA_A, 3); await look(); await look();
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect(s.accounts.size).toBe(0);
  });

  it('the commit an accept names is kept and decides nothing: the pull request\'s commits are not asked for', async () => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_OTHER, 3);
    await look(); await look();
    expect(await env.DB.prepare('SELECT pull_number, commit_sha FROM acceptances WHERE bounty_id = ?').bind(ID).first()).toEqual({ pull_number: 7, commit_sha: SHA_OTHER });
    expect(charged()).toHaveLength(1);
    expect(r.standin.requests.filter(path => path.endsWith('/commits'))).toEqual([]);
  });

  it('reading the same comments twice changes nothing', async () => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_A, 3);
    await look(); await look(); await look();
    expect(charged()).toHaveLength(1);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM acceptances').first()).toEqual({ n: 1 });
  });
});

/** The pull request is closed without merging on GitHub; the board reads it closed. */
const closeUnmerged = (number: number, issueToo: boolean): void => {
  Object.assign(board().pulls!.find(entry => entry.number === number)!, { state: 'closed', merged: false });
  if (issueToo) { board().state = 'closed'; board().closedAt = at(9); }
};
/** One turn of the board: the details, and with them the comments, are read again. */
const nextRun = async (): Promise<void> => { r.clock.at += MINUTE; await refresh(env); };
const refreshNow = async (): Promise<void> => { r.clock.at += 16 * MINUTE; await refreshUntilDone(r); };

describe('PF71: an accepted solution closed without merging stays owed', () => {
  it.each([false, true])('automatic payment charges it once (the issue closed too: %s)', async issueToo => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_A, 3);
    await refreshNow();
    closeUnmerged(7, issueToo);
    await refreshNow(); await settleCharges(env); await settleCharges(env);
    expect(charged()).toHaveLength(1);
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });

  it.each([false, true])('without automatic payment it is shown as owed to its author (the issue closed too: %s)', async issueToo => {
    await open([pull(7, SHA_A)]);
    await env.DB.prepare('UPDATE automatic_payment SET on_at = NULL, maximum = NULL WHERE github_id = ?').bind(OWNER_ID).run();
    accept(7, SHA_A, 3);
    await refreshNow();
    closeUnmerged(7, issueToo);
    await refreshNow(); await settleCharges(env);
    expect(charged()).toHaveLength(0);
    const view = await (await handle(new Request(`${ORIGIN}/api/b/${ID}/payment`), env)).json() as any;
    expect(view.payment).toMatchObject({ state: 'owed', owed: { to: SOLVER, amount: 45 } });
  });

  it.each([false, true])('unaccept after it closed clears it: nothing is charged (the issue closed too: %s)', async issueToo => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_A, 3);
    await refreshNow();
    closeUnmerged(7, issueToo);
    await refreshNow();
    unaccept(5);
    await refreshNow(); await settleCharges(env);
    expect(await acceptance()).toBeNull();
    expect(charged()).toHaveLength(0);
  });

  it('an accept on a pull request already closed unmerged stands', async () => {
    await open([pull(7, SHA_A, { state: 'closed', merged: false })]);
    accept(7, SHA_A, 3);
    await refreshNow(); await settleCharges(env);
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect(charged()).toHaveLength(1);
  });
});

const autoOff = () => env.DB.prepare('UPDATE automatic_payment SET on_at = NULL, maximum = NULL WHERE github_id = ?').bind(OWNER_ID).run();
const pullOf = (number: number): StandinPull => board().pulls!.find(entry => entry.number === number)!;

describe('PF71: the choice is derived from all the comments at every turn', () => {
  it('accept A, unaccept, accept B, B closed unmerged: scanned again, B is still owed', async () => {
    await open([pull(7, SHA_A), pull(8, SHA_B)]);
    await autoOff();
    accept(7, SHA_A, 3); unaccept(4); accept(8, SHA_B, 5);
    await refreshNow();
    closeUnmerged(8, false);
    await refreshNow(); await refreshNow();
    expect(await acceptance()).toEqual({ pull_number: 8 });
  });

  it('the accepted commit is gone from its pull request: scanned again, it is still owed', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    accept(7, SHA_A, 3);
    await refreshNow();
    pullOf(7).commits = [SHA_OTHER];
    await refreshNow(); await refreshNow();
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });

  it('an accept read before its pull request was stands at a later turn', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    accept(8, SHA_B, 3);
    await refreshNow();
    expect(await acceptance()).toBeNull();
    board().pulls!.push(pull(8, SHA_B));
    await refreshNow();
    expect(await acceptance()).toEqual({ pull_number: 8 });
  });

  it('an unaccept during a payment in flight that then fails takes effect at the next turn', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    accept(7, SHA_A, 3);
    await refreshNow();
    await env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, at) VALUES (?, 'charging', 7, ?, ?, 45, ?)`)
      .bind(ID, SOLVER, accountId, r.clock.at).run();
    unaccept(6);
    await refreshNow();
    expect(await acceptance()).toEqual({ pull_number: 7 });
    await env.DB.prepare(`UPDATE charges SET state = 'declined' WHERE bounty_id = ?`).bind(ID).run();
    await refreshNow(); await refreshNow(); await settleCharges(env);
    expect(await acceptance()).toBeNull();
    expect(charged()).toHaveLength(0);
  });

  it('the bounty removed and listed again: the acceptance is still there', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    accept(7, SHA_A, 3);
    await refreshNow();
    await removeBounty(env.DB, ID);
    expect(await acceptance()).toEqual({ pull_number: 7 });
    await refreshNow(); await refreshNow();
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM bounties WHERE id = ?').bind(ID).first()).toEqual({ n: 1 });
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });

  it('the run a minute after an accept comment records it, and it is charged once', async () => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_A, 3);
    await nextRun();
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect(charged()).toHaveLength(0);
    await settleCharges(env);
    expect(charged()).toHaveLength(1);
  });

  it('a second run beside the charge: one charge', async () => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_A, 3);
    await nextRun();
    await Promise.all([nextRun(), settleCharges(env), settleCharges(env)]);
    await refreshNow(); await settleCharges(env); await nextRun(); await settleCharges(env);
    expect(charged()).toHaveLength(1);
  });

});

/** Comments by an account that is not the poster: never kept, however many. */
const chatter = (count: number) => { for (let n = 0; n < count; n++) say(`me too ${n}`, 2, OTHER); };
const remove = (comment: Comment) => { board().comments = board().comments!.filter(one => one !== comment); };
/** One turn of the board at the live Worker's cap of reads (worker.ts), as when the list is longer than a run. */
const shortRun = async (reads = 6): Promise<void> => { r.clock.at += 16 * MINUTE; await refresh({ ...env, GITHUB_TOKEN: 'standin-token', tickReads: reads }); };
const scan = async () => (await env.DB.prepare('SELECT value FROM meta WHERE key = ?').bind(`decision_scan/${ID}`).first<{ value: string }>())?.value;
/** GitHub answering `status` for the requests `matches` picks. */
function failing(matches: (url: URL) => boolean, status = 404): void {
  const nativeFetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    return url.origin === r.env.GITHUB_API && matches(url) ? Promise.resolve(new Response('{}', { status })) : nativeFetch(input, init);
  });
}

describe('FX3: the website\'s reading of a list, and what is fixed', () => {
  afterEach(() => vi.restoreAllMocks());
  /** Several turns, each too short for the whole list, until the saved scan is gone; `between` happens after the first. */
  async function overRuns(between: () => void = () => {}): Promise<void> {
    let saved = false;
    for (let turn = 0; turn < 30; turn++) {
      await shortRun();
      if (await scan() === undefined) { if (saved) return; continue; }
      if (!saved) between();
      saved = true;
    }
    throw new Error('the list was never read to its end');
  }

  it('more than 100 comments, over several runs: only the poster\'s decisions are held, and the choice is written at the end', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    accept(7, SHA_A, 3);
    chatter(450);
    await shortRun();
    expect(JSON.parse((await scan())!).found).toMatchObject([{ kind: 'accept', number: 7 }]);
    expect(await acceptance()).toBeNull();
    for (let turn = 0; turn < 10 && await scan() !== undefined; turn++) await shortRun();
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });

  it('a stranger posting hundreds of comments never grows what is held', async () => {
    await open([pull(7, SHA_A)]);
    chatter(600);
    await shortRun();
    expect(JSON.parse((await scan())!).found).toEqual([]);
    expect((await scan())!.length).toBeLessThan(200);
  });

  it('a list that fails halfway derives nothing: what was written stays until it is read to its end', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    const said = accept(7, SHA_A, 3);
    chatter(150);
    await refreshNow();
    expect(await acceptance()).toEqual({ pull_number: 7 });
    remove(said);
    failing(url => url.pathname.endsWith('/comments') && url.searchParams.get('page') === '2');
    await nextRun(); await refreshNow();
    expect(await acceptance()).toEqual({ pull_number: 7 });
    vi.restoreAllMocks();
    await refreshNow();
    expect(await acceptance()).toBeNull();
  });

  it.each(['deleted', 'edited'])('a decision found by an earlier run and %s since is not counted', async change => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    const said = accept(7, SHA_A, 3);
    chatter(450);
    await overRuns(() => { if (change === 'deleted') remove(said); else { said.updated_at = at(8); } });
    expect(r.standin.requests.some(path => /\/issues\/comments\/\d+$/.test(path))).toBe(true);
    expect(await acceptance()).toBeNull();
  });

  it('an unaccept found by an earlier run and deleted since: the accept stands again', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    accept(7, SHA_A, 3);
    const back = unaccept(4);
    chatter(450);
    await overRuns(() => remove(back));
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });

  it('a held decision GitHub does not answer about: nothing is written, and a later turn reads it', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    accept(7, SHA_A, 3);
    chatter(450);
    failing(url => /\/issues\/comments\/\d+$/.test(url.pathname), 500);
    for (let turn = 0; turn < 8; turn++) await shortRun();
    expect(await acceptance()).toBeNull();
    expect(await scan()).toBeDefined();
    vi.restoreAllMocks();
    await shortRun(); await shortRun();
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });

  const byId = () => r.standin.requests.filter(path => path.includes('/issues/comments/')).length;
  const held = async () => JSON.parse(await scan() ?? '{}') as { found?: unknown[]; checked?: number[] };
  const withToken = (over: object = {}) => ({ ...env, GITHUB_TOKEN: 'standin-token', ...over });
  /** A long issue whose poster's decisions are more than one run can check: the accept of 7, then eight that change nothing. */
  const longWithDecisions = (): Comment => {
    const standing = accept(7, SHA_A, 3);
    for (let n = 0; n < 8; n++) accept(99, SHA_A, 4);
    chatter(450);
    return standing;
  };

  it('more held decisions than one run can check: the checks are carried over runs, and the choice is derived', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    longWithDecisions();
    const perRun: number[] = [];
    for (let turn = 0; turn < 15 && await acceptance() === null; turn++) {
      const before = byId();
      await shortRun();
      perRun.push(byId() - before);
    }
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect(Math.max(...perRun)).toBeLessThan(9);
    expect(perRun.reduce((sum, count) => sum + count, 0)).toBe(9);
    expect(await scan()).toBeUndefined();
  });

  it('new comments arriving every run do not keep it from finishing', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    longWithDecisions();
    for (let turn = 0; turn < 15 && await acceptance() === null; turn++) { chatter(3); await shortRun(); }
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });

  it('a decision deleted after it was marked checked is not charged, and a look that cannot finish charges nothing', async () => {
    await open([pull(7, SHA_A)]);
    const standing = longWithDecisions();
    for (let turn = 0; turn < 15 && await acceptance() === null; turn++) await shortRun();
    expect(await acceptance()).toEqual({ pull_number: 7 });
    // The next pass, up to the run that marks the accept checked.
    for (let turn = 0; turn < 15 && ((await held()).checked?.length ?? 0) === 0; turn++) await shortRun();
    expect((await held()).checked).toContain((standing as Comment & { id: number }).id);
    await settleCharges(withToken({ tickReads: 4 }));
    expect(charged()).toHaveLength(0);
    remove(standing);
    r.clock.at += 6 * MINUTE;
    await settleCharges(withToken());
    expect(charged()).toHaveLength(0);
    expect(await acceptance()).toBeNull();
  });

  it('a reading from the first page to the end in one run asks for no comment by its id', async () => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_A, 3);
    chatter(150);
    await refreshNow();
    expect(r.standin.requests.filter(path => path.includes('/issues/comments/'))).toEqual([]);
  });

  it('an accept deleted between the decision and the charge: nothing is charged', async () => {
    await open([pull(7, SHA_A)]);
    const said = accept(7, SHA_A, 3);
    await refreshNow();
    expect(await acceptance()).toEqual({ pull_number: 7 });
    remove(said);
    await settleCharges(env);
    expect(charged()).toHaveLength(0);
    expect(await acceptance()).toBeNull();
  });

  it('the list not read to its end before a charge: nothing is charged', async () => {
    await open([pull(7, SHA_A)]);
    accept(7, SHA_A, 3);
    await refreshNow();
    failing(url => url.pathname.endsWith('/comments'));
    await settleCharges(env);
    expect(charged()).toHaveLength(0);
  });

  it.each(['charging', 'owner-paying', 'owner-must-authenticate', 'paid', 'refunded', 'disputed'])('an accept deleted while the charge is %s: nothing changes', async state => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    const said = accept(7, SHA_A, 3);
    await refreshNow();
    await env.DB.prepare(`INSERT INTO charges (bounty_id, state, pull_number, solver, account_id, amount, at) VALUES (?, ?, 7, ?, ?, 45, ?)`).bind(ID, state, SOLVER, accountId, r.clock.at).run();
    remove(said);
    await refreshNow();
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });

  it('an accept deleted after it was paid: nothing changes, and nothing more is charged', async () => {
    await open([pull(7, SHA_A)]);
    const said = accept(7, SHA_A, 3);
    await refreshNow(); await settleCharges(env);
    expect(charged()).toHaveLength(1);
    remove(said);
    await refreshNow(); await settleCharges(env);
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect(charged()).toHaveLength(1);
  });

  it('the solver\'s record fixes the choice; withdrawn, the next turn derives it from all comments', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    const said = accept(7, SHA_A, 3);
    await refreshNow();
    await recordByHand(env.DB, ID, SOLVER, at(4));
    remove(said);
    await refreshNow();
    expect(await acceptance()).toEqual({ pull_number: 7 });
    await env.DB.prepare('UPDATE paid_clicks SET withdrawn = 1').run();
    await refreshNow();
    expect(await acceptance()).toBeNull();
    // A comment made before the record counts again: the record is no cut-off.
    accept(7, SHA_A, 2);
    await refreshNow();
    expect(await acceptance()).toEqual({ pull_number: 7 });
  });
});

describe('PF73: an accepted bounty reads as accepted everywhere', () => {
  const read = async (path: string, token: string | null = null) => {
    const response = await handle(new Request(`${ORIGIN}${path}`, { headers: token === null ? {} : { cookie: `__Host-board_session=${token}` } }), env);
    return { status: response.status, body: await response.json() as any };
  };
  const detail = async () => (await read(`/api/b/${ID}`)).body.bounty;

  it('the detail says accepted, names the solution, is not open, and the feed leaves it out until unaccepted', async () => {
    await open([pull(7, SHA_A), pull(8, SHA_B)]);
    await autoOff();
    expect((await detail()).state).toBe('solutions-waiting');
    accept(8, SHA_B, 3);
    await refreshNow();
    const bounty = await detail();
    expect(bounty.state).toBe('accepted');
    expect(bounty.accepted).toEqual({ pull_request: 8 });
    expect((await read(`/bounties/${ID}.json`)).body.bounty.accepted).toEqual({ pull_request: 8, commit: SHA_B, author: SOLVER, at: at(3) });
    const feedIds = (body: any) => body.bounties.map((entry: { id: string }) => entry.id);
    expect(feedIds((await read('/bounties.json')).body)).not.toContain(ID);
    unaccept(6);
    await refreshNow();
    const again = await detail();
    expect(again.state).toBe('solutions-waiting');
    expect(again.accepted).toBeNull();
    expect(feedIds((await read('/bounties.json')).body)).toContain(ID);
  });

  it('one merge and no acceptance stays merged', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    await mergeOn(7, 4);
    expect((await detail()).state).toBe('merged');
  });

  it('an accepted, unmerged solution is owed now, and the author is shown as able to take it', async () => {
    await open([pull(7, SHA_A)]);
    await autoOff();
    accept(7, SHA_A, 3);
    await refreshNow();
    const { bounty } = (await read(`/bounties/${ID}.json`)).body;
    expect(bounty.payment).toMatchObject({ state: 'owed', owed: { to: SOLVER, amount: 45 } });
    expect(bounty.solution_list).toMatchObject([{ number: 7, author: SOLVER }]);
  });

  it('the poster sees it as due and the solver as owed; after payment the poster sees paid', async () => {
    await open([pull(7, SHA_A)]);
    const posterToken = await signIn(OWNER_ID, OWNER);
    const solverToken = await signIn(SOLVER_ID, SOLVER);
    await autoOff();
    accept(7, SHA_A, 3);
    await refreshNow();
    const mine = (await read('/api/me', posterToken)).body.bounties.list;
    expect(mine.find((row: { id: string }) => row.id === ID)).toMatchObject({ stage: 'due', reward: 45 });
    const owed = (await read('/api/me', solverToken)).body.owed_to_you;
    expect(owed).toMatchObject([{ id: ID, amount: 45, to: SOLVER }]);
    await env.DB.prepare('UPDATE automatic_payment SET on_at = ?, maximum = 45 WHERE github_id = ?').bind(NOW, OWNER_ID).run();
    await refreshNow(); await settleCharges(env);
    expect(charged()).toHaveLength(1);
    const after = (await read('/api/me', posterToken)).body.bounties.list.find((row: { id: string }) => row.id === ID);
    expect(after.stage).toBe('paid');
  });
});

describe('LK1: once a solution is owed, only the owed ones are named as paid automatically', () => {
  const THIRD = 'example-sage';
  const named = async () => (await (await handle(new Request(`${ORIGIN}/bounties/${ID}.json`), env)).json() as any).bounty.automatic_payment_to as string[];
  /** A, B and C: each solver ready before anything here is merged or accepted. */
  async function three(numbers: number[]): Promise<void> {
    const all = [pull(7, SHA_A), pull(8, SHA_B, { author: OTHER }), pull(9, SHA_OTHER, { author: THIRD })];
    r.standin.accountIds.set(OTHER, 7002);
    r.standin.accountIds.set(THIRD, 7003);
    await open(all.filter(one => numbers.includes(one.number)));
    for (const id of [7002, 7003]) await env.DB.prepare('INSERT INTO stripe_accounts (github_id, account_id, ready, ready_at) VALUES (?, ?, 1, ?)').bind(id, `acct_${id}`, at(0)).run();
  }

  it('nothing owed yet: the authors of the open solutions', async () => {
    await three([7, 8]);
    expect(await named()).toEqual([SOLVER, OTHER]);
  });
  it('an accepted A with an open B: only A', async () => {
    await three([7, 8]);
    accept(7, SHA_A, 3);
    r.clock.at += 16 * MINUTE;
    await refreshUntilDone(r);
    expect(await acceptance()).toEqual({ pull_number: 7 });
    expect(await named()).toEqual([SOLVER]);
  });
  it('a merged A with an open B: only A', async () => {
    await three([7, 8]);
    await mergeOn(7, 4);
    expect(await named()).toEqual([SOLVER]);
  });
  it('two merged, none accepted, and an open C: the two', async () => {
    await three([7, 8, 9]);
    await mergeOn(7, 4);
    await mergeOn(8, 5);
    expect(await acceptance()).toBeNull();
    expect(await named()).toEqual([SOLVER, OTHER]);
  });
});
