// One refresh: search, then repositories (the private rule comes first), then
// the stalest bounties' details, until the budget ends. Whatever is left waits
// for the next refresh, which starts from the same stalest-first order.
import { RepositoryUnanswered } from './github.js';
import { APPROVAL_UNEDITED } from './store.js';
import { MINIMUM_REWARD_USD, readFormat } from '../../box-bounty/format.js';
import { hasPrepareMarker } from '../../box-bounty/issue.js';
import { noteEdited, readPaymentComments, unedited } from './payment-comment.js';
import { type Answer, BudgetSpent, type Env, GitHub, GitHubUnavailable, isPublicRepository, TICK_MINUTES } from './github.js';
import { defaultMaximum } from './automatic.js';
import { aboveMaximumKey, claimedBefore, claimText, type Db, getMeta, getMetas, log, logStatements, metaStatement, promiseKey, purgeRepository, removeBounty, REWARD_CHANGED, rewardSeen, runAll, setMeta, type Statement, isGone, isOwed, OWED } from './store.js';
import { REWARD_REMOVED } from './charge.js';

const SEARCH = '/search/issues?q=is%3Aissue%20is%3Apublic%20label%3Abox-bounty&per_page=100&sort=updated&order=desc';
const SEARCH_PAGES = 10; // GitHub search answers at most 1,000 results.
const REPOSITORY_STALE_MS = TICK_MINUTES * 60000;
const DETAILS_STALE_MS = TICK_MINUTES * 60000;
const SEARCH_EVERY_MS = TICK_MINUTES * 60000;
const MEMBER_BRANCH_RETRY_MS = 60 * 60000;
/** PF29: a head with no checks yet is read again only while its attempt was active this recently: CI often starts after a push. */
const RECENT_ACTIVITY_MS = 60 * 60000;
const TITLE_MAX = 300;
const TASK_MAX = 65536;

/** PF44: the exact comment that approves an imported listing: its id and its reward, so it approves this one and no other. */
export const approvalLine = (id: string, amount: number): string => `omakase approve ${id} $${amount}`;
const APPROVERS = new Set(['OWNER', 'COLLABORATOR']);
export const LOGIN = /^[A-Za-z\d](?:[A-Za-z\d-]*[A-Za-z\d])?(?:\[bot\])?$/;
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** publicText escapes `<` when posting; the board shows the poster's own characters, as text. */
const unescaped = (text: string): string => text.replaceAll('&lt;', '<');

/** The issue's "What is wanted" section, or the body before the block when the shape differs. */
export function taskOf(body: string, blockStart: number): string {
  const text = body.slice(0, blockStart);
  // PF33: the tool writes "What was already tried" only when the poster wrote a note, so the task ends at whichever of
  // the tool's next headings comes first; a task with headings of its own keeps them.
  const match = /^## What is wanted\r?\n([\s\S]*?)(?=^## (?:What was already tried|How to answer)\r?$)/m.exec(text);
  return unescaped((match?.[1] ?? text).trim()).slice(0, TASK_MAX);
}
export const titleOf = (title: string, id: string): string =>
  unescaped(title.startsWith(`[box bounty ${id}] `) ? title.slice(`[box bounty ${id}] `.length) : title).slice(0, TITLE_MAX);

type Listed = { readonly id: string; readonly repository: string; readonly issue: Record<string, unknown> };

/** One issue as the board may hold it, or the reason it may not. */
function readIssue(issue: unknown): Listed | { readonly refused: string; readonly url: string | null } {
  if (!record(issue)) return { refused: 'issue-unreadable', url: null };
  const url = typeof issue['html_url'] === 'string' ? issue['html_url'] : null;
  const refused = (reason: string) => ({ refused: reason, url });
  if ('pull_request' in issue) return refused('is-a-pull-request');
  const from = typeof issue['repository_url'] === 'string' ? /\/repos\/([^/]+\/[^/]+)$/.exec(issue['repository_url'])?.[1] : undefined;
  if (from === undefined || typeof issue['body'] !== 'string' || typeof issue['title'] !== 'string' || typeof issue['number'] !== 'number') return refused('issue-unreadable');
  const format = readFormat(issue['body']);
  if (format.kind !== 'present') return refused(`format-${format.kind}`);
  if (!issue['body'].includes(`<!-- box-bounty:${format.value.id} -->`)) return refused('marker-missing');
  // A block naming another repository is not this repository's bounty.
  if (format.value.repository.toLowerCase() !== from.toLowerCase()) return refused('format-names-another-repository');
  const user = issue['user'];
  if (!record(user) || typeof user['login'] !== 'string' || !LOGIN.test(user['login'])) return refused('poster-unreadable');
  return { id: format.value.id, repository: from, issue };
}

type Held = { id: string; repository: string; issue_number: number; gone_at?: string | null; source?: string; approval?: string | null; work_commit?: string; amount?: number; changed?: number | null };

function admittedPrepared(listed: Listed, held: Held | undefined): boolean {
  const marked = hasPrepareMarker(listed.issue['body'] as string);
  if (!marked && !(held?.source === 'posted' && held.approval != null)) return true;
  const format = readFormat(listed.issue['body'] as string);
  return marked && held?.source === 'posted' && held.approval === 'comment' && !claimedElsewhere(held, listed)
    && format.kind === 'present' && format.value.workCommit === held.work_commit && format.value.reward.amount === held.amount;
}

/** PF63: writes only when the issue's figure and the board's note of it differ, so an ordinary read costs nothing more. */
function rewardStatements(db: Db, listed: Listed, held: Held | undefined): Statement[] {
  const format = readFormat(listed.issue['body'] as string);
  if (format.kind !== 'present') return [];
  const { amount } = format.value.reward;
  return held !== undefined && (held.changed ?? held.amount) === amount ? [] : rewardSeen(db, listed.id, amount);
}

/** The first issue to claim an id keeps it: a copy elsewhere cannot overwrite it. */
const claimedElsewhere = (held: Held | undefined, listed: Listed): boolean =>
  held !== undefined && (held.repository.toLowerCase() !== listed.repository.toLowerCase() || held.issue_number !== listed.issue['number']);

const claimOf = (listed: Listed): string => claimText(listed.id, listed.repository, listed.issue['number'] as number);

/**
 * PF74: a hidden bounty comes back only from the same issue (its claim says which), in a repository read as public. The
 * held facts that were emptied are taken from the issue again, and the statement that clears the mark is returned.
 */
async function comingBack(db: Db, listed: Listed, held: Held | undefined): Promise<Statement[] | 'another-issue'> {
  if (held?.gone_at == null) return [];
  if ((await claimedBefore(db, [claimOf(listed)])).size > 0) return 'another-issue';
  const format = readFormat(listed.issue['body'] as string);
  held.repository = listed.repository;
  held.issue_number = listed.issue['number'] as number;
  held.work_commit = format.kind === 'present' ? format.value.workCommit : '';
  return [db.prepare('UPDATE bounties SET gone_at = NULL, repository = ?, issue_number = ?, work_commit = ?, details_read_at = 0, events_read_at = 0 WHERE id = ?')
    .bind(held.repository, held.issue_number, held.work_commit, held.id)];
}

/** PF74: an owed bounty whose issue no longer says it, but can still be read, is never charged by itself. */
const rewardRemoved = (db: Db, id: string): Statement => db.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES ('merge_payment_off/' || ?, '${REWARD_REMOVED}')`).bind(id);

async function admittedPoster(env: Env, github: GitHub, listed: Listed, held: Held | undefined, now: number): Promise<boolean> {
  if (held !== undefined) return true;
  const association = listed.issue['author_association'];
  if (typeof association === 'string' && APPROVERS.has(association)) return true;
  if (association === 'MEMBER') {
    const format = readFormat(listed.issue['body'] as string);
    if (format.kind !== 'present') return false;
    const key = `member_branch_miss:${listed.repository.toLowerCase()}#${listed.issue['number']}`;
    const misses = await getMetas(env.DB, [key]);
    if (Number(misses.get(key) ?? 0) > now) return false;
    const rememberMiss = () => env.DB.batch([
      env.DB.prepare("DELETE FROM meta WHERE key GLOB 'member_branch_miss:*' AND CAST(value AS INTEGER) <= ?").bind(now),
      metaStatement(env.DB, key, String(now + MEMBER_BRANCH_RETRY_MS))
    ]);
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

function issueStatement(db: Db, listed: Listed, now: number): Statement | null {
  const { issue } = listed;
  const body = issue['body'] as string;
  const format = readFormat(body);
  if (format.kind !== 'present') return null;
  const value = format.value;
  if (hasPrepareMarker(body)) return db.prepare(`UPDATE bounties SET title = ?, task = ?, issue_state = ?, closed_at = ?, seen_at = ? WHERE id = ?`)
    .bind(titleOf(issue['title'] as string, value.id), taskOf(body, format.start), issue['state'] === 'closed' ? 'closed' : 'open',
      typeof issue['closed_at'] === 'string' ? issue['closed_at'] : null, now, value.id);
  const posterId = (issue['user'] as Record<string, unknown>)['id'];
  // PF63: amount is written once. A bounty that left the board and came back takes the reward it was first listed at.
  // listed_seq: one more than any yet, taken once when the board first lists the bounty (PF22's "new since").
  return db.prepare(`INSERT INTO bounties (id, repository, issue_number, title, task, poster, poster_id, issue_state, closed_at, amount, created_at, work_commit, seen_at, listed_seq)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE((SELECT CAST(value AS INTEGER) FROM meta WHERE key = ?), ?), ?, ?, ?, (SELECT COALESCE(MAX(listed_seq), 0) + 1 FROM bounties))
    ON CONFLICT (id) DO UPDATE SET listed_seq = COALESCE(bounties.listed_seq, excluded.listed_seq), title = excluded.title, task = excluded.task, poster = excluded.poster, poster_id = excluded.poster_id, issue_state = excluded.issue_state, closed_at = excluded.closed_at, work_commit = excluded.work_commit, seen_at = excluded.seen_at`)
    .bind(value.id, listed.repository, issue['number'] as number, titleOf(issue['title'] as string, value.id), taskOf(body, format.start),
      (issue['user'] as Record<string, string>)['login']!, Number.isSafeInteger(posterId) ? posterId as number : null, issue['state'] === 'closed' ? 'closed' : 'open',
      typeof issue['closed_at'] === 'string' ? issue['closed_at'] : null, promiseKey(listed.repository, value.id), value.reward.amount, value.createdAt, value.workCommit, now);
}

/**
 * BT60: the board lists no bounty whose block states a reward below the minimum. The block is the fact (its text may say
 * anything). Only the test board sets ALLOW_ZERO_FOR_TESTING; it is never in wrangler.toml, and a test says so.
 */
const rewardTooLow = (env: Env, listed: Listed): boolean => {
  if (env.ALLOW_ZERO_FOR_TESTING === '1') return false;
  const format = readFormat(listed.issue['body'] as string);
  return format.kind === 'present' && format.value.reward.amount < MINIMUM_REWARD_USD;
};

/**
 * PF68: an issue the board does not hold, never listed before, whose author's automatic payment is on with a maximum below
 * the reward its block states, is not listed. Equal is listed. A bounty held or listed before stays listed, whatever the
 * owner later does to the maximum or the reward.
 */
const aboveMaximum = (listed: Listed, held: Held | undefined, maximum: number | undefined, promised: boolean): boolean => {
  if (held !== undefined || maximum === undefined || promised) return false;
  const format = readFormat(listed.issue['body'] as string);
  return format.kind === 'present' && format.value.reward.amount > maximum;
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
async function storeIssue(env: Env, github: GitHub, listed: Listed, now: number): Promise<boolean> {
  const db = env.DB;
  const held = await db.prepare(`SELECT id, repository, issue_number, gone_at, source, approval, work_commit, amount, ${REWARD_CHANGED} AS changed FROM bounties b WHERE id = ?`).bind(listed.id).first<Held>();
  const back = await comingBack(db, listed, held ?? undefined);
  if (back === 'another-issue' || claimedElsewhere(held ?? undefined, listed) || (held === null && (await claimedBefore(db, [claimOf(listed)])).size > 0)) {
    await log(db, now, 'id-claimed-by-another-issue', listed.issue['html_url'] as string);
    return false;
  }
  if (!admittedPrepared(listed, held ?? undefined)) {
    await runAll(db, rewardStatements(db, listed, held ?? undefined));
    return false;
  }
  if (!await admittedPoster(env, github, listed, held ?? undefined, now)) return false;
  if (rewardTooLow(env, listed)) {
    const removed = await removeBounty(db, listed.id, 'readable', now);
    await log(db, now, 'reward-below-minimum', listed.issue['html_url'] as string);
    if (removed) return false;
    await runAll(db, [...back, ...rewardStatements(db, listed, held ?? undefined), db.prepare('UPDATE bounties SET seen_at = ? WHERE id = ?').bind(now, listed.id)]);
    return true;
  }
  if (await aboveMaximumNow(db, listed, held ?? undefined, defaultMaximum(env))) {
    await runAll(db, aboveMaximumStatements(db, listed, now));
    return false;
  }
  const statement = issueStatement(db, listed, now);
  if (statement === null) return false;
  await runAll(db, [...back, statement, ...rewardStatements(db, listed, held ?? undefined), ...(held === null ? [aboveMaximumForget(db, listed)] : [])]);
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

async function search(env: Env, github: GitHub, now: number): Promise<{ readonly complete: boolean }> {
  const db = env.DB;
  let complete = false;
  const known = new Map<string, boolean>();
  for (let page = 1; page <= SEARCH_PAGES; page++) {
    const answer = await github.get(`${SEARCH}&page=${page}`);
    if (answer.status !== 200 || !record(answer.json) || !Array.isArray(answer.json['items'])) throw new GitHubUnavailable(`GitHub's search answered ${answer.status}`);
    const items = answer.json['items'] as unknown[];
    const read = items.map(readIssue);
    const issues = read.filter((one): one is Listed => !('refused' in one));
    const held = new Map<string, Held>();
    if (issues.length > 0) {
      const { results } = await db.prepare(`SELECT id, repository, issue_number, gone_at, source, approval, work_commit, amount, ${REWARD_CHANGED} AS changed FROM bounties b WHERE id IN (${issues.map(() => '?').join()})`).bind(...issues.map(one => one.id)).all<Held>();
      for (const row of results) held.set(row.id, row);
    }
    const left = await claimedBefore(db, issues.filter(one => !held.has(one.id)).map(claimOf));
    const unread = [...new Set(issues.map(one => one.repository))].filter(name => !known.has(name.toLowerCase()));
    if (unread.length > 0) {
      const { results } = await db.prepare(`SELECT name FROM repositories WHERE name IN (${unread.map(() => '?').join()})`).bind(...unread).all<{ name: string }>();
      for (const { name } of results) known.set(name.toLowerCase(), true);
    }
    // PF68: the page's unheld authors' maximums in one statement; the promised keys are read only for an issue a maximum could hold back.
    const unheld = issues.filter(one => !held.has(one.id));
    const maximums = await maximumsOf(db, unheld.flatMap(one => authorIdOf(one) ?? []), defaultMaximum(env));
    const maximumOf = (listed: Listed): number | undefined => {
      const author = authorIdOf(listed);
      return author === null ? undefined : maximums.get(author) ?? defaultMaximum(env);
    };
    const above = unheld.filter(one => aboveMaximum(one, undefined, maximumOf(one), false));
    const promised = above.length > 0 ? await getMetas(db, above.map(one => promiseKey(one.repository, one.id))) : new Map<string, string>();
    const writes: Statement[] = [];
    for (const listed of read) {
      if ('refused' in listed) { writes.push(...logStatements(db, now, listed.refused, listed.url)); continue; }
      // A repository not yet read holds its bounties back until it has been.
      // An unlisted repository passes the gate every time, so a stored one is purged, never let through as known.
      const isPublic = unlisted(env, listed.repository) ? await readRepository(env, github, listed.repository, now) : known.get(listed.repository.toLowerCase()) ?? await readRepository(env, github, listed.repository, now).catch(skipUnanswered);
      known.set(listed.repository.toLowerCase(), isPublic);
      if (!isPublic) continue;
      const back = await comingBack(db, listed, held.get(listed.id));
      if (back === 'another-issue' || claimedElsewhere(held.get(listed.id), listed) || left.has(claimOf(listed))) { writes.push(...logStatements(db, now, 'id-claimed-by-another-issue', listed.issue['html_url'] as string)); continue; }
      if (!admittedPrepared(listed, held.get(listed.id))) { writes.push(...rewardStatements(db, listed, held.get(listed.id))); continue; }
      if (!held.has(listed.id) && listed.issue['author_association'] === 'MEMBER') await runAll(db, writes.splice(0));
      if (!await admittedPoster(env, github, listed, held.get(listed.id), now)) continue;
      if (rewardTooLow(env, listed)) {
        writes.push(...logStatements(db, now, 'reward-below-minimum', listed.issue['html_url'] as string));
        if (!await removeBounty(db, listed.id, 'readable', now)) writes.push(...back, ...rewardStatements(db, listed, held.get(listed.id)), db.prepare('UPDATE bounties SET seen_at = ? WHERE id = ?').bind(now, listed.id));
        continue;
      }
      if (aboveMaximum(listed, held.get(listed.id), maximumOf(listed), promised.has(promiseKey(listed.repository, listed.id)))) { writes.push(...aboveMaximumStatements(db, listed, now)); continue; }
      const statement = issueStatement(db, listed, now);
      if (statement === null) continue;
      writes.push(...back, statement, ...rewardStatements(db, listed, held.get(listed.id)));
      if (!held.has(listed.id)) writes.push(aboveMaximumForget(db, listed));
      // Keep a successful branch proof when a later read exhausts the budget.
      if (!held.has(listed.id) && listed.issue['author_association'] === 'MEMBER') await runAll(db, writes.splice(0));
      // The same id later on this page meets this claim.
      if (!held.has(listed.id)) held.set(listed.id, { id: listed.id, repository: listed.repository, issue_number: listed.issue['number'] as number });
    }
    await runAll(db, writes);
    if (items.length < 100) { complete = answer.json['incomplete_results'] !== true; break; }
  }
  return { complete };
}

/** So a bounty with many merged pull requests cannot spend a refresh and hold up the others. Never asked first: what was never read. */
const COMPARES_PER_READ = 5;
const ASSOCIATIONS = new Set(['COLLABORATOR', 'CONTRIBUTOR', 'FIRST_TIMER', 'FIRST_TIME_CONTRIBUTOR', 'MANNEQUIN', 'MEMBER', 'NONE', 'OWNER']);

/** The fields a list of pull requests is read for: what is held between runs of a list of several pages. */
const PULL_FIELDS = ['number', 'state', 'created_at', 'merged_at', 'updated_at', 'draft', 'author_association', 'merge_commit_sha', 'repository_url'] as const;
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
      if (held.page > 1) await drop();
      return held.items;
    }
    held.page += 1;
    await setMeta(env.DB, key, JSON.stringify(held));
  }
}

async function readPullRequests(env: Env, github: GitHub, id: string, repository: string, linked?: ReadonlySet<number>, limit = COMPARES_PER_READ): Promise<void> {
  const branch = linked === undefined
    ? await allPages(env, github, `/repos/${repository}/pulls?state=all&base=box-bounty/${id}&per_page=100`, `pulls_pages/${id}`, pull => record(pull) ? [trimmed(pull)] : [])
    : [];
  if (branch === null) return;
  const answer = { json: branch };
  if (linked !== undefined) {
    const due = await env.DB.prepare('SELECT number FROM pull_requests WHERE bounty_id = ? ORDER BY head_sha IS NOT NULL, landing_checked_at, number LIMIT ?').bind(id, limit).all<{ number: number }>();
    for (const { number } of due.results) {
      if (!linked.has(number)) continue;
      const pull = await github.get(`/repos/${repository}/pulls/${number}`);
      if (pull.status === 200) answer.json.push(pull.json);
    }
  }
  const writes: Statement[] = [];
  for (const pull of answer.json as unknown[]) {
    if (!record(pull) || !Number.isSafeInteger(pull['number']) || typeof pull['created_at'] !== 'string' || !record(pull['user'])) continue;
    if (linked !== undefined && !linked.has(pull['number'] as number)) continue;
    const author = pull['user']['login'];
    if (typeof author !== 'string' || !LOGIN.test(author)) continue;
    const merged = typeof pull['merged_at'] === 'string' ? pull['merged_at'] : null;
    const association = typeof pull['author_association'] === 'string' && ASSOCIATIONS.has(pull['author_association']) ? pull['author_association'] : null;
    const head = record(pull['head']) && typeof pull['head']['sha'] === 'string' && /^[a-f\d]{40}$/.test(pull['head']['sha']) ? pull['head']['sha'] : null;
    // The association stays as first read after the merge: a later invitation does not rewrite history.
    const authorId = pull['user']['id'];
    // In the same list. A merged one without a readable head or merge commit is left to the poster (pushed_new = 2).
    const mergeCommit = typeof pull['merge_commit_sha'] === 'string' && /^[a-f\d]{40}$/.test(pull['merge_commit_sha']) ? pull['merge_commit_sha'] : null;
    const unreadable = merged !== null && (head === null || mergeCommit === null);
    const pushed = merged === null ? null : unreadable || mergeCommit === head ? 1 : 0;
    // Draft and last activity (PF22): in the list already read, so an attempt in progress costs no request.
    const draft = typeof pull['draft'] === 'boolean' ? (pull['draft'] ? 1 : 0) : null;
    const updated = typeof pull['updated_at'] === 'string' && Number.isFinite(Date.parse(pull['updated_at'])) ? pull['updated_at'] : null;
    const write = env.DB.prepare(`INSERT INTO pull_requests (bounty_id, number, author, author_id, state, opened_at, merged_at, association, head_sha, draft, updated_at, pushed, pushed_new) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (bounty_id, number) DO UPDATE SET author = excluded.author, author_id = excluded.author_id, state = excluded.state, merged_at = excluded.merged_at, on_default = CASE WHEN pull_requests.head_sha IS excluded.head_sha THEN pull_requests.on_default ELSE NULL END, head_on_default_at_sight = CASE WHEN pull_requests.head_sha IS excluded.head_sha THEN pull_requests.head_on_default_at_sight ELSE NULL END, landing_sha = CASE WHEN pull_requests.head_sha IS excluded.head_sha THEN pull_requests.landing_sha ELSE NULL END, landing_check = CASE WHEN pull_requests.head_sha IS excluded.head_sha THEN pull_requests.landing_check ELSE NULL END, pushed_new = CASE WHEN pull_requests.head_sha IS excluded.head_sha AND pull_requests.pushed IS excluded.pushed THEN COALESCE(pull_requests.pushed_new, excluded.pushed_new) ELSE excluded.pushed_new END, pushed = excluded.pushed, head_sha = excluded.head_sha, draft = excluded.draft, updated_at = excluded.updated_at,
        association = CASE WHEN pull_requests.merged_at IS NOT NULL THEN pull_requests.association ELSE excluded.association END`)
      .bind(id, pull['number'] as number, author, Number.isSafeInteger(authorId) ? authorId as number : null, merged !== null ? 'merged' : pull['state'] === 'closed' ? 'closed' : 'open', pull['created_at'], merged, association, head, draft, updated, pushed, unreadable ? 2 : null);
    if (linked === undefined) writes.push(write);
    else {
      await write.run();
      await env.DB.prepare('UPDATE pull_requests SET landing_checked_at = ? WHERE bounty_id = ? AND number = ?').bind(env.now?.() ?? Date.now(), id, pull['number'] as number).run();
    }
  }
  await runAll(env.DB, writes);
}

/**
 * BT67: an open pull request's head, read once while it is open: was it already on the default branch? Such a head is
 * work that landed before the pull request (the owner's own), so its later merge names nobody. A failed read stays
 * NULL and is asked again; a pull request first seen merged is never asked, and keeps today's rule.
 */
async function readFirstSight(env: Env, github: GitHub, id: string, repository: string): Promise<void> {
  const unread = await env.DB.prepare(`SELECT p.number, p.head_sha, r.default_branch FROM pull_requests p JOIN repositories r ON r.name = ? WHERE p.bounty_id = ? AND p.state = 'open' AND p.head_sha IS NOT NULL AND p.head_on_default_at_sight IS NULL ORDER BY p.number LIMIT ?`)
    .bind(repository, id, COMPARES_PER_READ).all<{ number: number; head_sha: string; default_branch: string }>();
  for (const { number, head_sha, default_branch } of unread.results) {
    const answer = await github.get(`/repos/${repository}/compare/${head_sha}...${encodeURIComponent(default_branch)}`);
    const status = answer.status === 200 && record(answer.json) ? answer.json['status'] : null;
    if (typeof status !== 'string') continue;
    await env.DB.prepare('UPDATE pull_requests SET head_on_default_at_sight = ? WHERE bounty_id = ? AND number = ? AND head_sha = ? AND head_on_default_at_sight IS NULL').bind(status === 'ahead' || status === 'identical' ? 1 : 0, id, number, head_sha).run();
  }
}

/**
 * One comparison of the posted commit with a head, read once. 404 and 422 are answers: the poster decides. A request that
 * fails is asked again when this bounty's turn next comes, after the others, and does not hold up the rest of this read.
 */
async function readSinceWork(env: Env, github: GitHub, id: string, repository: string): Promise<void> {
  const unread = await env.DB.prepare(`SELECT p.number, p.head_sha, b.work_commit FROM pull_requests p JOIN bounties b ON b.id = p.bounty_id WHERE p.bounty_id = ? AND b.source = 'posted' AND p.state = 'merged' AND p.pushed = 1 AND p.pushed_new IS NULL AND p.head_sha IS NOT NULL AND COALESCE(p.head_on_default_at_sight, 0) != 1 ORDER BY p.landing_checked_at, p.number LIMIT ?`)
    .bind(id, COMPARES_PER_READ).all<{ number: number; head_sha: string; work_commit: string }>();
  for (const { number, head_sha, work_commit } of unread.results) {
    let answer: Answer;
    try { answer = await github.get(`/repos/${repository}/compare/${work_commit}...${head_sha}`); }
    catch (error) {
      if (!(error instanceof GitHubUnavailable)) throw error;
      await env.DB.prepare('UPDATE pull_requests SET landing_checked_at = ? WHERE bounty_id = ? AND number = ?').bind(env.now?.() ?? Date.now(), id, number).run();
      return;
    }
    const status = answer.status === 200 && record(answer.json) ? answer.json['status'] : null;
    const fresh = status === 'identical' || status === 'behind' ? 0 : status === 'ahead' || status === 'diverged' ? 1 : answer.status === 404 || answer.status === 422 ? 2 : null;
    await env.DB.prepare('UPDATE pull_requests SET pushed_new = ?, landing_checked_at = ? WHERE bounty_id = ? AND number = ? AND head_sha = ?').bind(fresh, env.now?.() ?? Date.now(), id, number, head_sha).run();
  }
}

/** Is a merged head on the default branch? Yes stays yes. A failed read stays unknown, and the page says nothing is confirmed. */
async function readOnDefault(env: Env, github: GitHub, id: string, repository: string, listed = false): Promise<void> {
  const unknown = await env.DB.prepare(`SELECT p.number, p.head_sha, p.landing_check, r.default_branch FROM pull_requests p JOIN repositories r ON r.name = ? WHERE p.bounty_id = ? AND p.state = 'merged' AND p.head_sha IS NOT NULL AND COALESCE(p.on_default, 0) != 1 AND p.landing_sha IS NULL ORDER BY p.landing_checked_at, p.number LIMIT ?`)
    .bind(repository, id, COMPARES_PER_READ).all<{ number: number; head_sha: string; landing_check: string | null; default_branch: string }>();
  let reads = COMPARES_PER_READ;
  for (const { number, head_sha, default_branch, landing_check } of unknown.results) {
    let pending = landing_check;
    const save = (value: string | null) => env.DB.prepare('UPDATE pull_requests SET landing_check = ? WHERE bounty_id = ? AND number = ? AND head_sha = ?').bind(value, id, number, head_sha).run();
    const read = async (path: string) => {
      const answer = await github.get(path);
      await env.DB.prepare('UPDATE pull_requests SET landing_checked_at = ? WHERE bounty_id = ? AND number = ? AND head_sha = ?').bind(env.now?.() ?? Date.now(), id, number, head_sha).run();
      return answer;
    };
    if (pending === null) {
      if (reads-- <= 0) break;
      const answer = await read(`/repos/${repository}/compare/${head_sha}...${encodeURIComponent(default_branch)}`);
      const status = answer.status === 200 && record(answer.json) ? answer.json['status'] : null;
      if (status !== 'ahead' && status !== 'identical' && status !== 'behind' && status !== 'diverged') continue;
      await env.DB.prepare('UPDATE pull_requests SET on_default = ? WHERE bounty_id = ? AND number = ? AND head_sha = ?').bind(status === 'ahead' || status === 'identical' ? 1 : 0, id, number, head_sha).run();
      if (status === 'ahead' || status === 'identical') continue;
      pending = 'pull';
      await save(pending);
    }
    if (pending === 'pull') {
      if (reads-- <= 0) break;
      const facts = await read(`/repos/${repository}/pulls/${number}`);
      const pull = facts.json;
      if (facts.status !== 200 || !record(pull) || pull['merged'] !== true || !record(pull['base']) || pull['base']['ref'] !== (listed ? default_branch : `box-bounty/${id}`) || !record(pull['base']['repo']) || typeof pull['base']['repo']['full_name'] !== 'string' || pull['base']['repo']['full_name'].toLowerCase() !== repository.toLowerCase() || !record(pull['head']) || pull['head']['sha'] !== head_sha || typeof pull['merge_commit_sha'] !== 'string' || !/^[a-f\d]{40}$/.test(pull['merge_commit_sha'])) { await save(null); continue; }
      pending = pull['merge_commit_sha'];
      await save(pending);
    }
    if (reads-- <= 0) break;
    const compared = await read(`/repos/${repository}/compare/${pending}...${encodeURIComponent(default_branch)}`);
    const landed = compared.status === 200 && record(compared.json) ? compared.json['status'] : null;
    if (landed === 'ahead' || landed === 'identical') {
      await env.DB.prepare('UPDATE pull_requests SET landing_sha = ?, landing_check = NULL WHERE bounty_id = ? AND number = ? AND head_sha = ?').bind(pending, id, number, head_sha).run();
    } else await save(null);
  }
}

// PF29: what GitHub's checks say on an open attempt's head, as one state. Check runs (GitHub Actions and apps) and
// commit statuses (other CI) are two reads; a failure in either is failing, anything unfinished is pending, and a head
// with neither is none. Only the state is kept: check names are a solver's text and never stored.
const FAILED = new Set(['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure', 'stale']);
export type ChecksState = 'passing' | 'failing' | 'pending' | 'none' | 'unread';
export function checksOf(runs: unknown, status: unknown): ChecksState {
  if (!record(runs) || !Array.isArray(runs['check_runs']) || !record(status) || !Number.isSafeInteger(status['total_count'])) return 'unread';
  const list = (runs['check_runs'] as unknown[]).filter(record);
  const states = (status['total_count'] as number) > 0 && Array.isArray(status['statuses']) ? (status['statuses'] as unknown[]).filter(record).map(entry => entry['state']) : [];
  if (list.some(run => run['status'] === 'completed' && typeof run['conclusion'] === 'string' && FAILED.has(run['conclusion'])) || states.some(state => state === 'failure' || state === 'error')) return 'failing';
  if (list.some(run => run['status'] !== 'completed') || states.some(state => state === 'pending')) return 'pending';
  return list.length > 0 || states.length > 0 ? 'passing' : 'none';
}

async function readChecks(env: Env, github: GitHub, id: string, repository: string, number: number, head: string, now: number): Promise<void> {
  const runs = await github.get(`/repos/${repository}/commits/${head}/check-runs?per_page=100`);
  const status = await github.get(`/repos/${repository}/commits/${head}/status`);
  const state = runs.status === 200 && status.status === 200 ? checksOf(runs.json, status.json) : 'unread';
  // Kept only if the head is still the one read: a push in between leaves it due for the new head.
  await env.DB.prepare('UPDATE pull_requests SET checks_state = ?, checks_sha = ?, checks_read_at = ? WHERE bounty_id = ? AND number = ? AND head_sha = ?').bind(state, head, now, id, number, head).run();
}

const EVENT_TYPES = new Set(['posted', 'solution', 'merged', 'closed', 'paid']);
const APPROVAL: Record<string, string> = { once: 'owner-this-bounty', allowed: 'owner-standing-rule' };
const integer = (value: unknown): number | null => Number.isSafeInteger(value) ? value as number : null;

/** Only the fields the page shows, each checked; no free text leaves this function. */
function projectEvent(text: string): { type: string; at: string; pull_request: number | null; amount: number | null; withdrawn: number | null; kind: string | null; approved: string | null } | null {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return null; }
  if (!record(value) || value['v'] !== 1 || typeof value['type'] !== 'string' || !EVENT_TYPES.has(value['type'])) return null;
  const at = value['at'];
  if (typeof at !== 'string' || !Number.isFinite(Date.parse(at))) return null;
  const allowed = record(value['allowedBy']) ? value['allowedBy']['decision'] : undefined;
  const kind = value['kind'];
  return {
    type: value['type'], at,
    pull_request: integer(value['pullRequest']),
    amount: integer(value['amount']),
    withdrawn: value['withdrawn'] === true ? 1 : 0,
    kind: kind === 'rejected' || kind === 'withdrawn' ? kind : null,
    approved: value['type'] === 'posted' && typeof allowed === 'string' ? APPROVAL[allowed] ?? null : null
  };
}

const decode = (base64: string): string => new TextDecoder().decode(Uint8Array.from(atob(base64.replace(/\s/g, '')), c => c.charCodeAt(0)));

async function readEvents(env: Env, github: GitHub, id: string, repository: string): Promise<void> {
  const db = env.DB;
  // BT58: a bounty's record lives at refs/box-bounty-records/<id>; one posted before version 0.2.0 at refs/box-bounty/<id>.
  // The new name first; only a 404 asks for the old one. A bounty with an old-name record therefore costs two reads per
  // events step, every other bounty one (no column to say which: that would be a migration of the live board).
  let commits = await github.get(`/repos/${repository}/commits?sha=refs/box-bounty-records/${id}&per_page=50`);
  if (commits.status === 404) commits = await github.get(`/repos/${repository}/commits?sha=refs/box-bounty/${id}&per_page=50`);
  if (commits.status !== 200 || !Array.isArray(commits.json)) return; // no chain: GitHub's facts still show
  const seen = new Set((await db.prepare('SELECT sha FROM events WHERE bounty_id = ?').bind(id).all<{ sha: string }>()).results.map(row => row.sha));
  const writes: Statement[] = [];
  try {
    for (const commit of commits.json as unknown[]) {
      if (!record(commit) || typeof commit['sha'] !== 'string' || !/^[a-f\d]{40}$/.test(commit['sha'])) continue;
      const sha = commit['sha'];
      if (seen.has(sha)) continue;
      const blob = await github.get(`/repos/${repository}/contents/event.json?ref=${sha}`);
      // PF74: only an answer about the content is kept. Any other stores nothing, and the commit is read again next time.
      if (blob.status !== 200 && blob.status !== 404) continue;
      const content = record(blob.json) && typeof blob.json['content'] === 'string' ? blob.json['content'] : null;
      // A commit that holds no valid event stays recorded with no type, so it costs one read only.
      let event: ReturnType<typeof projectEvent> = null;
      try { event = content === null ? null : projectEvent(decode(content)); } catch { event = null; }
      writes.push(db.prepare('INSERT OR IGNORE INTO events (bounty_id, sha, at, type, pull_request, amount, withdrawn, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(id, sha, event?.at ?? null, event?.type ?? null, event?.pull_request ?? null, event?.amount ?? null, event?.withdrawn ?? null, event?.kind ?? null));
      if (event?.approved !== null && event?.approved !== undefined) writes.push(db.prepare('UPDATE bounties SET approved_by = ? WHERE id = ?').bind(event.approved, id));
    }
  } finally {
    await runAll(db, writes);
  }
}

/**
 * PF32: a listed bounty's issue, read again as it is: its title, its author's words, open or closed. It carries no block
 * and never will; a 404, a 410 or an address that became a pull request takes it off the board.
 */
async function readListedIssue(env: Env, github: GitHub, id: string, repository: string, number: number, now: number): Promise<boolean> {
  const answer = await github.get(`/repos/${repository}/issues/${number}`);
  if (answer.status === 404 || answer.status === 410) { await removeBounty(env.DB, id, 'gone', now); await log(env.DB, now, 'listed-issue-gone', null); return false; }
  if (answer.status !== 200 || !record(answer.json)) return true;
  const issue = answer.json;
  if ('pull_request' in issue || typeof issue['title'] !== 'string' || !record(issue['user']) || typeof issue['user']['login'] !== 'string') return !await removeBounty(env.DB, id, 'readable', now);
  await env.DB.prepare('UPDATE bounties SET title = ?, task = ?, issue_author = ?, issue_state = ?, closed_at = ?, seen_at = ? WHERE id = ?')
    .bind(unescaped(issue['title']).slice(0, TITLE_MAX), unescaped(typeof issue['body'] === 'string' ? issue['body'] : '').trim().slice(0, TASK_MAX), issue['user']['login'],
      issue['state'] === 'closed' ? 'closed' : 'open', typeof issue['closed_at'] === 'string' ? issue['closed_at'] : null, now, id).run();
  return true;
}

/**
 * PF44: an imported listing is approved by a comment on its issue, written after the import, that is exactly its approval
 * line, by the issue's author or by someone GitHub calls OWNER or COLLABORATOR of the repository. Sessionless imports
 * instead require OWNER or COLLABORATOR association, never just authorship (MEMBER is not write access). GitHub says who wrote it,
 * so nobody signs in to the board. The comment's address is kept as the proof, and its author becomes the poster.
 * An edited comment approves nothing. An approval stored by a version that dated edited comments by their edit is told
 * apart by that date: only one dated by its comment's creation is marked unedited, and only a marked one charges on merge.
 */
async function readApproval(env: Env, github: GitHub, id: string, repository: string, number: number): Promise<void> {
  const row = await env.DB.prepare(`SELECT amount, poster_id, listed_by_id, created_at, approval, approval_proof, approval_at FROM bounties WHERE id = ? AND (approval = 'pending' OR source = 'listed' OR approval = 'comment')`).bind(id).first<{ amount: number; poster_id: number | null; listed_by_id: number | null; created_at: string; approval: string | null; approval_proof: string | null; approval_at: string | null }>();
  if (row === null) return;
  const line = approvalLine(id, row.amount);
  const cutoff = await env.DB.prepare("SELECT value FROM meta WHERE key = 'pf52_deployed_at'").first<{ value: string }>();
  const comments: unknown[] = [];
  // Every page since the import, oldest first, up to ten: an approval after a hundred comments is still read.
  for (let page = 1; page <= 10; page += 1) {
    const answer = await github.get(`/repos/${repository}/issues/${number}/comments?since=${encodeURIComponent(row.created_at)}&per_page=100&page=${page}`);
    if (answer.status !== 200 || !Array.isArray(answer.json)) return;
    comments.push(...answer.json as unknown[]);
    if (answer.json.length < 100) break;
  }
  const mark = (proof: string, at: string) => env.DB.prepare(`INSERT INTO meta (key, value) SELECT 'approval_unedited/' || id, approval_at FROM bounties WHERE id = ? AND approval_proof = ? AND approval_at = ?
    ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE value != excluded.value`).bind(id, proof, at);
  let edited: number | null | undefined;
  let chosen: { proof: string; login: string; userId: number; at: string; consent: boolean; via: 'stripe' | null } | null = null;
  for (const comment of comments) {
    if (!record(comment) || !record(comment['user']) || typeof comment['body'] !== 'string' || typeof comment['html_url'] !== 'string' || typeof comment['created_at'] !== 'string') continue;
    const stored = row.approval === 'comment' && comment['html_url'] === row.approval_proof && comment['created_at'] === row.approval_at;
    if (stored) await mark(comment['html_url'], comment['created_at']).run();
    const login = comment['user']['login'];
    const userId = comment['user']['id'];
    const body = comment['body'].trim().toLowerCase();
    const via: 'stripe' | null = body === `${line} on merge via stripe` ? 'stripe' : null;
    const onMerge = body === `${line} on merge` || via !== null;
    // PayPal's own line lists the bounty as approved, and gives no automatic payment: it is read as the plain line.
    const listedByPayPal = body === `${line} on merge via paypal`;
    if (typeof login !== 'string' || !LOGIN.test(login) || !Number.isSafeInteger(userId) || (body !== line && !onMerge && !listedByPayPal)) continue;
    if (!Number.isFinite(Date.parse(comment['created_at']))) continue;
    if (Date.parse(comment['created_at']) < Date.parse(row.created_at)) continue;
    const at = comment['created_at'];
    const association = typeof comment['author_association'] === 'string' ? comment['author_association'] : '';
    const awaitingApprover = row.approval === 'pending' && chosen === null;
    const posterId = row.approval === 'pending' ? chosen?.userId : row.poster_id;
    if (awaitingApprover ? row.listed_by_id === null ? !APPROVERS.has(association) : userId !== row.poster_id && !APPROVERS.has(association) : userId !== posterId || !onMerge) continue;
    if (!unedited(comment)) { if (!stored && Number.isSafeInteger(comment['id'])) edited = comment['id'] as number; continue; }
    edited = null;
    const consent = onMerge && cutoff !== null && Date.parse(at) >= Date.parse(cutoff.value);
    const candidate = { proof: comment['html_url'], login, userId: userId as number, at, consent, via };
    if (chosen === null) {
      if (row.approval === 'pending' || row.approval === null || consent) chosen = candidate;
    } else if (consent && (!chosen.consent || Date.parse(at) < Date.parse(chosen.at))) chosen = candidate;
  }
  await noteEdited(env, id, 'approve', edited);
  if (chosen === null) return;
  await env.DB.batch([env.DB.prepare(`UPDATE bounties AS b SET approval = 'comment', approval_proof = ?, poster = ?, poster_id = ?, approval_at = ?, approved_amount = amount, merge_consent = ?, merge_rail = ?, listed_seq = CASE WHEN approval = 'pending' THEN (SELECT COALESCE(MAX(listed_seq), 0) + 1 FROM bounties) ELSE listed_seq END WHERE id = ? AND approval IS ? AND (merge_consent = 0 OR (? = 1 AND (julianday(?) < julianday(approval_at) OR NOT ${APPROVAL_UNEDITED})))`)
    .bind(chosen.proof, chosen.login, chosen.userId, chosen.at, chosen.consent ? 1 : 0, chosen.consent ? chosen.via : null, id, row.approval, chosen.consent ? 1 : 0, chosen.at), mark(chosen.proof, chosen.at)]);
}

/**
 * PF32: a listed bounty's pull requests are the ones GitHub's timeline says reference its issue, from the same repository
 * (a closing keyword such as "Fixes #12", or any link). One read, in the turn the branch list read would take.
 */
async function readLinkedPulls(env: Env, github: GitHub, id: string, repository: string, number: number, stored: () => Promise<unknown>): Promise<void> {
  const linked = await allPages(env, github, `/repos/${repository}/issues/${number}/timeline?per_page=100`, `timeline_pages/${id}`, event =>
    record(event) && event['event'] === 'cross-referenced' && record(event['source']) && record(event['source']['issue'])
      ? [{ event: 'cross-referenced', source: { issue: trimmed(event['source']['issue']) } }] : []);
  if (linked === null) return;
  const writes: Statement[] = [];
  const seen = new Set<number>();
  for (const event of linked) {
    if (!record(event) || event['event'] !== 'cross-referenced' || !record(event['source']) || !record(event['source']['issue'])) continue;
    const pull = event['source']['issue'];
    if (!record(pull['pull_request']) || !Number.isSafeInteger(pull['number']) || !record(pull['user']) || typeof pull['created_at'] !== 'string') continue;
    const from = typeof pull['repository_url'] === 'string' ? /\/repos\/([^/]+\/[^/]+)$/.exec(pull['repository_url'])?.[1] : undefined;
    const author = pull['user']['login'];
    if (from?.toLowerCase() !== repository.toLowerCase() || typeof author !== 'string' || !LOGIN.test(author) || seen.has(pull['number'] as number)) continue;
    seen.add(pull['number'] as number);
    const merged = typeof pull['pull_request']['merged_at'] === 'string' ? pull['pull_request']['merged_at'] : null;
    const association = typeof pull['author_association'] === 'string' && ASSOCIATIONS.has(pull['author_association']) ? pull['author_association'] : null;
    const authorId = pull['user']['id'];
    const draft = typeof pull['draft'] === 'boolean' ? (pull['draft'] ? 1 : 0) : null;
    const updated = typeof pull['updated_at'] === 'string' ? pull['updated_at'] : null;
    writes.push(env.DB.prepare(`INSERT INTO pull_requests (bounty_id, number, author, author_id, state, opened_at, merged_at, association, head_sha, on_default, draft, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
      ON CONFLICT (bounty_id, number) DO UPDATE SET author = excluded.author, author_id = excluded.author_id, state = excluded.state, merged_at = excluded.merged_at, draft = excluded.draft, updated_at = excluded.updated_at,
        association = CASE WHEN pull_requests.merged_at IS NOT NULL THEN pull_requests.association ELSE excluded.association END`)
      .bind(id, pull['number'] as number, author, Number.isSafeInteger(authorId) ? authorId as number : null, merged !== null ? 'merged' : pull['state'] === 'closed' ? 'closed' : 'open', pull['created_at'], merged, association, null, draft, updated));
  }
  await runAll(env.DB, writes);
  await stored();
  if (seen.size > 0) {
    await readPullRequests(env, github, id, repository, seen);
    await readFirstSight(env, github, id, repository);
    await readOnDefault(env, github, id, repository, true);
  }
}

/** An open bounty the finished search no longer returns: read its issue directly. */
async function readIssueAgain(env: Env, github: GitHub, id: string, repository: string, number: number, now: number): Promise<boolean> {
  const answer = await github.get(`/repos/${repository}/issues/${number}`);
  if (answer.status === 404 || answer.status === 410) return !await removeBounty(env.DB, id, 'gone', now) && !await isGone(env.DB, id);
  if (answer.status !== 200) return true;
  const listed = readIssue(answer.json);
  if ('refused' in listed || listed.id !== id) {
    const removed = await removeBounty(env.DB, id, 'readable', now);
    await log(env.DB, now, 'refused' in listed ? listed.refused : 'id-changed', 'refused' in listed ? listed.url : null);
    if (!removed) await runAll(env.DB, [rewardRemoved(env.DB, id), env.DB.prepare('UPDATE bounties SET seen_at = ? WHERE id = ?').bind(now, id)]);
    return !removed;
  }
  return await storeIssue(env, github, listed, now);
}

export type Look = 'read' | 'not-public' | 'not-this-bounty' | 'budget-spent' | 'github-unavailable';

/** One bounty read now because a hint asked. What the hint named is only where to look: GitHub must say the same. */
export async function lookNow(env: Env, repository: string, number: number, id: string, now: number): Promise<Look> {
  const github = new GitHub(env, true);
  try {
    if (!await readRepository(env, github, repository, now)) return 'not-public';
    // A bounty the board already holds at this address: its pull requests before the issue is checked again (PF28), so a
    // look at 2 reads stores a new one. The repository was just read as public, and the stored bounty is the hint's own.
    const held = await env.DB.prepare('SELECT approval FROM bounties WHERE id = ? AND repository = ? AND issue_number = ?').bind(id, repository, number).first<{ approval: string | null }>();
    if (held?.approval === 'pending') return 'not-this-bounty';
    if (held !== null) { await readPullRequests(env, github, id, repository); await readFirstSight(env, github, id, repository); }
    const answer = await github.get(`/repos/${repository}/issues/${number}`);
    if (answer.status !== 200) return 'not-this-bounty';
    const listed = readIssue(answer.json);
    if ('refused' in listed || listed.id !== id || listed.repository.toLowerCase() !== repository.toLowerCase()) return 'not-this-bounty';
    // A copy of another repository's bounty must not read its pull requests into that bounty.
    if (!await storeIssue(env, github, listed, now)) return 'not-this-bounty';
    if (held === null) await readPullRequests(env, github, id, listed.repository);
    await readEvents(env, github, id, listed.repository);
    await readOnDefault(env, github, id, listed.repository);
    // PF71: a held bounty's payment comments are read last, so an accepting comment is recorded now. A look never pays: the
    // regular run makes the payment (readPaymentComments with look set leaves a pay command for it).
    if (held !== null) await readPaymentComments(env, github, id, listed.repository, number, false, true);
    await env.DB.prepare('UPDATE bounties SET details_read_at = ?, events_read_at = ? WHERE id = ?').bind(now, now, id).run();
    return 'read';
  } catch (error) {
    if (error instanceof BudgetSpent) {
      // What the look could not finish goes first in the next refresh, closed or not.
      await env.DB.prepare('UPDATE bounties SET details_read_at = 0, events_read_at = 0 WHERE id = ? AND repository = ?').bind(id, repository).run();
      return 'budget-spent';
    }
    if (error instanceof GitHubUnavailable) return 'github-unavailable';
    throw error;
  } finally {
    await github.settle();
  }
}

export type RefreshResult = { readonly requests: number; readonly state: 'done' | 'budget-spent' | 'github-unavailable'; readonly reason?: string };

export async function refresh(env: Env): Promise<RefreshResult> {
  const db = env.DB;
  const now = env.now?.() ?? Date.now();
  const initial = await db.prepare(`SELECT 'meta' AS kind, key, value FROM meta WHERE key IN ('search_tried_at', 'search_complete_at')
    UNION ALL SELECT 'expired', id, 'https://github.com/' || repository || '/issues/' || issue_number FROM bounties
    WHERE approval = 'pending' AND listed_by_id IS NULL AND gone_at IS NULL AND created_at <= ?
    UNION ALL SELECT 'settled', b.id, '' FROM bounties b WHERE b.gone_at IS NOT NULL AND NOT ${OWED}`)
    .bind(new Date(now - 14 * 24 * 60 * 60000).toISOString()).all<{ kind: 'meta' | 'expired' | 'settled'; key: string; value: string }>();
  const meta = new Map(initial.results.filter(row => row.kind === 'meta').map(row => [row.key, row.value]));
  for (const row of initial.results.filter(row => row.kind === 'expired')) {
    await removeBounty(db, row.key, 'readable', now);
    await log(db, now, 'agent-import-expired', row.value);
  }
  // A hidden bounty that owes nothing any more leaves as a removed one does.
  for (const row of initial.results.filter(row => row.kind === 'settled')) await removeBounty(db, row.key, 'gone', now);
  const github = new GitHub(env, true);
  let searched = false;
  try {
    let completeAt = Number(meta.get('search_complete_at') ?? 0);
    if (now - Number(meta.get('search_tried_at') ?? 0) >= SEARCH_EVERY_MS) {
      await setMeta(db, 'search_tried_at', String(now));
      const { complete } = await search(env, github, now);
      searched = true;
      if (complete) { completeAt = now; await setMeta(db, 'search_complete_at', String(now)); }
    }
    // PF9b: a repository the setting names is removed at the next run, not at its next scheduled read: one batched delete
    // per name (a no-op once gone), and no database call at all when the setting is empty.
    for (const name of unlistedNames(env)) await purgeRepository(db, name);
    const repositories = await db.prepare('SELECT name FROM repositories WHERE read_at <= ? ORDER BY read_at').bind(now - REPOSITORY_STALE_MS).all<{ name: string }>();
    for (const { name } of repositories.results) await readRepository(env, github, name, now).catch(skipUnanswered);
    // PF28: a bounty's pull requests and its event chain are two steps, each with its own read time, stalest first.
    // A step's turn is spent when it starts: one cut off by the budget keeps what it stored and stays due behind every
    // other due step, so a bounty that needs more reads than a run has can never hold up the rest. Each step's fixed
    // cost is one list read and each further read is stored, so at 2 reads a run every turn makes progress. The pull
    // request step is done once its list is stored; the compares after it are best effort.
    const stale = now - DETAILS_STALE_MS;
    const closedStale = now - (env.closedStaleMs ?? DETAILS_STALE_MS);
    // PF29: a third step, per open attempt: its head's checks. Due when the head was never read, after the stale bound
    // while pending or unread, and while "none" only if the attempt was active in the last hour (CI starting late).
    const recent = new Date(now - RECENT_ACTIVITY_MS).toISOString();
    const due = await db.prepare(`SELECT id, repository, issue_number, seen_at, issue_state, source, approval, merge_consent, step, at, number, head FROM (
        SELECT id, repository, issue_number, seen_at, issue_state, source, approval, merge_consent, 'pulls' AS step, details_read_at AS at, NULL AS number, NULL AS head FROM bounties WHERE gone_at IS NULL AND details_read_at <= ? AND (issue_state = 'open' OR details_read_at <= ?)
        UNION ALL
        SELECT id, repository, issue_number, seen_at, issue_state, source, approval, merge_consent, 'events' AS step, events_read_at AS at, NULL AS number, NULL AS head FROM bounties WHERE gone_at IS NULL AND events_read_at <= ? AND (issue_state = 'open' OR events_read_at <= ?)
        UNION ALL
        SELECT b.id, b.repository, b.issue_number, b.seen_at, b.issue_state, b.source, b.approval, b.merge_consent, 'checks' AS step, p.checks_read_at AS at, p.number, p.head_sha AS head FROM pull_requests p JOIN bounties b ON b.id = p.bounty_id
          WHERE b.gone_at IS NULL AND p.state = 'open' AND b.issue_state = 'open' AND p.head_sha IS NOT NULL AND (p.checks_sha IS NULL OR p.checks_sha != p.head_sha
            OR (p.checks_read_at <= ? AND (p.checks_state IN ('pending', 'unread') OR (p.checks_state = 'none' AND p.updated_at >= ?)))))
      ORDER BY at, id, step, number`)
      .bind(stale, closedStale, stale, closedStale, stale, recent).all<{ id: string; repository: string; issue_number: number; seen_at: number; issue_state: string; source: string; approval: string | null; merge_consent: number; step: 'pulls' | 'events' | 'checks'; at: number; number: number | null; head: string | null }>();
    const checked = new Map<string, boolean>();
    for (const row of due.results) {
      const spent = github.used;
      let listedTurn: { key: string; value: number } | null = null;
      const mark = (at: number) => row.step === 'checks'
        ? db.prepare('UPDATE pull_requests SET checks_read_at = ? WHERE bounty_id = ? AND number = ?').bind(at, row.id, row.number).run()
        : db.prepare(`UPDATE bounties SET ${row.step === 'pulls' ? 'details_read_at' : 'events_read_at'} = ? WHERE id = ?`).bind(at, row.id).run();
      await mark(row.issue_state === 'open' ? stale : closedStale);
      try {
        if (row.source === 'posted' && row.approval === 'pending') {
          if (row.step === 'pulls') await readApproval(env, github, row.id, row.repository, row.issue_number);
          await mark(now);
          continue;
        }
        // Listed details and landing/payment reads take separate turns within the worker's small request budget.
        if (row.source === 'listed' || row.approval !== null) {
          if (row.step === 'events') {
            const key = `listed_turn_${row.id}`;
            const turn = Number((await getMetas(db, [key])).get(key) ?? 0);
            listedTurn = { key, value: turn };
            await setMeta(db, key, String((turn + 1) % 4));
            if (turn === 0) {
              if (row.source === 'listed') {
                const linked = new Set((await db.prepare('SELECT number FROM pull_requests WHERE bounty_id = ?').bind(row.id).all<{ number: number }>()).results.map(p => p.number));
                await readPullRequests(env, github, row.id, row.repository, linked, 1);
              } else await readEvents(env, github, row.id, row.repository);
            } else if (turn === 1) {
              await readFirstSight(env, github, row.id, row.repository);
              await readSinceWork(env, github, row.id, row.repository);
              await readOnDefault(env, github, row.id, row.repository, row.source === 'listed');
            } else if (turn === 2) await readPaymentComments(env, github, row.id, row.repository, row.issue_number);
            else await readApproval(env, github, row.id, row.repository, row.issue_number);
            await mark(now);
            continue;
          }
          if (row.step === 'checks') { await readChecks(env, github, row.id, row.repository, row.number!, row.head!, now); continue; }
          if (row.step === 'pulls' && row.source === 'listed') {
            const key = `listed_details_${row.id}`;
            if ((await getMetas(db, [key])).get(key) !== 'links') {
              if (!await readListedIssue(env, github, row.id, row.repository, row.issue_number, now)) continue;
              await setMeta(db, key, 'links');
            }
            await readLinkedPulls(env, github, row.id, row.repository, row.issue_number, async () => {
              await setMeta(db, key, 'issue');
              await mark(now);
            });
            await setMeta(db, key, 'issue');
            await readApproval(env, github, row.id, row.repository, row.issue_number);
            await readPaymentComments(env, github, row.id, row.repository, row.issue_number);
            await mark(now);
            continue;
          }
        }
        if (!checked.has(row.id)) checked.set(row.id, !(row.seen_at < completeAt && (row.issue_state === 'open' || await isOwed(db, row.id))) || await readIssueAgain(env, github, row.id, row.repository, row.issue_number, now));
        if (!checked.get(row.id)) continue;
        if (row.step === 'pulls') {
          await readPullRequests(env, github, row.id, row.repository);
          // A list that took a run's last read leaves none for the landing check and the payment comments, the same way every
          // time. It keeps its place, so the next run starts with it and has reads left for them.
          const cut = spent > 0 && github.left === 0;
          if (cut) await mark(row.at);
          await readFirstSight(env, github, row.id, row.repository);
          if (!cut) await mark(now);
          await readSinceWork(env, github, row.id, row.repository);
          await readOnDefault(env, github, row.id, row.repository);
          await readPaymentComments(env, github, row.id, row.repository, row.issue_number);
        } else if (row.step === 'events') {
          await readEvents(env, github, row.id, row.repository);
          await mark(now);
        } else {
          await readChecks(env, github, row.id, row.repository, row.number!, row.head!, now);
        }
      } catch (error) {
        // A step the budget stopped before its first read keeps its place.
        if (error instanceof BudgetSpent && github.used === spent) {
          await mark(row.at);
          if (listedTurn !== null) await setMeta(db, listedTurn.key, String(listedTurn.value));
        }
        throw error;
      }
    }
    await readHeldLanguages(db, github);
    if (searched) await markRead(db, now);
    return { requests: github.used, state: 'done' };
  } catch (error) {
    if (error instanceof BudgetSpent) {
      if (searched) await markRead(db, now);
      return { requests: github.used, state: 'budget-spent' };
    }
    if (error instanceof GitHubUnavailable) {
      await setMeta(db, 'last_error', error.message);
      return { requests: github.used, state: 'github-unavailable', reason: error.message };
    }
    throw error;
  } finally {
    await github.settle();
  }
}

/** read_at says when the list was last read from GitHub; a run that only read details leaves it. */
async function markRead(db: Db, now: number): Promise<void> {
  await db.batch([metaStatement(db, 'read_at', String(now)), metaStatement(db, 'last_error', '')]);
}
