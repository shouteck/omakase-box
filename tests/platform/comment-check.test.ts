// A comment is its author's word only while nobody has edited it: GitHub keeps the author and created_at of a comment
// that anyone with write access edits, and moves updated_at. Every case runs on both providers' stand-ins.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { payingIds, settleCharges } from '../../packages/box-platform/src/charge.js';
import { listIssue } from '../../packages/box-platform/src/listing.js';
import type { StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { PayPalStandin } from './paypal-standin.js';
import { StripeStandin } from './stripe-standin.js';
import { MINUTE, NOW, refreshUntilDone, rig, type Rig } from './support.js';

const REPO = 'owner/project';
const OWNER = { github_id: 8001, login: 'owner' };
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();
type Comment = NonNullable<StandinIssue['comments']>[number];
let r: Rig;
let stripe: StripeStandin;
let paypal: PayPalStandin;
let id: string;
let issue: StandinIssue;

beforeEach(async () => {
  r = await rig('standin-read'); stripe = new StripeStandin(); paypal = new PayPalStandin();
  Object.assign(r.env, { STRIPE_SECRET_KEY: 'standin', STRIPE_API: await stripe.start(), PAYPAL_CLIENT_ID: 'standin', PAYPAL_SECRET: 'standin', PAYPAL_API: await paypal.start() });
  r.standin.repositories.set(REPO, { visibility: 'public', language: 'TypeScript' });
  for (const [login, number] of [['owner', 8001], ['solver', 7001], ['rival', 7002]] as const) r.standin.accountIds.set(login, number);
  issue = { id: 'plain-12', plain: true, repository: REPO, number: 12, title: 'Fix it', task: 'Fix it', poster: 'owner', amount: 0, createdAt: at(-10), state: 'open', comments: [],
    pulls: [{ number: 41, author: 'solver', state: 'open', created_at: at(2) }, { number: 42, author: 'rival', state: 'open', created_at: at(3) }] };
  r.standin.issues.push(issue);
});
afterEach(async () => { vi.restoreAllMocks(); await stripe.stop(); await paypal.stop(); await r.close(); });

describe.each(['stripe', 'paypal'] as const)('edited comments: %s', rail => {
  const list = async (pending: boolean) => { id = (await listIssue(r.env, pending ? null : OWNER, `https://github.com/${REPO}/issues/12`, 45, NOW, undefined, pending) as { id: string }).id; };
  const say = (body: string): Comment => {
    r.clock.at += MINUTE;
    issue.comments!.push({ login: 'owner', association: 'OWNER', body, created_at: new Date(r.clock.at).toISOString() });
    return issue.comments!.at(-1)!;
  };
  const edit = (comment: Comment, body: string) => { r.clock.at += MINUTE; comment.body = body; comment.updated_at = new Date(r.clock.at).toISOString(); };
  const run = async () => { for (let turn = 0; turn < 4; turn += 1) { r.clock.at += 16 * MINUTE; await refreshUntilDone(r); await settleCharges(r.env); } };
  const merge = (number: number) => Object.assign(issue.pulls!.find(pull => pull.number === number)!, { state: 'closed', merged_at: new Date(r.clock.at += MINUTE).toISOString(), landed: true });
  const count = () => { expect(rail === 'stripe' ? paypal.captures : stripe.charged()).toHaveLength(0); return (rail === 'stripe' ? stripe.charged() : paypal.captures).length; };
  const charge = () => r.env.DB.prepare('SELECT state, solver FROM charges WHERE bounty_id = ?').bind(id).first<{ state: string; solver: string }>();
  const click = () => r.env.DB.prepare('SELECT to_login FROM paid_clicks WHERE bounty_id = ?').bind(id).first();
  const stored = () => r.env.DB.prepare('SELECT approval, approval_at, merge_consent FROM bounties WHERE id = ?').bind(id).first();
  const fact = async () => ((await (await handle(new Request(`https://board.test/api/b/${id}`), r.env)).json()) as any).bounty;
  const pay = (to: string) => `omakase pay ${id} $45 to @${to}`;
  const paid = (to: string) => `omakase paid ${id} $45 to @${to}`;
  const onMerge = () => `omakase approve ${id} $45 on merge`;

  beforeEach(async () => {
    await r.env.DB.prepare('INSERT INTO automatic_payment (github_id, maximum, on_at) VALUES (8001, 50, ?)').bind(at(-60)).run();
    if (rail === 'stripe') {
      await r.env.DB.prepare(`INSERT INTO pay_settings (github_id, customer_id, payment_method, limit_per_bounty) VALUES (8001, 'cus_owner', 'pm_owner', 50)`).run();
      for (const [login, number] of [['solver', 7001], ['rival', 7002]] as const) {
        stripe.accounts.set(`acct_${login}`, { charges_enabled: true });
        await r.env.DB.prepare('INSERT INTO stripe_accounts (github_id, account_id, ready, ready_at) VALUES (?, ?, 1, ?)').bind(number, `acct_${login}`, at(0)).run();
      }
    } else {
      await r.env.DB.prepare(`INSERT INTO paypal_vault (github_id, payment_token, label, limit_per_bounty) VALUES (8001, 'VAULT1', 'Saved PayPal', 50)`).run();
      for (const [payer, number] of [['SOLVERPAYPAL1', 7001], ['OTHERPAYPAL22', 7002]] as const) await r.env.DB.prepare('INSERT INTO paypal_accounts (github_id, payer_id, at) VALUES (?, ?, ?)').bind(number, payer, NOW).run();
    }
  });

  it.each([true, false])('start: chatter edited into a pay command charges nothing (read before the edit: %s), and the page says so', async readFirst => {
    await list(false);
    const comment = say('Thanks, I will look next week.');
    if (readFirst) await run();
    edit(comment, pay('rival')); await run();
    expect(await charge()).toBeNull(); expect(count()).toBe(0);
    expect((await fact()).pay_on_merge.edited_comments_ignored).toMatchObject({ comments: [1] });
    say(pay('solver')); await run();
    expect(await charge()).toEqual({ state: 'paid', solver: 'solver' }); expect(count()).toBe(1);
    expect((await fact()).pay_on_merge).not.toHaveProperty('edited_comments_ignored');
  });

  it('redirect: a real pay command edited to someone else before it is read pays nobody', async () => {
    await list(false); edit(say(pay('solver')), pay('rival')); await run();
    expect(await charge()).toBeNull(); expect(count()).toBe(0);
  });

  it('redirect: a pay command edited after it was read and paid changes nothing', async () => {
    await list(false); const comment = say(pay('solver')); await run();
    edit(comment, pay('rival')); await run(); edit(comment, paid('rival')); await run();
    expect(await charge()).toEqual({ state: 'paid', solver: 'solver' }); expect(count()).toBe(1); expect(await click()).toBeNull();
  });

  it.each([true, false])('hide: chatter edited into a paid record does not hide the debt (read before the edit: %s)', async readFirst => {
    await list(false); say(onMerge()); const comment = say('ok');
    if (readFirst) await run();
    edit(comment, paid('solver')); await run();
    expect(await click()).toBeNull();
    merge(41); await run();
    expect(await charge()).toEqual({ state: 'paid', solver: 'solver' }); expect(count()).toBe(1);
  });

  it('hide: a real paid record edited to someone else keeps the first payee', async () => {
    await list(false); const comment = say(paid('solver')); await run();
    edit(comment, paid('rival')); await run();
    expect(await click()).toEqual({ to_login: 'solver' });
  });

  it.each([true, false])('approve: chatter edited into consent never charges on merge (read before the edit: %s)', async readFirst => {
    await list(false); const comment = say('hm');
    if (readFirst) await run();
    edit(comment, onMerge()); await run();
    expect(await stored()).toMatchObject({ approval: null, merge_consent: 0 });
    merge(42); await run();
    expect(count()).toBe(0);
    expect((await fact()).pay_on_merge.edited_comments_ignored).toMatchObject({ comments: [1] });
  });

  it.each([true, false])('approve a pending import: an edited comment leaves it pending (read before the edit: %s), and a new one approves it', async readFirst => {
    await list(true); const comment = say('one');
    if (readFirst) await run();
    edit(comment, onMerge()); await run();
    expect(await stored()).toMatchObject({ approval: 'pending' });
    say(onMerge()); await run();
    expect(await stored()).toMatchObject({ approval: 'comment', merge_consent: 1 });
    expect((await fact()).pay_on_merge).not.toHaveProperty('edited_comments_ignored');
  });

  it.each(['pay', 'paid', 'approve', 'import'] as const)('a comment with no updated_at is ignored: %s', async kind => {
    await list(kind === 'import');
    const native = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const answer = await native(input, init);
      if (!new URL(String(input)).pathname.endsWith('/comments')) return answer;
      return Response.json((await answer.json() as Record<string, unknown>[]).map(({ updated_at: _, ...comment }) => comment));
    });
    say(kind === 'pay' ? pay('solver') : kind === 'paid' ? paid('solver') : onMerge()); await run();
    expect(await charge()).toBeNull(); expect(await click()).toBeNull();
    expect(await stored()).toMatchObject({ approval: kind === 'import' ? 'pending' : null, merge_consent: 0 });
  });

  it('unedited comments still work: import, consent, merge, one charge', async () => {
    await list(true); say(onMerge()); await run();
    expect([...await payingIds(r.env, [id])]).toEqual([id]);
    merge(41); await run();
    expect(await charge()).toEqual({ state: 'paid', solver: 'solver' }); expect(count()).toBe(1);
  });

  it('unedited comments still work: a paid record stops the charge', async () => {
    await list(false); say(onMerge()); say(paid('solver')); await run();
    merge(41); await run();
    expect(await click()).toEqual({ to_login: 'solver' }); expect(count()).toBe(0);
  });

  // What an earlier version stored: it dated an edited approval by its edit, an unedited one by its creation.
  const storedBefore = async (comment: Comment, approvalAt: string) => {
    await r.env.DB.prepare(`UPDATE bounties SET approval = 'comment', approval_proof = ?, approval_at = ?, approved_amount = amount, merge_consent = 1 WHERE id = ?`)
      .bind(`https://github.com/${REPO}/issues/12#issuecomment-${issue.comments!.indexOf(comment) + 1}`, approvalAt, id).run();
  };
  it('a stored approval that came from an edited comment stops charging on merge until its poster posts a new one', async () => {
    await list(false); const comment = say('hm'); edit(comment, onMerge()); await storedBefore(comment, comment.updated_at!);
    merge(42); await settleCharges(r.env); await run();
    expect([...await payingIds(r.env, [id])]).toEqual([]); expect(count()).toBe(0);
    const again = say(onMerge()); await run();
    expect(await stored()).toEqual({ approval: 'comment', approval_at: again.created_at, merge_consent: 1 });
    expect([...await payingIds(r.env, [id])]).toEqual([id]); expect(count()).toBe(0);
  });
  it.each(['untouched', 'edited since', 'deleted'])('a stored approval from an unedited comment, now %s, counts only once GitHub shows it', async now => {
    await list(false); const comment = say(onMerge()); await storedBefore(comment, comment.created_at);
    expect([...await payingIds(r.env, [id])]).toEqual([]);
    if (now === 'edited since') edit(comment, 'gone'); else if (now === 'deleted') issue.comments!.length = 0;
    await run(); merge(41); await run();
    expect(count()).toBe(now === 'deleted' ? 0 : 1);
  });
  it('an approval read unedited stands when its comment is later edited or deleted', async () => {
    await list(false); const comment = say(onMerge()); await run(); edit(comment, 'gone'); await run(); issue.comments!.length = 0; await run();
    merge(41); await run();
    expect(count()).toBe(1);
  });
});
