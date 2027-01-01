// IL1, the website: it follows the task an issue holds, and a bounty it holds stays that bounty when the issue's whole text
// is replaced. Reward, id, branch, start commit and creation time stay as held.
import { postedCall } from '../../packages/box-platform/src/posted-call.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { refresh } from '../../packages/box-platform/src/refresh.js';
import { renderBountyIssue } from '../../packages/box-bounty/issue.js';
import { makePictures } from '../../packages/box-platform/src/picture.js';
import { StandinBucket } from '../../packages/box-platform/standin/bucket.js';
import { bodyOf, commitFor, type StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { askJson, MINUTE, NOW, refreshUntilDone, rig, type Rig } from './support.js';

const ID = 'bt-aaaaaaaaaaaa';
const REPOSITORY = 'example-tidepool/ledger';
const issue = (over: Partial<StandinIssue> = {}): StandinIssue => ({
  id: ID, repository: REPOSITORY, number: 44, title: 'Skip no months', task: 'Fix the 31st.',
  poster: 'example-mara', amount: 45, createdAt: new Date(NOW - 4 * 86400000).toISOString(), ...over
});
const current = (task: string): string => renderBountyIssue({ title: 'Skip no months', task, board: 'https://omakasebox.dev', format: {
  schemaVersion: 4, kind: 'box-bounty', id: ID, repository: REPOSITORY, branch: `box-bounty/${ID}`, workCommit: commitFor(ID), createdAt: issue().createdAt, reward: { amount: 45, currency: 'USD' } } }).body;

describe('IL1: the website', () => {
  let r: Rig;
  beforeEach(async () => { r = await rig(); r.standin.repositories.set(REPOSITORY, { language: 'Go', visibility: 'public' }); });
  afterEach(() => r.close());
  const row = (id = ID) => r.env.DB.prepare('SELECT * FROM bounties WHERE id = ?').bind(id).first<Record<string, unknown>>();
  const rows = async () => (await r.env.DB.prepare('SELECT id FROM bounties').all<{ id: string }>()).results.map(entry => entry.id);
  const offMarker = () => r.env.DB.prepare('SELECT value FROM meta WHERE key = ?').bind(`merge_payment_off/${ID}`).first();
  const later = async (minutes = 16) => { r.clock.at += minutes * MINUTE; await refreshUntilDone(r); };
  const replace = (over: Partial<StandinIssue>): void => { r.standin.issues = [issue({ updatedAt: new Date(r.clock.at + MINUTE).toISOString(), ...over })]; };

  it('shows the task above the mark, with its comments as written, and follows an edit', async () => {
    r.standin.issues.push(issue({ rawBody: current('Fix <b> and\n<!-- this -->') }));
    await refreshUntilDone(r);
    expect((await row())?.['task']).toBe('Fix <b> and\n<!-- this -->');
    replace({ rawBody: current('Fix the 30th.') });
    await later(2);
    expect((await row())?.['task']).toBe('Fix the 30th.');
  });

  it.each([
    ['the title kept', `[box bounty ${ID}] Skip no months`, 'Skip no months'],
    ['the title replaced too', 'Months', 'Months']
  ])('keeps a held bounty whose whole text is replaced, %s', async (_what, title, shown) => {
    r.standin.issues.push(issue());
    await refreshUntilDone(r);
    const before = await row();
    // The stand-in titles an issue "[box bounty <id>] <title>": another id there is a title that no longer names this bounty.
    replace({ rawBody: 'Only my words.', ...(title === 'Months' ? { title } : {}) });
    const searched = r.standin.issues[0]!;
    if (title === 'Months') searched.id = 'bt-ffffffffffff';
    await later();
    await later();
    const after = await row();
    expect(after).toMatchObject({ task: 'Only my words.', amount: before!['amount'], created_at: before!['created_at'], work_commit: before!['work_commit'], gone_at: null });
    expect(String(after!['title'])).toContain(shown);
    expect(await offMarker()).toBeNull();
    expect(await rows()).toEqual([ID]);
    expect((await askJson(r, handle, '/api/bounties')).body.count).toBe(1);
  });

  it('makes the picture again when an issue with replaced text is closed and opened again', async () => {
    const bucket = new StandinBucket();
    const env = { ...r.env, PICTURES: bucket };
    const state = async (issueState: 'open' | 'closed') => {
      replace({ rawBody: 'Only my words.', state: issueState });
      await later();
      await makePictures(env);
      return /, (Open|Closed)"/.exec(bucket.files.get(`${ID}.svg`)?.body ?? '')?.[1];
    };
    r.standin.issues.push(issue());
    await refreshUntilDone(r);
    await makePictures(env);
    replace({ rawBody: 'Only my words.' });
    await later();
    expect(await state('closed')).toBe('Closed');
    expect(await state('open')).toBe('Open');
  });

  it('keeps the reward, commit and time when the block is edited', async () => {
    r.standin.issues.push(issue());
    await refreshUntilDone(r);
    const before = await row();
    replace({ rawBody: bodyOf(issue({ amount: 1, createdAt: new Date(NOW).toISOString() })).replace(commitFor(ID), 'f'.repeat(40)) });
    await later();
    expect(await row()).toMatchObject({ amount: 45, created_at: before!['created_at'], work_commit: before!['work_commit'] });
  });

  it('does not list an issue whose text was replaced before it was first listed', async () => {
    r.standin.issues.push(issue({ rawBody: 'Only my words.' }));
    await refreshUntilDone(r);
    await later();
    expect(await rows()).toEqual([]);
  });

  it('gives another issue that copies the block nothing', async () => {
    r.standin.issues.push(issue());
    await refreshUntilDone(r);
    r.standin.issues = [issue({ rawBody: 'Only my words.' }), issue({ number: 90, rawBody: current('A copy.') })];
    await later();
    await later();
    expect(await row()).toMatchObject({ issue_number: 44, task: 'Only my words.' });
    expect(await rows()).toEqual([ID]);
  });

  it('takes at most three ids from an issue: the call has the same statements, and the held bounties are read', async () => {
    const marks = Array.from({ length: 1500 }, (_, n) => `<!-- box-bounty:bt-${n.toString(16).padStart(12, '0')} -->`).join('\n');
    const other = (id: string, number: number, task: string) => issue({ id, number, task, updatedAt: new Date(r.clock.at).toISOString() });
    const run = async (body: string) => {
      await r.close();
      r = await rig();
      r.standin.repositories.set(REPOSITORY, { language: 'Go', visibility: 'public' });
      r.standin.issues = [other(ID, 44, 'Old.'), other('bt-bbbbbbbbbbbb', 45, 'Older.')];
      await refreshUntilDone(r);
      r.clock.at += 16 * MINUTE;
      r.standin.issues = [issue({ id: 'bt-ffffffffffff', number: 90, rawBody: body, updatedAt: new Date(r.clock.at).toISOString() }),
        other(ID, 44, 'New.'), other('bt-bbbbbbbbbbbb', 45, 'Another.')];
      let statements = 0;
      const db = r.env.DB;
      await postedCall(new Request('https://board.test/posted', { method: 'POST', body: JSON.stringify({ repository: REPOSITORY, issue_number: 90 }) }),
        { ...r.env, DB: { prepare: sql => { statements += 1; return db.prepare(sql); }, batch: list => db.batch(list) } }, 'bt-ffffffffffff', r.clock.at);
      await db.prepare("DELETE FROM meta WHERE key LIKE 'budget_%'").run();
      await refresh(r.env);
      expect([(await row())?.['task'], (await row('bt-bbbbbbbbbbbb'))?.['task']]).toEqual(['New.', 'Another.']);
      return statements;
    };
    expect(await run(marks)).toBe(await run('No marks.'));
  });

  it('still removes a held bounty whose issue is deleted', async () => {
    r.standin.issues.push(issue());
    await refreshUntilDone(r);
    r.standin.issues = [];
    r.clock.at += 16 * MINUTE;
    await refresh(r.env);
    await later();
    expect(await row()).toBeNull();
  });
});
