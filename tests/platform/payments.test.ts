// Payment facts (PF4): the rules as a table, then on the real
// routes against the stand-in, with disagreements and self-dealing seeded.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { type BountyPayment, notCounted, paymentOf } from '../../packages/box-platform/src/payments.js';
import { decidePay, payeeFacts } from '../../packages/box-platform/src/charge.js';
import { type StandinIssue, type StandinPull } from '../../packages/box-platform/standin/standin.js';
import { byCommand, MINUTE, NOW, rig, type Rig, refreshUntilDone, recordByHand, asSent } from './support.js';

const ORIGIN = 'https://board.test';
const DAY = 86400000;
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
const OWNER = 'example-mara';
const SOLVER = 'example-quill';

const merged = (over: Partial<BountyPayment['pulls'][number]> = {}) => ({ number: 1, author: SOLVER, state: 'merged', ...over });
const input = (over: Partial<BountyPayment> = {}): BountyPayment => ({ id: 'bt-000000000001', title: 't', repository: 'o/r', amount: 50, poster: OWNER, pulls: [merged()], accepted: { number: 1, at: ago(6) }, click: null, receipt: null, ...over });
const paid = (at: string, withdrawn = 0) => ({ at, amount: 50, withdrawn });
const says = (word: 'received', record_at: string) => ({ says: word, record_at, at: ago(0), payee: SOLVER });

describe('one bounty\'s facts', () => {
  it('an accepted rewarded bounty, nothing recorded: owed, since the accept', () => {
    expect(paymentOf(input())).toMatchObject({ state: 'owed', owed: { to: SOLVER, amount: 50, since: ago(6), source: 'github' }, recorded_paid: null, solver_says: null });
  });
  it('merged and not accepted: nothing is owed', () => {
    expect(paymentOf(input({ accepted: null }))).toMatchObject({ state: 'nothing-owed', owed: null });
  });
  it('a paid bounty with no acceptance still reads as paid to that solver', () => {
    expect(paymentOf(input({ accepted: null, click: { ...paid(ago(4)), to: SOLVER, by: OWNER } }))).toMatchObject({ state: 'recorded', owed: { to: SOLVER, fact: 'payment recorded for pull request #1' } });
  });
  it('a second real merge after a payment changes nothing about the payment', () => {
    const click = { ...paid(ago(4)), to: SOLVER, by: OWNER };
    const before = paymentOf(input({ click }));
    const after = paymentOf(input({ click, pulls: [merged(), merged({ number: 2, author: 'example-rook' })] }));
    expect(after).toMatchObject({ state: 'recorded', owed: { to: SOLVER }, recorded_paid: before.recorded_paid! });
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
  const two = [merged(), merged({ number: 2, author: 'example-rook' })];
  it('two merged, none accepted: nothing is owed to anybody', () => {
    expect(paymentOf(input({ pulls: two, accepted: null }))).toMatchObject({ state: 'nothing-owed', owed: null });
  });
  it('two merged, one accepted: owed to that one', () => {
    expect(paymentOf(input({ pulls: two, accepted: { number: 2, at: ago(2) } }))).toMatchObject({ state: 'owed', owed: { to: 'example-rook', since: ago(2) } });
  });
  it('two merged, none accepted: a click naming one reads as paid to them; one naming anyone else changes nothing', () => {
    expect(paymentOf(input({ pulls: two, accepted: null, click: { ...paid(ago(1)), to: 'example-rook', by: OWNER } }))).toMatchObject({ state: 'recorded', owed: { to: 'example-rook' } });
    expect(paymentOf(input({ pulls: two, accepted: null, click: { ...paid(ago(1)), to: 'example-pike', by: OWNER } })).state).toBe('nothing-owed');
  });
  it('a $0 bounty has no payment facts', () => {
    expect(paymentOf(input({ amount: 0, click: { ...paid(ago(1)), to: SOLVER, by: SOLVER } }))).toMatchObject({ state: 'no-reward', owed: null, recorded_paid: null });
  });
  it('no pull request: nothing owed, even with a paid record', () => {
    expect(paymentOf(input({ pulls: [], click: { ...paid(ago(1)), to: SOLVER, by: SOLVER } }))).toMatchObject({ state: 'nothing-owed', owed: null, recorded_paid: null });
  });
});

describe('self-dealing', () => {
  // The owner, 26 December 2026: only the poster is never paid. Any association, or none, is paid like anyone else.
  it.each([['the poster', OWNER, null, true], ['listed as owner', SOLVER, 'OWNER', false], ['listed as member', SOLVER, 'MEMBER', false], ['listed as collaborator', SOLVER, 'COLLABORATOR', false], ['GitHub did not say', SOLVER, null, false], ['a contributor', SOLVER, 'CONTRIBUTOR', false]])('payment: %s', (_name, author, association, excluded) => {
    expect(notCounted({ author, association: association as string | null, author_id: null } as never, OWNER) !== null).toBe(excluded);
  });

});

describe('what GitHub\'s list says about a merge', () => {
  let r: Rig;
  const id = 'bt-bbbbbbbbbbbb';
  const repository = 'example-tidepool/ledger-lite';
  const head = 'a'.repeat(40);
  let reading: StandinPull;
  const reread = async () => { r.clock.at += 15 * MINUTE; await refreshUntilDone(r); };
  const payment = async () => (await (await handle(new Request(`https://board.test/bounties/${id}.json`), r.env)).json() as any).bounty.payment;
  beforeEach(async () => {
    r = await rig('standin-read');
    r.standin.repositories.set(repository, { language: 'TypeScript', visibility: 'public' });
    reading = { number: 51, author: SOLVER, state: 'closed', created_at: ago(9), merged_at: ago(6), head };
    r.standin.issues.push({ id, repository, number: 1, title: 'A merge', task: 'Fix it.', poster: OWNER, amount: 50, createdAt: ago(10), pulls: [reading] });
  });
  afterEach(async () => { await r.close(); });
  it.each<[string, Partial<StandinPull>]>([['squash', { merge_commit_sha: 'b'.repeat(40) }], ['rebase', { merge_commit_sha: 'c'.repeat(40) }], ['merge commit', { merge_commit_sha: 'd'.repeat(40) }], ['pushed by hand', { pushed: true }]])('%s: merged and not accepted owes nothing, from the list alone', async (_name, over) => {
    Object.assign(reading, over);
    await reread();
    expect(await payment()).toMatchObject({ state: 'nothing-owed', owed: null });
    expect(r.standin.requests.filter(path => path.includes('/pulls/51') || path.includes('/compare/'))).toEqual([]);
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
  const issue = (id: string, number: number, poster: string, pulls: StandinPull[], over: Partial<StandinIssue> = {}): StandinIssue => ({ id, repository, number, title: `Bounty ${number}`, task: `Do it. ${number}`, poster, amount: 50, createdAt: ago(10), pulls, ...over });

  const accepts = (id: string, number: number, poster: string): Partial<StandinIssue> => ({ comments: [byCommand({ login: poster, association: 'OWNER', body: `omakase accept ${id} #${number} ${'a'.repeat(40)}`, created_at: ago(2), updated_at: ago(2) })] });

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
  const post = (jar: Jar | null, id: string, what: string, body: unknown, origin = ORIGIN) => send(jar, `/api/bounties/${id}/${what}`, { ...asSent(`/${what}`, body), headers: { 'content-type': 'application/json', origin } });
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
      issue(ID, 1, OWNER, [pull(11, SOLVER)], accepts(ID, 11, OWNER)),
      issue(TWO, 2, OWNER, [pull(12, 'example-fern'), pull(13, 'example-rook')], accepts(TWO, 13, OWNER)),
      issue(SELF, 3, 'example-wren', [pull(14, 'example-wren')], accepts(SELF, 14, 'example-wren')),
      issue(LATE, 4, 'example-sol', [pull(15, 'example-fern', { association: 'COLLABORATOR' })], accepts(LATE, 15, 'example-sol')),
      issue('bt-aaaaaaaaaaa5', 5, 'example-new', [])
    );
    await refreshUntilDone(r);
  });
  afterEach(async () => { await r.close(); });

  it('seen open, then merged: nothing owed; accepted: owed', async () => {
    const seeded = r.standin.issues.find(entry => entry.id === ID)!;
    const reading = seeded.pulls![0]!;
    const { merged_at: at } = reading;
    delete reading.merged_at;
    delete seeded.comments;
    reading.state = 'open';
    for (const table of ['pull_requests', 'acceptances']) await r.env.DB.prepare(`DELETE FROM ${table} WHERE bounty_id = ?`).bind(ID).run();
    await reread();
    expect((await facts(ID)).state).toBe('nothing-owed');
    Object.assign(reading, { state: 'closed', merged_at: at! });
    await reread();
    expect((await facts(ID)).state).toBe('nothing-owed');
    Object.assign(seeded, accepts(ID, 11, OWNER), { updatedAt: new Date(r.clock.at).toISOString() });
    await reread();
    expect(await facts(ID)).toMatchObject({ state: 'owed', owed: { to: SOLVER, amount: 50 } });
  });

  it('BT67: an outsider\'s pull request on owner work pushed to the bounty branch owes nothing, and neither provider is handed a payee', async () => {
    const OWN = 'bt-aaaaaaaaaaa8';
    const outsider = pull(21, 'example-drift', { state: 'open' });
    delete outsider.merged_at;
    r.standin.issues.push(issue(OWN, 8, OWNER, [outsider]));
    await reread();
    expect(await r.env.DB.prepare('SELECT author, state FROM pull_requests WHERE bounty_id = ? AND number = 21').bind(OWN).first()).toEqual({ author: 'example-drift', state: 'open' });
    // The bounty branch then reaches that head by hand, so GitHub marks the pull request merged.
    Object.assign(outsider, { state: 'closed', merged_at: ago(0), pushed: true });
    await reread();
    expect(await r.env.DB.prepare('SELECT state FROM pull_requests WHERE bounty_id = ? AND number = 21').bind(OWN).first()).toEqual({ state: 'open' });
    const payment = await facts(OWN);
    expect(payment.owed).toBeNull();
    expect(payment.state).toBe('nothing-owed');
    // Stripe and PayPal are handed whoever these name: nobody.
    expect((await payeeFacts(r.env, OWN)).landed).toEqual([]);
    expect(decidePay({ amount: 50, poster: OWNER, state: null, ...(await payeeFacts(r.env, OWN)) })).toMatchObject({ act: 'refuse', words: expect.stringContaining('Nothing is owed') });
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

  it('two merged, one accepted: only that solver is named and can answer', async () => {
    expect(await facts(TWO)).toMatchObject({ state: 'owed', owed: { to: 'example-rook' } });
    expect((await post(await signIn('example-fern'), TWO, 'receipt', { says: 'received' })).status).toBe(403);
    expect((await post(await signIn('example-rook'), TWO, 'receipt', { says: 'received' })).status).toBe(200);
  });

  // @guards BD1
  it('a private repository: nothing of it is shown, and the payment stays on the bounty's own page', async () => {
    await recordByHand(r.env.DB, ID, SOLVER, new Date(r.clock.at).toISOString(), 50);
    r.standin.repositories.get(repository)!.visibility = 'private';
    r.clock.at += 6 * MINUTE;
    const kept = await (await send(null, `/bounties/${ID}.json`)).json() as any;
    expect(kept.bounty).toMatchObject({ gone: true, poster_says: { title: '', task: '' }, repository: { name: '', language: null, url: '' }, links: { issue: '' }, payment: { recorded_paid: { by: SOLVER } } });
    expect(JSON.stringify(kept)).not.toContain(repository);
    expect(await clicks()).toBe(1);
    expect((await (await send(null, `/bounties.json?repository=${encodeURIComponent(repository)}`)).json() as any).bounties).toEqual([]);
  });

  it('words: nothing on any payment surface says funded, guaranteed or escrow as a claim', async () => {
    await recordByHand(r.env.DB, ID, SOLVER, new Date(r.clock.at).toISOString(), 50);
    const paths = [`/bounties/${ID}.json`, `/bounties/${TWO}.json`, `/api/bounties/${ID}/payment`, '/bounties.json', '/api/bounties'];
    for (const path of paths) {
      const text = await (await send(null, path)).text();
      for (const sentence of text.split(/(?<=[.!?])\s+|"/)) if (/\b(funded|guarantee[sd]?|escrow)\b/i.test(sentence)) expect(sentence).toMatch(/\b(never|not|no)\b/i);
    }
  });
});
