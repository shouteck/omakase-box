// One refresh, run every minute: the searches for issues and for pull requests, then repositories (the private rule comes first), then the bounties with a read
// line due (to-do.ts, which holds each one's pace), longest due first, until the budget ends. Whatever is left waits for the
// next refresh.
import { RepositoryUnanswered } from './github.js';
import { BOUNTY_LINK_TEXT, type FormatRead, MINIMUM_REWARD_USD, readFormat } from '../../box-bounty/format.js';
import { markedTask, titleId, titleIn, visibleText } from '../../box-bounty/task-text.js';
import { readPaymentComments } from './payment-comment.js';
import { BudgetSpent, type Env, GitHub, GitHubUnavailable, isPublicRepository } from './github.js';
import { defaultMaximum } from './automatic.js';
import { aboveMaximumKey, claimedBefore, claimText, type Db, getMeta, getMetas, log, logStatements, metaStatement, promiseKey, purgeRepository, removeBounty, runAll, setMeta, type Statement, isGone, isOwed, OWED } from './store.js';
import { REWARD_REMOVED } from './charge.js';
import { DAY_MS, fillToDo, LIVE, PASS_KEY, payLine, pictureLine, pictureLineForPulls, pictureLineOnChange, readAgain, readLine, readLineNow, readLineOnChange, readLinesUnseen } from './to-do.js';

const SEARCH = '/search/issues?q=is%3Aissue%20is%3Apublic%20label%3Abox-bounty&per_page=100&sort=updated&order=desc';
const SEARCH_PAGES = 10; // GitHub search answers at most 1,000 results.
/** The pull requests `submit` wrote, found by the text of their link to the bounty. */
const PULL_SEARCH = `is:pr is:public "${BOUNTY_LINK_TEXT}" in:body`;
const BOUNTY_LINK = new RegExp(`\\[${BOUNTY_LINK_TEXT}\\]\\([^()\\s]{0,300}/b/(bt-[a-f\\d]{12})/\\)`);
const REPOSITORY_STALE_MS = 15 * 60000;
const LIVE_STALE_MS = 60000;
const SETTLED_STALE_MS = 60 * 60000;
const FULL_SEARCH_EVERY_MS = 15 * 60000;
/** How far back the searches for what changed look, at the least. */
const CHANGED_WITHIN_MS = 10 * 60000;
/** And how far before its own last answered run a search looks, so nothing changed since is passed over. */
const OVERLAP_MS = 2 * 60000;
/** When the run that last had an answer started, for each search; a search that fails leaves its own. */
const ISSUES_SEARCHED_KEY = 'issue_search_at';
const PULLS_SEARCHED_KEY = 'pull_search_at';
/** The `updated:>=` time of a search: ten minutes back, or further when its last answer is older. */
const changedSince = (now: number, answered: string | undefined): string =>
  `${new Date(Math.min(now - CHANGED_WITHIN_MS, answered === undefined ? Infinity : Number(answered) - OVERLAP_MS)).toISOString().slice(0, 19)}Z`;
/** A held bounty read this long after its issue changed has read the change. */
const READ_AFTER_MS = 10000;
/** The held issues searches last found changed, by the `updated_at` they were put first in line for. */
const CHANGED_KEY = 'search_changed';
const MEMBER_BRANCH_RETRY_MS = 60 * 60000;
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

/**
 * The held rows of these ids. A bounty is found here by an id its issue names, never by a read of the whole table; one whose
 * issue names none any more is missed by the search, so its issue is read directly once a full search has passed it by.
 */
async function heldRows(db: Db, ids: readonly string[]): Promise<Held[]> {
  const unique = [...new Set(ids)];
  const rows: Held[] = [];
  for (let at = 0; at < unique.length; at += 100) { // D1 takes at most 100 bound values
    const some = unique.slice(at, at + 100);
    const { results } = await db.prepare(`SELECT id, repository, issue_number, gone_at, amount, details_read_at, created_at, work_commit FROM bounties b
      WHERE id IN (${some.map(() => '?').join()})`).bind(...some).all<Held>();
    rows.push(...results);
  }
  return rows;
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

type Held = { id: string; repository: string; issue_number: number; gone_at?: string | null; amount?: number; details_read_at?: number; created_at?: string; work_commit?: string };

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
  return [db.prepare('UPDATE bounties SET gone_at = NULL, repository = ?, issue_number = ?, work_commit = ?, details_read_at = 0 WHERE id = ?')
    .bind(held.repository, held.issue_number, format.value.workCommit, held.id),
    readLine(db, held.id, 0), payLine(db, now, 'b.id = ?', [held.id]), pictureLine(db, now, 'b.id = ?', [held.id])];
}

/** PF74: an owed bounty whose issue no longer says it, but can still be read, is never charged by itself. */
const rewardRemoved = (db: Db, id: string): Statement => db.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES ('merge_payment_off/' || ?, '${REWARD_REMOVED}')`).bind(id);

/** `remember`: whether a branch not confirmed is noted, so the next runs do not ask again for a while. */
async function admittedPoster(env: Env, github: GitHub, listed: Listed, held: Held | undefined, now: number, remember = true): Promise<boolean> {
  if (held !== undefined) return true;
  const association = listed.issue['author_association'];
  if (typeof association === 'string' && APPROVERS.has(association)) return true;
  if (association === 'MEMBER') {
    const { format } = listed;
    const key = `member_branch_miss:${listed.repository.toLowerCase()}#${listed.issue['number']}`;
    const misses = await getMetas(env.DB, [key]);
    if (Number(misses.get(key) ?? 0) > now) return false;
    const rememberMiss = async () => { if (remember) await env.DB.batch([
      env.DB.prepare("DELETE FROM meta WHERE key GLOB 'member_branch_miss:*' AND CAST(value AS INTEGER) <= ?").bind(now),
      metaStatement(env.DB, key, String(now + MEMBER_BRANCH_RETRY_MS))
    ]); };
    let status: number;
    try {
      status = (await github.get(`/repos/${listed.repository}/branches/${encodeURIComponent(format.value.branch)}`)).status;
    } catch (error) {
      if (error instanceof GitHubUnavailable) await rememberMiss();
      throw error;
    }
    if (status === 200) {
      if (misses.has(key)) await env.DB.prepare('DELETE FROM meta WHERE key = ?').bind(key).run();
      return true;
    }
    await rememberMiss();
    await log(env.DB, now, 'poster-branch-not-confirmed', listed.issue['html_url'] as string);
    return false;
  }
  await log(env.DB, now, 'poster-lacks-repository-authority', listed.issue['html_url'] as string);
  return false;
}

/** `seen`: whether a bounty already held counts as returned by this read, which only the full search and a direct read say. */
function issueStatements(db: Db, listed: Listed, now: number, seen = true): Statement[] {
  const { issue } = listed;
  const body = issue['body'] as string;
  const { format } = listed;
  const value = format.value;
  const posterId = (issue['user'] as Record<string, unknown>)['id'];
  // PF63: amount is written once. A bounty that left the board and came back takes the reward it was first listed at.
  const state = issue['state'] === 'closed' ? 'closed' : 'open';
  return [readLineOnChange(db, value.id, state), pictureLineOnChange(db, value.id, state, now), db.prepare(`INSERT INTO bounties (id, repository, issue_number, title, task, poster, poster_id, issue_state, closed_at, amount, created_at, work_commit, seen_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE((SELECT CAST(value AS INTEGER) FROM meta WHERE key = ?), ?), ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET title = excluded.title, task = excluded.task, poster = excluded.poster, poster_id = excluded.poster_id, issue_state = excluded.issue_state, closed_at = excluded.closed_at, work_commit = excluded.work_commit${seen ? ', seen_at = excluded.seen_at' : ''}`)
    .bind(value.id, listed.repository, issue['number'] as number, titleOf(issue['title'] as string, value.id, body), taskOf(body, format.start),
      (issue['user'] as Record<string, string>)['login']!, Number.isSafeInteger(posterId) ? posterId as number : null, state,
      typeof issue['closed_at'] === 'string' ? issue['closed_at'] : null, promiseKey(listed.repository, value.id), value.reward.amount, value.createdAt, value.workCommit, now),
  // The poster's id is what the card and the switch hang on, and a returning bounty may hold an acceptance already.
  payLine(db, now, 'b.id = ?', [value.id])];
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

/** PF68: the maximum of each of these authors, or the default for one who has none or has not chosen one: one statement, however many authors. */
async function maximumsOf(db: Db, ids: readonly number[], fallback: number): Promise<ReadonlyMap<number, number>> {
  const maximums = new Map<number, number>();
  const unique = [...new Set(ids)];
  if (unique.length === 0) return maximums;
  const { results } = await db.prepare(`SELECT github_id, maximum FROM automatic_payment WHERE github_id IN (${unique.map(() => '?').join()})`)
    .bind(...unique).all<{ github_id: number; maximum: number | null }>();
  for (const row of results) maximums.set(row.github_id, row.maximum ?? fallback);
  return maximums;
}

/** Whether this poster's bounty at this reward would be listed, as far as the maximum goes: the listing's maximum and its
    comparison. It writes nothing and reads nothing of GitHub. */
export async function mayPost(db: Db, posterId: number, reward: number, fallback: number): Promise<boolean> {
  return !exceeds(reward, (await maximumsOf(db, [posterId], fallback)).get(posterId) ?? fallback);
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
const aboveMaximumForget = (db: Db, listed: Listed): Statement => db.prepare('DELETE FROM meta WHERE key = ?').bind(aboveMaximumKey(listed.repository, listed.id));

/** False when the issue may not hold this id, or states no reward: a row already stored for it is removed. */
async function storeIssue(env: Env, github: GitHub, listed: Listed, now: number, remember = true): Promise<boolean> {
  const db = env.DB;
  const held = await db.prepare(`SELECT id, repository, issue_number, gone_at, amount FROM bounties b WHERE id = ?`).bind(listed.id).first<Held>();
  const back = await comingBack(db, listed, held ?? undefined, now);
  if (back === 'another-issue' || claimedElsewhere(held ?? undefined, listed) || (held === null && (await claimedBefore(db, [claimOf(listed)])).size > 0)) {
    await log(db, now, 'id-claimed-by-another-issue', listed.issue['html_url'] as string);
    return false;
  }
  if (!await admittedPoster(env, github, listed, held ?? undefined, now, remember)) return false;
  if (rewardTooLow(env, listed, held ?? undefined, held === null ? await getMeta(db, promiseKey(listed.repository, listed.id)) : null)) {
    const removed = await removeBounty(db, listed.id, 'readable', now);
    await log(db, now, 'reward-below-minimum', listed.issue['html_url'] as string);
    if (removed) return false;
    await runAll(db, [...back, db.prepare('UPDATE bounties SET seen_at = ? WHERE id = ?').bind(now, listed.id)]);
    return true;
  }
  if (await aboveMaximumNow(db, listed, held ?? undefined, defaultMaximum(env))) {
    await runAll(db, aboveMaximumStatements(db, listed, now));
    return false;
  }
  const statements = issueStatements(db, listed, now);
  await runAll(db, [...back, ...statements, ...(held === null ? [aboveMaximumForget(db, listed)] : [])]);
  return true;
}

/** Reads one repository and applies the private rule. True while it stays public. */
/** PF9b: a repository the board's own setting names is never listed, whatever GitHub says of it. */
const unlistedNames = (env: Env): string[] => (env.UNLISTED_REPOSITORIES ?? '').split(',').map(entry => entry.trim()).filter(Boolean);
export const unlisted = (env: Env, name: string): boolean => unlistedNames(env).some(entry => entry.toLowerCase() === name.toLowerCase());

export async function readRepository(env: Env, github: GitHub, name: string, now: number): Promise<boolean> {
  // The one gate every listing passes, from the search or a notice: an unlisted repository is treated as a private one,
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
  // PF72: the languages are read after the listing (readHeldLanguages), never here, so no read for them can take a listing's
  // budget. A changed main language clears the held list, and the next run reads it again.
  await env.DB.prepare(`INSERT INTO repositories (name, language, default_branch, read_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (name) DO UPDATE SET languages = CASE WHEN repositories.language IS excluded.language THEN repositories.languages ELSE NULL END,
      language = excluded.language, default_branch = excluded.default_branch, read_at = excluded.read_at`)
    .bind(name, language, typeof repository['default_branch'] === 'string' ? repository['default_branch'] : 'main', now)
    .run();
  return true;
}

/** PF72: how many repositories' languages one run reads. */
const LANGUAGES_PER_RUN = 5;

/** PF72: the languages of repositories that hold none, read after the listing and the details, a few per run. A read GitHub
 *  refuses, or the budget spent, stops this step; what is held stays, and the next run goes on. */
async function readHeldLanguages(db: Db, github: GitHub): Promise<void> {
  const due = await db.prepare('SELECT name FROM repositories WHERE languages IS NULL ORDER BY read_at LIMIT ?').bind(LANGUAGES_PER_RUN).all<{ name: string }>();
  for (const { name } of due.results) {
    const languages = await readLanguages(github, name);
    if (languages === undefined) return;
    await db.prepare('UPDATE repositories SET languages = ? WHERE name = ?').bind(languages, name).run();
  }
}

/** PF72: the names of a repository's languages, most bytes first, at most three, as a JSON list. Undefined when no answer came. */
async function readLanguages(github: GitHub, name: string): Promise<string | undefined> {
  try {
    const answer = await github.get(`/repos/${name}/languages`);
    if (answer.status !== 200 || !record(answer.json)) return undefined;
    const ranked = Object.entries(answer.json).filter((entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] > 0)
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return JSON.stringify(ranked.slice(0, 3).map(([language]) => language));
  } catch (error) {
    if (error instanceof BudgetSpent || error instanceof GitHubUnavailable) return undefined;
    throw error;
  }
}

/** One repository GitHub gives no answer about is passed over; what is held of it stays. */
const skipUnanswered = (error: unknown): false => { if (error instanceof RepositoryUnanswered) return false; throw error; };

/** Read already: the board holds it, and read its details well after the issue last changed. */
const readSince = (held: Held, listed: Listed): boolean =>
  held.gone_at == null && typeof listed.issue['updated_at'] === 'string' && (held.details_read_at ?? 0) >= Date.parse(listed.issue['updated_at']) + READ_AFTER_MS;

/**
 * Every bounty issue, or with `short` one page of those changed since `since`. A held bounty whose issue changed since it was read
 * is put first in line, once per change, so one the budget cuts off takes its turn behind the others. The short search
 * writes nothing for a held one already read, and never says which bounties search still returns (`seen_at`).
 */
async function search(env: Env, github: GitHub, now: number, short: boolean, answered: string | undefined, stored: string | undefined): Promise<{ readonly complete: boolean }> {
  const db = env.DB;
  let complete = false;
  const known = new Map<string, boolean>();
  const since = short ? `%20updated%3A%3E%3D${encodeURIComponent(changedSince(now, answered))}` : '';
  const before = JSON.parse(stored ?? '{}') as Record<string, unknown>;
  const changed: Record<string, unknown> = {};
  for (let page = 1; page <= (short ? 1 : SEARCH_PAGES); page++) {
    const answer = await github.get(`${SEARCH.replace('&', `${since}&`)}&page=${page}`);
    if (answer.status !== 200 || !record(answer.json) || !Array.isArray(answer.json['items'])) throw new GitHubUnavailable(`GitHub's search answered ${answer.status}`);
    const items = answer.json['items'] as unknown[];
    const rows = await heldRows(db, items.flatMap(namedBy));
    const read = items.map(item => readIssue(item, heldFrom(rows, item)));
    let issues = read.filter((one): one is Listed => !('refused' in one));
    const held = new Map<string, Held>(rows.map(row => [row.id, row]));
    const done = new Set(issues.filter(one => held.has(one.id) && readSince(held.get(one.id)!, one)).map(one => one.id));
    if (short) issues = issues.filter(one => !done.has(one.id));
    const left = await claimedBefore(db, issues.filter(one => !held.has(one.id)).map(claimOf));
    const unread = [...new Set(issues.map(one => one.repository))].filter(name => !known.has(name.toLowerCase()));
    if (unread.length > 0) {
      const { results } = await db.prepare(`SELECT name FROM repositories WHERE name IN (${unread.map(() => '?').join()})`).bind(...unread).all<{ name: string }>();
      for (const { name } of results) known.set(name.toLowerCase(), true);
    }
    // PF68: the page's unheld authors' maximums in one statement; the promised keys are read only for an issue a maximum or the minimum could hold back.
    const unheld = issues.filter(one => !held.has(one.id));
    const maximums = await maximumsOf(db, unheld.flatMap(one => authorIdOf(one) ?? []), defaultMaximum(env));
    const maximumOf = (listed: Listed): number | undefined => {
      const author = authorIdOf(listed);
      return author === null ? undefined : maximums.get(author) ?? defaultMaximum(env);
    };
    const above = unheld.filter(one => aboveMaximum(one, undefined, maximumOf(one), false) || rewardTooLow(env, one, undefined, undefined));
    const promised = above.length > 0 ? await getMetas(db, above.map(one => promiseKey(one.repository, one.id))) : new Map<string, string>();
    const writes: Statement[] = [];
    for (const listed of read) {
      if ('refused' in listed) { writes.push(...logStatements(db, now, listed.refused, listed.url)); continue; }
      if (short && done.has(listed.id)) continue;
      // A repository not yet read holds its bounties back until it has been.
      // An unlisted repository passes the gate every time, so a stored one is purged, never let through as known.
      const isPublic = unlisted(env, listed.repository) ? await readRepository(env, github, listed.repository, now) : known.get(listed.repository.toLowerCase()) ?? await readRepository(env, github, listed.repository, now).catch(skipUnanswered);
      known.set(listed.repository.toLowerCase(), isPublic);
      if (!isPublic) continue;
      const back = await comingBack(db, listed, held.get(listed.id), now);
      if (back === 'another-issue' || claimedElsewhere(held.get(listed.id), listed) || left.has(claimOf(listed))) { writes.push(...logStatements(db, now, 'id-claimed-by-another-issue', listed.issue['html_url'] as string)); continue; }
      if (!held.has(listed.id) && listed.issue['author_association'] === 'MEMBER') await runAll(db, writes.splice(0));
      if (!await admittedPoster(env, github, listed, held.get(listed.id), now)) continue;
      if (rewardTooLow(env, listed, held.get(listed.id), promised.get(promiseKey(listed.repository, listed.id)))) {
        writes.push(...logStatements(db, now, 'reward-below-minimum', listed.issue['html_url'] as string));
        if (!await removeBounty(db, listed.id, 'readable', now)) writes.push(...back, ...(short ? [] : [db.prepare('UPDATE bounties SET seen_at = ? WHERE id = ?').bind(now, listed.id)]));
        continue;
      }
      if (aboveMaximum(listed, held.get(listed.id), maximumOf(listed), promised.has(promiseKey(listed.repository, listed.id)))) { writes.push(...aboveMaximumStatements(db, listed, now)); continue; }
      writes.push(...back, ...issueStatements(db, listed, now, !short));
      // Only what was held before this page: a new one is first in line already.
      if ((held.get(listed.id)?.details_read_at) !== undefined && !done.has(listed.id)) {
        const updated = listed.issue['updated_at'] ?? null;
        changed[listed.id] = updated;
        if (before[listed.id] !== updated) writes.push(db.prepare('UPDATE bounties SET details_read_at = 0 WHERE id = ?').bind(listed.id), readLine(db, listed.id, 0));
      }
      if (!held.has(listed.id)) writes.push(aboveMaximumForget(db, listed));
      // Keep a successful branch proof when a later read exhausts the budget.
      if (!held.has(listed.id) && listed.issue['author_association'] === 'MEMBER') await runAll(db, writes.splice(0));
      // The same id later on this page meets this claim.
      if (!held.has(listed.id)) held.set(listed.id, { id: listed.id, repository: listed.repository, issue_number: listed.issue['number'] as number });
    }
    await runAll(db, writes);
    if (items.length < 100) { complete = answer.json['incomplete_results'] !== true; break; }
  }
  const after = JSON.stringify(changed);
  if (after !== (stored ?? '{}')) await setMeta(db, CHANGED_KEY, after);
  return { complete };
}

/**
 * One page of the pull requests changed since the last answered search. Of each, three things are read: its repository, the bounty its link names
 * and when it changed. A held bounty of that repository not read since is read in this run. Nothing else is taken or stored.
 */
async function searchPulls(db: Db, github: GitHub, now: number, answered: string | undefined): Promise<void> {
  const answer = await github.get(`/search/issues?q=${encodeURIComponent(`${PULL_SEARCH} updated:>=${changedSince(now, answered)}`)}&per_page=30&sort=updated&order=desc`);
  if (answer.status !== 200 || !record(answer.json) || !Array.isArray(answer.json['items'])) throw new GitHubUnavailable(`GitHub's search answered ${answer.status}`);
  const named = new Map<string, { readonly id: string; readonly repository: string; readonly updated: number }>();
  for (const item of answer.json['items'] as unknown[]) {
    if (!record(item) || typeof item['body'] !== 'string' || typeof item['updated_at'] !== 'string') continue;
    const repository = repositoryOf(item);
    const id = BOUNTY_LINK.exec(item['body'])?.[1];
    const updated = Date.parse(item['updated_at']);
    if (repository === undefined || id === undefined || Number.isNaN(updated)) continue;
    const key = `${id} ${repository.toLowerCase()}`;
    if (updated > (named.get(key)?.updated ?? -Infinity)) named.set(key, { id, repository, updated });
  }
  await runAll(db, [...named.values()].map(one => readLineNow(db, one.id, one.repository, one.updated + READ_AFTER_MS, now)));
  await setMeta(db, PULLS_SEARCHED_KEY, String(now));
}

/** The fields a list of pull requests is read for: what is held between runs of a list of several pages. */
const PULL_FIELDS = ['number', 'state', 'created_at', 'merged_at', 'draft', 'repository_url'] as const;
function trimmed(pull: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = Object.fromEntries(PULL_FIELDS.flatMap(name => name in pull ? [[name, pull[name]]] : []));
  if (record(pull['user'])) out['user'] = { login: pull['user']['login'], id: pull['user']['id'] };
  if (record(pull['head'])) out['head'] = { sha: pull['head']['sha'] };
  if (record(pull['pull_request'])) out['pull_request'] = { merged_at: pull['pull_request']['merged_at'] };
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
      // With no read left for what comes after the list, its pages are kept: the next turn reads only this one again.
      if (held.page > 1 && github.left > 0) await drop();
      return held.items;
    }
    held.page += 1;
    await setMeta(env.DB, key, JSON.stringify(held));
  }
}

/** False when the list could not be read to its end: nothing of it is stored. */
export async function readPullRequests(env: Env, github: GitHub, id: string, repository: string): Promise<boolean> {
  const pulls = await allPages(env, github, `/repos/${repository}/pulls?state=all&base=box-bounty/${id}&per_page=100`, `pulls_pages/${id}`, pull => record(pull) ? [trimmed(pull)] : []);
  if (pulls === null) return false;
  const writes: Statement[] = [];
  const authors: [number, string][] = [];
  for (const pull of pulls) {
    if (!record(pull) || !Number.isSafeInteger(pull['number']) || typeof pull['created_at'] !== 'string' || !record(pull['user'])) continue;
    const author = pull['user']['login'];
    if (typeof author !== 'string' || !LOGIN.test(author)) continue;
    const merged = typeof pull['merged_at'] === 'string' ? pull['merged_at'] : null;
    const head = record(pull['head']) && typeof pull['head']['sha'] === 'string' && /^[a-f\d]{40}$/.test(pull['head']['sha']) ? pull['head']['sha'] : null;
    const authorId = pull['user']['id'];
    // A draft is not a solution yet: it is kept under its own state, so no list shows it.
    const state = merged !== null ? 'merged' : pull['state'] === 'closed' ? 'closed' : pull['draft'] === true ? 'draft' : 'open';
    authors.push([pull['number'] as number, author]);
    writes.push(env.DB.prepare(`INSERT INTO pull_requests (bounty_id, number, author, author_id, state, opened_at, merged_at, head_sha) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (bounty_id, number) DO UPDATE SET author = excluded.author, author_id = excluded.author_id, state = excluded.state, merged_at = excluded.merged_at, head_sha = excluded.head_sha`)
      .bind(id, pull['number'] as number, author, Number.isSafeInteger(authorId) ? authorId as number : null, state, pull['created_at'], merged, head));
  }
  const at = env.now?.() ?? Date.now();
  await runAll(env.DB, writes.length === 0 ? [] : [pictureLineForPulls(env.DB, id, authors, at), ...writes, payLine(env.DB, at, 'b.id = ?', [id])]);
  return true;
}

/**
 * Reads one held bounty's issue and saves what it says: the run's way for an open bounty the finished search no longer
 * returns. False when there is nothing more to read of it. Without `mayRemove`, an issue that is gone or no longer this
 * bounty's changes nothing.
 */
async function readIssueAgain(env: Env, github: GitHub, id: string, repository: string, number: number, now: number, mayRemove = true): Promise<boolean> {
  const answer = await github.get(`/repos/${repository}/issues/${number}`);
  if (answer.status === 404 || answer.status === 410) return mayRemove && !await removeBounty(env.DB, id, 'gone', now) && !await isGone(env.DB, id);
  if (answer.status !== 200) return true;
  // An answer that is another issue than the held one (it was transferred) is read by its own block.
  const listed = readIssue(answer.json, heldFrom(await heldRows(env.DB, [id]), answer.json));
  if ('refused' in listed || listed.id !== id) {
    if (!mayRemove) return false;
    const removed = await removeBounty(env.DB, id, 'readable', now);
    await log(env.DB, now, 'refused' in listed ? listed.refused : 'id-changed', 'refused' in listed ? listed.url : null);
    if (!removed) await runAll(env.DB, [rewardRemoved(env.DB, id), env.DB.prepare('UPDATE bounties SET seen_at = ? WHERE id = ?').bind(now, id)]);
    return !removed;
  }
  return await storeIssue(env, github, listed, now);
}

/**
 * One held bounty named to the website (changed-call.ts): its issue, then its pull requests, saved as the minute run saves
 * them. No comment is read, so no deal changes. A closed bounty with nothing owed is never read again by the run unless
 * search returns it, so it is not removed here either. False when GitHub did not answer the list of pull requests.
 */
export async function readChanged(env: Env, github: GitHub, id: string, held: { readonly repository: string; readonly issue_number: number; readonly issue_state: string }, now: number): Promise<boolean> {
  const mayRemove = held.issue_state === 'open' || await isOwed(env.DB, id);
  if (!await readIssueAgain(env, github, id, held.repository, held.issue_number, now, mayRemove)) return true;
  return readPullRequests(env, github, id, held.repository);
}

/** The label the search asks for. */
const LABEL = 'box-bounty';
const labelled = (issue: Record<string, unknown>): boolean => Array.isArray(issue['labels']) && issue['labels'].some(label => record(label) && label['name'] === LABEL);

/**
 * One issue named to the website (posted-call.ts), listed as the minute run would list it: what the search asks of an
 * issue, then its repository, then storeIssue. An issue that is not this id's bounty in this repository changes nothing.
 * The repository is read only for such an issue, so a name alone adds no repository to the ones the runs read.
 */
export async function listNamedIssue(env: Env, github: GitHub, id: string, repository: string, number: number, now: number): Promise<void> {
  const answer = await github.get(`/repos/${repository}/issues/${number}`);
  if (answer.status === 404 || answer.status === 410) return;
  if (answer.status !== 200) throw new GitHubUnavailable(`GitHub answered ${answer.status} about an issue`);
  const listed = readIssue(answer.json, heldFrom(await heldRows(env.DB, [id, ...namedBy(answer.json)]), answer.json));
  if ('refused' in listed || listed.id !== id || listed.repository.toLowerCase() !== repository.toLowerCase() || !labelled(listed.issue)) return;
  const known = !unlisted(env, listed.repository) && await env.DB.prepare('SELECT 1 AS held FROM repositories WHERE name = ?').bind(listed.repository).first() !== null;
  if (!known && !await readRepository(env, github, listed.repository, now)) return;
  await storeIssue(env, github, listed, now, false);
}

export type RefreshResult = { readonly requests: number; readonly state: 'done' | 'budget-spent' | 'github-unavailable'; readonly reason?: string };

export async function refresh(env: Env): Promise<RefreshResult> {
  const db = env.DB;
  const now = env.now?.() ?? Date.now();
  const initial = await db.prepare(`SELECT 'meta' AS kind, key, value FROM meta WHERE key IN ('search_tried_at', 'search_complete_at', '${CHANGED_KEY}', '${PASS_KEY}', '${ISSUES_SEARCHED_KEY}', '${PULLS_SEARCHED_KEY}')
    UNION ALL SELECT 'settled', b.id, '' FROM bounties b WHERE b.gone_at IS NOT NULL AND NOT ${OWED}
    UNION ALL SELECT 'open', '', '' WHERE EXISTS (SELECT 1 FROM bounties WHERE issue_state = 'open' AND gone_at IS NULL)`)
    .all<{ kind: 'meta' | 'settled' | 'open'; key: string; value: string }>();
  const meta = new Map(initial.results.filter(row => row.kind === 'meta').map(row => [row.key, row.value]));
  // A hidden bounty that owes nothing any more leaves as a removed one does.
  for (const row of initial.results.filter(row => row.kind === 'settled')) await removeBounty(db, row.key, 'gone', now);
  if (!meta.has(PASS_KEY) || now - Number(meta.get(PASS_KEY)) >= DAY_MS) await fillToDo(db, now);
  const github = new GitHub(env, true);
  let searched = false;
  // A search that could not be answered does not hold up what the board already holds. Nothing it did not finish is
  // claimed, and the run ends naming this failure.
  let failed: GitHubUnavailable | undefined;
  const unavailable = async (error: GitHubUnavailable): Promise<RefreshResult> => {
    await setMeta(db, 'last_error', error.message);
    return { requests: github.used, state: 'github-unavailable', reason: error.message };
  };
  try {
    let completeAt = Number(meta.get('search_complete_at') ?? 0);
    const full = now - Number(meta.get('search_tried_at') ?? 0) >= FULL_SEARCH_EVERY_MS;
    if (full) await setMeta(db, 'search_tried_at', String(now));
    try {
      const { complete } = await search(env, github, now, !full, meta.get(ISSUES_SEARCHED_KEY), meta.get(CHANGED_KEY));
      searched = true;
      const answered = metaStatement(db, ISSUES_SEARCHED_KEY, String(now));
      if (full && complete) { completeAt = now; await db.batch([answered, metaStatement(db, 'search_complete_at', String(now)), readLinesUnseen(db, now)]); }
      else await db.batch([answered]);
    } catch (error) {
      if (!(error instanceof GitHubUnavailable) || error.endsRun) throw error;
      failed = error;
    }
    // It leaves at least one read for the bounties. Skipped, it keeps its time, so the next one looks back further.
    if (initial.results.some(row => row.kind === 'open') && github.left > 1) {
      try {
        await searchPulls(db, github, now, meta.get(PULLS_SEARCHED_KEY));
      } catch (error) {
        if (!(error instanceof GitHubUnavailable) || error.endsRun) throw error;
        failed ??= error;
      }
    }
    // PF9b: a repository the setting names is removed at the next run, not at its next scheduled read: one batched delete
    // per name (a no-op once gone), and no database call at all when the setting is empty.
    for (const name of unlistedNames(env)) await purgeRepository(db, name, now);
    const repositories = await db.prepare('SELECT name FROM repositories WHERE read_at <= ? ORDER BY read_at').bind(now - REPOSITORY_STALE_MS).all<{ name: string }>();
    for (const { name } of repositories.results) await readRepository(env, github, name, now).catch(skipUnanswered);
    // A bounty's turn is spent when it starts: one cut off by the budget keeps what it stored and stays due, behind the
    // others that waited longer, so a bounty that needs more reads than a run has can never hold up the rest.
    const liveStale = now - LIVE_STALE_MS;
    const settledStale = now - SETTLED_STALE_MS;
    // AC1: `live` goes by the acceptance and the payment, not by the issue alone: an accepted bounty's issue stays open
    // until the poster closes it.
    const due = await db.prepare(`SELECT b.id, b.repository, b.issue_number, b.seen_at, b.issue_state, b.details_read_at AS at, t.due_at, ${LIVE} AS live
      FROM to_do t CROSS JOIN bounties b ON b.id = t.bounty_id WHERE t.what = 'read' AND t.due_at <= ? AND b.gone_at IS NULL ORDER BY t.due_at, t.bounty_id`)
      .bind(now).all<{ id: string; repository: string; issue_number: number; seen_at: number; issue_state: string; at: number; due_at: number; live: number }>();
    for (const row of due.results) {
      const spent = github.used;
      const mark = (at: number, dueAt: number) => db.batch([
        db.prepare('UPDATE bounties SET details_read_at = ? WHERE id = ?').bind(at, row.id),
        db.prepare(`UPDATE to_do SET due_at = ? WHERE bounty_id = ? AND what = 'read'`).bind(dueAt, row.id)
      ]);
      await mark(row.live === 1 ? liveStale : settledStale, now);
      try {
        if (row.seen_at < completeAt && (row.issue_state === 'open' || await isOwed(db, row.id)) && !await readIssueAgain(env, github, row.id, row.repository, row.issue_number, now)) continue;
        await readPullRequests(env, github, row.id, row.repository);
        await readPaymentComments(env, github, row.id, row.repository, row.issue_number);
        await db.batch([db.prepare('UPDATE bounties SET details_read_at = ? WHERE id = ?').bind(now, row.id), ...readAgain(db, row.id, now, now)]);
      } catch (error) {
        // A bounty the budget stopped before its first read keeps its place.
        if (error instanceof BudgetSpent && github.used === spent) await mark(row.at, row.due_at);
        throw error;
      }
    }
    await readHeldLanguages(db, github);
    if (failed) return await unavailable(failed);
    await markRead(db, now);
    return { requests: github.used, state: 'done' };
  } catch (error) {
    if (error instanceof BudgetSpent) {
      if (searched) await markRead(db, now);
      if (failed) await setMeta(db, 'last_error', failed.message);
      return { requests: github.used, state: 'budget-spent' };
    }
    if (error instanceof GitHubUnavailable) return await unavailable(failed ?? error);
    throw error;
  } finally {
    await github.settle();
  }
}

/** read_at says when the list was last read from GitHub; a run that only read details leaves it. */
async function markRead(db: Db, now: number): Promise<void> {
  await db.batch([metaStatement(db, 'read_at', String(now)), metaStatement(db, 'last_error', '')]);
}
