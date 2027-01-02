// The minute run, and how one thing of GitHub is read and saved. Each run asks GitHub about the next batch of the circle
// (circle.ts): the run lists nothing, so a bounty is listed only when a call names it (posted-call.ts).
import { RepositoryUnanswered } from './github.js';
import { type FormatRead, MINIMUM_REWARD_USD, readFormat } from '../../box-bounty/format.js';
import { samePerson } from '../../box-bounty/decisions.js';
import { markedTask, taskKeyText, titleId, titleIn, visibleText } from '../../box-bounty/task-text.js';
import { BudgetSpent, type Env, GitHub, GitHubUnavailable, isPublicRepository } from './github.js';
import { defaultMaximum } from './automatic.js';
import { aboveMaximumKey, claimedBefore, claimText, type Db, digestOf, getMeta, getMetas, log, metaStatement, promiseKey, purgeRepository, removeBounty, runAll, setMeta, type Statement, isGone, isAccepted, isKept, isOwed, KEPT } from './store.js';
import { REWARD_REMOVED } from './charge.js';
import { DAY_MS, fillToDo, PASS_KEY, payLine, pictureLine, pictureLineForPulls, pictureLineOnChange } from './to-do.js';
import { circle } from './circle.js';
import { OPEN_SAME_TASK } from './conditions.js';

const TITLE_MAX = 300;
const TASK_MAX = 65536;

const APPROVERS = new Set(['OWNER', 'COLLABORATOR']);
export const LOGIN = /^[A-Za-z\d](?:[A-Za-z\d-]*[A-Za-z\d])?(?:\[bot\])?$/;
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Beside a "## What is wanted" task every `<` is written `&lt;`; the board shows the poster's own characters, as text. */
const unescaped = (text: string): string => text.replaceAll('&lt;', '<');

/** The task above the issue's mark, else its "What is wanted" section, else all the issue visibly says. */
export function taskOf(body: string, blockStart = body.length): string {
  const marked = markedTask(body);
  if (marked !== null) return marked.slice(0, TASK_MAX);
  // PF33: the tool writes "What was already tried" only when the poster wrote a note, so the task ends at whichever of
  // the tool's next headings comes first; a task with headings of its own keeps them.
  const match = /^## What is wanted\r?\n([\s\S]*?)(?=^## (?:What was already tried|How to answer)\r?$)/m.exec(body.slice(0, blockStart));
  return (match === null ? visibleText(body) : unescaped(match[1]!.trim())).slice(0, TASK_MAX);
}
export const titleOf = (title: string, id: string, body?: string): string =>
  (body === undefined ? unescaped(titleIn(title, id, '')) : titleIn(title, id, body)).slice(0, TITLE_MAX);

/** `format`: the issue's block, or for a bounty held from this issue what the board holds, whatever the issue now says. */
type Listed = { readonly id: string; readonly repository: string; readonly issue: Record<string, unknown>; readonly format: Extract<FormatRead, { kind: 'present' }> };

/** The repository an issue is in, or undefined. */
const repositoryOf = (issue: unknown): string | undefined =>
  record(issue) && typeof issue['repository_url'] === 'string' ? /\/repos\/([^/]+\/[^/]+)$/.exec(issue['repository_url'])?.[1] : undefined;

/** The bounty held from this very issue (repository and number), among these rows. */
const heldFrom = (rows: readonly Held[], issue: unknown): Held | undefined => {
  const from = repositoryOf(issue)?.toLowerCase();
  return rows.find(row => record(issue) && row.issue_number === issue['number'] && row.repository.toLowerCase() === from);
};

/** At most three ids per issue: the title's, the last hidden mark's and the block's. */
function namedBy(issue: unknown): string[] {
  if (!record(issue)) return [];
  const body = typeof issue['body'] === 'string' ? issue['body'] : '';
  const format = readFormat(body);
  const mark = [...body.matchAll(/<!-- box-bounty:(bt-[a-f\d]{12}) -->/g)].at(-1)?.[1];
  return [titleId(issue['title']), mark, format.kind === 'present' ? format.value.id : undefined].filter(id => id !== undefined);
}

/** The held rows of these ids, at most the few one issue names. */
async function heldRows(db: Db, ids: readonly string[]): Promise<Held[]> {
  const unique = [...new Set(ids)];
  const { results } = await db.prepare(`SELECT id, repository, issue_number, gone_at, amount, created_at, work_commit FROM bounties b
    WHERE id IN (${unique.map(() => '?').join()})`).bind(...unique).all<Held>();
  return [...results];
}

/**
 * One issue as the board may hold it, or the reason it may not. A new one needs the format block and the hidden mark. The
 * issue a bounty is held from is that bounty, whatever its text says: its id, reward, branch, commit and time stay as held.
 */
function readIssue(issue: unknown, held: Held | undefined): Listed | { readonly refused: string; readonly url: string | null } {
  if (!record(issue)) return { refused: 'issue-unreadable', url: null };
  const url = typeof issue['html_url'] === 'string' ? issue['html_url'] : null;
  const refused = (reason: string) => ({ refused: reason, url });
  if ('pull_request' in issue) return refused('is-a-pull-request');
  const from = repositoryOf(issue);
  // An emptied body reads as null, which only a held bounty's issue may be.
  const body = held !== undefined && issue['body'] === null ? '' : issue['body'];
  if (from === undefined || typeof body !== 'string' || typeof issue['title'] !== 'string' || typeof issue['number'] !== 'number') return refused('issue-unreadable');
  let format = readFormat(body);
  if (held !== undefined) {
    format = { kind: 'present', start: format.kind === 'present' ? format.start : body.length, value: {
      schemaVersion: 4, kind: 'box-bounty', id: held.id, repository: from, branch: `box-bounty/${held.id}`,
      workCommit: held.work_commit!, createdAt: held.created_at!, reward: { amount: held.amount!, currency: 'USD' } } };
  }
  if (format.kind !== 'present') return refused(`format-${format.kind}`);
  if (held === undefined && !body.includes(`<!-- box-bounty:${format.value.id} -->`)) return refused('marker-missing');
  // A block naming another repository is not this repository's bounty.
  if (format.value.repository.toLowerCase() !== from.toLowerCase()) return refused('format-names-another-repository');
  const user = issue['user'];
  if (!record(user) || typeof user['login'] !== 'string' || !LOGIN.test(user['login'])) return refused('poster-unreadable');
  return { id: format.value.id, repository: from, issue: { ...issue, body }, format };
}

type Held = { id: string; repository: string; issue_number: number; gone_at?: string | null; amount?: number; created_at?: string; work_commit?: string };

/** The first issue to claim an id keeps it: a copy elsewhere cannot overwrite it. */
const claimedElsewhere = (held: Held | undefined, listed: Listed): boolean =>
  held !== undefined && (held.repository.toLowerCase() !== listed.repository.toLowerCase() || held.issue_number !== listed.issue['number']);

const claimOf = (listed: Listed): string => claimText(listed.id, listed.repository, listed.issue['number'] as number);

/**
 * PF74: a hidden bounty comes back only from the same issue (its claim says which), in a repository read as public. The
 * held facts that were emptied are taken from the issue again, and the statement that clears the mark is returned.
 */
async function comingBack(db: Db, listed: Listed, held: Held | undefined, now: number): Promise<Statement[] | 'another-issue'> {
  if (held?.gone_at == null) return [];
  if ((await claimedBefore(db, [claimOf(listed)])).size > 0) return 'another-issue';
  const { format } = listed;
  held.repository = listed.repository;
  held.issue_number = listed.issue['number'] as number;
  return [db.prepare("UPDATE bounties SET gone_at = NULL, repository = ?, issue_number = ?, work_commit = ?, mark = '' WHERE id = ?")
    .bind(held.repository, held.issue_number, format.value.workCommit, held.id),
    payLine(db, now, 'b.id = ?', [held.id]), pictureLine(db, now, 'b.id = ?', [held.id])];
}

/** PF74: an owed bounty whose issue no longer says it, but can still be read, is never charged by itself. */
const rewardRemoved = (db: Db, id: string): Statement => db.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES ('merge_payment_off/' || ?, '${REWARD_REMOVED}')`).bind(id);

async function admittedPoster(env: Env, github: GitHub, listed: Listed, held: Held | undefined, now: number): Promise<boolean> {
  if (held !== undefined) return true;
  const association = listed.issue['author_association'];
  if (typeof association === 'string' && APPROVERS.has(association)) return true;
  if (association === 'MEMBER') {
    if ((await github.get(`/repos/${listed.repository}/branches/${encodeURIComponent(listed.format.value.branch)}`)).status === 200) return true;
    await log(env.DB, now, 'poster-branch-not-confirmed', listed.issue['html_url'] as string);
    return false;
  }
  await log(env.DB, now, 'poster-lacks-repository-authority', listed.issue['html_url'] as string);
  return false;
}

/** Whose open bounty of a task there may be only one of: repository, poster and fingerprint. */
export type SameAs = readonly [repository: string, posterId: number | null, taskKey: string];

/** `first`: no row of this bounty was held when it was read. */
async function issueStatements(db: Db, listed: Listed, now: number, first: boolean): Promise<{ readonly statements: Statement[]; readonly same: SameAs }> {
  const { issue } = listed;
  const body = issue['body'] as string;
  const { format } = listed;
  const value = format.value;
  const posterId = (issue['user'] as Record<string, unknown>)['id'];
  // PF63: amount is written once. A bounty that left the board and came back takes the reward it was first listed at.
  const state = issue['state'] === 'closed' ? 'closed' : 'open';
  const task = taskOf(body, format.start);
  const key = await digestOf(taskKeyText(task));
  const same: SameAs = [listed.repository, Number.isSafeInteger(posterId) ? posterId as number : null, key];
  // DK1: a first saving is refused while another open bounty has this task. The one statement that inserts decides. A
  // bounty held, or listed before (its promise, claim or acceptance is kept), is always saved, and so is a closed issue.
  const row = db.prepare(`INSERT INTO bounties (id, repository, issue_number, title, task, poster, poster_id, issue_state, closed_at, amount, created_at, work_commit, mark, task_key)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE((SELECT CAST(value AS INTEGER) FROM meta WHERE key = ?), ?), ?, ?, '', ?
    WHERE ? != 'open'
      OR EXISTS (SELECT 1 FROM bounties WHERE id = ?)
      OR EXISTS (SELECT 1 FROM meta WHERE key IN (?, ?))
      OR EXISTS (SELECT 1 FROM acceptances WHERE bounty_id = ?)
      OR NOT EXISTS (SELECT 1 FROM bounties b WHERE ${OPEN_SAME_TASK})
    ON CONFLICT (id) DO UPDATE SET title = excluded.title, task = excluded.task, poster = excluded.poster, poster_id = excluded.poster_id, issue_state = excluded.issue_state, closed_at = excluded.closed_at, work_commit = excluded.work_commit, task_key = excluded.task_key`)
    .bind(value.id, listed.repository, issue['number'] as number, titleOf(issue['title'] as string, value.id, body), task,
      (issue['user'] as Record<string, string>)['login']!, same[1], state,
      typeof issue['closed_at'] === 'string' ? issue['closed_at'] : null, promiseKey(listed.repository, value.id), value.reward.amount, value.createdAt, value.workCommit, key,
      state, value.id, promiseKey(listed.repository, value.id), `removed_claim/${value.id}`, value.id, ...same);
  // The picture's line is queued before a held row changes, and after a new one is inserted: a refused one queues none.
  // The poster's id is what the card and the switch hang on, and a returning bounty may hold an acceptance already.
  const statements = [...first ? [row, pictureLine(db, now, 'b.id = ?', [value.id])] : [pictureLineOnChange(db, value.id, state, now), row],
    payLine(db, now, 'b.id = ?', [value.id])];
  return { statements, same };
}

/**
 * BT60: the board lists no bounty with a reward below the minimum. The reward is the one the board first read: the held
 * one, else the one kept for a bounty that left, else the block's (its text may say anything). So the block's figure
 * counts only for a bounty not listed yet. Only the test board sets ALLOW_ZERO_FOR_TESTING; it is never in wrangler.toml,
 * and a test says so.
 */
const rewardTooLow = (env: Env, listed: Listed, held: Held | undefined, promised: string | null | undefined): boolean => {
  if (env.ALLOW_ZERO_FOR_TESTING === '1') return false;
  return Number(held?.amount ?? promised ?? listed.format.value.reward.amount) < MINIMUM_REWARD_USD;
};

/**
 * PF68: an issue the board does not hold, never listed before, whose author's automatic payment is on with a maximum below
 * the reward its block states, is not listed. Equal is listed. A bounty held or listed before stays listed, whatever the
 * owner later does to the maximum or the reward.
 */
/** PF68: above the maximum. Equal is not. */
const exceeds = (reward: number, maximum: number): boolean => reward > maximum;

const aboveMaximum = (listed: Listed, held: Held | undefined, maximum: number | undefined, promised: boolean): boolean => {
  if (held !== undefined || maximum === undefined || promised) return false;
  return exceeds(listed.format.value.reward.amount, maximum);
};

/** PF68: the author's numeric GitHub id, or null when it is not a number. */
const authorIdOf = (listed: Listed): number | null => {
  const id = (listed.issue['user'] as Record<string, unknown>)['id'];
  return Number.isSafeInteger(id) ? id as number : null;
};

/** PF68: this author's maximum, or the default for one who has none or has not chosen one. */
async function maximumOf(db: Db, id: number, fallback: number): Promise<number> {
  const row = await db.prepare('SELECT maximum FROM automatic_payment WHERE github_id = ?').bind(id).first<{ maximum: number | null }>();
  return row?.maximum ?? fallback;
}

/** Whether this poster's bounty at this reward would be listed, as far as the maximum goes: the listing's maximum and its
    comparison. It writes nothing and reads nothing of GitHub. */
export async function mayPost(db: Db, posterId: number, reward: number, fallback: number): Promise<boolean> {
  return !exceeds(reward, await maximumOf(db, posterId, fallback));
}

/** PF68: whether one issue is above its author's maximum now, by one statement. Held issues are never asked. */
async function aboveMaximumNow(db: Db, listed: Listed, held: Held | undefined, fallback: number): Promise<boolean> {
  const author = authorIdOf(listed);
  if (held !== undefined || author === null) return false;
  const row = await db.prepare(`SELECT auto.maximum AS maximum, EXISTS (SELECT 1 FROM meta WHERE key = ?) AS promised
    FROM (SELECT ? AS github_id) o LEFT JOIN automatic_payment auto ON auto.github_id = o.github_id`)
    .bind(promiseKey(listed.repository, listed.id), author).first<{ maximum: number | null; promised: number }>();
  return row !== null && aboveMaximum(listed, undefined, row.maximum ?? fallback, row.promised === 1);
}

/** PF68: what an issue above its maximum leaves behind: one key, written once, and its log line only with that first write. */
function aboveMaximumStatements(db: Db, listed: Listed, now: number): Statement[] {
  const key = aboveMaximumKey(listed.repository, listed.id);
  return [
    db.prepare(`INSERT INTO log (at, reason, issue) SELECT ?, 'reward-above-maximum', ? WHERE NOT EXISTS (SELECT 1 FROM meta WHERE key = ?)`).bind(now, listed.issue['html_url'] as string, key),
    db.prepare(`INSERT INTO meta (key, value) SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM meta WHERE key = ?)`).bind(key, `${listed.repository}#${listed.issue['number'] as number}`, key)
  ];
}

/** PF68: a listed issue's key is removed when it is first listed: a held bounty has none. */
const aboveMaximumForget = (db: Db, listed: Listed): Statement => db.prepare('DELETE FROM meta WHERE key = ? AND EXISTS (SELECT 1 FROM bounties WHERE id = ?)')
  .bind(aboveMaximumKey(listed.repository, listed.id), listed.id);

/** False when the issue may not hold this id, or states no reward: a row already stored for it is removed. A first saving
    refused for another open bounty of the same task answers whose. */
async function storeIssue(env: Env, github: GitHub, listed: Listed, now: number): Promise<boolean | SameAs> {
  const db = env.DB;
  const held = await db.prepare(`SELECT id, repository, issue_number, gone_at, amount FROM bounties b WHERE id = ?`).bind(listed.id).first<Held>();
  const back = await comingBack(db, listed, held ?? undefined, now);
  if (back === 'another-issue' || claimedElsewhere(held ?? undefined, listed) || (held === null && (await claimedBefore(db, [claimOf(listed)])).size > 0)) {
    await log(db, now, 'id-claimed-by-another-issue', listed.issue['html_url'] as string);
    return false;
  }
  if (!await admittedPoster(env, github, listed, held ?? undefined, now)) return false;
  if (rewardTooLow(env, listed, held ?? undefined, held === null ? await getMeta(db, promiseKey(listed.repository, listed.id)) : null)) {
    const removed = await removeBounty(db, listed.id, 'readable', now);
    await log(db, now, 'reward-below-minimum', listed.issue['html_url'] as string);
    if (removed) return false;
    await runAll(db, back);
    return true;
  }
  if (await aboveMaximumNow(db, listed, held ?? undefined, defaultMaximum(env))) {
    await runAll(db, aboveMaximumStatements(db, listed, now));
    return false;
  }
  const { statements, same } = await issueStatements(db, listed, now, held === null);
  await runAll(db, [...back, ...statements, ...(held === null ? [aboveMaximumForget(db, listed)] : [])]);
  return held !== null || await db.prepare('SELECT 1 AS held FROM bounties WHERE id = ?').bind(listed.id).first() !== null ? true : same;
}

/** Reads one repository and applies the private rule. True while it stays public. */
/** PF9b: a repository the board's own setting names is never listed, whatever GitHub says of it. */
const unlistedNames = (env: Env): string[] => (env.UNLISTED_REPOSITORIES ?? '').split(',').map(entry => entry.trim()).filter(Boolean);
export const unlisted = (env: Env, name: string): boolean => unlistedNames(env).some(entry => entry.toLowerCase() === name.toLowerCase());

export async function readRepository(env: Env, github: GitHub, name: string, now: number): Promise<boolean> {
  // The one gate every listing passes: an unlisted repository is treated as a private one,
  // its bounties removed and nothing of it read, so the feed, pages, MCP and owner records leave it out too.
  if (unlisted(env, name)) {
    await purgeRepository(env.DB, name, now);
    await log(env.DB, now, 'repository-unlisted', null);
    return false;
  }
  const answer = await github.get(`/repos/${name}`);
  if (isPublicRepository(answer) === null) {
    // Everything held stays. Its next turn comes after a full wait, so one repository cannot spend every run's reads.
    await env.DB.prepare('UPDATE repositories SET read_at = ? WHERE name = ?').bind(now, name).run();
    throw new RepositoryUnanswered(`GitHub answered ${answer.status} about a repository`);
  }
  if (!isPublicRepository(answer)) {
    await purgeRepository(env.DB, name, now);
    await log(env.DB, now, 'repository-not-public', null);
    return false;
  }
  const repository = answer.json as Record<string, unknown>;
  const language = typeof repository['language'] === 'string' ? repository['language'] : null;
  // PF72: the languages are the circle's to read (circle.ts), never read here, so no read for them takes a listing's budget.
  await env.DB.prepare(`INSERT INTO repositories (name, language, default_branch, read_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (name) DO UPDATE SET language = excluded.language, default_branch = excluded.default_branch, read_at = excluded.read_at`)
    .bind(name, language, typeof repository['default_branch'] === 'string' ? repository['default_branch'] : 'main', now)
    .run();
  return true;
}

/** One repository GitHub gives no answer about is passed over; what is held of it stays. */
const skipUnanswered = (error: unknown): false => { if (error instanceof RepositoryUnanswered) return false; throw error; };

/** The fields a list of pull requests is read for: what is held between runs of a list of several pages. */
const PULL_FIELDS = ['number', 'state', 'created_at', 'merged_at', 'draft', 'repository_url'] as const;
function trimmed(pull: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = Object.fromEntries(PULL_FIELDS.flatMap(name => name in pull ? [[name, pull[name]]] : []));
  if (record(pull['user'])) out['user'] = { login: pull['user']['login'], id: pull['user']['id'] };
  if (record(pull['head'])) out['head'] = { sha: pull['head']['sha'] };
  return out;
}

/**
 * PF74: every page of a list, or no answer (null): a page that fails drops the whole read. The worker reads two answers a
 * run, so a longer list is read over several runs, and what was read is held here until the last page.
 */
async function allPages(env: Env, github: GitHub, path: string, key: string, pick: (item: unknown) => unknown[]): Promise<unknown[] | null> {
  const stored = await getMeta(env.DB, key);
  const held = stored === null ? { page: 1, items: [] as unknown[] } : JSON.parse(stored) as { page: number; items: unknown[] };
  const drop = () => env.DB.prepare('DELETE FROM meta WHERE key = ?').bind(key).run();
  for (;;) {
    const answer = await github.get(`${path}${held.page === 1 ? '' : `&page=${held.page}`}`);
    if (answer.status !== 200 || !Array.isArray(answer.json)) { await drop(); return null; }
    held.items.push(...(answer.json as unknown[]).flatMap(pick));
    if (answer.json.length < 100) {
      if (held.page > 1) await drop();
      return held.items;
    }
    held.page += 1;
    await setMeta(env.DB, key, JSON.stringify(held));
  }
}

/** False when the list could not be read to its end: nothing of it is stored. */
export async function readPullRequests(env: Env, github: GitHub, id: string, repository: string, also: readonly Statement[] = []): Promise<boolean> {
  const pulls = await allPages(env, github, `/repos/${repository}/pulls?state=all&base=box-bounty/${id}&per_page=100`, `pulls_pages/${id}`, pull => record(pull) ? [trimmed(pull)] : []);
  if (pulls === null) return false;
  await savePullRequests(env, id, pulls, also);
  return true;
}

/** Saves a bounty's pull requests, each as GitHub's REST list answers one. `also` goes in the same batch. */
export async function savePullRequests(env: Env, id: string, pulls: readonly unknown[], also: readonly Statement[] = []): Promise<void> {
  const writes: Statement[] = [];
  const authors: [number, string][] = [];
  const bounty = await env.DB.prepare('SELECT poster, poster_id FROM bounties WHERE id = ?').bind(id).first<{ poster: string; poster_id: number | null }>();
  const posters = (login: string, authorId: number | null): boolean => bounty !== null && samePerson({ login, id: authorId }, { login: bounty.poster, id: bounty.poster_id });
  for (const pull of pulls) {
    if (!record(pull) || !Number.isSafeInteger(pull['number']) || typeof pull['created_at'] !== 'string' || !record(pull['user'])) continue;
    const author = pull['user']['login'];
    if (typeof author !== 'string' || !LOGIN.test(author)) continue;
    const merged = typeof pull['merged_at'] === 'string';
    const head = record(pull['head']) && typeof pull['head']['sha'] === 'string' && /^[a-f\d]{40}$/.test(pull['head']['sha']) ? pull['head']['sha'] : null;
    const authorId = pull['user']['id'];
    // A draft is not a solution yet: it is kept under its own state, so no list shows it.
    // A merge is not a state of a solution: a merged one is open, and the poster's own is closed.
    const state = merged ? (posters(author, Number.isSafeInteger(authorId) ? authorId as number : null) ? 'closed' : 'open')
      : pull['state'] === 'closed' ? 'closed' : pull['draft'] === true ? 'draft' : 'open';
    authors.push([pull['number'] as number, author]);
    writes.push(env.DB.prepare(`INSERT INTO pull_requests (bounty_id, number, author, author_id, state, opened_at, head_sha) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (bounty_id, number) DO UPDATE SET author = excluded.author, author_id = excluded.author_id, state = excluded.state, head_sha = excluded.head_sha`)
      .bind(id, pull['number'] as number, author, Number.isSafeInteger(authorId) ? authorId as number : null, state, pull['created_at'], head));
  }
  const at = env.now?.() ?? Date.now();
  await runAll(env.DB, [...(writes.length === 0 ? [] : [pictureLineForPulls(env.DB, id, authors, at), ...writes, payLine(env.DB, at, 'b.id = ?', [id])]), ...also]);
}

/** `read`: what GitHub said of the issue is saved. `removed`: there is nothing more to read of the bounty. `unanswered`: GitHub
    did not say, and nothing changed. */
export type IssueRead = 'read' | 'removed' | 'unanswered';

/**
 * Reads one held bounty's issue and saves what it says. Without `mayRemove`, an issue that is gone or no longer this
 * bounty's changes nothing.
 */
export async function readIssueAgain(env: Env, github: GitHub, id: string, repository: string, number: number, now: number, mayRemove = true): Promise<IssueRead> {
  const answer = await github.get(`/repos/${repository}/issues/${number}`);
  if (answer.status === 404 || answer.status === 410) return mayRemove && !await removeBounty(env.DB, id, 'gone', now) && !await isGone(env.DB, id) ? 'read' : 'removed';
  if (answer.status !== 200) return 'unanswered';
  // An answer that is another issue than the held one (it was transferred) is read by its own block.
  const listed = readIssue(answer.json, heldFrom(await heldRows(env.DB, [id]), answer.json));
  if ('refused' in listed || listed.id !== id) {
    if (!mayRemove) return 'removed';
    const removed = await removeBounty(env.DB, id, 'readable', now);
    await log(env.DB, now, 'refused' in listed ? listed.refused : 'id-changed', 'refused' in listed ? listed.url : null);
    if (!removed && await isOwed(env.DB, id)) await rewardRemoved(env.DB, id).run();
    return removed ? 'removed' : 'read';
  }
  // A held bounty is never refused as a second one of its task.
  return await storeIssue(env, github, listed, now) === true ? 'read' : 'removed';
}

/**
 * Takes an open bounty with nothing accepted off the site once GitHub confirms that its branch is gone. The branch is asked
 * first and the issue after it: `close` closes the issue before it removes the branch, so a bounty being closed is saved as
 * closed. False when the branch is there or GitHub did not say: nothing changed.
 */
export async function removeBranchless(env: Env, github: GitHub, id: string, repository: string, number: number, now: number): Promise<boolean> {
  if ((await github.get(`/repos/${repository}/git/ref/heads/box-bounty/${id}`)).status !== 404) return false;
  if (await readIssueAgain(env, github, id, repository, number, now) !== 'read') return true;
  const open = await env.DB.prepare("SELECT 1 AS yes FROM bounties WHERE id = ? AND issue_state = 'open'").bind(id).first() !== null;
  if (open && !await isAccepted(env.DB, id)) await removeBounty(env.DB, id, 'readable', now);
  return true;
}

/**
 * One held bounty named to the website (changed-call.ts): its issue, then its pull requests, saved as the circle saves
 * them. No comment is read, so no deal changes. The call changes a closed bounty whose issue is gone only when it is a kept one (the
 * circle removes any bounty of its own whose issue is gone). False when GitHub did not answer the list of pull requests.
 */
export async function readChanged(env: Env, github: GitHub, id: string, held: { readonly repository: string; readonly issue_number: number; readonly issue_state: string }, now: number): Promise<boolean> {
  const mayRemove = held.issue_state === 'open' || await isKept(env.DB, id);
  if (await readIssueAgain(env, github, id, held.repository, held.issue_number, now, mayRemove) === 'removed') return true;
  return readPullRequests(env, github, id, held.repository);
}

/** The label `post` puts on a bounty's issue. */
const LABEL = 'box-bounty';
const labelled = (issue: Record<string, unknown>): boolean => Array.isArray(issue['labels']) && issue['labels'].some(label => record(label) && label['name'] === LABEL);

/**
 * One issue named to the website (posted-call.ts), the only way a bounty is listed: its labelled issue, then its
 * repository, then storeIssue. An issue that is not this id's bounty in this repository changes nothing. The repository is
 * read only for such an issue, so a name alone adds no repository to the ones the runs ask about.
 */
export async function listNamedIssue(env: Env, github: GitHub, id: string, repository: string, number: number, now: number): Promise<SameAs | void> {
  // A repository the setting names is never listed, and nothing of it is read.
  if (unlisted(env, repository)) return;
  const answer = await github.get(`/repos/${repository}/issues/${number}`);
  if (answer.status === 404 || answer.status === 410) return;
  if (answer.status !== 200) throw new GitHubUnavailable(`GitHub answered ${answer.status} about an issue`);
  const listed = readIssue(answer.json, heldFrom(await heldRows(env.DB, [id, ...namedBy(answer.json)]), answer.json));
  if ('refused' in listed && record(answer.json) && labelled(answer.json)) await log(env.DB, now, listed.refused, listed.url);
  if ('refused' in listed || listed.id !== id || listed.repository.toLowerCase() !== repository.toLowerCase() || !labelled(listed.issue)) return;
  const known = await env.DB.prepare('SELECT 1 AS held FROM repositories WHERE name = ?').bind(listed.repository).first() !== null;
  if (!known && !await readRepository(env, github, listed.repository, now)) return;
  const stored = await storeIssue(env, github, listed, now);
  if (typeof stored !== 'boolean') return stored;
}

export type RefreshResult = { readonly requests: number; readonly state: 'done' | 'budget-spent' | 'github-unavailable'; readonly reason?: string };

export async function refresh(env: Env): Promise<RefreshResult> {
  const db = env.DB;
  const now = env.now?.() ?? Date.now();
  const initial = await db.prepare(`SELECT 'meta' AS kind, value AS key FROM meta WHERE key = '${PASS_KEY}'
    UNION ALL SELECT 'settled', b.id FROM bounties b WHERE b.gone_at IS NOT NULL AND NOT ${KEPT}`)
    .all<{ kind: 'meta' | 'settled'; key: string }>();
  const passed = initial.results.find(row => row.kind === 'meta')?.key;
  // One kept only for the solver's word that they were paid, which they took back, leaves as a removed one does.
  for (const row of initial.results.filter(row => row.kind === 'settled')) await removeBounty(db, row.key, 'gone', now);
  if (passed === undefined || now - Number(passed) >= DAY_MS) await fillToDo(db, now);
  // PF9b: a repository the setting names is removed at the next run, not at its next scheduled read: one batched delete
  // per name (a no-op once gone), and no database call at all when the setting is empty.
  for (const name of unlistedNames(env)) await purgeRepository(db, name, now);
  const github = new GitHub(env, true);
  try {
    await circle(env, github, now);
    return { requests: github.used, state: 'done' };
  } catch (error) {
    if (error instanceof BudgetSpent) return { requests: github.used, state: 'budget-spent' };
    if (error instanceof GitHubUnavailable) {
      await setMeta(db, 'last_error', error.message);
      return { requests: github.used, state: 'github-unavailable', reason: error.message };
    }
    throw error;
  } finally {
    await github.settle();
  }
}
