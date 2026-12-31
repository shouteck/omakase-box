// One table of what is accepted: comments and pull requests in, one answer out. Each case runs through the shared module,
// the tool's reading and the website's reading, all three from the same GitHub stand-in data.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readChoice } from '../../packages/box-bounty/accept.js';
import { answerOf, decisionOf, type Answer, type PullFacts } from '../../packages/box-bounty/decisions.js';
import { useGitHubTransportForTests } from '../../packages/box-bounty/gh.js';
import type { StandinIssue, StandinPull } from '../../packages/box-platform/standin/standin.js';
import { handle } from '../../packages/box-platform/src/api.js';
import { byCommand, askJson, MINUTE, NOW, rig, type Rig, refreshUntilDone } from './support.js';

const REPOSITORY = 'example-org/ledger';
const ID = 'bt-00000000000a';
const OWNER = 'example-mara';
const OWNER_ID = 8001;
const RENAMED = 'example-mara-renamed';
const OTHER = 'example-rowan';
const SHA = 'b'.repeat(40);
const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();

type Comment = NonNullable<StandinIssue['comments']>[number];
type Said = Comment & { deleted?: boolean };
const say = (body: string, minute: number, login = OWNER): Said => ({ login, association: 'NONE', body, created_at: at(minute), updated_at: at(minute) });
const accept = (n: number, minute: number, login = OWNER): Said => byCommand(say(`omakase accept ${ID} #${n} ${SHA}`, minute, login));
const edited = (said: Said): Said => ({ ...said, updated_at: at(90) });
const deleted = (said: Said): Said => ({ ...said, deleted: true });

const open = (number: number, over: Partial<StandinPull> = {}): StandinPull => ({ number, author: `solver-${number}`, state: 'open', created_at: at(-5), ...over });
const merged = (number: number, minute: number, over: Partial<StandinPull> = {}): StandinPull => open(number, { state: 'closed', merged_at: at(minute), ...over });
const byHand = (number: number, minute: number): StandinPull => merged(number, minute, { pushed: true });

const accepted = (number: number, minute: number): Answer => ({ kind: 'accepted', number, commit: SHA, at: at(minute) });
const NONE: Answer = { kind: 'none' };

const TABLE: ReadonlyArray<readonly [string, StandinPull[], Said[], Answer]> = [
  ['a plain accept', [open(7)], [accept(7, 1)], accepted(7, 1)],
  ['an accept deleted, then another accept', [open(7), open(8)], [deleted(accept(7, 1)), accept(8, 2)], accepted(8, 2)],
  ['two accepts: the first stands', [open(7), open(8)], [accept(7, 1), accept(8, 2)], accepted(7, 1)],
  ['an edited accept', [open(7)], [edited(accept(7, 1))], NONE],
  ['an accept deleted before anything was read', [open(7)], [deleted(accept(7, 1))], NONE],
  ['an `omakase unaccept` comment changes nothing', [open(7)], [accept(7, 1), say(`omakase unaccept ${ID}`, 2)], accepted(7, 1)],
  ['another account\'s comment', [open(7)], [accept(7, 1, OTHER)], NONE],
  ['the poster renamed: same id, other login', [open(7)], [accept(7, 1, RENAMED)], accepted(7, 1)],
  ['the poster\'s own pull request', [merged(7, 1, { author: OWNER })], [accept(7, 2)], NONE],
  ['a pull request into another branch', [merged(7, 1, { base: { ref: 'main', repo: { full_name: REPOSITORY } } })], [accept(7, 2)], NONE],
  ['an accept that names no solution, then one that does', [open(8)], [accept(99, 1), accept(8, 2)], accepted(8, 2)],
  ['an accept after another was merged', [merged(7, 1), open(8)], [accept(8, 2)], accepted(8, 2)],
  ['an accept after another was merged, the named one merged later', [merged(7, 1), merged(8, 3)], [accept(8, 2)], accepted(8, 2)],
  ['an accept before another was merged', [open(7), merged(8, 3)], [accept(7, 2)], accepted(7, 2)],
  ['accept one of two merged', [merged(7, 1), merged(8, 2)], [accept(8, 3)], accepted(8, 3)],
  ['a sole merge', [merged(7, 1), open(8)], [], NONE],
  ['two merges', [merged(7, 1), merged(8, 2)], [], NONE],
  ['a head pushed by hand, without an accept', [byHand(7, 1)], [], NONE],
  ['a head pushed by hand, with an accept', [byHand(7, 1)], [accept(7, 2)], accepted(7, 2)],
  ['closed unmerged and accepted', [open(7, { state: 'closed' })], [accept(7, 1)], accepted(7, 1)]
];

const PLACE = { id: ID, repository: REPOSITORY, number: 1, poster: { login: OWNER, id: OWNER_ID }, branch: `box-bounty/${ID}` };

let r: Rig;
beforeEach(async () => {
  r = await rig();
  r.standin.accountIds.set(OWNER, OWNER_ID);
  r.standin.accountIds.set(RENAMED, OWNER_ID);
  r.standin.repositories.set(REPOSITORY, { language: 'TypeScript', visibility: 'public' });
});
afterEach(async () => { useGitHubTransportForTests(null); await r.close(); });

/** What the stand-in answers, to the tool's synchronous GitHub calls; the list by base is filtered as GitHub filters it. */
function toTheTool(): void {
  const standin = r.standin as unknown as { answer(path: string, query: URLSearchParams): { status: number; json?: unknown } };
  useGitHubTransportForTests((_root, args) => {
    const url = new URL(args[3]!, 'http://standin/');
    const { status, json } = standin.answer(url.pathname, url.searchParams);
    return { status: status === 200 ? 0 : 1, stdout: JSON.stringify(json ?? null) };
  });
}

/** The module, from facts built straight from the case. */
function byModule(pulls: StandinPull[], comments: Said[]): Answer {
  const facts: PullFacts[] = pulls.map(pull => ({ number: pull.number, author: { login: pull.author, id: r.standin.idOf(pull.author) }, intoBranch: pull.base === undefined }));
  const decisions = comments.filter(comment => comment.deleted !== true).flatMap((comment, index) => decisionOf(
    { id: index + 1, body: comment.body, author: { login: comment.login, id: r.standin.idOf(comment.login) }, createdAt: comment.created_at, updatedAt: comment.updated_at! },
    { id: ID, poster: PLACE.poster }) ?? []);
  return answerOf(decisions, facts, PLACE.poster);
}

/** The website: the row it wrote, and the public bounty must name the same solution. */
async function byWebsite(pulls: StandinPull[]): Promise<Answer> {
  const row = await r.env.DB.prepare('SELECT pull_number, commit_sha, accepted_at FROM acceptances WHERE bounty_id = ?').bind(ID).first<{ pull_number: number; commit_sha: string; accepted_at: string }>();
  const rows = (await r.env.DB.prepare('SELECT number FROM pull_requests WHERE bounty_id = ? ORDER BY number').bind(ID).all<{ number: number }>()).results;
  expect(rows.map(one => one.number)).toEqual(pulls.filter(pull => pull.base === undefined).map(pull => pull.number).sort((a, b) => a - b));
  const shown = (await askJson(r, handle, `/bounties/${ID}.json`)).body.bounty;
  expect(shown.accepted?.pull_request ?? null).toBe(row?.pull_number ?? null);
  expect(shown.state === 'accepted').toBe(row !== null);
  expect(shown.payment.state).toBe(row === null ? 'nothing-owed' : 'owed');
  return row === null ? { kind: 'none' } : { kind: 'accepted', number: row.pull_number, commit: row.commit_sha, at: row.accepted_at };
}

/** One case through the module, the tool and the website. */
async function oneAnswer(name: string, pulls: readonly StandinPull[], comments: Said[], expected: Answer): Promise<void> {
  const issue: StandinIssue = { id: ID, repository: REPOSITORY, number: 1, title: 'Fix it', task: 'Fix it.', poster: OWNER, amount: 45, createdAt: at(-10), state: 'open', pulls: [...pulls], comments: comments.filter(comment => comment.deleted !== true) };
  r.standin.issues = [issue];
  r.clock.at = NOW + 100 * MINUTE;
  await refreshUntilDone(r);
  expect(byModule([...pulls], comments)).toEqual(expected);
  toTheTool();
  expect(readChoice(`/case/${name}`, PLACE, null)).toEqual(expected);
  expect(await byWebsite([...pulls])).toEqual(expected);
}

// Every combination of two pull requests, each open or merged, the poster's own or a solver's, with no accept or an accept of
// either one. Only an accept of a solver's pull request answers anything.
const COMBINATIONS = [null, 7, 8].flatMap(named => [false, true].flatMap(merged7 => [false, true].flatMap(merged8 => [false, true].flatMap(own7 => [false, true].map(own8 => {
  const one = (number: number, isMerged: boolean, own: boolean) => (isMerged ? merged(number, 1, own ? { author: OWNER } : {}) : open(number, own ? { author: OWNER } : {}));
  const word = (isMerged: boolean, own: boolean) => `${isMerged ? 'merged' : 'open'}${own ? ', own' : ''}`;
  const stands = named !== null && !(named === 7 ? own7 : own8);
  return [`#7 ${word(merged7, own7)}; #8 ${word(merged8, own8)}; ${named === null ? 'no accept' : `#${named} accepted`}`,
    [one(7, merged7, own7), one(8, merged8, own8)], named === null ? [] : [accept(named, 2)], stands ? accepted(named, 2) : NONE] as const;
})))));

describe('what is accepted: the module, the tool and the website give one answer', () => {
  it.each(TABLE)('%s', oneAnswer);
  it.each(COMBINATIONS)('%s', oneAnswer);
});

describe('pf77.sql', () => {
  it('deletes the keys no longer used, records itself, and can run again', async () => {
    const sql = (await import('node:fs')).readFileSync(new URL('../../packages/box-platform/migrations/pf77.sql', import.meta.url), 'utf8').replace(/^--.*$/gm, '');
    const keys = async () => (await r.env.DB.prepare(`SELECT key FROM meta WHERE key LIKE '%comment%' OR key LIKE 'decision_scan/%' ORDER BY key`).all<{ key: string }>()).results.map(row => row.key);
    for (const key of [`accept_command/${ID}/7`, `payment_comment_scan/${ID}`, `decision_scan/${ID}`, `edited_comment/accept/${ID}`]) await r.env.DB.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').bind(key, '1').run();
    await r.env.DB.prepare(`DELETE FROM migrations WHERE name = 'pf77.sql'`).run();
    for (let turn = 0; turn < 2; turn++) for (const statement of sql.split(';').filter(one => one.trim() !== '')) await r.env.DB.prepare(statement).run();
    expect(await keys()).toEqual([`decision_scan/${ID}`, `edited_comment/accept/${ID}`]);
    expect(await r.env.DB.prepare(`SELECT COUNT(*) AS n FROM migrations WHERE name = 'pf77.sql'`).first()).toEqual({ n: 1 });
  });
});
