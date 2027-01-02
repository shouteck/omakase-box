// The circle: every active bounty is asked about by name, a batch in one GraphQL question, round and round. It saves what
// changed on the issue, the pull requests and the project. It lists no bounty, records no acceptance and changes no reward
// or payment.
//
// `bounties.mark` says who is in it. NULL: not in it. '': to be read once, whatever GitHub says and whether or not the
// bounty belongs. Otherwise two short digests, `<issue>.<pulls>`, of the last answers that were saved: what GitHub says
// is compared with them, and an unchanged bounty costs no write. A half is written with what it stands for, or after it,
// never before. A bounty with digests that no longer belongs (to-do.ts, WATCHED) leaves.
import { BudgetSpent, type Env, GitHub, GitHubUnavailable, RepositoryUnanswered } from './github.js';
import { readIssueAgain, readPullRequests, readRepository, removeBranchless, savePullRequests } from './refresh.js';
import { ON_GITHUB } from './conditions.js';
import { type Db, getMeta, isAccepted, metaStatement, runAll, type Statement } from './store.js';
import { closedSince, HOUR_MS, WATCHED } from './to-do.js';

/** Bounties in one question. A question that fails halves the next one, down to one bounty; one bounty that fails is passed. */
export const BATCH = 100;
/** Projects not among the batch's that one question also asks about, those read longest ago first. A question of at most
    FEW bounties asks about none, so that no other project can make it fail. */
const OTHER_PROJECTS = 20;
const FEW = 25;
/** One row: the last id done, how many to ask, when the last completed round started and when the present one did. */
export const CIRCLE_KEY = 'circle';
export type Bookmark = { after: string; size: number; round: number; started: number };

interface Member {
  readonly id: string; readonly repository: string; readonly issue_number: number; readonly mark: string; readonly fits: number; readonly there: number;
}
interface Project {
  readonly name: string; readonly read_at: number; readonly language: string | null; readonly languages: string | null; readonly default_branch: string;
}

type Json = Record<string, unknown>;
const object = (value: unknown): Json | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Json : null;

/** A 53-bit digest of a few facts: enough to tell one answer from the next. */
function digest(facts: unknown): string {
  const text = JSON.stringify(facts);
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

// ---- the question -----------------------------------------------------------

const PULLS = 'totalCount nodes{number state isDraft createdAt mergedAt headRefOid author{__typename login ... on User{databaseId} ... on Bot{databaseId}}}';
const PROJECT = 'nameWithOwner isPrivate visibility primaryLanguage{name} languages(first:3,orderBy:{field:SIZE,direction:DESC}){nodes{name}} defaultBranchRef{name}';

/** `repository(owner:,name:)`, each name as a JSON-escaped string. */
const repositoryField = (full: string): string => {
  const slash = full.indexOf('/');
  return `repository(owner:${JSON.stringify(full.slice(0, slash))},name:${JSON.stringify(full.slice(slash + 1))})`;
};

/** `b<n>` asks about the nth bounty, `r<n>` about the nth project. */
export function questionOf(bounties: readonly { id: string; repository: string; issue_number: number }[], projects: readonly string[]): string {
  return `query{${bounties.map((bounty, n) => `b${n}:${repositoryField(bounty.repository)}{nameWithOwner issue(number:${Number(bounty.issue_number)}){state closedAt title lastEditedAt author{login}} pullRequests(baseRefName:${JSON.stringify(`box-bounty/${bounty.id}`)},first:20,orderBy:{field:UPDATED_AT,direction:DESC}){${PULLS}} ref(qualifiedName:${JSON.stringify(`refs/heads/box-bounty/${bounty.id}`)}){name}}`).join(' ')} ${
    projects.map((name, n) => `r${n}:${repositoryField(name)}{${PROJECT}}`).join(' ')}}`;
}

export interface Answered {
  readonly data: Json;
  /** The paths GitHub says are not there, as `alias` or `alias.field`. */
  readonly missing: ReadonlySet<string>;
}
/** The answer's data, or null when it holds none. */
export function answeredOf(json: unknown): Answered | null {
  const data = object(object(json)?.['data']);
  if (data === null) return null;
  const errors = object(json)?.['errors'];
  const missing = new Set((Array.isArray(errors) ? errors : []).flatMap(error =>
    object(error)?.['type'] === 'NOT_FOUND' && Array.isArray(object(error)!['path']) ? [(object(error)!['path'] as unknown[]).join('.')] : []));
  return { data, missing };
}

export type ProjectSaid = 'gone' | 'unanswered' | { readonly language: string | null; readonly languages: string | null; readonly default_branch: string };

/** What the answer says of one project: gone or no longer public, its facts, or nothing. */
export function projectSaid(answer: Answered, alias: string): ProjectSaid {
  const said = answer.data[alias];
  if (said === null) return answer.missing.has(alias) ? 'gone' : 'unanswered';
  const project = object(said);
  if (project === null) return 'unanswered';
  if (project['isPrivate'] === true || (typeof project['visibility'] === 'string' && project['visibility'] !== 'PUBLIC')) return 'gone';
  if (project['isPrivate'] !== false || project['visibility'] !== 'PUBLIC') return 'unanswered';
  const language = object(project['primaryLanguage'])?.['name'];
  const nodes = object(project['languages'])?.['nodes'];
  const branch = object(project['defaultBranchRef'])?.['name'];
  return {
    language: typeof language === 'string' ? language : null,
    languages: Array.isArray(nodes) ? JSON.stringify(nodes.flatMap(node => typeof object(node)?.['name'] === 'string' ? [object(node)!['name']] : [])) : null,
    default_branch: typeof branch === 'string' ? branch : 'main'
  };
}

export interface BountySaid {
  /** Null: GitHub says the issue is not there. */
  readonly issue: string | null;
  /** The issue is open and GitHub names no bounty branch: nobody can solve it. Not part of the mark. */
  readonly branchGone: boolean;
  readonly pulls: string;
  readonly total: number;
  readonly nodes: readonly Json[];
}
/** What the answer says of one bounty, or null when a part is missing. */
export function bountySaid(answer: Answered, alias: string): BountySaid | null {
  const said = object(answer.data[alias]);
  if (said === null) return null;
  const list = object(said['pullRequests']);
  const total = list?.['totalCount'];
  const nodes = list?.['nodes'];
  if (typeof total !== 'number' || !Array.isArray(nodes) || nodes.some(node => object(node) === null)) return null;
  const sorted = (nodes as Json[]).sort((a, b) => Number(a['number']) - Number(b['number']));
  const pulls = digest([total, sorted.map(node => {
    const author = object(node['author']);
    return [node['number'], node['state'], node['isDraft'], node['createdAt'], node['mergedAt'], node['headRefOid'], author?.['__typename'], author?.['login'], author?.['databaseId']];
  })]);
  const issue = object(said['issue']);
  if (issue === null) return said['issue'] === null && answer.missing.has(`${alias}.issue`) ? { issue: null, branchGone: false, pulls, total, nodes: sorted } : null;
  return {
    issue: digest([said['nameWithOwner'], issue['state'], issue['closedAt'], issue['title'], issue['lastEditedAt'], object(issue['author'])?.['login']]),
    branchGone: issue['state'] === 'OPEN' && said['ref'] === null,
    pulls, total, nodes: sorted
  };
}

/** One pull request in the shape of GitHub's REST list: a bot's login ends in `[bot]` there. GraphQL answers no author for
    a deleted account (REST names the user `ghost`): it gets no user, so it is passed over and what is saved of it stays. */
export function restShape(node: Json): Json {
  const author = object(node['author']);
  return {
    number: node['number'], state: node['state'] === 'OPEN' ? 'open' : 'closed', created_at: node['createdAt'], merged_at: node['mergedAt'], draft: node['isDraft'],
    head: { sha: node['headRefOid'] },
    ...(author === null ? {} : { user: { login: author['__typename'] === 'Bot' ? `${String(author['login'])}[bot]` : author['login'], id: author['databaseId'] } })
  };
}

// ---- one run -----------------------------------------------------------------

const bookmarkOf = (held: string | null, now: number): Bookmark => held === null ? { after: '', size: BATCH, round: 0, started: now } : JSON.parse(held) as Bookmark;

/** The next `size` bounties of the circle after `after`, filled from the start of the order when fewer are left. */
export const MEMBERS = (from: '>' | '<='): string => `SELECT b.id, b.repository, b.issue_number, b.mark, ${WATCHED} AS fits, ${ON_GITHUB} AS there
  FROM bounties b INDEXED BY bounties_circle WHERE b.mark IS NOT NULL AND b.id ${from} ? ORDER BY b.id LIMIT ?`;

async function membersAfter(db: Db, after: string, size: number, now: number): Promise<{ members: Member[]; ahead: number }> {
  const ask = async (from: '>' | '<=', limit: number): Promise<readonly Member[]> =>
    (await db.prepare(MEMBERS(from)).bind(closedSince(now), after, limit).all<Member>()).results;
  const ahead = await ask('>', size);
  const behind = ahead.length < size && after !== '' ? await ask('<=', size - ahead.length) : [];
  return { members: [...ahead, ...behind], ahead: ahead.length };
}

async function projectsOf(db: Db, names: readonly string[], withOthers: boolean, now: number): Promise<{ batch: readonly Project[]; others: readonly Project[] }> {
  const asked = JSON.stringify(names);
  const columns = 'name, read_at, language, languages, default_branch';
  const [batch, others] = await Promise.all([
    db.prepare(`SELECT ${columns} FROM repositories WHERE name IN (SELECT value FROM json_each(?))`).bind(asked).all<Project>(),
    db.prepare(`SELECT ${columns} FROM repositories WHERE read_at <= ? AND name NOT IN (SELECT value FROM json_each(?)) ORDER BY read_at LIMIT ?`)
      .bind(now - HOUR_MS, asked, withOthers ? OTHER_PROJECTS : 0).all<Project>()
  ]);
  return { batch: batch.results, others: others.results };
}

/** An unchanged project is written once an hour, for `read_at`. */
function projectStatements(db: Db, held: Project, said: Exclude<ProjectSaid, string>, now: number): Statement[] {
  if (held.language === said.language && held.languages === said.languages && held.default_branch === said.default_branch && now - held.read_at <= HOUR_MS) return [];
  return [db.prepare('UPDATE repositories SET language = ?, languages = ?, default_branch = ?, read_at = CASE WHEN read_at < ? THEN ? ELSE read_at END WHERE name = ?')
    .bind(said.language, said.languages, said.default_branch, now - HOUR_MS, now, held.name)];
}

/** Whether this run asks about it: there is an issue to ask for, and it belongs or is still to be read once. */
const asks = (member: Member): boolean => member.there === 1 && (member.fits === 1 || member.mark === '');

/** Only over the mark this run read: one a call blanked meanwhile stays blank, and one taken out stays out. A bounty that
    does not belong once what was read is saved leaves. */
const markStatement = (db: Db, id: string, held: string, mark: string, now: number): Statement =>
  db.prepare(`UPDATE bounties AS b SET mark = CASE WHEN ${WATCHED} THEN ? END WHERE b.id = ? AND b.mark = ?`).bind(closedSince(now), mark, id, held);

/** Whether the budget still has the read this bounty needs first. False: it is not started, and the next run starts with it. */
async function readBounty(env: Env, github: GitHub, member: Member, said: BountySaid, now: number): Promise<boolean> {
  const [issue = '', pulls = ''] = member.mark.split('.');
  // One that does not belong is read this once: an issue that is gone removes nothing, and the mark stays blank until the
  // whole read is saved.
  const fits = member.fits === 1;
  const issueChanged = said.issue === null ? fits : said.issue !== issue;
  const pullsChanged = said.pulls !== pulls;
  // A branch that is gone stays gone, so its bounty leaves the site; a closed or an accepted one has no more use for it.
  if (fits && said.branchGone && !await isAccepted(env.DB, member.id)) {
    if (github.left < 2) return false;
    if (await removeBranchless(env, github, member.id, member.repository, member.issue_number, now)) return true;
  }
  if (!issueChanged && !pullsChanged) return true;
  if ((issueChanged || said.total > said.nodes.length) && github.left < 1) return false;
  let saved = issue;
  let held = member.mark;
  if (issueChanged) {
    const read = await readIssueAgain(env, github, member.id, member.repository, member.issue_number, now, fits);
    if (read === 'unanswered' || (fits && (read !== 'read' || said.issue === null))) return true;
    saved = said.issue ?? '';
    if (fits) {
      await markStatement(env.DB, member.id, held, `${saved}.${pulls}`, now).run();
      held = `${saved}.${pulls}`;
    }
  }
  if (!pullsChanged) return true;
  const mark = [markStatement(env.DB, member.id, held, `${saved}.${said.pulls}`, now)];
  if (said.total <= said.nodes.length) await savePullRequests(env, member.id, said.nodes.map(restShape), mark);
  else await readPullRequests(env, github, member.id, member.repository, mark);
  return true;
}

/** A read that got no answer leaves what is held; the others still go on. Anything else ends the run. */
const passedOver = (error: unknown): void => {
  if (error instanceof RepositoryUnanswered || (error instanceof GitHubUnavailable && !error.endsRun)) return;
  throw error;
};

/** The site's read time and no error: the last question was answered. */
const answered = (db: Db, now: number): Statement[] =>
  [metaStatement(db, 'read_at', String(now)), db.prepare("UPDATE meta SET value = '' WHERE key = 'last_error' AND value != ''")];

/** The bookmark past the bounty a question of one asked about, so that one it always fails on does not hold the circle.
    The round in progress does not count as a read of the projects. */
function passedBy(mark: Bookmark, members: readonly Member[], ahead: number, now: number): Bookmark {
  const last = members.at(-1);
  if (last === undefined) return mark;
  // A new round starts here when the end of the order is passed, and counts unless what is passed by belongs to it.
  return { ...mark, after: last.id, round: 0, started: ahead < mark.size && members.length === ahead ? now : 0 };
}

/** One question and what follows from its answer. */
export async function circle(env: Env, github: GitHub, now: number): Promise<void> {
  const db = env.DB;
  const mark = bookmarkOf(await getMeta(db, CIRCLE_KEY), now);
  const { members, ahead } = await membersAfter(db, mark.after, mark.size, now);
  const left = members.filter(member => !asks(member)).map(member => member.id);
  if (left.length > 0) await db.prepare('UPDATE bounties SET mark = NULL WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(left)).run();
  const asked = members.filter(asks);
  const names = [...new Map(asked.map(member => [member.repository.toLowerCase(), member.repository])).values()];
  const { batch, others } = await projectsOf(db, names, mark.size > FEW || asked.length === 0, now);
  const projects = [...names, ...others.map(project => project.name)];
  // With nothing to ask, nothing is out of date.
  if (asked.length + projects.length === 0) return void await db.batch(answered(db, now));

  let answer: Answered | null;
  try {
    const { json } = await github.graphql(questionOf(asked, projects));
    answer = answeredOf(json);
    if (answer === null) throw new GitHubUnavailable('GitHub sent an answer that could not be read');
  } catch (error) {
    if (error instanceof GitHubUnavailable && !error.endsRun) {
      const next = mark.size > 1 ? { ...mark, size: Math.floor(mark.size / 2) } : passedBy(mark, members, ahead, now);
      await metaStatement(db, CIRCLE_KEY, JSON.stringify(next)).run();
    }
    throw error;
  }

  // The private rule first: a project GitHub says is gone or private is confirmed, and purged, before anything else is read.
  const held = new Map([...batch, ...others].map(project => [project.name.toLowerCase(), project]));
  const said = new Map(projects.map((name, n) => [name.toLowerCase(), projectSaid(answer, `r${n}`)]));
  const confirmed = new Set<string>();
  /** Projects GitHub said are gone or private that this run could not confirm. */
  const unconfirmed = new Set([...said].flatMap(([name, project]) => project === 'gone' ? [name] : []));
  const writes: Statement[] = [];
  let ended: unknown;
  let done = 0;
  try {
    for (const [name, project] of said) {
      if (project === 'gone' && github.left > 0) {
        confirmed.add(name);
        try {
          await readRepository(env, github, held.get(name)?.name ?? name, now);
          unconfirmed.delete(name);
        } catch (error) {
          passedOver(error);
        }
      } else if (typeof project === 'object' && held.has(name)) writes.push(...projectStatements(db, held.get(name)!, project, now));
      // One not among the batch's that got no clear answer goes to the back, so that it cannot keep others from being asked.
      else if (project === 'unanswered' && others.some(other => other.name.toLowerCase() === name)) writes.push(db.prepare('UPDATE repositories SET read_at = ? WHERE name = ?').bind(now, held.get(name)!.name));
    }
    await runAll(db, writes);
    for (const member of members) {
      const name = member.repository.toLowerCase();
      if (asks(member)) {
        // A bounty of a project not yet confirmed waits its turn.
        if (said.get(name) === 'gone' && !confirmed.has(name)) throw new BudgetSpent();
        let started = true;
        const bounty = typeof said.get(name) === 'object' ? bountySaid(answer, `b${asked.indexOf(member)}`) : null;
        if (bounty !== null) {
          try {
            started = await readBounty(env, github, member, bounty, now);
          } catch (error) {
            // Started: passed over, whether the run goes on or ends here.
            if (!(error instanceof GitHubUnavailable) || error.endsRun) done += 1;
            passedOver(error);
          }
        }
        // The budget ended before this one: the next run starts with it.
        if (!started) throw new BudgetSpent();
      }
      done += 1;
    }
  } catch (error) {
    // The budget, or a limit that ends the run: the bounty it stopped in was started, and comes again next round.
    ended = error;
  }

  // The end of the order is passed when every bounty that was ahead is done, and there was none beyond them.
  const passed = ahead < mark.size && done >= ahead && (done > 0 || members.length === 0);
  const next: Bookmark = {
    after: done === 0 ? mark.after : members[done - 1]!.id, size: Math.min(BATCH, mark.size * 2),
    round: passed ? mark.started : mark.round, started: passed ? now : mark.started
  };
  // The pages take a completed round as a read of a project (query.ts): one with a project left unconfirmed does not count.
  if (unconfirmed.size > 0) Object.assign(next, { round: 0, started: passed && done <= ahead ? now : 0 });
  await db.batch([metaStatement(db, CIRCLE_KEY, JSON.stringify(next)), ...answered(db, now)]);
  if (ended !== undefined) throw ended;
}
