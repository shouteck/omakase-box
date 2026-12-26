// The solver's half of the tool (PF24): `discover` lists every open bounty on the board, each time, from the start of
// the feed. BT112: it saves nothing: no bookmark, no filter, no file in the settings folder. Each run reads the whole
// feed, page after page, until a page is not full. A page that cannot be read refuses the whole list, never a part of it.
// BT109: taking bounties needs no permission from the owner, so there is no owner's word here. The tool schedules nothing.
import { boardAddress, BOUNTY_FEED_PATH, readFeedPage } from './board.js';
import { BountyRefused } from './errors.js';
import { repositoryAddress } from './repository.js';
import { settingsFile } from './settings.js';
import { quotedForeign } from './untrusted.js';

/** The feed's page size: a page with fewer entries is the last one. */
export const DISCOVER_PAGE = 10;
const LANGUAGE = /^[A-Za-z\d#+.\- ]{1,40}$/;
const CURSOR = /^[A-Za-z\d_-]{1,200}$/;

export interface DiscoveredBounty {
  readonly id: string; readonly title: string; readonly reward: number; readonly paysOnMerge: boolean;
  readonly repository: string; readonly language: string | null; readonly owner: string;
  readonly record: { readonly merged: number; readonly recordedPaid: number; readonly confirmedReceived: number; readonly owedNow: number };
  readonly decisions: { readonly count: number; readonly medianDays: number | null };
  readonly solutionsOpen: number; readonly openAllByPoster: boolean; readonly attempts: number;
  /** PF29: others' pull requests on this owner's bounties, and what GitHub's checks say on the attempts shown. */
  readonly pullRequests: { readonly merged: number; readonly closed: number; readonly open: number } | null;
  readonly checks: Readonly<Record<'passing' | 'failing' | 'pending' | 'none' | 'unread', number>>;
  readonly ageDays: number; readonly branch: string; readonly baseCommit: string; readonly page: string;
}
export interface DiscoverResult {
  readonly board: string;
  /** Every open bounty that reads as the board's shape, newest first. */
  readonly bounties: readonly DiscoveredBounty[];
  /** Entries that did not read as the board's shape; they are left out and counted. */
  readonly unreadable: number;
}

const num = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

/** One feed entry as the solver sees it, or null when it does not read as the board's own shape. */
function entryOf(raw: unknown): DiscoveredBounty | null {
  if (raw === null || typeof raw !== 'object') return null;
  const e = raw as Record<string, any>;
  const id = typeof e['id'] === 'string' && /^bt-[a-f\d]{12}$/.test(e['id']) ? e['id'] : null;
  const title = typeof e['poster_says']?.['title'] === 'string' ? e['poster_says']['title'] as string : null;
  const reward = num(e['reward']?.['amount']);
  const repository = typeof e['repository']?.['name'] === 'string' ? repositoryAddress(e['repository']['name']) : null;
  const language = typeof e['repository']?.['language'] === 'string' && LANGUAGE.test(e['repository']['language']) ? e['repository']['language'] as string : null;
  const owner = typeof e['owner']?.['login'] === 'string' ? e['owner']['login'] as string : null;
  const record = e['owner']?.['record'];
  const decisions = e['owner']?.['decisions'];
  const odds = e['owner']?.['pull_requests'];
  const pullRequests = num(odds?.['merged']) !== null && num(odds?.['closed']) !== null && num(odds?.['open']) !== null ? { merged: odds['merged'] as number, closed: odds['closed'] as number, open: odds['open'] as number } : null;
  const checks = { passing: 0, failing: 0, pending: 0, none: 0, unread: 0 };
  for (const draft of Array.isArray(e['attempts_in_progress']?.['drafts']) ? e['attempts_in_progress']['drafts'] as unknown[] : []) {
    const state = (draft as Record<string, any> | null)?.['checks']?.['state'];
    if (typeof state === 'string' && Object.hasOwn(checks, state)) checks[state as keyof typeof checks] += 1;
  }
  // PF32: a bounty an owner listed from the board is answered on the default branch, its pull request closing the issue.
  const listed = e['way_in'] === 'listed' && typeof e['answer']?.['closes_issue'] === 'string' && /^Fixes #\d{1,9}$/.test(e['answer']['closes_issue']);
  const branch = typeof e['answer']?.['branch'] === 'string' && (e['answer']['branch'] === `box-bounty/${id}` || (listed && /^[\w./-]{1,255}$/.test(e['answer']['branch']))) ? e['answer']['branch'] as string : null;
  const base = typeof e['answer']?.['base_commit'] === 'string' && /^[a-f\d]{40}$/.test(e['answer']['base_commit']) ? e['answer']['base_commit'] as string : null;
  const page = typeof e['links']?.['page'] === 'string' && /^https?:\/\/[^\s"]+$/.test(e['links']['page']) ? e['links']['page'] as string : null;
  if (id === null || title === null || reward === null || repository === null || owner === null || branch === null || base === null || page === null || typeof e['pays_on_merge'] !== 'boolean') return null;
  return {
    id, title, reward, paysOnMerge: e['pays_on_merge'], repository, language, owner,
    record: { merged: num(record?.['merged']) ?? 0, recordedPaid: num(record?.['recorded_paid']) ?? 0, confirmedReceived: num(record?.['confirmed_received']) ?? 0, owedNow: num(record?.['owed_now']) ?? 0 },
    decisions: { count: num(decisions?.['count']) ?? 0, medianDays: num(decisions?.['median_days']) },
    solutionsOpen: num(e['solutions']?.['open']) ?? 0, openAllByPoster: e['solutions']?.['open_all_by_poster'] === true,
    attempts: num(e['attempts_in_progress']?.['count']) ?? 0, pullRequests, checks, ageDays: num(e['age_days']) ?? 0, branch, baseCommit: base, page
  };
}

/** Every page of the feed, from its start, until a page is not full. Any page that cannot be read refuses the whole list. */
export function discover(): DiscoverResult {
  const board = boardAddress();
  if (board === '') throw new BountyRefused('board-off', `the board is turned off in ${settingsFile()}; nothing was read; next: remove the "board" line there`);
  const feed = `${board}${BOUNTY_FEED_PATH}`;
  const entries: unknown[] = [];
  const cursors = new Set<string>();
  let since = 'start';
  for (;;) {
    const read = readFeedPage(new URLSearchParams({ since, limit: String(DISCOVER_PAGE) }).toString());
    if ('failed' in read) throw new BountyRefused('board-unread', `could not read bounty feed ${feed}: ${read.failed}; nothing was listed; next: run omakase-box discover again later`);
    const next = read.page['since_next'];
    const page = read.page['bounties'];
    if (typeof next !== 'string' || !CURSOR.test(next) || !Array.isArray(page)) throw new BountyRefused('board-unread', `bounty feed ${feed} did not return a page of bounties; nothing was listed; next: run omakase-box discover again later`);
    entries.push(...page);
    if (page.length < DISCOVER_PAGE) break;
    if (cursors.has(next)) throw new BountyRefused('board-unread', `bounty feed ${feed} sent the same page again; nothing was listed; next: run omakase-box discover again later`);
    cursors.add(next);
    since = next;
  }
  let unreadable = 0;
  const bounties: DiscoveredBounty[] = [];
  const ids = new Set<string>();
  // The board lists oldest first; reversed, the newest comes first. A bounty that
  // comes on two pages is shown once, by id.
  for (const raw of [...entries].reverse()) {
    const entry = entryOf(raw);
    if (entry === null) { unreadable += 1; continue; }
    if (ids.has(entry.id)) continue;
    ids.add(entry.id);
    bounties.push(entry);
  }
  return { board, bounties, unreadable };
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const postedWhen = (days: number): string => days === 0 ? 'posted today' : days === 1 ? 'posted 1 day ago' : `posted ${days} days ago`;
const solutionsWord = (n: number): string => n === 0 ? 'no solutions yet' : n === 1 ? '1 solution' : `${n} solutions`;

/** One bounty: the id, reward and payment; the poster's title on one quoted line; the facts; the page. */
const entryLines = (b: DiscoveredBounty): string[] => [
  `${b.id}  $${b.reward}  ${b.paysOnMerge ? 'paid automatically' : 'paid by the poster'}`,
  `  ${quotedForeign(b.title)}`,
  `  ${[b.repository, ...(b.language === null ? [] : [b.language]), postedWhen(b.ageDays), solutionsWord(b.solutionsOpen)].join(' · ')}`,
  `  ${b.page}`
];

/** The text view (the layout discover prints): a count, every bounty, one next command. */
export function renderDiscover(result: DiscoverResult): string[] {
  const n = result.bounties.length;
  const unreadable = result.unreadable > 0 ? [`${plural(result.unreadable, 'entry', 'entries')} could not be read.`] : [];
  if (n === 0) return ['No open bounties.', ...unreadable];
  const lines = [n === 1 ? '1 open bounty. Its title is written by the poster.' : `${n} open bounties. Titles are written by the posters.`, ''];
  for (const b of result.bounties) lines.push(...entryLines(b), '');
  lines.push(...unreadable, 'next: omakase-box take <id>');
  return lines;
}

/** The --json document (box-bounty/discover@1): the same read, one document, with whose words each stranger's field is. */
export const discoverDocument = (result: DiscoverResult): object => ({
  schema: 'box-bounty/discover@1', board: result.board,
  bounties: result.bounties, unreadable: result.unreadable,
  next: result.bounties.length === 0 ? null : 'omakase-box take <id>',
  foreignFields: [{ field: 'bounties[].title', source: 'other account' }, { field: 'bounties[].owner', source: 'other account' }]
});
