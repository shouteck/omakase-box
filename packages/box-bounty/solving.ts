// The solver's half of the tool (PF24): `discover` lists every open bounty on the board, each time, from the start of
// the feed. BT112: it saves nothing: no bookmark, no filter, no file in the settings folder. Each run reads the whole
// feed, page after page, by its cursor. A page that cannot be read refuses the whole list, never a part of it.
// BT109: taking bounties needs no permission from the owner, so there is no owner's word here. The tool schedules nothing.
import { boardAddress, BOUNTY_FEED_PATH, readFeedPage } from './board.js';
import { BountyRefused } from './errors.js';
import { repositoryAddress } from './repository.js';
import { settingsFile } from './settings.js';
import { quotedForeign } from './untrusted.js';

/** The feed's page size. */
export const DISCOVER_PAGE = 10;
const LANGUAGE = /^[A-Za-z\d#+.\- ]{1,40}$/;
const CURSOR = /^[A-Za-z\d_-]{1,200}$/;

export interface DiscoveredBounty {
  readonly id: string; readonly title: string; readonly reward: number; readonly repository: string;
  /** Null: the website's answer does not say. */
  readonly paysOnMerge: boolean | null; readonly language: string | null; readonly owner: string | null;
  readonly solutionsOpen: number | null; readonly openAllByPoster: boolean; readonly ageDays: number | null;
  readonly branch: string | null; readonly baseCommit: string | null; readonly page: string | null;
}
export interface DiscoverResult {
  readonly board: string;
  /** Every open bounty that reads as the board's shape, newest first. */
  readonly bounties: readonly DiscoveredBounty[];
  /** Entries that did not read as the board's shape; they are left out and counted. */
  readonly unreadable: number;
}

const num = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

const textOf = (value: unknown, shape?: RegExp): string | null => typeof value === 'string' && (shape === undefined || shape.test(value)) ? value : null;

/** One feed entry as the solver sees it, or null without its id, repository, title and reward. Every other field may be missing. */
function entryOf(raw: unknown): DiscoveredBounty | null {
  if (raw === null || typeof raw !== 'object') return null;
  const e = raw as Record<string, any>;
  const id = textOf(e['id'], /^bt-[a-f\d]{12}$/);
  const title = textOf(e['poster_says']?.['title']);
  const reward = num(e['reward']?.['amount']);
  const repository = typeof e['repository']?.['name'] === 'string' ? repositoryAddress(e['repository']['name']) : null;
  if (id === null || title === null || reward === null || repository === null) return null;
  return {
    id, title, reward, repository,
    paysOnMerge: typeof e['pays_on_merge'] === 'boolean' ? e['pays_on_merge'] : null,
    language: textOf(e['repository']?.['language'], LANGUAGE), owner: textOf(e['owner']?.['login']),
    solutionsOpen: num(e['solutions']?.['open']), openAllByPoster: e['solutions']?.['open_all_by_poster'] === true, ageDays: num(e['age_days']),
    branch: e['answer']?.['branch'] === `box-bounty/${id}` ? e['answer']['branch'] as string : null,
    baseCommit: textOf(e['answer']?.['base_commit'], /^[a-f\d]{40}$/), page: textOf(e['links']?.['page'], /^https?:\/\/[^\s"]+$/)
  };
}

/** Every page of the feed, from its start, until none follows. Any page that cannot be read refuses the whole list. */
export function discover(): DiscoverResult {
  const board = boardAddress();
  if (board === '') throw new BountyRefused('board-off', `the board is turned off in ${settingsFile()}; nothing was read; next: remove the "board" line there`);
  const feed = `${board}${BOUNTY_FEED_PATH}`;
  const entries: unknown[] = [];
  const cursors = new Set<string>();
  let cursor: string | null = null;
  for (;;) {
    const read = readFeedPage(new URLSearchParams({ limit: String(DISCOVER_PAGE), ...(cursor === null ? {} : { cursor }) }).toString());
    if ('failed' in read) throw new BountyRefused('board-unread', `could not read bounty feed ${feed}: ${read.failed}; nothing was listed; next: run omakase-box discover again later`);
    const next = read.page['next_cursor'] ?? null;
    const page = read.page['bounties'];
    if ((next !== null && (typeof next !== 'string' || !CURSOR.test(next))) || !Array.isArray(page)) throw new BountyRefused('board-unread', `bounty feed ${feed} did not return a page of bounties; nothing was listed; next: run omakase-box discover again later`);
    entries.push(...page);
    if (next === null) break;
    if (cursors.has(next)) throw new BountyRefused('board-unread', `bounty feed ${feed} sent the same page again; nothing was listed; next: run omakase-box discover again later`);
    cursors.add(next);
    cursor = next;
  }
  let unreadable = 0;
  const bounties: DiscoveredBounty[] = [];
  const ids = new Set<string>();
  // The board lists newest first. A bounty that comes on two pages is shown once, by id.
  for (const raw of entries) {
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
  `${b.id}  $${b.reward}${b.paysOnMerge === null ? '' : `  ${b.paysOnMerge ? 'paid automatically' : 'paid by the poster'}`}`,
  `  ${quotedForeign(b.title)}`,
  `  ${[b.repository, ...(b.language === null ? [] : [b.language]), ...(b.ageDays === null ? [] : [postedWhen(b.ageDays)]), ...(b.solutionsOpen === null ? [] : [solutionsWord(b.solutionsOpen)])].join(' · ')}`,
  ...(b.page === null ? [] : [`  ${b.page}`])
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

/** The --json document (box-bounty/discover@2): the same read, one document, with whose words each stranger's field is. */
export const discoverDocument = (result: DiscoverResult): object => ({
  schema: 'box-bounty/discover@2', board: result.board,
  bounties: result.bounties, unreadable: result.unreadable,
  next: result.bounties.length === 0 ? null : 'omakase-box take <id>',
  foreignFields: [{ field: 'bounties[].title', source: 'other account' }, { field: 'bounties[].owner', source: 'other account' }]
});
