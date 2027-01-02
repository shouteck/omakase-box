// The board's reads, shared by the pages' API and the machine interface: the
// filters, the private rule at render, and what a state or a history line says.
import { type Env, GitHub, GitHubUnavailable, BudgetSpent } from './github.js';
import { type BountyPayment, emptyPayment, landedOf, loadPayments, paymentOf } from './payments.js';
import { CIRCLE_KEY, type Bookmark } from './circle.js';
import { readRepository, unlisted } from './refresh.js';
import { type Db, getMeta, IS_OPEN, KEPT, ON_GITHUB, SHOWN_STATE, SOLUTION, SOLVER_SAID, UNSETTLED_WHERE } from './store.js';

const MAX_QUERY = 100;
const RENDER_RECHECK_MS = 5 * 60000;
export const DAY = 86400000;

/** PF72: the repository's languages as the board shows them: the held list, or the main language alone when none is held. */
export function languagesOf(language: string | null, held: string | null | undefined): string[] {
  if (held) {
    try {
      const names = JSON.parse(held) as unknown;
      if (Array.isArray(names)) return names.filter((name): name is string => typeof name === 'string');
    } catch { /* a held value that is not a list is treated as none */ }
  }
  return language ? [language] : [];
}

/** PF72: the first line of the task as plain text: markdown marks removed, at most 140 characters, cut at a word with "…".
 *  Null when there is none, or when it is the title. */
export function summaryOf(task: string, title: string): string | null {
  const line = task.split('\n').map(part => part.trim()).find(part => /[\p{L}\p{N}]/u.test(part) && !part.startsWith('```'));
  if (line === undefined) return null;
  const text = line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/^#{1,6}\s+/, '').replace(/^>\s*/, '').replace(/^[-*+]\s+/, '').replace(/^\d+[.)]\s+/, '')
    .replace(/`([^`]*)`/g, '$1').replace(/\*\*|__|~~/g, '').replace(/(^|\s)[*_]+|[*_]+(?=\s|$)/g, '$1')
    .replace(/\s+/g, ' ').trim();
  if (text === '' || text === title.trim()) return null;
  if ([...text].length <= 140) return text;
  const cut = [...text].slice(0, 139).join('');
  const at = cut.lastIndexOf(' ');
  return (at > 0 ? cut.slice(0, at) : cut).replace(/[\s.,;:]+$/, '') + '…';
}

/** How old the facts are, and why, in the words the page shows. */
export async function freshness(env: Env): Promise<{ read_at: string | null; stale: string | null; sample?: true }> {
  const at = await getMeta(env.DB, 'read_at');
  const error = await getMeta(env.DB, 'last_error');
  return { read_at: at === null ? null : new Date(Number(at)).toISOString(), stale: error === null || error === '' ? null : error, ...(env.SAMPLE ? { sample: true as const } : {}) };
}

const SORTS = ['newest', 'reward'];
const WHOLE = /^\d{1,9}$/;

/** Open, as listed: what every list starts from. */
export { UNSETTLED_WHERE };
/** PF73: an accepted bounty is not open: the owner chose its solution (acceptance), until it is paid. */
export const OPEN_WHERE = [`b.issue_state = 'open'`, `NOT EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = b.id)`, ...UNSETTLED_WHERE];
export const OPEN_COUNT = `(SELECT COUNT(*) FROM pull_requests p WHERE p.bounty_id = b.id AND ${IS_OPEN})`;
export const FROM_LISTED = `FROM bounties b JOIN repositories r ON r.name = b.repository AND ${ON_GITHUB}`;

/** S8: completed is accepted, or settled (a provider's paid or disputed, or the solver's "I got paid"). Disjoint from OPEN_WHERE. */
export const COMPLETED_WHERE = [`(EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = b.id) OR NOT (${UNSETTLED_WHERE.join(' AND ')}))`];
/** S8: when it completed: the acceptance, else the paid record's time. */
export const COMPLETED_AT = `COALESCE((SELECT a.accepted_at FROM acceptances a WHERE a.bounty_id = b.id),
  (SELECT MAX(k.at) FROM paid_clicks k WHERE k.bounty_id = b.id AND ${SOLVER_SAID('k')}),
  (SELECT strftime('%Y-%m-%dT%H:%M:%fZ', MAX(c.at) / 1000.0, 'unixepoch') FROM charges c WHERE c.bounty_id = b.id AND c.state IN ('paid', 'disputed')),
  b.created_at)`;

/** S8: the solver a completed row shows. The payee the payment facts name; with no payment facts (no reward), the one author when there is exactly one. */
export function solverOf(input: BountyPayment, payment: ReturnType<typeof paymentOf>): string | null {
  if (payment.owed !== null) return payment.owed.to;
  return landedOf(input)[0]?.author ?? null;
}

/** S8: the facts the side card's words read, and nothing else: the state, who is owed, the record, and the solver's word. */
export function chipFactsOf(payment: ReturnType<typeof paymentOf>) {
  return {
    state: payment.state,
    owed: payment.owed === null ? null : { to: payment.owed.to },
    recorded_paid: payment.recorded_paid === null ? null : { source: payment.recorded_paid.source, at: payment.recorded_paid.at },
    solver_says: payment.solver_says === null ? null : { word: payment.solver_says.word, by: payment.solver_says.by }
  };
}

/** S8: the payment facts of some bounties, read for those ids only; a bounty with no payment fact has the empty one. */
export async function paymentsOf(db: Db, rows: readonly { id: string; title: string; repository: string; amount: number; poster: string; poster_id?: number | null }[]): Promise<Map<string, { input: BountyPayment; payment: ReturnType<typeof paymentOf> }>> {
  const ids = rows.map(row => row.id);
  const loaded = ids.length === 0 ? [] : await loadPayments(db, 'b.id IN (SELECT value FROM json_each(?))', JSON.stringify(ids));
  return new Map(rows.map(row => {
    const input = loaded.find(entry => entry.id === row.id) ?? emptyPayment(row);
    return [row.id, { input, payment: paymentOf(input) }];
  }));
}

export type Filter = { where: string[]; values: (string | number)[] };

/** The filters both lists share, or the words of what is wrong with one. `wholes` names the numeric inputs this list takes. */
export function filterOf(q: URLSearchParams, wholes: readonly string[]): Filter | { error: string } {
  const sort = q.get('sort');
  if (sort && !SORTS.includes(sort)) return { error: `sort: "${sort.slice(0, 40)}" is not allowed. Next: one of ${SORTS.join(', ')}.` };
  for (const name of wholes) {
    const value = q.get(name);
    if (value && !WHOLE.test(value)) return { error: `${name}: must be a whole number. Next: remove it or give a number.` };
  }
  const query = q.get('query') ?? '';
  if (query.length > MAX_QUERY) return { error: `query: at most ${MAX_QUERY} characters. Next: shorten it.` };

  const where = [...OPEN_WHERE];
  const values: (string | number)[] = [];
  const add = (sql: string, ...bound: (string | number)[]) => { where.push(sql); values.push(...bound); };
  if (q.get('language')) add('r.language = ? COLLATE NOCASE', q.get('language')!);
  if (q.get('repository')) add('b.repository = ?', q.get('repository')!);
  if (q.get('min_reward')) add('b.amount >= ?', Number(q.get('min_reward')));
  if (query) {
    const like = `%${query.replace(/[\\%_]/g, c => `\\${c}`)}%`;
    add(`(b.title LIKE ? ESCAPE '\\' OR b.repository LIKE ? ESCAPE '\\')`, like, like);
  }
  return { where, values };
}

export type BountyRow = { mark?: string | null; id: string; repository: string; issue_number: number; title: string; task: string; poster: string; issue_state: string; languages?: string | null; closed_at: string | null; amount: number; created_at: string; work_commit: string; language: string | null; read_at: number };
/** `state`: open or closed. */
export type PullRow = { number: number; author: string; state: string; opened_at: string };

export type AcceptedRow = { pull_number: number; commit_sha: string; accepted_at: string; author: string | null };
export type BountyState = 'accepted' | 'open' | 'solutions-waiting' | 'closed-none';

/** PF73: an accepted bounty is `accepted` before any other state. */
export function stateOf(issueState: string, pulls: readonly Pick<PullRow, 'state'>[], accepted: Pick<AcceptedRow, 'pull_number'> | null = null): BountyState {
  if (accepted !== null) return 'accepted';
  if (issueState === 'closed') return 'closed-none';
  return pulls.some(pull => pull.state === 'open') ? 'solutions-waiting' : 'open';
}

export type BountyFacts = { row: BountyRow; pulls: readonly PullRow[]; accepted: AcceptedRow | null };

/** The accepted solution, with its author as GitHub recorded them, or null. */
export async function acceptedFact(db: Db, id: string): Promise<AcceptedRow | null> {
  return await db.prepare(`SELECT a.pull_number, a.commit_sha, a.accepted_at, p.author FROM acceptances a
    LEFT JOIN pull_requests p ON p.bounty_id = a.bounty_id AND p.number = a.pull_number WHERE a.bounty_id = ?`).bind(id).first<AcceptedRow>() ?? null;
}

/** When the circle's last completed round started, for a bounty in the circle: its project was asked about since then. */
async function roundOf(db: Db, mark: string | null | undefined): Promise<number> {
  const held = mark === null || mark === undefined ? null : await getMeta(db, CIRCLE_KEY);
  return held === null ? 0 : (JSON.parse(held) as Bookmark).round;
}

/**
 * KA1: a bounty no longer on GitHub that stays for its payment (KEPT), or null. Its title, task and repository are empty in
 * the store, so nothing of a private repository can be shown.
 */
export async function readKept(env: Env, id: string): Promise<BountyFacts | null> {
  const row = await env.DB.prepare(`SELECT b.*, NULL AS language, NULL AS languages, 0 AS read_at FROM bounties b WHERE b.id = ? AND b.gone_at IS NOT NULL AND ${KEPT}`).bind(id).first<BountyRow>();
  return row === null ? null : { row, pulls: [], accepted: await acceptedFact(env.DB, id) };
}

/** One bounty, or null when the board may not say anything about it. */
export async function readBounty(env: Env, id: string, now: number): Promise<BountyFacts | null> {
  if (!/^bt-[a-f\d]{12}$/.test(id)) return null;
  const select = `SELECT b.*, r.language, r.languages, r.read_at ${FROM_LISTED} WHERE b.id = ?`;
  const row = await env.DB.prepare(select).bind(id).first<BountyRow>();
  // PF9b: a repository the board never lists is not shown, even before the next run removes it.
  if (row === null || unlisted(env, row.repository)) return null;
  // The private rule at render: an old read is read again before anything is sent.
  if (now - row.read_at > RENDER_RECHECK_MS && now - await roundOf(env.DB, row.mark) > RENDER_RECHECK_MS) {
    try {
      if (!await readRepository(env, new GitHub(env, false), row.repository, now)) return null;
    } catch (error) {
      // GitHub cannot say; the answer shows what was read, and says when.
      if (!(error instanceof GitHubUnavailable || error instanceof BudgetSpent)) throw error;
    }
  }
  const pulls = (await env.DB.prepare(`SELECT p.number, p.author, ${SHOWN_STATE} AS state, p.opened_at FROM pull_requests p WHERE p.bounty_id = ? AND ${SOLUTION} ORDER BY p.number`).bind(id).all<PullRow>()).results;
  const accepted = await acceptedFact(env.DB, id);
  return { row, pulls, accepted };
}
