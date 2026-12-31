import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handle } from '../../packages/box-platform/src/api.js';
import { refresh } from '../../packages/box-platform/src/refresh.js';
import { idOf, type StandinIssue } from '../../packages/box-platform/standin/standin.js';
import { replayReads } from '../../packages/box-platform/standin/replay.js';
import { MINUTE, NOW, refreshUntilDone, rig, type Rig } from './support.js';

const REPO = 'example-org/ledger';
const ID = idOf(0x5401);
const BRANCH = `/repos/${REPO}/branches/${encodeURIComponent(`box-bounty/${ID}`)}`;
let r: Rig;
let branchStatus: number;
let branchReads: string[];
let issue: StandinIssue;

beforeEach(async () => {
  r = await rig('standin-read');
  r.standin.repositories.set(REPO, { language: 'TypeScript', visibility: 'public' });
  issue = { id: ID, repository: REPO, number: 54, title: 'Keep the parser stable', task: 'Preserve exports.', poster: 'example-mara', amount: 50, createdAt: new Date(NOW).toISOString(), pulls: [] };
  r.standin.issues.push(issue);
  branchStatus = 200;
  branchReads = [];
  const original = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((request, init) => {
    const url = new URL(typeof request === 'string' || request instanceof URL ? request : request.url);
    if (url.origin === r.env.GITHUB_API && url.pathname.startsWith(`/repos/${REPO}/branches/`)) {
      branchReads.push(url.pathname);
      return Promise.resolve(Response.json(branchStatus === 200 ? { name: `box-bounty/${ID}`, commit: { sha: 'a'.repeat(40) } } : { message: 'Unavailable' }, { status: branchStatus }));
    }
    return original(request, init);
  });
});
afterEach(async () => { vi.restoreAllMocks(); await r.close(); });

const row = () => r.env.DB.prepare('SELECT title FROM bounties WHERE id = ?').bind(ID).first<{ title: string }>();
const reasons = async () => (await r.env.DB.prepare('SELECT reason FROM log').all<{ reason: string }>()).results.map(one => one.reason);
async function discover() { await refreshUntilDone(r); }
/** One `posted` call, a minute after the last, with nothing else done. */
async function told(): Promise<number> {
  r.clock.at += 2 * MINUTE;
  return (await handle(new Request(`https://board.test/api/bounties/${ID}/posted`, { method: 'POST', body: JSON.stringify({ repository: REPO, issue: 54 }) }), r.env)).status;
}

describe('PF54 search CLI authority', () => {
  it.each(['OWNER', 'COLLABORATOR', 'MEMBER', 'CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', 'FIRST_TIMER', 'MANNEQUIN', 'NONE', null])('admits only authorized new issue association %s', async association => {
    issue.association = association;
    await told();
    const allowed = association === 'OWNER' || association === 'COLLABORATOR' || association === 'MEMBER';
    expect(await row()).toEqual(allowed ? { title: issue.title } : null);
    expect(branchReads).toEqual(association === 'MEMBER' ? [BRANCH] : []);
    if (!allowed) expect(await reasons()).toContain('poster-lacks-repository-authority');
    const feed = await (await handle(new Request('https://board.test/bounties.json'), r.env)).json() as any;
    expect(feed.bounties.map((one: { id: string }) => one.id)).toEqual(allowed ? [ID] : []);
    const budget = await r.env.DB.prepare("SELECT value FROM meta WHERE key = 'budget_used'").first<{ value: string }>();
    expect(Number(budget?.value)).toBe(r.standin.requests.length + branchReads.length);
  });

  it.each([404, 403, 500])('holds MEMBER admission when branch proof answers %s, and retries later', async status => {
    issue.association = 'MEMBER';
    branchStatus = status;
    await told();
    expect(await row()).toBeNull();
    expect(branchReads).toEqual([BRANCH]);
    branchStatus = 200;
    r.clock.at += 80 * MINUTE;
    await told();
    expect(await row()).toEqual({ title: issue.title });
    expect(branchReads).toEqual([BRANCH, BRANCH]);
  });

  it('checks a MEMBER branch once, then refreshes an already-held row without rechecking authority', async () => {
    issue.association = 'MEMBER';
    await discover();
    expect(await row()).not.toBeNull();
    branchStatus = 404;
    issue.title = 'Updated while still a MEMBER';
    r.clock.at += 20 * MINUTE;
    await discover();
    expect(await row()).toEqual({ title: issue.title });
    expect(branchReads).toEqual([BRANCH]);
    issue.association = 'NONE';
    issue.title = 'Updated by the existing poster';
    r.clock.at += 20 * MINUTE;
    await discover();
    expect(await row()).toEqual({ title: issue.title });
    expect(branchReads).toEqual([BRANCH]);
    expect(await reasons()).not.toContain('poster-lacks-repository-authority');
  });

  it('keeps an ordinary CLI owner post unchanged with no branch proof read', async () => {
    branchStatus = 404;
    await discover();
    expect(await row()).toEqual({ title: issue.title });
    expect(branchReads).toEqual([]);
  });
});

it('PF54 local CLI replay represents its repository owner, not strangers, as OWNER', () => {
  const directory = mkdtempSync(join(tmpdir(), 'kitchen-PF54-replay-'));
  try {
    writeFileSync(join(directory, 'state.json'), JSON.stringify({ issues: [{ number: 1, state: 'open', user: { login: 'owner' } }, { number: 2, state: 'open', user: { login: 'stranger' } }], prs: [] }));
    const read = replayReads(directory);
    const association = (number: number) => (read.answer(`/repos/owner/project/issues/${number}`, new URLSearchParams())!.json as { author_association: string }).author_association;
    expect([association(1), association(2)]).toEqual(['OWNER', 'NONE']);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
