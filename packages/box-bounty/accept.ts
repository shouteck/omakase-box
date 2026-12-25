// BT105: `accept` and `unaccept`. Accepting names the one solution the owner pays for and closes the issue; merging is
// a separate step. The state is not kept on this computer: it is the poster's own comment on the issue, read each time.
// The first valid accept after the latest unaccept stands, which is the rule the website keeps, so both read the same.
import { BountyRefused } from './errors.js';
import { boardAddress, readBountyDetail, sendAcceptHint } from './board.js';
import { boundAmount } from './format.js';
import { api, isObject, login, pages, signedAccount } from './gh.js';
import { checkedPaying, paymentLine } from './pay.js';
import { solverPayee } from './untrusted.js';
import { isOpenStage, loadRecord, type BountyRecord } from './record.js';

export type Decision = { readonly kind: 'accept'; readonly n: number; readonly commit: string } | { readonly kind: 'unaccept' };

/** The comment texts the website reads (packages/box-platform/src/payment-comment.ts): one line, nothing before or after. */
export const acceptText = (id: string, n: number, commit: string): string => `omakase accept ${id} #${n} ${commit}`;
export const unacceptText = (id: string): string => `omakase unaccept ${id}`;

/**
 * The poster's decisions on the issue, in order. A comment counts only when the poster wrote it, it is unedited (GitHub
 * changes updated_at on an edit) and its whole text is one of the two forms for this bounty. Anything else is not a decision.
 */
export function decisionsOf(root: string, id: string, repository: string, number: number, poster: string): Decision[] {
  // The website's own forms (packages/box-platform/src/payment-comment.ts): case-insensitive, the commit read in lower case.
  const accept = new RegExp(`^omakase accept ${id} #(\\d+) ([a-f\\d]{40})$`, 'i');
  const unaccept = new RegExp(`^omakase unaccept ${id}$`, 'i');
  const decisions: Decision[] = [];
  for (const entry of pages(root, `repos/${repository}/issues/${number}/comments`)) {
    if (!isObject(entry) || !isObject(entry['user']) || typeof entry['body'] !== 'string') continue;
    if (entry['user']['login'] !== poster) continue;
    if (typeof entry['updated_at'] === 'string' && entry['updated_at'] !== entry['created_at']) continue;
    const body = entry['body'].trim();
    if (unaccept.test(body)) { decisions.push({ kind: 'unaccept' }); continue; }
    const match = accept.exec(body);
    if (match !== null) decisions.push({ kind: 'accept', n: Number(match[1]), commit: match[2]!.toLowerCase() });
  }
  return decisions;
}

/** The acceptance that stands: the first accept after the latest unaccept, or null. */
export const standingOf = (decisions: readonly Decision[]): Extract<Decision, { kind: 'accept' }> | null => {
  let standing: Extract<Decision, { kind: 'accept' }> | null = null;
  for (const decision of decisions) {
    if (decision.kind === 'unaccept') standing = null;
    else if (standing === null) standing = decision;
  }
  return standing;
};

export interface Acceptance { readonly n: number; readonly commit: string; readonly solver: string }

/**
 * The acceptance a closed issue shows, read from GitHub. Nothing is kept on this computer: `status` shows the one it read in
 * this process (`shownAcceptance`), and every reader that meets a closed issue asks again.
 */
export function acceptanceOf(root: string, id: string, repository: string, number: number, poster: string): Acceptance | null {
  const standing = standingOf(decisionsOf(root, id, repository, number, poster));
  if (standing === null) return null;
  const pull = api(root, `repos/${repository}/pulls/${standing.n}`);
  const user = isObject(pull) && isObject(pull['user']) ? pull['user']['login'] : null;
  const solver = typeof user === 'string' ? login(user) : null;
  return solver === null ? null : { n: standing.n, commit: standing.commit, solver };
}

/** This process's reading of each closed bounty's acceptance, for the status line. Never written anywhere. */
export const shownAcceptance = new Map<string, Acceptance>();

function postedRecord(root: string, id: string): { record: BountyRecord; repository: string; number: number; poster: string; branch: string } {
  const record = loadRecord(root, id);
  const publication = record.github;
  if (publication === undefined || publication.state !== 'posted' || publication.issue === null) throw new BountyRefused('not-github-posted', `${id} is not posted to GitHub; nothing was sent; next: omakase-box status ${id}`);
  if (!isOpenStage(record.stage)) throw new BountyRefused('not-open', `${id} is ${record.stage}; nothing was sent; next: omakase-box status ${id}`);
  return { record, repository: publication.repository, number: publication.issue.number, poster: publication.account, branch: publication.branch };
}

const issueOf = (root: string, repository: string, number: number): Record<string, unknown> => {
  const issue = api(root, `repos/${repository}/issues/${number}`);
  if (!isObject(issue) || (issue['state'] !== 'open' && issue['state'] !== 'closed')) throw new BountyRefused('github-response-invalid', 'GitHub returned an unreadable issue; nothing was sent; next: check gh and run the same command again');
  return issue;
};

function setIssueState(root: string, repository: string, number: number, state: 'open' | 'closed'): void {
  if (issueOf(root, repository, number)['state'] === state) return;
  const changed = api(root, `repos/${repository}/issues/${number}`, { state }, 'PATCH');
  if (!isObject(changed) || changed['state'] !== state) throw new BountyRefused('github-response-invalid', `GitHub did not confirm the issue is ${state}; next: run the same command again`);
}

function postComment(root: string, repository: string, number: number, body: string): void {
  const response = api(root, `repos/${repository}/issues/${number}/comments`, { body });
  if (!isObject(response) || response['body'] !== body) throw new BountyRefused('github-response-invalid', 'GitHub did not confirm the comment; next: run the same command again, which posts nothing twice');
}

export interface AcceptResult { readonly lines: readonly string[]; readonly n: number; readonly commit: string; readonly solver: string; readonly posted: boolean; readonly amount: number | undefined }

/** Whether the public page says this solution is accepted, and what it says is owed. Null when the page cannot be read. */
function paymentLineFor(id: string, n: number, solver: string, amount: number | undefined): string | null {
  if (amount === undefined || amount <= 0) return null;
  const detail = readBountyDetail(id);
  if ('failed' in detail) return null;
  // The page shows the acceptance once it has read the comment; until then nothing about payment is printed.
  const accepted = isObject(detail.detail['bounty']) ? detail.detail['bounty']['accepted'] : null;
  if (!isObject(accepted) || accepted['pull_request'] !== n) return null;
  return paymentLine(id, amount, solver, checkedPaying(detail.detail, id, solver, boardAddress()));
}

export function acceptBounty(root: string, id: string, n: number, commit: string): AcceptResult {
  const { record, repository, number, poster } = postedRecord(root, id);
  if (signedAccount(root) !== poster) throw new BountyRefused('accept-not-yours', `${id} was posted by ${poster}; nothing was sent; next: sign in as ${poster}`);
  if (!Number.isSafeInteger(n) || n < 1) throw new BountyRefused('github-pr-missing', 'next: name an existing pull request number');
  if (!/^[a-f\d]{7,40}$/i.test(commit)) throw new BountyRefused('commit-missing', `name the commit ${id} #${n} shows in look, seven or more characters; nothing was sent; next: omakase-box look ${id} ${n}`);
  let pull: unknown;
  try { pull = api(root, `repos/${repository}/pulls/${n}`); }
  catch { throw new BountyRefused('github-pr-missing', `#${n} cannot be read in ${repository}; nothing was sent; next: omakase-box look ${id}`); }
  if (!isObject(pull) || !isObject(pull['head']) || typeof pull['head']['sha'] !== 'string' || !isObject(pull['user'])) throw new BountyRefused('github-response-invalid', 'GitHub returned unreadable pull request facts; nothing was sent; next: check gh and run the same command again');
  const head = pull['head']['sha'].toLowerCase();
  if (!head.startsWith(commit.toLowerCase())) throw new BountyRefused('pull-request-moved', `#${n} changed; nothing was sent; next: omakase-box look ${id} ${n}`);
  const base = isObject(pull['base']) ? pull['base'] : {};
  if (base['ref'] !== record.github?.branch || !isObject(base['repo']) || base['repo']['full_name'] !== repository) throw new BountyRefused('pull-request-not-on-bounty', `#${n} is not a solution to ${id}; nothing was sent; next: omakase-box look ${id}`);
  const merged = pull['merged_at'] !== null && pull['merged_at'] !== undefined;
  if (!merged && pull['state'] !== 'open') throw new BountyRefused('pull-request-not-open', `#${n} is closed without a merge; nothing was sent; next: omakase-box look ${id}`);
  const solver = login(pull['user']['login']);

  const standing = standingOf(decisionsOf(root, id, repository, number, poster));
  let posted = false;
  if (standing !== null && !(standing.n === n && standing.commit === head)) {
    throw new BountyRefused('already-accepted', `#${standing.n} is accepted; nothing was sent; next: omakase-box unaccept ${id}`);
  }
  if (standing === null) {
    postComment(root, repository, number, acceptText(id, n, head));
    posted = true;
  }
  setIssueState(root, repository, number, 'closed');
  sendAcceptHint(repository, number, id, 'closed');
  const amount = boundAmount(record);
  const payment = paymentLineFor(id, n, solver, amount);
  const lines = [`Accepted: #${n} by ${solverPayee(solver)}.`, ...(payment === null ? [] : [payment])];
  return { lines, n, commit: head, solver, posted, amount };
}

export interface UnacceptResult { readonly lines: readonly string[]; readonly n: number | null }

// Charge states in which nothing was paid (`looked` is the website's "no charge"): unacceptSaved removes the acceptance in these, so unaccept goes on.
// Any other charge state (paid, charging, owner-paying, owner-must-authenticate, refunded, disputed, a state this tool does
// not know) refuses, as does a recorded payment.
const NOTHING_PAID = ['looked', 'choose-rail', 'not-counted', 'owner-decides', 'no-maximum', 'refused-over-limit', 'solver-not-ready', 'solver-disconnected', 'declined', 'stripe-refused', 'provider-refused'];

function paymentStarted(detail: Record<string, unknown>): boolean {
  const bounty = isObject(detail['bounty']) ? detail['bounty'] : {};
  const payment = isObject(bounty['payment']) ? bounty['payment'] : {};
  const charge = isObject(payment['charge']) ? payment['charge'] : null;
  const chargeStarted = charge !== null && (typeof charge['state'] !== 'string' || !NOTHING_PAID.includes(charge['state']));
  return chargeStarted || ['recorded', 'confirmed', 'says-not-received'].includes(payment['state'] as string);
}

export function unacceptBounty(root: string, id: string): UnacceptResult {
  const { repository, number, poster } = postedRecord(root, id);
  if (signedAccount(root) !== poster) throw new BountyRefused('accept-not-yours', `${id} was posted by ${poster}; nothing was sent; next: sign in as ${poster}`);
  const decisions = decisionsOf(root, id, repository, number, poster);
  const standing = standingOf(decisions);
  const lastAccept = [...decisions].reverse().find(decision => decision.kind === 'accept') as Extract<Decision, { kind: 'accept' }> | undefined;
  if (standing === null) {
    // Stopped halfway: the unaccept comment is posted but the issue is still closed. Running again finishes the reopening.
    const last = decisions.at(-1);
    if (last?.kind === 'unaccept' && issueOf(root, repository, number)['state'] === 'closed') {
      setIssueState(root, repository, number, 'open');
      sendAcceptHint(repository, number, id, 'posted');
      return { lines: [`Withdrawn${lastAccept === undefined ? '' : `: #${lastAccept.n}`}. The bounty is open again.`], n: lastAccept?.n ?? null };
    }
    throw new BountyRefused('not-accepted', `${id} has no accepted solution; nothing was sent; next: omakase-box status ${id}`);
  }
  const detail = readBountyDetail(id);
  if ('failed' in detail) throw new BountyRefused('board-unreachable', `the board cannot be read, so payment cannot be checked; nothing was sent; next: run the same command again when the board answers`);
  if (paymentStarted(detail.detail)) throw new BountyRefused('payment-started', `payment has started for ${id}; nothing was sent; next: omakase-box status ${id}`);
  postComment(root, repository, number, unacceptText(id));
  setIssueState(root, repository, number, 'open');
  sendAcceptHint(repository, number, id, 'posted');
  return { lines: [`Withdrawn: #${standing!.n}. The bounty is open again.`], n: standing!.n };
}
