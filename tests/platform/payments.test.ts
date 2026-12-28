// Payment facts (PF4): the rules as a table, then on the real
// routes against the stand-in, with disagreements and self-dealing seeded.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { type BountyPayment, notCounted, paymentOf } from '../../packages/box-platform/src/payments.js';
import { decidePay, payeeFacts } from '../../packages/box-platform/src/charge.js';
import { type StandinIssue, type StandinPull } from '../../packages/box-platform/standin/standin.js';
import { MINUTE, NOW, rig, type Rig, refreshUntilDone, recordByHand } from './support.js';

const ORIGIN = 'https://board.test';
const DAY = 86400000;
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
const OWNER = 'example-mara';
const SOLVER = 'example-quill';

const merged = (over: Partial<BountyPayment['pulls'][number]> = {}) => ({ number: 1, author: SOLVER, merged_at: ago(6), on_default: 1, pushed: 0, state: 'merged', ...over });
const input = (over: Partial<BountyPayment> = {}): BountyPayment => ({ id: 'bt-000000000001', title: 't', repository: 'o/r', amount: 50, poster: OWNER, pulls: [merged()], click: null, receipt: null, ...over });
const paid = (at: string, withdrawn = 0) => ({ at, amount: 50, withdrawn });
const says = (word: 'received', record_at: string) => ({ says: word, record_at, at: ago(0), payee: SOLVER });

describe('one bounty\'s facts', () => {
  it('a merged rewarded bounty, nothing recorded: owed, since the merge', () => {
    expect(paymentOf(input())).toMatchObject({ state: 'owed', owed: { to: SOLVER, amount: 50, since: ago(6), source: 'github' }, recorded_paid: null, solver_says: null });
  });
  it('a merge into the bounty branch is owed before the default branch has it', () => {
    for (const on_default of [0, null]) expect(paymentOf(input({ pulls: [merged({ on_default })] }))).toMatchObject({ state: 'owed', owed: { to: SOLVER } });
  });
  it('the click is the board\'s record, attributed to who clicked', () => {
    expect(paymentOf(input({ click: { ...paid(ago(4)), to: SOLVER, by: OWNER } })).recorded_paid).toMatchObject({ by: OWNER, source: 'board' });
  });
  it('a recorded payment with no answer: the fact alone, no verdict', () => {
    const payment = paymentOf(input({ click: { ...paid(ago(4)), to: SOLVER, by: SOLVER } }));
    expect(payment.solver_says).toBeNull();
    expect(JSON.stringify(payment)).not.toMatch(/verdict|correct|wrong|true|false/i);
  });
  it('an answer about an earlier record does not carry over', () => {
    expect(paymentOf(input({ click: { ...paid(ago(2)), to: SOLVER, by: SOLVER }, receipt: says('received', ago(4)) })).state).toBe('recorded');
  });
  it('two merged: the owner decides; owed to nobody by name', () => {
    const pulls = [merged(), merged({ number: 2, author: 'example-rook', merged_at: ago(3) })];
    const payment = paymentOf(input({ pulls }));
    expect(payment).toMatchObject({ state: 'owner-decides', owed: { to: null, to_one_of: [SOLVER, 'example-rook'], since: ago(6) } });
  });
  it('two merged: a click naming one settles it for them; one naming anyone else changes nothing', () => {
    const pulls = [merged(), merged({ number: 2, author: 'example-rook' })];
    expect(paymentOf(input({ pulls, click: { ...paid(ago(1)), to: 'example-rook', by: OWNER } }))).toMatchObject({ state: 'recorded', owed: { to: 'example-rook' }, recorded_paid: { chosen_by_owner_from: [SOLVER, 'example-rook'] } });
    expect(paymentOf(input({ pulls, click: { ...paid(ago(1)), to: 'example-pike', by: OWNER } })).state).toBe('owner-decides');
  });
  it('two merged into the bounty branch, one not on the default branch: both count, and the owner decides', () => {
    expect(paymentOf(input({ pulls: [merged(), merged({ number: 2, author: 'example-rook', on_default: 0 })] }))).toMatchObject({ state: 'owner-decides', owed: { to: null, to_one_of: [SOLVER, 'example-rook'] } });
  });
  it('a $0 bounty has no payment facts', () => {
    expect(paymentOf(input({ amount: 0, click: { ...paid(ago(1)), to: SOLVER, by: SOLVER } }))).toMatchObject({ state: 'no-reward', owed: null, recorded_paid: null });
  });
  it('no merge: nothing owed, even with a paid record', () => {
    expect(paymentOf(input({ pulls: [], click: { ...paid(ago(1)), to: SOLVER, by: SOLVER } }))).toMatchObject({ state: 'nothing-owed', owed: null, recorded_paid: null });
  });
});

describe('self-dealing', () => {
  // The owner, 26 December 2026: only the poster is never paid. Any association, or none, is paid like anyone else.
  it.each([['the poster', OWNER, null, true], ['listed as owner', SOLVER, 'OWNER', false], ['listed as member', SOLVER, 'MEMBER', false], ['listed as collaborator', SOLVER, 'COLLABORATOR', false], ['GitHub did not say', SOLVER, null, false], ['a contributor', SOLVER, 'CONTRIBUTOR', false]])('payment: %s', (_name, author, association, excluded) => {
    expect(notCounted({ author, association: association as string | null, author_id: null } as never, OWNER) !== null).toBe(excluded);
  });

});

describe('BT68: rewritten landings', () => {
  let r: Rig;
  const id = 'bt-bbbbbbbbbbbb';
  const repository = 'example-tidepool/ledger-lite';
  const landing = 'b'.repeat(40);
  let reading: StandinPull;
  const reread = async () => { r.clock.at += 15 * MINUTE; await refreshUntilDone(r); };
  const payment = async () => (await (await handle(new Request(`https://board.test/bounties/${id}.json`), r.env)).json() as any).bounty.payment;
  const verified = async () => await r.env.DB.prepare('SELECT 1 FROM pull_requests WHERE bounty_id = ? AND (on_default = 1 OR landing_sha IS NOT NULL)').bind(id).first() !== null;
  beforeEach(async () => {
    r = await rig('standin-read');
    r.standin.repositories.set(repository, { language: 'TypeScript', visibility: 'public' });
    reading = { number: 51, author: SOLVER, state: 'closed', created_at: ago(9), merged_at: ago(6), landed: false, merged: true, merge_commit_sha: landing, landingLanded: true };
    r.standin.issues.push({ id, repository, number: 1, title: 'Rewritten landing', task: 'Fix it.', poster: OWNER, amount: 50, createdAt: ago(10), pulls: [reading] });
  });
  afterEach(async () => { await r.close(); });
  it.each(['squash', 'rebase'])('%s: a verified merge result on default owes the author', async () => {
    await reread();
    expect(await payment()).toMatchObject({ state: 'owed', owed: { to: SOLVER } });
  });
  it.each<[string, Partial<StandinPull>]>([
    ['wrong base', { base: { ref: 'main', repo: { full_name: repository } } }],
    ['wrong repository', { base: { ref: `box-bounty/${id}`, repo: { full_name: 'other/repo' } } }],
    ['invalid result', { merge_commit_sha: 'not-a-sha' }],
    ['off-default result', { landingLanded: false }],
    ['unknown result', { landingLanded: null }],
    ['moved head', { pullHead: 'c'.repeat(40) }],
    ['not marked merged', { merged: false }],
    ['open test merge', { state: 'open', merged: false }]
  ])('%s never verifies a landing', async (_name, over) => {
    Object.assign(reading, over);
    if (reading.state === 'open') delete reading.merged_at;
    await reread();
    expect(await verified()).toBe(false);
  });
  it.each([404, 500])('a failed PR read (%s) retries the landing later', async status => {
    reading.pullStatus = status;
    await reread();
    expect(await verified()).toBe(false);
    expect(r.standin.requests.filter(path => path.includes('/pulls/51'))).toHaveLength(1);
    reading.pullStatus = 200;
    await reread();
    expect(await verified()).toBe(true);
    expect(r.standin.requests.filter(path => path.includes('/pulls/51'))).toHaveLength(2);
  });
  it('accepts repository case differences', async () => {
    reading.base = { ref: `box-bounty/${id}`, repo: { full_name: repository.toUpperCase() } };
    await reread();
    expect((await payment()).state).toBe('owed');
  });
  it('BT67: owner-work first sight stays excluded after squash', async () => {
    Object.assign(reading, { state: 'open', merged_at: undefined, landed: true, merged: false });
    await reread();
    Object.assign(reading, { state: 'closed', merged_at: ago(1), landed: false, merged: true });
    await reread();
    expect((await payment()).owed).toBeNull();
  });
  it('ordinary merge still owes without merge-result metadata', async () => {
    reading.landed = true;
    delete reading.merge_commit_sha;
    await reread();
    expect((await payment()).state).toBe('owed');
  });
  it('a moved head clears verified landing evidence', async () => {
    await reread();
    expect(await verified()).toBe(true);
    reading.head = 'd'.repeat(40);
    reading.merged = false;
    await reread();
    expect(await verified()).toBe(false);
  });
});

describe('on the real routes', () => {
  type Jar = Map<string, string>;
  let r: Rig;
  const env = () => ({ ...r.env, GITHUB_WEB: r.env.GITHUB_API, GITHUB_OAUTH_CLIENT_ID: r.standin.oauthClientId, GITHUB_OAUTH_CLIENT_SECRET: r.standin.oauthClientSecret });
  const ID = 'bt-aaaaaaaaaaa1';
  const TWO = 'bt-aaaaaaaaaaa2';
  const SELF = 'bt-aaaaaaaaaaa3';
  const LATE = 'bt-aaaaaaaaaaa4';
  const repository = 'example-tidepool/ledger-lite';
  const pull = (number: number, author: string, over: Partial<StandinPull> = {}): StandinPull => ({ number, author, state: 'closed', created_at: ago(9), merged_at: ago(6), ...over });
  const issue = (id: string, number: number, poster: string, pulls: StandinPull[], over: Partial<StandinIssue> = {}): StandinIssue => ({ id, repository, number, title: `Bounty ${number}`, task: 'Do it.', poster, amount: 50, createdAt: ago(10), pulls, ...over });

  async function send(jar: Jar | null, path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (jar !== null && jar.size > 0) headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
    const response = await handle(new Request(`${ORIGIN}${path}`, { ...init, headers }), env());
    if (jar !== null) for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const at = pair!.indexOf('=');
      if (/Max-Age=0/.test(line)) jar.delete(pair!.slice(0, at)); else jar.set(pair!.slice(0, at), pair!.slice(at + 1));
    }
    return response;
  }
  async function signIn(login: string): Promise<Jar> {
    // PF61: the ID GitHub gives this login, the one the board stored: roles are decided by it.
    r.standin.signInAs = { id: r.standin.idOf(login), login };
    const jar: Jar = new Map();
    const start = await send(jar, '/auth/github');
    const atGitHub = await fetch(start.headers.get('location')!, { redirect: 'manual' });
    const back = new URL(atGitHub.headers.get('location')!);
    await send(jar, `${back.pathname}${back.search}`);
    return jar;
  }
  const post = (jar: Jar | null, id: string, what: string, body: unknown, origin = ORIGIN) => send(jar, `/api/b/${id}/${what}`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body) });
  const facts = async (id: string) => (await (await send(null, `/bounties/${id}.json`)).json() as any).bounty.payment;
  const clicks = async () => (await r.env.DB.prepare('SELECT COUNT(*) AS n FROM paid_clicks').first<{ n: number }>())?.n;
  async function reread(): Promise<void> {
    r.clock.at += 15 * MINUTE;
    await refreshUntilDone(r);
  }

  beforeEach(async () => {
    r = await rig('standin-read');
    r.standin.repositories.set(repository, { language: 'TypeScript', visibility: 'public' });
    r.standin.issues.push(
      issue(ID, 1, OWNER, [pull(11, SOLVER)]),
      issue(TWO, 2, OWNER, [pull(12, 'example-fern'), pull(13, 'example-rook')]),
      issue(SELF, 3, 'example-wren', [pull(14, 'example-wren')]),
      issue(LATE, 4, 'example-sol', [pull(15, 'example-fern', { association: 'COLLABORATOR' })]),
      issue('bt-aaaaaaaaaaa5', 5, 'example-new', [])
    );
    await refreshUntilDone(r);
  });
  afterEach(async () => { await r.close(); });

  const onDefault = async () => (await r.env.DB.prepare('SELECT on_default FROM pull_requests WHERE bounty_id = ? AND number = 11').bind(ID).first<{ on_default: number | null }>())!.on_default;
  it('reads GitHub\'s two facts: merged is owed at once, and the default branch is still read until it has the head', async () => {
    const seeded = r.standin.issues.find(entry => entry.id === ID)!;
    seeded.pulls![0]!.landed = false;
    await r.env.DB.prepare('UPDATE pull_requests SET on_default = NULL WHERE bounty_id = ?').bind(ID).run();
    await reread();
    expect(await onDefault()).toBe(0);
    expect((await facts(ID)).state).toBe('owed');
    seeded.pulls![0]!.landed = true;
    await reread();
    expect(await onDefault()).toBe(1);
  });

  it('seen open, then merged into the bounty branch: owed', async () => {
    const seeded = r.standin.issues.find(entry => entry.id === ID)!;
    const reading = seeded.pulls![0]!;
    const { merged_at: at } = reading;
    delete reading.merged_at;
    reading.state = 'open';
    await r.env.DB.prepare('DELETE FROM pull_requests WHERE bounty_id = ?').bind(ID).run();
    await reread();
    expect((await facts(ID)).state).toBe('nothing-owed');
    Object.assign(reading, { state: 'closed', merged_at: at!, landed: false, pushed: true });
    await reread();
    expect(await facts(ID)).toMatchObject({ state: 'owed', owed: { to: SOLVER, amount: 50 } });
  });

  it('BT67: an outsider\'s pull request on owner work already on the default branch owes nothing, and neither provider is handed a payee', async () => {
    const OWN = 'bt-aaaaaaaaaaa8';
    // Opened on a head GitHub's default branch already has: the owner's own work, landed before the pull request.
    const outsider = pull(21, 'example-drift', { state: 'open', landed: true });
    delete outsider.merged_at;
    r.standin.issues.push(issue(OWN, 8, OWNER, [outsider]));
    await reread();
    expect(await r.env.DB.prepare('SELECT author, state FROM pull_requests WHERE bounty_id = ? AND number = 21').bind(OWN).first()).toEqual({ author: 'example-drift', state: 'open' });
    // The bounty branch then reaches that head, so GitHub marks the pull request merged.
    outsider.state = 'closed';
    outsider.merged_at = ago(0);
    await reread();
    expect(await r.env.DB.prepare('SELECT state FROM pull_requests WHERE bounty_id = ? AND number = 21').bind(OWN).first()).toEqual({ state: 'merged' });
    const payment = await facts(OWN);
    expect(payment.owed).toBeNull();
    expect(payment.state).not.toBe('owed');
    // Stripe and PayPal are handed whoever these name: nobody.
    expect((await payeeFacts(r.env, OWN)).landed).toEqual([]);
    expect(decidePay({ amount: 50, poster: OWNER, state: null, ...(await payeeFacts(r.env, OWN)) })).toMatchObject({ act: 'refuse', words: expect.stringContaining('Nothing is owed') });
  });

  it('BT67: a head that moves after first sight is read again: new work on it is owed as before', async () => {
    const MOVED = 'bt-aaaaaaaaaaa9';
    const reading = pull(22, SOLVER, { state: 'open', landed: true });
    delete reading.merged_at;
    r.standin.issues.push(issue(MOVED, 9, OWNER, [reading]));
    await reread();
    expect(await r.env.DB.prepare('SELECT head_on_default_at_sight AS seen FROM pull_requests WHERE bounty_id = ? AND number = 22').bind(MOVED).first()).toEqual({ seen: 1 });
    // The solver pushes new work: a head the default branch does not have, read again while open.
    reading.head = 'c'.repeat(40);
    reading.landed = false;
    await reread();
    expect(await r.env.DB.prepare('SELECT head_on_default_at_sight AS seen FROM pull_requests WHERE bounty_id = ? AND number = 22').bind(MOVED).first()).toEqual({ seen: 0 });
    reading.state = 'closed';
    reading.merged_at = ago(0);
    reading.landed = true;
    await reread();
    expect(await facts(MOVED)).toMatchObject({ state: 'owed', owed: { to: SOLVER, amount: 50 } });
  });

  it('a default-branch compare GitHub will not answer leaves that fact unread, and the merge is owed', async () => {
    r.standin.issues.find(entry => entry.id === ID)!.pulls![0]!.landed = null;
    await r.env.DB.prepare('UPDATE pull_requests SET on_default = NULL WHERE bounty_id = ?').bind(ID).run();
    await reread();
    expect(await onDefault()).toBeNull();
    expect((await facts(ID)).state).toBe('owed');
  });

  it('many merged pull requests cannot spend a refresh: at most five landing-check reads', async () => {
    r.standin.issues.push(issue('bt-aaaaaaaaaaa7', 7, OWNER, Array.from({ length: 30 }, (_, i) => pull(100 + i, 'example-pike', { landed: false }))));
    await reread();
    const before = r.standin.requests.length;
    await reread();
    const reads = r.standin.requests.slice(before).filter(path => path.includes('/compare/') || /\/pulls\/\d+(?:\?|$)/.test(path));
    expect(reads.length).toBeLessThanOrEqual(5);
    expect(reads).toHaveLength(5);
  });

  it('the solver\'s record, made by hand, is public and attributed to the solver', async () => {
    await recordByHand(r.env.DB, ID, SOLVER, new Date(r.clock.at).toISOString(), 50);
    expect(await facts(ID)).toMatchObject({ state: 'recorded', recorded_paid: { by: SOLVER, amount: 50, source: 'board', whose_word: 'the solver\'s' } });
  });

  it('the solver confirms, then withdraws: shown, then removed', async () => {
    await recordByHand(r.env.DB, ID, SOLVER, new Date(r.clock.at).toISOString(), 50);
    const payee = await signIn(SOLVER);
    expect((await post(payee, ID, 'receipt', { says: 'received' })).status).toBe(200);
    expect((await facts(ID)).solver_says).toMatchObject({ by: SOLVER, word: 'received' });
    expect((await post(payee, ID, 'receipt', { says: null })).status).toBe(200);
    expect((await facts(ID)).solver_says).toBeNull();
  });

  it('a non-payee\'s answer changes nothing', async () => {
    await recordByHand(r.env.DB, ID, SOLVER, new Date(r.clock.at).toISOString(), 50);
    expect((await post(await signIn('example-pike'), ID, 'receipt', { says: 'received' })).status).toBe(403);
    expect((await facts(ID)).solver_says).toBeNull();
  });

  it('two merged: nobody named until a payment record names one; then only that solver can answer', async () => {
    expect(await facts(TWO)).toMatchObject({ state: 'owner-decides', owed: { to: null, to_one_of: ['example-fern', 'example-rook'] } });
    expect((await post(await signIn('example-rook'), TWO, 'receipt', { says: 'received' })).status).toBe(403);
    await recordByHand(r.env.DB, TWO, 'example-rook', new Date(r.clock.at).toISOString(), 50);
    expect(await facts(TWO)).toMatchObject({ state: 'recorded', owed: { to: 'example-rook' }, recorded_paid: { chosen_by_owner_from: ['example-fern', 'example-rook'] } });
    expect((await post(await signIn('example-fern'), TWO, 'receipt', { says: 'received' })).status).toBe(403);
    expect((await post(await signIn('example-rook'), TWO, 'receipt', { says: 'received' })).status).toBe(200);
  });

  // @guards BD1
  it('a private repository: nothing of it is shown, and the record is kept for its return', async () => {
    await recordByHand(r.env.DB, ID, SOLVER, new Date(r.clock.at).toISOString(), 50);
    r.standin.repositories.get(repository)!.visibility = 'private';
    r.clock.at += 6 * MINUTE;
    expect((await send(null, `/bounties/${ID}.json`)).status).toBe(404);
    expect(await clicks()).toBe(1);
    expect((await (await send(null, `/bounties.json?repository=${encodeURIComponent(repository)}`)).json() as any).bounties).toEqual([]);
  });

  it('words: nothing on any payment surface says funded, guaranteed or escrow as a claim', async () => {
    await recordByHand(r.env.DB, ID, SOLVER, new Date(r.clock.at).toISOString(), 50);
    const paths = [`/bounties/${ID}.json`, `/bounties/${TWO}.json`, `/api/b/${ID}/payment`, '/bounties.json', '/api/board'];
    for (const path of paths) {
      const text = await (await send(null, path)).text();
      for (const sentence of text.split(/(?<=[.!?])\s+|"/)) if (/\b(funded|guarantee[sd]?|escrow)\b/i.test(sentence)) expect(sentence).toMatch(/\b(never|not|no)\b/i);
    }
  });
});
