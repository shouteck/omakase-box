// BT105: `accept` and `unaccept`. Accepting names the one solution the owner pays for and closes the issue; merging is
// a separate step. The state is not kept on this computer: it is the poster's own comment on the issue, read each time.
// The first valid accept after the latest unaccept stands, which is the rule the website keeps, so both read the same.
import { BountyRefused } from './errors.js';
import { boardAddress, readBountyDetail, sendHint } from './board.js';
import { boundAmount } from './format.js';
import { api, isObject, login, pagesOnce, signedAccount } from './gh.js';
import { checkedPaying, paymentLine, requireStatedReward } from './pay.js';
import { solverPayee } from './untrusted.js';
import { mergedSolutions, mergedWords, soleMerged, type MergedSolution } from './merged-solutions.js';
import { appendEvents, attemptsOf, isOpenStage, loadRecord, type BountyRecord } from './record.js';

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
  for (const entry of pagesOnce(root, `repos/${repository}/issues/${number}/comments`)) {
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
export function acceptanceOf(root: string, id: string, repository: string, number: number, poster: string, branch: string, posted: string): Acceptance | null {
  const standing = standingOf(decisionsOf(root, id, repository, number, poster));
  if (standing === null) {
    // With no accept comment, a single confirmed merged solution stands accepted; any other mix waits for the poster.
    const sole = soleMerged(mergedSolutions(root, repository, branch, poster, posted));
    return sole === undefined ? null : { n: sole.n, commit: sole.head, solver: sole.author };
  }
  const pull = api(root, `repos/${repository}/pulls/${standing.n}`);
  const user = isObject(pull) && isObject(pull['user']) ? pull['user']['login'] : null;
  const solver = typeof user === 'string' ? login(user) : null;
  return solver === null ? null : { n: standing.n, commit: standing.commit, solver };
}

/** The pull requests GitHub marks merged into a posted bounty's branch, read now. */
export function mergedOf(root: string, record: BountyRecord): MergedSolution[] {
  const publication = record.github;
  if (publication === undefined || publication.issue === null) return [];
  return mergedSolutions(root, publication.repository, publication.branch, publication.account, publication.commit);
}

/**
 * BT116: settles an acceptance that GitHub's merge made (no accept comment yet): the same comment and issue close as accept,
 * once. When a comment already stands it posts nothing; the issue is closed as accept closes it. Returns whether it posted.
 */
export function settleAcceptance(root: string, record: BountyRecord, accepted: Acceptance): boolean {
  const publication = record.github;
  if (publication === undefined || publication.issue === null) return false;
  const standing = standingOf(decisionsOf(root, record.id, publication.repository, publication.issue.number, publication.account));
  return recordAcceptance(root, record.id, { repository: publication.repository, number: publication.issue.number, poster: publication.account, n: accepted.n, head: accepted.commit, standing });
}

/** Open pull requests whose head this copy's current or main branch holds, though nobody accepted them. Never written anywhere. */
export const shownInMain = new Map<string, { readonly n: number; readonly commit: string }[]>();
/** This process's reading of each closed bounty's acceptance, for the status line. Never written anywhere. */
export interface NotAccepted { readonly n: number; readonly commit: string; readonly state: 'merged' | 'may-be-merged' | 'in-main' }
/** What waits for the poster's choice, as `status` read it: merged solutions, and open ones already in this copy's branch. */
export function notAccepted(id: string): NotAccepted[] {
  if (shownAcceptance.has(id)) return [];
  const merged = (shownMerged.get(id) ?? []).map(solution => ({ n: solution.n, commit: solution.head, state: solution.unconfirmed ? 'may-be-merged' as const : 'merged' as const }));
  const held = (shownInMain.get(id) ?? []).filter(open => !merged.some(solution => solution.n === open.n)).map(open => ({ ...open, state: 'in-main' as const }));
  return [...merged, ...held];
}
export const shownAcceptance = new Map<string, Acceptance>();
/** BT116: the merged solutions a bounty has when none is accepted yet, as `status` names them. Never written anywhere. */
export const shownMerged = new Map<string, MergedSolution[]>();
/** BT112: the bounties whose accepted solution GitHub already shows merged, as this process read it. Never written anywhere. */
export const shownLanded = new Set<string>();

function postedRecord(root: string, id: string): { record: BountyRecord; repository: string; number: number; poster: string; branch: string } {
  const record = loadRecord(root, id);
  const publication = record.github;
  if (publication === undefined || publication.state !== 'posted' || publication.issue === null) throw new BountyRefused('not-github-posted', `${id} is not posted to GitHub; nothing was sent; next: omakase-box status ${id}`);
  // BT116: an ending recorded here but not written, because several solutions are merged and none is chosen, still takes the choice.
  const unchosen = publication.pending?.includes('merged-unchosen') === true;
  if (!isOpenStage(record.stage) && !unchosen) throw new BountyRefused('not-open', `${id} is ${record.stage}; nothing was sent; next: omakase-box status ${id}`);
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

/**
 * The pull request and commit a solution names, read from GitHub and checked: the number is a pull request, the commit is
 * its present head (by prefix), and the pull request is open or merged into this bounty's branch. Shared by accept and apply.
 */
export function readSolution(root: string, id: string, record: BountyRecord, repository: string, n: number, commit: string): { head: string; solver: string } {
  if (!Number.isSafeInteger(n) || n < 1) throw new BountyRefused('github-pr-missing', 'next: name an existing pull request number');
  let pull: unknown;
  try { pull = api(root, `repos/${repository}/pulls/${n}`); }
  catch { throw new BountyRefused('github-pr-missing', `#${n} cannot be read in ${repository}; nothing was sent; next: omakase-box look ${id}`); }
  if (!isObject(pull) || !isObject(pull['head']) || typeof pull['head']['sha'] !== 'string' || !isObject(pull['user'])) throw new BountyRefused('github-response-invalid', 'GitHub returned unreadable pull request facts; nothing was sent; next: check gh and run the same command again');
  if (!/^[a-f\d]{7,40}$/i.test(commit)) throw new BountyRefused('commit-missing', `name the commit ${id} #${n} shows in look, seven or more characters; nothing was sent; next: omakase-box look ${id} ${n}`);
  const head = pull['head']['sha'].toLowerCase();
  if (!head.startsWith(commit.toLowerCase())) throw new BountyRefused('pull-request-moved', `#${n} changed; nothing was sent; next: omakase-box look ${id} ${n}`);
  const base = isObject(pull['base']) ? pull['base'] : {};
  if (base['ref'] !== record.github?.branch || !isObject(base['repo']) || base['repo']['full_name'] !== repository) throw new BountyRefused('pull-request-not-on-bounty', `#${n} is not a solution to ${id}; nothing was sent; next: omakase-box look ${id}`);
  const merged = pull['merged_at'] !== null && pull['merged_at'] !== undefined;
  if (!merged && pull['state'] !== 'open') throw new BountyRefused('pull-request-not-open', `#${n} is closed without a merge; nothing was sent; next: omakase-box look ${id}`);
  return { head, solver: login(pull['user']['login']) };
}

/** The acceptance that stands on a posted bounty, read from GitHub now: the first accept after the latest unaccept, or null. */
export function standingAccept(root: string, record: BountyRecord): Extract<Decision, { kind: 'accept' }> | null {
  const publication = record.github;
  if (publication === undefined || publication.issue === null) return null;
  return standingOf(decisionsOf(root, record.id, publication.repository, publication.issue.number, publication.account));
}

/** What a posted bounty's accept or apply settles once the decision is made: the pull request, its head, and the standing accept. */
export interface PendingAcceptance { readonly repository: string; readonly number: number; readonly poster: string; readonly n: number; readonly head: string; readonly standing: Extract<Decision, { kind: 'accept' }> | null }

/**
 * Settles the acceptance: posts the comment when none stands (a standing one for the same pull request is never posted
 * again), then closes the issue. Running again finishes a stop halfway. Returns whether it posted.
 */
export function recordAcceptance(root: string, id: string, pending: PendingAcceptance): boolean {
  let posted = false;
  if (pending.standing === null) {
    postComment(root, pending.repository, pending.number, acceptText(id, pending.n, pending.head));
    posted = true;
  }
  setIssueState(root, pending.repository, pending.number, 'closed');
  return posted;
}

/**
 * The acceptance of a merge that already landed here, when the first post could not reach GitHub: the local apply stands and
 * the record says what to retry. Rerunning `apply <id> <n> <commit>` posts it and merges nothing (BT107).
 */
export function retryAcceptance(root: string, record: BountyRecord, n: number, commit: string): void {
  const publication = record.github;
  if (publication === undefined || publication.issue === null) return;
  if (signedAccount(root) !== publication.account) throw new BountyRefused('accept-not-yours', `${record.id} was posted by ${publication.account}; nothing was sent; next: sign in as ${publication.account}`);
  const head = solutionHead(root, record, n, commit);
  const standing = standingOf(decisionsOf(root, record.id, publication.repository, publication.issue.number, publication.account));
  if (standing !== null && standing.n !== n) throw new BountyRefused('already-accepted', `#${standing.n} is accepted; nothing was sent; next: omakase-box unaccept ${record.id}`);
  if (standing !== null) return;
  recordAcceptance(root, record.id, { repository: publication.repository, number: publication.issue.number, poster: publication.account, n, head, standing });
  publication.pending = null;
  appendEvents(root, record, 'decision-sent');
}

/**
 * The head a merge names. When the pull request can no longer be read, the commit the owner looked at (collected) still stands:
 * merging that exact commit is what the collected fact allows (BT11b). Otherwise the pull request is read as accept reads it.
 */
function solutionHead(root: string, record: BountyRecord, n: number, commit: string): string {
  try { return readSolution(root, record.id, record, record.github!.repository, n, commit).head; }
  catch (error) {
    const collected = attemptsOf(record).find(attempt => attempt.n === n || attempt.pullRequest === n);
    if (error instanceof BountyRefused && error.reason === 'github-pr-missing' && collected !== undefined && commit.length >= 7 && collected.commit.toLowerCase().startsWith(commit.toLowerCase())) return collected.commit.toLowerCase();
    throw error;
  }
}

/**
 * `apply` on a posted bounty (BT107): the named commit must be the solution's present commit, by accept's rules; an accept
 * of another pull request refuses with accept's words. With no accept standing, the merge itself is the acceptance.
 * Refusals are raised here, before anything is written or merged.
 */
export function checkApplyAcceptance(root: string, record: BountyRecord, n: number, commit: string): PendingAcceptance {
  const id = record.id;
  const { repository, number, poster, branch } = postedRecord(root, id);
  if (signedAccount(root) !== poster) throw new BountyRefused('accept-not-yours', `${id} was posted by ${poster}; nothing was sent; next: sign in as ${poster}`);
  const head = solutionHead(root, record, n, commit);
  const standing = standingOf(decisionsOf(root, id, repository, number, poster));
  if (standing !== null && standing.n !== n) throw new BountyRefused('already-accepted', `#${standing.n} is accepted; nothing was sent; next: omakase-box unaccept ${id}`);
  if (standing === null) {
    const merged = mergedSolutions(root, repository, branch, poster, record.github!.commit);
    if (merged.some(solution => !solution.unconfirmed) && !merged.some(solution => solution.n === n)) throw mergedElsewhere(id, merged);
  }
  return { repository, number, poster, n, head, standing };
}

/** The refusal when a merged solution is accepted already: nothing is sent, and the merged work is not withdrawn. */
function mergedElsewhere(id: string, merged: readonly MergedSolution[]): BountyRefused {
  const next = merged.length === 1 ? `omakase-box status ${id}` : `omakase-box accept ${id} <number> <commit>, for one of the merged ones`;
  return new BountyRefused('already-accepted', `${mergedWords(merged)}; nothing was sent; next: ${next}`);
}

export function acceptBounty(root: string, id: string, n: number, commit: string, options: { readonly reward?: string } = {}): AcceptResult {
  const { record, repository, number, poster, branch } = postedRecord(root, id);
  if (signedAccount(root) !== poster) throw new BountyRefused('accept-not-yours', `${id} was posted by ${poster}; nothing was sent; next: sign in as ${poster}`);
  const { head, solver } = readSolution(root, id, record, repository, n, commit);
  requireStatedReward(record, options.reward, `omakase-box accept ${id} ${n} ${commit}`);
  const standing = standingOf(decisionsOf(root, id, repository, number, poster));
  if (standing !== null && !(standing.n === n && standing.commit === head)) {
    throw new BountyRefused('already-accepted', `#${standing.n} is accepted; nothing was sent; next: omakase-box unaccept ${id}`);
  }
  if (standing === null) {
    // BT116: with no accept comment, a merged solution is the accepted one. Another solution is refused, naming the merged one.
    const merged = mergedSolutions(root, repository, branch, poster, record.github!.commit);
    if (merged.some(solution => !solution.unconfirmed) && !merged.some(solution => solution.n === n)) throw mergedElsewhere(id, merged);
  }
  const posted = recordAcceptance(root, id, { repository, number, poster, n, head, standing });
  sendHint(repository, number, id, 'closed');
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
  const { record, repository, number, poster, branch } = postedRecord(root, id);
  if (signedAccount(root) !== poster) throw new BountyRefused('accept-not-yours', `${id} was posted by ${poster}; nothing was sent; next: sign in as ${poster}`);
  const decisions = decisionsOf(root, id, repository, number, poster);
  const standing = standingOf(decisions);
  const lastAccept = [...decisions].reverse().find(decision => decision.kind === 'accept') as Extract<Decision, { kind: 'accept' }> | undefined;
  // BT116: a merged solution that stands cannot be withdrawn; with no comment, one merged solution stands on its own.
  const merged = mergedSolutions(root, repository, branch, poster, record.github!.commit);
  const withdrawnMerged = standing === null ? soleMerged(merged) : merged.find(solution => solution.n === standing.n);
  if (withdrawnMerged !== undefined) throw new BountyRefused('merged-not-withdrawn', `${mergedWords([withdrawnMerged])}; merged work cannot be withdrawn; nothing was sent; next: omakase-box status ${id}`);
  if (standing === null) {
    // Stopped halfway: the unaccept comment is posted but the issue is still closed. Running again finishes the reopening.
    const last = decisions.at(-1);
    if (last?.kind === 'unaccept' && issueOf(root, repository, number)['state'] === 'closed') {
      setIssueState(root, repository, number, 'open');
      sendHint(repository, number, id, 'posted');
      return { lines: [`Withdrawn${lastAccept === undefined ? '' : `: #${lastAccept.n}`}. The bounty is open again.`], n: lastAccept?.n ?? null };
    }
    throw new BountyRefused('not-accepted', `${id} has no accepted solution; nothing was sent; next: omakase-box status ${id}`);
  }
  const detail = readBountyDetail(id);
  if ('failed' in detail) throw new BountyRefused('board-unreachable', `the board cannot be read, so payment cannot be checked; nothing was sent; next: run the same command again when the board answers`);
  if (paymentStarted(detail.detail)) throw new BountyRefused('payment-started', `payment has started for ${id}; nothing was sent; next: omakase-box status ${id}`);
  postComment(root, repository, number, unacceptText(id));
  // With one merged solution left, that merge stands as the acceptance: the issue stays closed.
  const kept = soleMerged(merged);
  if (kept === undefined) {
    setIssueState(root, repository, number, 'open');
    sendHint(repository, number, id, 'posted');
    return { lines: [`Withdrawn: #${standing!.n}. The bounty is open again.`], n: standing!.n };
  }
  sendHint(repository, number, id, 'closed');
  return { lines: [`Withdrawn: #${standing!.n}. #${kept.n} is merged, so the bounty stays accepted for it.`], n: standing!.n };
}

/**
 * BT107: the last line of `look` on a posted bounty: what merging means, before anyone merges. Nothing accepted: accept or
 * apply both settle it, and the owed amount rides only with a reward. This one accepted: apply. Another solution accepted:
 * unaccept first.
 */
export function mergeMeaningLine(root: string, record: BountyRecord, attempt: { readonly n: number; readonly pullRequest?: number; readonly commit: string; readonly author?: string }): string {
  const pr = attempt.pullRequest ?? attempt.n;
  const short = attempt.commit.slice(0, 7);
  const amount = boundAmount(record) ?? 0;
  const standing = standingAccept(root, record);
  if (standing === null) {
    const owed = amount > 0 ? ` (either owes ${solverPayee(attempt.author ?? null)} $${amount})` : '';
    return `next: omakase-box accept ${record.id} ${pr} ${short} or omakase-box apply ${record.id} ${pr} ${short}${owed}`;
  }
  if (standing.n === pr) return `next: omakase-box apply ${record.id} ${pr} ${short}`;
  return `next: #${standing.n} is accepted; omakase-box unaccept ${record.id} withdraws it first`;
}


/**
 * Whether the accepted pull request is already merged on GitHub. An accept whose solution has landed (merged elsewhere, or by
 * another copy) is an ending, not a block: close may end the bounty here (BT107). A pull request that cannot be read counts
 * as not merged, so close keeps refusing, as before.
 */
/** The merge commit GitHub gives an accepted pull request once it is merged there; null while it is not (or cannot be read). */
export function acceptedMergeCommit(root: string, repository: string, n: number): string | null {
  try {
    const pull = api(root, `repos/${repository}/pulls/${n}`);
    if (!isObject(pull) || pull['merged_at'] === null || pull['merged_at'] === undefined) return null;
    const sha = pull['merge_commit_sha'];
    return typeof sha === 'string' && /^[0-9a-f]{40}$/i.test(sha) ? sha.toLowerCase() : null;
  } catch (error) {
    // A pull request GitHub no longer has is not merged; any other failed read is no answer.
    if (error instanceof BountyRefused && error.reason === 'github-pr-missing') return null;
    throw error;
  }
}

export function acceptedSolutionMerged(root: string, repository: string, n: number): boolean {
  return acceptedMergeCommit(root, repository, n) !== null;
}
