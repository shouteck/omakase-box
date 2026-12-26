// The board's reads, shared by the pages' API and the machine interface: the
// filters, the private rule at render, and what a state or a history line says.
import { type Env, GitHub, GitHubUnavailable, BudgetSpent } from './github.js';
import { type BountyPayment, emptyPayment, landedOf, landedWhere, loadPayments, ownersMatching, OWNER_RECORD_FILTERS, paymentOf } from './payments.js';
import { readRepository, unlisted } from './refresh.js';
import { type Db, getMeta, REWARD_CHANGED } from './store.js';

const MAX_QUERY = 100;
const RENDER_RECHECK_MS = 5 * 60000;
const HISTORY_MAX = 50;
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

const ENUMS: Record<string, readonly string[]> = {
  solutions: ['none', 'some'],
  approved_by: ['owner-this-bounty', 'owner-standing-rule'],
  owner_record: Object.keys(OWNER_RECORD_FILTERS),
  sort: ['newest', 'reward']
};
const WHOLE = /^\d{1,9}$/;

/** Open and unmerged, as listed: what every list starts from. */
export const UNSETTLED_WHERE = [`NOT EXISTS (SELECT 1 FROM charges c WHERE c.bounty_id = b.id AND c.state = 'paid')`,
  `NOT EXISTS (SELECT 1 FROM (SELECT at, withdrawn, 0 AS by_click FROM events WHERE bounty_id = b.id AND type = 'paid'
    UNION ALL SELECT at, withdrawn, 1 AS by_click FROM paid_clicks WHERE bounty_id = b.id ORDER BY at DESC, by_click DESC LIMIT 1) WHERE withdrawn = 0)`];
/** PF73: an accepted bounty is not open: the owner chose its solution (acceptance), until it is unaccepted or paid. */
export const OPEN_WHERE = [`b.issue_state = 'open'`, `b.approval IS NOT 'pending'`, `NOT EXISTS (SELECT 1 FROM pull_requests m WHERE m.bounty_id = b.id AND m.state = 'merged')`, `NOT EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = b.id)`, ...UNSETTLED_WHERE];
export const OPEN_COUNT = `(SELECT COUNT(*) FROM pull_requests p WHERE p.bounty_id = b.id AND p.state = 'open')`;
export const FROM_LISTED = 'FROM bounties b JOIN repositories r ON r.name = b.repository';

/**
 * S8: completed is accepted, or settled (a provider's paid, or the owner's record), or has a merged solution that counts. Never pending.
 * A listed bounty is completed by an accepted solution or a settled payment only: until the owner accepts one, its merge does not say who is owed.
 * Disjoint from OPEN_WHERE.
 */
export const COMPLETED_WHERE = [`b.approval IS NOT 'pending'`,
  `(EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = b.id) OR NOT (${UNSETTLED_WHERE.join(' AND ')}) OR (b.source <> 'listed' AND EXISTS (SELECT 1 FROM pull_requests m WHERE m.bounty_id = b.id AND ${landedWhere('m', 'counts')})))`];
/** S8: when it completed: the acceptance, else the first merge that counts, else the paid record's time. */
export const COMPLETED_AT = `COALESCE((SELECT a.accepted_at FROM acceptances a WHERE a.bounty_id = b.id),
  (SELECT MIN(m.merged_at) FROM pull_requests m WHERE m.bounty_id = b.id AND ${landedWhere('m', 'counts')}),
  (SELECT MAX(k.at) FROM paid_clicks k WHERE k.bounty_id = b.id AND k.withdrawn = 0),
  (SELECT MAX(e.at) FROM events e WHERE e.bounty_id = b.id AND e.type = 'paid' AND e.withdrawn = 0),
  (SELECT strftime('%Y-%m-%dT%H:%M:%fZ', MAX(c.at) / 1000.0, 'unixepoch') FROM charges c WHERE c.bounty_id = b.id AND c.state = 'paid'),
  b.created_at)`;

/** S8: the solver a completed row shows. The payee the payment facts name; none while the owner still chooses between several; with no payment facts (no reward), the one author when there is exactly one. */
export function solverOf(input: BountyPayment, payment: ReturnType<typeof paymentOf>): string | null {
  if (payment.owed !== null) return payment.owed.to;
  const authors = [...new Set(landedOf(input).map(pull => pull.author))];
  return authors.length === 1 ? authors[0]! : null;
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
export async function paymentsOf(db: Db, rows: readonly { id: string; title: string; repository: string; amount: number; poster: string; poster_id?: number | null; source?: string }[]): Promise<Map<string, { input: BountyPayment; payment: ReturnType<typeof paymentOf> }>> {
  const ids = rows.map(row => row.id);
  const loaded = ids.length === 0 ? [] : await loadPayments(db, 'b.id IN (SELECT value FROM json_each(?))', JSON.stringify(ids));
  return new Map(rows.map(row => {
    const input = loaded.find(entry => entry.id === row.id) ?? emptyPayment(row);
    return [row.id, { input, payment: paymentOf(input) }];
  }));
}

export type Filter = { where: string[]; values: (string | number)[] };

/** The filters both lists share, or the words of what is wrong with one. `wholes` names the numeric inputs this list takes. */
export function filterOf(q: URLSearchParams, now: number, wholes: readonly string[]): Filter | { error: string } {
  for (const [name, allowed] of Object.entries(ENUMS)) {
    const value = q.get(name);
    if (value && !allowed.includes(value)) return { error: `${name}: "${value.slice(0, 40)}" is not allowed. Next: one of ${allowed.join(', ')}.` };
  }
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
  if (q.get('max_age_days')) add('b.created_at >= ?', new Date(now - Number(q.get('max_age_days')) * DAY).toISOString());
  if (q.get('approved_by')) add('b.approved_by = ?', q.get('approved_by')!);
  if (q.get('solutions') === 'none') where.push(`${OPEN_COUNT} = 0`);
  if (q.get('solutions') === 'some') where.push(`${OPEN_COUNT} > 0`);
  if (query) {
    const like = `%${query.replace(/[\\%_]/g, c => `\\${c}`)}%`;
    add(`(b.title LIKE ? ESCAPE '\\' OR b.repository LIKE ? ESCAPE '\\')`, like, like);
  }
  return { where, values };
}

/** The one filter that needs the counts: they are worked out on read, so it runs after filterOf. */
export async function addOwnerRecord(db: Db, q: URLSearchParams, filter: Filter, now: number): Promise<void> {
  const asked = q.get('owner_record');
  if (!asked) return;
  const { logins, negate } = await ownersMatching(db, asked, now);
  filter.where.push(`LOWER(b.poster) ${negate ? 'NOT ' : ''}IN (SELECT value FROM json_each(?))`);
  filter.values.push(JSON.stringify(logins));
}

export type BountyRow = { id: string; changed?: number | null; repository: string; issue_number: number; title: string; task: string; poster: string; issue_state: string; languages?: string | null; closed_at: string | null; amount: number; created_at: string; work_commit: string; approved_by: string | null; language: string | null; default_branch: string; read_at: number; source?: string; issue_author?: string | null; listed_by?: string | null ; approval?: string | null; approval_proof?: string | null };
export type PullRow = { number: number; author: string; state: string; opened_at: string; merged_at: string | null; head_sha?: string | null; checks_state?: string | null; checks_sha?: string | null; checks_read_at?: number };
/** PF29: what GitHub's checks said, for the current head only; null when this head is not read yet. */
export const checksFact = (pull: Pick<PullRow, 'head_sha' | 'checks_state' | 'checks_sha' | 'checks_read_at'>): { state: string; head: string; read_at: string } | null =>
  typeof pull.head_sha === 'string' && pull.checks_sha === pull.head_sha && typeof pull.checks_state === 'string' ? { state: pull.checks_state, head: pull.head_sha, read_at: new Date(pull.checks_read_at ?? 0).toISOString() } : null;
type EventRow = { at: string; type: string; pull_request: number | null; amount: number | null; withdrawn: number | null; kind: string | null };
export type Line = { at: string; event: string; source: 'github' | 'project-record' };

/** The shared memory's events, and GitHub's facts for whatever they do not cover. */
export function historyOf(b: Pick<BountyRow, 'created_at' | 'issue_state' | 'closed_at'>, pulls: readonly PullRow[], events: readonly EventRow[], accepted: AcceptedRow | null = null): Line[] {
  const lines: Line[] = [];
  if (accepted !== null) lines.push({ at: accepted.accepted_at, event: `accepted: pull request #${accepted.pull_number}`, source: 'github' });
  const has = (type: string) => events.some(event => event.type === type);
  for (const event of events) {
    const source = 'project-record' as const;
    if (event.type === 'posted') lines.push({ at: event.at, event: 'posted', source });
    else if (event.type === 'solution') lines.push({ at: event.at, event: event.pull_request === null ? 'solution collected' : `solution collected: pull request #${event.pull_request}`, source });
    else if (event.type === 'merged') lines.push({ at: event.at, event: 'merged', source });
    else if (event.type === 'closed') lines.push({ at: event.at, event: event.kind === null ? 'closed' : `closed: ${event.kind}`, source });
    else if (event.type === 'paid') lines.push({ at: event.at, event: event.withdrawn ? `paid record withdrawn (the owner's word)` : `recorded paid${event.amount === null ? '' : `: $${event.amount}`} (the owner's word)`, source });
  }
  if (!has('posted')) lines.push({ at: b.created_at, event: 'posted', source: 'github' });
  for (const pull of pulls) {
    if (!events.some(event => event.type === 'solution' && event.pull_request === pull.number)) lines.push({ at: pull.opened_at, event: `solution: pull request #${pull.number}`, source: 'github' });
    if (pull.merged_at !== null) lines.push({ at: pull.merged_at, event: `merged: pull request #${pull.number}`, source: 'github' });
  }
  if (b.issue_state === 'closed' && b.closed_at !== null && !has('closed') && !pulls.some(pull => pull.merged_at !== null) && accepted === null) lines.push({ at: b.closed_at, event: 'closed without a merge', source: 'github' });
  return lines.sort((x, y) => Date.parse(x.at) - Date.parse(y.at)).slice(-HISTORY_MAX);
}

export type AcceptedRow = { pull_number: number; commit_sha: string; accepted_at: string; author: string | null };
export type BountyState = 'accepted' | 'open' | 'solutions-waiting' | 'merged' | 'merged-more-than-one' | 'closed-none';

/** PF73: an accepted bounty is `accepted` before any merged or closed state. A bounty with one merge and no acceptance is `merged`. */
export function stateOf(issueState: string, pulls: readonly Pick<PullRow, 'state'>[], accepted: Pick<AcceptedRow, 'pull_number'> | null = null): BountyState {
  if (accepted !== null) return 'accepted';
  const merged = pulls.filter(pull => pull.state === 'merged').length;
  if (merged > 1) return 'merged-more-than-one';
  if (merged === 1) return 'merged';
  if (issueState === 'closed') return 'closed-none';
  return pulls.some(pull => pull.state === 'open') ? 'solutions-waiting' : 'open';
}

export type BountyFacts = { row: BountyRow; pulls: readonly PullRow[]; history: Line[]; accepted: AcceptedRow | null };

/** The accepted solution, with its author as GitHub recorded them, or null. */
export async function acceptedFact(db: Db, id: string): Promise<AcceptedRow | null> {
  return await db.prepare(`SELECT a.pull_number, a.commit_sha, a.accepted_at, p.author FROM acceptances a
    LEFT JOIN pull_requests p ON p.bounty_id = a.bounty_id AND p.number = a.pull_number WHERE a.bounty_id = ?`).bind(id).first<AcceptedRow>() ?? null;
}

/** One bounty, or null when the board may not say anything about it. */
export async function readBounty(env: Env, id: string, now: number): Promise<BountyFacts | null> {
  if (!/^bt-[a-f\d]{12}$/.test(id)) return null;
  const select = `SELECT b.*, ${REWARD_CHANGED} AS changed, r.language, r.languages, r.default_branch, r.read_at FROM bounties b JOIN repositories r ON r.name = b.repository WHERE b.id = ?`;
  const row = await env.DB.prepare(select).bind(id).first<BountyRow>();
  // PF9b: a repository the board never lists is not shown, even before the next run removes it.
  if (row === null || unlisted(env, row.repository)) return null;
  // The private rule at render: an old read is read again before anything is sent.
  if (now - row.read_at > RENDER_RECHECK_MS) {
    try {
      if (!await readRepository(env, new GitHub(env, false), row.repository, now)) return null;
    } catch (error) {
      // GitHub cannot say; the answer shows what was read, and says when.
      if (!(error instanceof GitHubUnavailable || error instanceof BudgetSpent)) throw error;
    }
  }
  const pulls = (await env.DB.prepare('SELECT number, author, state, opened_at, merged_at, head_sha, checks_state, checks_sha, checks_read_at FROM pull_requests WHERE bounty_id = ? ORDER BY number').bind(id).all<PullRow>()).results;
  const events = (await env.DB.prepare('SELECT at, type, pull_request, amount, withdrawn, kind FROM events WHERE bounty_id = ? AND type IS NOT NULL').bind(id).all<EventRow>()).results;
  const accepted = await acceptedFact(env.DB, id);
  return { row, pulls, history: historyOf(row, pulls, events, accepted), accepted };
}
