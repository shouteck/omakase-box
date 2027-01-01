// PC1: each listed bounty has a picture with the reward and the state, one file in the bucket, made again when a `picture`
// line says so. Real routes, the real reads and run, against the GitHub, Stripe and PayPal stand-ins and a stand-in bucket.
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error the type check reads no JSX; the test runner does. This is the bounty page's own label.
import { chipOf } from '../../packages/box-platform/components/PaymentPanel.jsx';
import { handle } from '../../packages/box-platform/src/api.js';
import { applyEvent, settleCharges } from '../../packages/box-platform/src/charge.js';
import { applyPayPalEvent } from '../../packages/box-platform/src/paypal-pay.js';
import { makePictures, pictureOf } from '../../packages/box-platform/src/picture.js';
import { removeBounty, type Db, type Statement } from '../../packages/box-platform/src/store.js';
import { takePictureLines } from '../../packages/box-platform/src/to-do.js';
import { StandinBucket } from '../../packages/box-platform/standin/bucket.js';
import type { StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { PayPalStandin } from './paypal-standin.js';
import { StripeStandin } from './stripe-standin.js';
import { byCommand, MINUTE, NOW, refreshUntilDone, rig, schemaAt, type Rig, asSent } from './support.js';

const ORIGIN = 'https://board.test';
const REPOSITORY = 'example-org/ledger';
const OWNER = { id: 8001, login: 'example-mara' };
const SOLVER = { id: 7001, login: 'example-quill' };
const OTHER = { id: 7002, login: 'example-rill' };
const ID = 'bt-00000000000a';
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();
const sha = (n: number) => n.toString(16).padStart(40, 'a');

/** The stand-in bucket, counting its calls, with a hook that runs before each one and may wait or throw. */
class Bucket extends StandinBucket {
  puts: string[] = [];
  deletes: string[] = [];
  before: (() => Promise<void> | void) | null = null;
  override async put(...args: Parameters<StandinBucket['put']>): Promise<void> { this.puts.push(args[0]); await this.before?.(); await super.put(...args); }
  override async delete(key: string): Promise<void> { this.deletes.push(key); await this.before?.(); await super.delete(key); }
}

let r: Rig;
let s: StripeStandin;
let p: PayPalStandin;
let bucket: Bucket;
let env: Rig['env'];

const all = async <T>(sql: string, ...values: (string | number)[]) => (await env.DB.prepare(sql).bind(...values).all<T>()).results;
const exec = (sql: string, ...values: (string | number | null)[]) => env.DB.prepare(sql).bind(...values).run();
const line = async (id = ID) => (await env.DB.prepare(`SELECT due_at FROM to_do WHERE bounty_id = ? AND what = 'picture'`).bind(id).first<{ due_at: number }>())?.due_at ?? null;
const file = (id = ID) => bucket.files.get(`${id}.svg`)?.body ?? null;
type Word = 'Open' | 'Payment due' | 'Paid' | 'Disputed' | 'Closed';
const shows = (id = ID) => file(id) === null ? null : /, (Open|Payment due|Paid|Disputed|Closed)"/.exec(file(id)!)![1];
/** The label the bounty page draws for this bounty, from its two answers, by the page's own function. */
async function pageLabel(): Promise<string> {
  const ask = async (path: string) => (await (await handle(new Request(`${ORIGIN}${path}`), env)).json()) as any;
  const { bounty } = await ask(`/api/bounties/${ID}`);
  return chipOf(await ask(`/api/bounties/${ID}/payment`), bounty, bounty.state)[0]!;
}
const chargeState = async () => (await env.DB.prepare('SELECT state FROM charges WHERE bounty_id = ?').bind(ID).first<{ state: string }>())?.state ?? null;

async function signIn(who: { id: number; login: string }): Promise<string> {
  const token = `session-${who.id}`;
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  await exec('INSERT OR REPLACE INTO sessions (token_hash, github_id, login, expires_at) VALUES (?, ?, ?, ?)', digest, who.id, who.login, NOW + 86400000 * 100);
  return token;
}
/** The tool's telling of a post: no sign-in. */
const put = async (path: string, body: unknown) => {
  const response = await handle(new Request(`${ORIGIN}${path}`, { method: 'PUT', body: JSON.stringify(body) }), env);
  return { status: response.status, body: await response.json() as any };
};
const post = async (path: string, token: string | null, body: unknown = {}, using = env) => {
  const response = await handle(new Request(`${ORIGIN}${path}`, { ...asSent(path, body), headers: { origin: ORIGIN, 'content-type': 'application/json', ...(token === null ? {} : { cookie: `__Host-board_session=${token}` }) } }), using);
  return { status: response.status, body: await response.json() as any };
};

const issue = (over: Partial<StandinIssue> = {}): StandinIssue => ({ id: ID, repository: REPOSITORY, number: 1, title: 'Fix it', task: 'Fix it.', poster: OWNER.login, amount: 45, createdAt: at(-30), state: 'open',
  pulls: [{ number: 41, author: SOLVER.login, state: 'open', created_at: at(-20), commits: [sha(41)] }], comments: [], ...over });
const theIssue = () => r.standin.issues[0]!;
/** The board reads GitHub, long enough after the last time that everything is read again. */
async function read(minutes = 70): Promise<void> { r.clock.at += minutes * MINUTE; await refreshUntilDone(r); }
/** The poster's accept comment. */
function accept(pull = 41, id = 500 + pull): void {
  const now = new Date(r.clock.at).toISOString();
  (theIssue().comments ??= []).push(byCommand({ id, login: OWNER.login, association: 'OWNER', body: `omakase accept ${ID} #${pull} ${sha(pull)}`, created_at: now, updated_at: now }));
}
async function accepted(): Promise<void> { accept(); await read(); await makePictures(env); }
async function listed(over: Partial<StandinIssue> = {}): Promise<void> {
  r.standin.issues = [issue(over)];
  await refreshUntilDone(r);
  await makePictures(env);
}
/**
 * One change, by the path that makes it: no line before, a line after it, and the file that line makes. This is how each
 * place on the list in to-do.ts is checked.
 */
async function changes(change: () => unknown, expected: Word | null): Promise<void> {
  expect(await line()).toBeNull();
  await change();
  expect(await line(), 'the change wrote a picture line').not.toBeNull();
  await makePictures(env);
  expect(shows()).toBe(expected);
  expect(await line()).toBeNull();
}

async function solverConnected(who = SOLVER): Promise<void> {
  const token = await signIn(who);
  expect((await post('/api/me/stripe', token, { country: 'US' })).status).toBe(200);
  const { account_id } = (await env.DB.prepare('SELECT account_id FROM stripe_accounts WHERE github_id = ?').bind(who.id).first<{ account_id: string }>())!;
  s.accounts.get(account_id)!.charges_enabled = true;
  await post('/api/me/stripe/refresh', token);
}
/** A saved card, then automatic payment on. */
async function automatic(): Promise<void> {
  const token = await signIn(OWNER);
  expect((await post('/api/me/card', token)).status).toBe(200);
  s.sessionCustomer = (await env.DB.prepare('SELECT customer_id FROM pay_settings WHERE github_id = ?').bind(OWNER.id).first<{ customer_id: string }>())!.customer_id;
  expect((await post('/api/me/card', token, { session: 'cs_test_1', maximum: 100 })).status).toBe(200);
  expect((await post('/api/me/payment-settings', token, { automatic: true, maximum: 100 })).status).toBe(200);
}
const account = () => [...s.accounts.keys()][0]!;
const stripeEvent = (type: string, object: Record<string, unknown>) => applyEvent(env, { type, account: account(), data: { object } }, r.clock.at);

beforeEach(async () => {
  r = await rig('standin-token');
  s = new StripeStandin();
  p = new PayPalStandin();
  bucket = new Bucket();
  env = { ...r.env, PICTURES: bucket, STRIPE_SECRET_KEY: 'standin', STRIPE_API: await s.start(), PAYPAL_CLIENT_ID: 'standin', PAYPAL_SECRET: 'standin', PAYPAL_API: await p.start(),
    GITHUB_WEB: r.env.GITHUB_API, GITHUB_OAUTH_CLIENT_ID: r.standin.oauthClientId };
  r.env = env;
  for (const who of [OWNER, SOLVER, OTHER]) r.standin.accountIds.set(who.login, who.id);
  r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
  r.clock.at = NOW + MINUTE;
});
afterEach(async () => { await s.stop(); await p.stop(); await r.close(); });

// ---- a: the picture ----------------------------------------------------------------------------------------------------

/** The tone chipFor gives each label. */
const TONES = { Open: 'green', 'Payment due': 'blue', Paid: 'green', Disputed: '', Closed: '' } as const;
const HEAD = (width: number, reward: string, state: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="32" viewBox="0 0 ${width} 32" role="img" aria-label="Omakase Box, ${reward}, ${state}"><rect x=".5" y=".5" width="${width - 1}" height="31" rx="8" fill="#1b1b18" stroke="#45443f"/>`;
const MIDDLE = `<g transform="translate(11 6) scale(.8)" fill="none"><path d="M4.5 10v9.5h15V10" stroke="#f1f0ec" stroke-width="2" stroke-linecap="square"/><rect x="9" y="3.5" width="6" height="6" fill="#f1f0ec"/></g><g font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif" font-size="13"><text x="37" y="20.5" fill="#f1f0ec" textLength="86" lengthAdjust="spacingAndGlyphs" font-weight="500">Omakase Box</text><path d="M136 8v16" stroke="#45443f"/>`;
const TAIL = (reward: string, rewardWide: string, dot: string, colour: string, x: string, wide: number, state: string) =>
  `<text x="149" y="21" fill="#fff" font-size="15" font-weight="700" textLength="${rewardWide}" lengthAdjust="spacingAndGlyphs">${reward}</text><circle cx="${dot}" cy="16" r="3.5" fill="${colour}"/><text x="${x}" y="20.5" fill="#c9c8c1" textLength="${wide}" lengthAdjust="spacingAndGlyphs">${state}</text></g></svg>`;

describe('PC1 a: the picture', () => {
  it.each([
    [5, 'Open', 241, '19.2', '184.2', '#8fd3a5', '194.2', 34],
    [5, 'Payment due', 286, '19.2', '184.2', '#9dbfec', '194.2', 79],
    [5, 'Disputed', 261, '19.2', '184.2', '#8b8a83', '194.2', 54],
    [120, 'Paid', 254, '38.4', '203.4', '#8fd3a5', '213.4', 28],
    [5, 'Closed', 250, '19.2', '184.2', '#8b8a83', '194.2', 43],
    [1, 'Open', 241, '19.2', '184.2', '#8fd3a5', '194.2', 34],
    [1000, 'Open', 269, '48', '213', '#8fd3a5', '223', 34]
  ] as const)('$%i %s is this, character for character', (amount, state, width, rewardWide, dot, colour, x, wide) => {
    expect(pictureOf(amount, { text: state, tone: TONES[state] })).toBe(HEAD(width, `$${amount}`, state) + MIDDLE + TAIL(`$${amount}`, rewardWide, dot, colour, x, wide, state));
  });

  it('is saved as <id>.svg with its content type and no-cache', async () => {
    await listed();
    expect([...bucket.files]).toEqual([[`${ID}.svg`, { body: pictureOf(45, { text: 'Open', tone: 'green' }), contentType: 'image/svg+xml', cacheControl: 'no-cache' }]]);
  });
});

// ---- b and f: each state, by the path that makes it ----------------------------------------------------------------------

describe('PC1 b: each change writes a line and the file follows it', () => {
  it('listed, closed, opened again, accepted', async () => {
    r.standin.issues = [issue()];
    await changes(() => refreshUntilDone(r), 'Open');
    await changes(async () => { Object.assign(theIssue(), { state: 'closed', closedAt: new Date(r.clock.at).toISOString() }); await read(); }, 'Closed');
    await changes(async () => { theIssue().state = 'open'; delete theIssue().closedAt; await read(); }, 'Open');
    await changes(async () => { accept(); await read(); }, 'Payment due');
  });

  it('paid automatically, disputed, the dispute won, refunded, and another solution accepted after it', async () => {
    await automatic(); await solverConnected(); await listed(); await accepted();
    await changes(() => settleCharges(env), 'Paid');
    const [paid] = s.charged();
    let dispute!: { status: string };
    await changes(async () => { dispute = s.dispute(paid!.id); await stripeEvent('charge.dispute.created', { payment_intent: paid!.id }); }, 'Disputed');
    await changes(async () => { dispute.status = 'won'; await stripeEvent('charge.dispute.closed', { payment_intent: paid!.id }); }, 'Paid');
    await changes(async () => { s.refund(paid!.id); await stripeEvent('charge.refunded', { payment_intent: paid!.id }); }, 'Payment due');
    theIssue().pulls!.push({ number: 42, author: OTHER.login, state: 'open', created_at: new Date(r.clock.at).toISOString(), commits: [sha(42)] });
    await read(); await makePictures(env);
    // The label is the same word before and after: the line is what is checked.
    await changes(async () => { accept(42); await read(); }, 'Payment due');
    expect((await all<{ pull_number: number }>('SELECT pull_number FROM acceptances'))[0]!.pull_number).toBe(42);
  });

  it('a payment declined or on its way stays Payment due', async () => {
    await automatic(); await solverConnected(); await listed(); await accepted();
    s.card = 'declined';
    await settleCharges(env); await makePictures(env);
    expect([await chargeState(), shows()]).toEqual(['declined', 'Payment due']);
    for (const state of ['charging', 'owner-paying']) {
      await exec('UPDATE charges SET state = ?', state);
      await exec(`INSERT INTO to_do (bounty_id, what, due_at) VALUES (?, 'picture', 0)`, ID);
      await makePictures(env);
      expect(shows()).toBe('Payment due');
    }
  });

  const openPage = async () => {
    await solverConnected(); await listed(); await accepted();
    const owner = await signIn(OWNER);
    expect((await post(`/api/bounties/${ID}/payment`, owner, { method: 'stripe' })).status).toBe(200);
    const [session] = [...s.sessions.values()].filter(one => one.bounty === ID);
    return { owner, session: session!, intent: s.payPage(session!.id) };
  };

  it('paid on Stripe\'s page: the finished page\'s event', async () => {
    const { session, intent } = await openPage();
    await changes(() => stripeEvent('checkout.session.completed', { id: session.id, payment_status: 'paid', payment_intent: intent.id }), 'Paid');
  });

  it('paid on Stripe\'s page: the owner comes back before any event', async () => {
    const { owner } = await openPage();
    await changes(async () => { await handle(new Request(`${ORIGIN}/api/bounties/${ID}/payment`, { headers: { cookie: `__Host-board_session=${owner}` } }), env); }, 'Paid');
  });

  it('a payment that succeeds later: its own event', async () => {
    const { intent } = await openPage();
    await exec(`UPDATE charges SET state = 'charging', payment_intent = ?`, intent.id);
    await changes(() => stripeEvent('payment_intent.succeeded', { id: intent.id }), 'Paid');
  });

  it('paid through PayPal, disputed, the dispute won, refunded', async () => {
    await listed(); await accepted();
    await exec(`INSERT INTO paypal_accounts (github_id, payer_id, at) VALUES (?, 'SOLVERPAYPAL1', ?)`, SOLVER.id, NOW);
    const owner = await signIn(OWNER);
    const page = await post(`/api/bounties/${ID}/payment`, owner, { method: 'paypal' });
    p.approve(new URL(page.body.url).searchParams.get('token')!);
    await changes(async () => { await handle(new Request(`${ORIGIN}/api/bounties/${ID}/payment`, { headers: { cookie: `__Host-board_session=${owner}` } }), env); }, 'Paid');
    const capture = p.orders[0]!.capture!.id;
    const disputed_transactions = [{ seller_transaction_id: capture }];
    await changes(() => applyPayPalEvent(env, { event_type: 'CUSTOMER.DISPUTE.CREATED', resource: { disputed_transactions } }, r.clock.at), 'Disputed');
    await changes(() => applyPayPalEvent(env, { event_type: 'CUSTOMER.DISPUTE.RESOLVED', resource: { disputed_transactions, dispute_outcome: { outcome_code: 'RESOLVED_SELLER_FAVOUR' } } }, r.clock.at), 'Paid');
    await changes(async () => {
      p.orders[0]!.capture!.status = 'REFUNDED';
      await applyPayPalEvent(env, { event_type: 'PAYMENT.CAPTURE.REFUNDED', resource: { links: [{ rel: 'up', href: `https://api.paypal.test/v2/payments/captures/${capture}` }] } }, r.clock.at);
    }, 'Payment due');
  });

  it('the solver says they were paid by hand, then takes it back', async () => {
    await listed(); await accepted();
    const solver = await signIn(SOLVER);
    await changes(async () => { expect((await post(`/api/bounties/${ID}/receipt`, solver, { says: 'received' })).status).toBe(200); }, 'Paid');
    await changes(async () => { expect((await post(`/api/bounties/${ID}/receipt`, solver, { says: null })).status).toBe(200); }, 'Payment due');
  });
});

describe('PC1: the picture says what the bounty page says', () => {
  it('in every state of a bounty', async () => {
    const seen: string[] = [];
    /** Both, after what happened since. */
    const both = async (step: () => unknown, word: Word) => {
      await step();
      await makePictures(env);
      expect([shows(), await pageLabel()]).toEqual([word, word]);
      seen.push(word);
    };
    await automatic(); await solverConnected();
    await both(() => listed({ pulls: [] }), 'Open');
    await both(async () => { theIssue().pulls = issue().pulls!; await read(); }, 'Open');
    await both(async () => { Object.assign(theIssue(), { state: 'closed', closedAt: new Date(r.clock.at).toISOString() }); await read(); }, 'Closed');
    await both(async () => { theIssue().state = 'open'; delete theIssue().closedAt; await read(); }, 'Open');
    await both(async () => { accept(); await read(); }, 'Payment due');
    await both(() => settleCharges(env), 'Paid');
    const [paid] = s.charged();
    let dispute!: { status: string };
    await both(async () => { dispute = s.dispute(paid!.id); await stripeEvent('charge.dispute.created', { payment_intent: paid!.id }); }, 'Disputed');
    await both(async () => { dispute.status = 'won'; await stripeEvent('charge.dispute.closed', { payment_intent: paid!.id }); }, 'Paid');
    await both(async () => { s.refund(paid!.id); await stripeEvent('charge.refunded', { payment_intent: paid!.id }); }, 'Payment due');
    const solver = await signIn(SOLVER);
    await both(async () => { expect((await post(`/api/bounties/${ID}/receipt`, solver, { says: 'received' })).status).toBe(200); }, 'Paid');
    await both(async () => { expect((await post(`/api/bounties/${ID}/receipt`, solver, { says: null })).status).toBe(200); }, 'Payment due');
    expect(new Set(seen)).toEqual(new Set(Object.keys(TONES)));
  });
});

describe('PC1 f: leaving the website and coming back', () => {
  const visibility = (value: 'public' | 'private') => r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: value });

  it('an issue deleted: the file goes, and returns with the issue', async () => {
    await listed();
    const held = theIssue();
    await changes(async () => { r.standin.issues = []; await read(); }, null);
    expect(bucket.deletes).toEqual([`${ID}.svg`]);
    await changes(async () => { r.standin.issues = [held]; await read(); }, 'Open');
  });

  it('removed, made private, unlisted by the setting: the file goes each time', async () => {
    await listed();
    await changes(() => removeBounty(env.DB, ID, 'readable', r.clock.at), null);
    await read(); await makePictures(env);
    expect(shows()).toBe('Open');
    await changes(async () => { visibility('private'); await read(); }, null);
    visibility('public'); await read(); await makePictures(env);
    expect(shows()).toBe('Open');
    await changes(async () => { env = r.env = { ...env, UNLISTED_REPOSITORIES: REPOSITORY }; await read(); }, null);
  });

  it('an owed bounty kept hidden has no file, and returning from a closed issue makes it again', async () => {
    await listed(); await accepted();
    Object.assign(theIssue(), { state: 'closed', closedAt: new Date(r.clock.at).toISOString() });
    await read(); await makePictures(env);
    await changes(async () => { visibility('private'); await read(); }, null);
    expect(await all('SELECT 1 FROM bounties WHERE gone_at IS NOT NULL')).toHaveLength(1);
    await changes(async () => { visibility('public'); await read(); }, 'Payment due');
  });

  it('a paid bounty that returns reads Paid once its pull request is read again', async () => {
    await listed(); await accepted();
    await post(`/api/bounties/${ID}/receipt`, await signIn(SOLVER), { says: 'received' });
    await makePictures(env);
    visibility('private'); await read(); await makePictures(env);
    expect(file()).toBeNull();
    visibility('public');
    r.clock.at += 70 * MINUTE;
    expect((await put(`/api/bounties/${ID}`, { repository: REPOSITORY, issue_number: 1 })).status).toBe(201);
    expect(shows(), 'no pull request is held yet').not.toBe('Paid');
    await changes(() => refreshUntilDone(r), 'Paid');
  });

  it('an issue never listed has no file', async () => {
    visibility('private');
    await listed();
    expect([bucket.puts, bucket.deletes, bucket.files.size]).toEqual([[], [], 0]);
  });
});

// ---- c, d, e, g: saving --------------------------------------------------------------------------------------------------

const snapshot = async () => ({
  bounties: await all('SELECT * FROM bounties'), charges: await all('SELECT * FROM charges'), acceptances: await all('SELECT * FROM acceptances'),
  lines: await all(`SELECT * FROM to_do WHERE what != 'picture' ORDER BY bounty_id, what`)
});

describe('PC1 c: a save that fails', () => {
  it('leaves the line due, changes nothing else, and the next run saves; a failed delete too', async () => {
    r.standin.issues = [issue()];
    await refreshUntilDone(r);
    const before = await snapshot();
    bucket.before = () => { throw new Error('storage'); };
    await makePictures(env);
    expect([file(), await line()]).toEqual([null, r.clock.at]);
    expect(await snapshot()).toEqual(before);
    expect(await all(`SELECT reason FROM log WHERE reason = 'picture-not-saved'`)).toHaveLength(1);
    bucket.before = null;
    r.clock.at += MINUTE;
    await makePictures(env);
    expect([shows(), await line()]).toEqual(['Open', null]);
    await removeBounty(env.DB, ID, 'readable', r.clock.at);
    bucket.before = () => { throw new Error('storage'); };
    await makePictures(env);
    expect([shows(), await line()]).toEqual(['Open', r.clock.at]);
    bucket.before = null;
    await makePictures(env);
    expect([file(), await line()]).toEqual([null, null]);
  });
});

/** The next call on the bucket waits until released. */
function holdSave() {
  let release!: () => void;
  let arrived!: () => void;
  const gate = new Promise<void>(done => { release = done; });
  const reached = new Promise<void>(done => { arrived = done; });
  bucket.before = async () => { bucket.before = null; arrived(); await gate; };
  return { release, reached };
}

describe('PC1 d: two runs, a change meanwhile, a run that stops', () => {
  const write = async () => { r.standin.issues = [issue()]; await refreshUntilDone(r); };

  it('two runs at once save it once', async () => {
    await write();
    await Promise.all([makePictures(env), makePictures(env)]);
    expect([bucket.puts.length, shows(), await line()]).toEqual([1, 'Open', null]);
  });

  it('a change while the picture is being saved: no second run takes it, and the next one saves the newer picture', async () => {
    await write();
    const hold = holdSave();
    const first = makePictures(env);
    await hold.reached;
    Object.assign(theIssue(), { state: 'closed', closedAt: new Date(r.clock.at).toISOString() });
    await read(0.5);
    await makePictures(env);
    expect(bucket.puts, 'the line is held').toHaveLength(1);
    hold.release();
    await first;
    expect([shows(), await line()]).toEqual(['Open', r.clock.at]);
    await makePictures(env);
    expect([shows(), await line()]).toEqual(['Closed', null]);
  });

  it('a run that stops after taking the line: it is due again when the time of being held ends, also after a change', async () => {
    await write();
    expect(await takePictureLines(env.DB, r.clock.at)).toEqual([ID]);
    const taken = (await line())!;
    Object.assign(theIssue(), { state: 'closed', closedAt: new Date(r.clock.at).toISOString() });
    await read(0.5);
    expect(await line(), 'the change moves a held line by one').toBe(taken + 1);
    r.clock.at += MINUTE;
    await makePictures(env);
    expect(bucket.puts).toEqual([]);
    r.clock.at += MINUTE;
    await makePictures(env);
    expect([shows(), await line()]).toEqual(['Closed', null]);
  });
});

describe('PC1 e: the posted call', () => {
  const posted = () => put(`/api/bounties/${ID}`, { repository: REPOSITORY, issue_number: 1 });

  it('makes the picture right after listing', async () => {
    r.standin.issues = [issue()];
    expect((await posted()).status).toBe(201);
    expect([shows(), await line()]).toEqual(['Open', null]);
  });

  it('answers the same when the storage fails, and the line stays', async () => {
    r.standin.issues = [issue()];
    bucket.before = () => { throw new Error('storage'); };
    const answer = await posted();
    expect(answer.status).toBe(201);
    expect(answer.body.bounty).toMatchObject({ id: ID, reward: { amount: 45 }, state: 'open' });
    expect([file(), await line()]).toEqual([null, r.clock.at]);
  });
});

describe('PC1 g: without the binding', () => {
  it('nothing is made and no line is taken; everything else works', async () => {
    env = r.env = { ...env };
    delete (env as { PICTURES?: unknown }).PICTURES;
    r.standin.issues = [issue()];
    expect((await put(`/api/bounties/${ID}`, { repository: REPOSITORY, issue_number: 1 })).status).toBe(201);
    const due = await line();
    r.clock.at += MINUTE;
    await makePictures(env);
    expect([due !== null, await line(), bucket.puts]).toEqual([true, due, []]);
  });
});

// ---- h: the migration ----------------------------------------------------------------------------------------------------

describe('PC1 h: pf81.sql on a filled table', () => {
  it('keeps every line and the index, takes picture, and running it again changes nothing', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(schemaAt('5d0739b652b3cdb24f2391ce9ee97f577a10b45b'));
    const add = (id: string, what: string, due: number) => db.prepare('INSERT INTO to_do (bounty_id, what, due_at) VALUES (?, ?, ?)').run(id, what, due);
    add('bt-1', 'pay', 1); add('bt-1', 'read', 2); add('bt-2', 'refund', 3);
    expect(() => add('bt-3', 'picture', 4)).toThrow();
    const lines = () => db.prepare('SELECT bounty_id, what, due_at FROM to_do ORDER BY bounty_id, what').all();
    const before = lines();
    const migration = readFileSync(new URL('../../packages/box-platform/migrations/pf81.sql', import.meta.url), 'utf8');
    db.exec(migration);
    db.exec(migration);
    expect(lines()).toEqual(before);
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'to_do' AND name = 'to_do_due'`).all()).toHaveLength(1);
    add('bt-3', 'picture', 4);
    expect(() => add('bt-3', 'picture', 5)).toThrow();
    expect(() => add('bt-4', 'other', 6)).toThrow();
    db.close();
  });
});

// ---- i: what a run costs -------------------------------------------------------------------------------------------------

/** Counts the calls to the database: one per statement run on its own, one per batch. */
function counted(db: Db): { db: Db; calls: () => number } {
  let calls = 0;
  const inner = new WeakMap<Statement, Statement>();
  const wrap = (statement: Statement): Statement => {
    const wrapped: Statement = { bind: (...values) => wrap(statement.bind(...values)), all: <T>() => { calls++; return statement.all<T>(); },
      first: <T>() => { calls++; return statement.first<T>(); }, run: () => { calls++; return statement.run(); } };
    inner.set(wrapped, statement);
    return wrapped;
  };
  return { db: { prepare: sql => wrap(db.prepare(sql)), batch: statements => { calls++; return db.batch(statements.map(one => inner.get(one)!)); } }, calls: () => calls };
}

describe('PC1 i: what one run costs', () => {
  it('takes ten lines, longest due first, in a fixed number of calls; an idle run makes one', async () => {
    const ids = Array.from({ length: 25 }, (_, n) => `bt-${String(n + 1).padStart(12, '0')}`);
    await exec(`INSERT INTO repositories (name, default_branch, read_at) VALUES (?, 'main', ?)`, REPOSITORY, NOW);
    for (const [n, id] of ids.entries()) {
      await exec(`INSERT INTO bounties (id, repository, issue_number, title, task, poster, issue_state, amount, created_at, work_commit) VALUES (?, ?, ?, 't', 't', 'example-mara', 'open', 45, ?, 'c')`, id, REPOSITORY, n + 1, at(0));
      await exec(`INSERT INTO acceptances (bounty_id, pull_number, commit_sha, comment_id, accepted_at) VALUES (?, 1, 'c', 1, ?)`, id, at(1));
      await exec(`INSERT INTO pull_requests (bounty_id, number, author, state, opened_at) VALUES (?, 1, 'example-quill', 'open', ?)`, id, at(0));
      await exec(`INSERT INTO to_do (bounty_id, what, due_at) VALUES (?, 'picture', ?)`, id, 1000 - n);
    }
    const run = async () => { const count = counted(env.DB); await makePictures({ ...env, DB: count.db }); return count.calls(); };
    // Take, the rows, the seven reads of the payment facts, and the batch that ends the lines.
    expect(await run()).toBe(10);
    expect([...bucket.puts].sort(), 'the ten due longest').toEqual(ids.slice(15).map(id => `${id}.svg`));
    expect(bucket.puts).toHaveLength(10);
    expect(await run()).toBe(10);
    expect(await run()).toBe(10);
    expect(bucket.puts).toHaveLength(25);
    expect(await run()).toBe(1);
  });
});
