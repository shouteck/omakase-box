// BT105: `accept` and `unaccept`. Accepting names the one solution the owner pays for and closes the issue; merging is
// a separate step. The state is not kept on this computer: it is the poster's own comment on the issue, read each time.
// What the comments and pull requests add up to is decided by decisions.ts, which the website uses too.
import { requireBlock } from './rebuild.js';
import { BountyRefused } from './errors.js';
import { aboveMaximumOf, boardAddress, readBountyDetail } from './board.js';
import { acceptText, answerOf, decisionOf, samePerson, unacceptText, type Account, type Answer, type Decision } from './decisions.js';
import { boundAmount } from './format.js';
import { api, isObject, login, pagesOnce, remoteBranchSha, signedAccount } from './gh.js';
import { checkedPaying, paymentLine, requireStatedReward, type Paying } from './pay.js';
import { solverPayee } from './untrusted.js';
import { bountyPulls, mergedSolutions, mergedWords, posterOf, pullFacts, soleMerged, type MergedSolution } from './merged-solutions.js';
import { loadRecord, type Acceptance, type BountyRecord } from './record.js';

export { acceptText, unacceptText };

/** Where one bounty is on GitHub, and who posted it. */
export interface Place { readonly id: string; readonly repository: string; readonly number: number; readonly poster: Account; readonly branch: string }

/** The poster's decisions on the issue, read now. */
function decisionsOn(root: string, { id, repository, number, poster }: Place): Decision[] {
  return pagesOnce(root, `repos/${repository}/issues/${number}/comments`).flatMap(entry => {
    if (!isObject(entry) || !isObject(entry['user']) || typeof entry['user']['login'] !== 'string' || typeof entry['body'] !== 'string' || typeof entry['created_at'] !== 'string') return [];
    const decision = decisionOf({
      id: typeof entry['id'] === 'number' ? entry['id'] : 0, body: entry['body'], createdAt: entry['created_at'],
      updatedAt: typeof entry['updated_at'] === 'string' ? entry['updated_at'] : null,
      author: { login: entry['user']['login'], id: typeof entry['user']['id'] === 'number' ? entry['user']['id'] : null }
    }, { id, poster });
    return decision === null ? [] : [decision];
  });
}

/** The poster's decisions and what they add up to, with the bounty's pull requests, all read now. */
export function readChoice(root: string, place: Place): { readonly decisions: readonly Decision[]; readonly answer: Answer } {
  const decisions = decisionsOn(root, place);
  // An accept that names a pull request whose solver cannot be read is no answer, never "nothing accepted".
  for (const decision of decisions) if (decision.kind === 'accept' && bountyPulls(root, place.repository, place.branch).some(pull => isObject(pull) && pull['number'] === decision.number)) solverOf(root, place, decision.number);
  return { decisions, answer: answerOf(decisions, pullFacts(root, place.repository, place.branch), place.poster) };
}

/** The solver of a pull request in the listing: one that cannot be read is no answer, never "nothing accepted". */
function solverOf(root: string, { repository, branch }: Place, n: number): { solver: string; head: string } {
  const entry = bountyPulls(root, repository, branch).find(pull => isObject(pull) && pull['number'] === n);
  const user = isObject(entry) && isObject(entry['user']) ? entry['user']['login'] : null;
  const head = isObject(entry) && isObject(entry['head']) && typeof entry['head']['sha'] === 'string' ? entry['head']['sha'].toLowerCase() : '';
  if (typeof user !== 'string') throw new BountyRefused('github-response-invalid', 'GitHub returned unreadable pull request facts; nothing was written; next: check gh and run the same command again');
  return { solver: login(user), head };
}

/** The accepted solution of a bounty, read from GitHub: the accept comment that stands, or the one solution merged alone. */
export function acceptanceOf(root: string, place: Place): Acceptance | null {
  const { answer } = readChoice(root, place);
  if (answer.kind !== 'accepted' && answer.kind !== 'merged') return null;
  const { solver, head } = solverOf(root, place, answer.number);
  return { n: answer.number, commit: answer.kind === 'accepted' ? answer.commit : head, solver };
}

const placeOf = (record: BountyRecord): Place => ({
  id: record.id, repository: record.github.repository, number: record.github.issue!.number,
  poster: posterOf(record.github), branch: record.github.branch
});

/** The acceptance of a posted bounty's record, read from GitHub now. */
export const acceptanceFor = (root: string, record: BountyRecord): Acceptance | null => acceptanceOf(root, placeOf(record));

/** Puts the acceptance GitHub states on the record: the stage is `accepted` when there is one. */
export function readStanding(root: string, record: BountyRecord): void {
  const accepted = acceptanceFor(root, record);
  if (accepted === null) return;
  record.accepted = accepted;
  record.stage = 'accepted';
}

/** The pull requests GitHub marks merged into a posted bounty's branch, read now; the poster's own are never among them. */
export function mergedOf(root: string, record: BountyRecord): MergedSolution[] {
  const { repository, issue, branch, commit } = record.github;
  return issue === null ? [] : mergedSolutions(root, repository, branch, posterOf(record.github), commit);
}

export interface NotAccepted { readonly n: number; readonly commit: string; readonly state: 'merged' | 'may-be-merged' | 'in-main' }
/** What waits for the poster's choice, as `status` read it: merged solutions, and open ones already in this copy's branch. */
export function notAccepted(record: BountyRecord): NotAccepted[] {
  if (record.accepted !== undefined) return [];
  const merged = (record.merged ?? []).map(solution => ({ n: solution.n, commit: solution.head, state: solution.unconfirmed ? 'may-be-merged' as const : 'merged' as const }));
  const held = (record.inMain ?? []).filter(open => !merged.some(solution => solution.n === open.n)).map(open => ({ ...open, state: 'in-main' as const }));
  return [...merged, ...held];
}

/** A posted bounty as a command that decides on a solution takes it. */
function postedRecord(root: string, id: string): { record: BountyRecord; repository: string; number: number; poster: string; branch: string } {
  const record = loadRecord(root, id);
  const publication = record.github;
  if (record.stage === 'posting' || publication.issue === null) throw new BountyRefused('not-github-posted', `${id} is not posted to GitHub; nothing was sent; next: omakase-box status ${id}`);
  return { record, repository: publication.repository, number: publication.issue.number, poster: publication.account, branch: publication.branch };
}

const issueOf = (root: string, repository: string, number: number): Record<string, unknown> => {
  const issue = api(root, `repos/${repository}/issues/${number}`);
  if (!isObject(issue) || (issue['state'] !== 'open' && issue['state'] !== 'closed')) throw new BountyRefused('github-response-invalid', 'GitHub returned an unreadable issue; nothing was sent; next: check gh and run the same command again');
  return issue;
};

export function setIssueState(root: string, repository: string, number: number, state: 'open' | 'closed'): void {
  if (issueOf(root, repository, number)['state'] === state) return;
  const changed = api(root, `repos/${repository}/issues/${number}`, { state }, 'PATCH');
  if (!isObject(changed) || changed['state'] !== state) throw new BountyRefused('github-response-invalid', `GitHub did not confirm the issue is ${state}; next: run the same command again`);
}

function postComment(root: string, repository: string, number: number, body: string): void {
  const response = api(root, `repos/${repository}/issues/${number}/comments`, { body });
  if (!isObject(response) || response['body'] !== body) throw new BountyRefused('github-response-invalid', 'GitHub did not confirm the comment; next: run the same command again, which posts nothing twice');
}

/**
 * The lines an acceptance prints: who was accepted, and with a reward one payment line from one read of the website. A
 * page that shows this acceptance says who pays. One that shows none yet is believed only when it says the payment is
 * automatic or the owner's. One that shows another pull request, or cannot be read, says neither.
 */
export function acceptedLines(record: BountyRecord, n: number, solver: string): string[] {
  const id = record.id;
  const amount = boundAmount(record);
  const accepted = `Accepted: #${n} by ${solverPayee(solver)}.`;
  if (amount === undefined || amount <= 0) return [accepted];
  const board = boardAddress();
  return [accepted, paymentLine(id, amount, solver, board === '' ? undefined : payingAfterAccept(id, n, solver, board))];
}

function payingAfterAccept(id: string, n: number, solver: string, board: string): Paying {
  const unknown: Paying = { way: 'unknown', board };
  const read = readBountyDetail(id);
  if ('failed' in read) return unknown;
  const shown = isObject(read.detail['bounty']) ? read.detail['bounty']['accepted'] : undefined;
  const paying = checkedPaying(read.detail, id, solver, board);
  if (isObject(shown)) return shown['pull_request'] === n ? paying : unknown;
  return shown === null && (paying.way === 'automatic' || paying.way === 'owner') ? paying : unknown;
}

/**
 * The pull request and commit a solution names, read from GitHub and checked: the number is a pull request, the commit is
 * its present head (by prefix), and the pull request is open or merged into this bounty's branch.
 */
export function readSolution(root: string, id: string, record: BountyRecord, repository: string, n: number, commit: string): { head: string; solver: string } {
  if (!Number.isSafeInteger(n) || n < 1) throw new BountyRefused('github-pr-missing', 'next: name an existing pull request number');
  let pull: unknown;
  try { pull = api(root, `repos/${repository}/pulls/${n}`); }
  catch { throw new BountyRefused('github-pr-missing', `#${n} cannot be read in ${repository}; nothing was sent; next: omakase-box status ${id}`); }
  if (!isObject(pull) || !isObject(pull['head']) || typeof pull['head']['sha'] !== 'string' || !isObject(pull['user'])) throw new BountyRefused('github-response-invalid', 'GitHub returned unreadable pull request facts; nothing was sent; next: check gh and run the same command again');
  if (!/^[a-f\d]{7,40}$/i.test(commit)) throw new BountyRefused('commit-missing', `name the commit ${id} #${n} shows in look, seven or more characters; nothing was sent; next: omakase-box look ${id} ${n}`);
  const head = pull['head']['sha'].toLowerCase();
  if (!head.startsWith(commit.toLowerCase())) throw new BountyRefused('pull-request-moved', `#${n} is at ${head.slice(0, 7)}, not ${commit.slice(0, 12)}; nothing was sent; next: omakase-box look ${id} ${n}`);
  const base = isObject(pull['base']) ? pull['base'] : {};
  const author = { login: String(pull['user']['login']), id: typeof pull['user']['id'] === 'number' ? pull['user']['id'] : null };
  if (base['ref'] !== record.github.branch || !isObject(base['repo']) || base['repo']['full_name'] !== repository || samePerson(author, posterOf(record.github))) throw new BountyRefused('pull-request-not-on-bounty', `#${n} is not a solution to ${id}; nothing was sent; next: omakase-box status ${id}`);
  const merged = pull['merged_at'] !== null && pull['merged_at'] !== undefined;
  if (!merged && pull['state'] !== 'open') throw new BountyRefused('pull-request-not-open', `#${n} is closed without a merge; nothing was sent; next: omakase-box status ${id}`);
  return { head, solver: login(pull['user']['login']) };
}

/** The accept comment that stands on a bounty, as the pull request and commit it names, or null. */
export interface Standing { readonly n: number; readonly commit: string }
const standingIn = (answer: Answer): Standing | null => answer.kind === 'accepted' ? { n: answer.number, commit: answer.commit } : null;

/** The acceptance comment that stands on a posted bounty, read from GitHub now, or null. */
export function standingAccept(root: string, record: BountyRecord): Standing | null {
  return record.github.issue === null ? null : standingIn(readChoice(root, placeOf(record)).answer);
}

/** What an accept settles once the decision is made: the pull request, its head, and the standing accept. */
export interface PendingAcceptance { readonly repository: string; readonly number: number; readonly n: number; readonly head: string; readonly standing: Standing | null }

/**
 * Settles the acceptance: posts the comment when none stands (a standing one for the same pull request is never posted
 * again), then closes the issue. Running again finishes a stop halfway. Returns whether it posted. `uncommented` names the
 * refusal when the comment cannot be written.
 */
export function recordAcceptance(root: string, id: string, pending: PendingAcceptance, uncommented?: (failed: BountyRefused) => BountyRefused): boolean {
  let posted = false;
  if (pending.standing === null) {
    try { postComment(root, pending.repository, pending.number, acceptText(id, pending.n, pending.head)); }
    catch (error) { throw error instanceof BountyRefused && uncommented !== undefined ? uncommented(error) : error; }
    posted = true;
  }
  setIssueState(root, pending.repository, pending.number, 'closed');
  return posted;
}

/**
 * Every refusal of `accept`, before anything changes; `apply` runs the same ones. The poster's account, a readable block,
 * this bounty's pull request at its present commit, a stated reward where needed, and no other solution accepted. A closed
 * bounty with nothing accepted can still be accepted. `retry` is the command a reward refusal names.
 */
export function checkAccept(root: string, id: string, n: number, commit: string, reward: string | undefined, retry: string): { record: BountyRecord; solver: string; pending: PendingAcceptance } {
  const { record, repository, number, poster, branch } = postedRecord(root, id);
  requireBlock(id, record.github);
  if (signedAccount(root) !== poster) throw new BountyRefused('accept-not-yours', `${id} was posted by ${poster}; nothing was sent; next: sign in as ${poster}`);
  const { head, solver } = readSolution(root, id, record, repository, n, commit);
  requireStatedReward(record, reward, retry);
  const standing = standingIn(readChoice(root, placeOf(record)).answer);
  if (standing !== null && !(standing.n === n && standing.commit === head)) {
    throw new BountyRefused('already-accepted', `#${standing.n} is accepted; nothing was sent; next: omakase-box unaccept ${id}`);
  }
  if (standing === null) {
    // BT116: with no accept comment, a merged solution is the accepted one. Another solution is refused, naming the merged one.
    // One pushed by hand was merged by nobody: it cannot be accepted over a real merge.
    const merged = mergedSolutions(root, repository, branch, posterOf(record.github), record.github.commit).filter(solution => !solution.unconfirmed);
    if (merged.length > 0 && !merged.some(solution => solution.n === n)) {
      const next = merged.length === 1 ? `omakase-box status ${id}` : `omakase-box accept ${id} <number> <commit>, for one of the merged ones`;
      throw new BountyRefused('already-accepted', `${mergedWords(merged)}; nothing was sent; next: ${next}`);
    }
  }
  return { record, solver, pending: { repository, number, n, head, standing } };
}

export interface AcceptResult { readonly lines: readonly string[]; readonly n: number; readonly commit: string; readonly solver: string; readonly posted: boolean; readonly amount: number | undefined }

export function acceptBounty(root: string, id: string, n: number, commit: string, options: { readonly reward?: string } = {}): AcceptResult {
  const { record, solver, pending } = checkAccept(root, id, n, commit, options.reward, `omakase-box accept ${id} ${n} ${commit}`);
  const posted = recordAcceptance(root, id, pending);
  return { lines: acceptedLines(record, n, solver), n, commit: pending.head, solver, posted, amount: boundAmount(record) };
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
  const { decisions, answer } = readChoice(root, placeOf(record));
  const standing = standingIn(answer);
  const lastAccept = [...decisions].reverse().find(decision => decision.kind === 'accept') as Extract<Decision, { kind: 'accept' }> | undefined;
  // BT116: a merged solution that stands cannot be withdrawn; with no comment, one merged solution stands on its own.
  const merged = mergedSolutions(root, repository, branch, posterOf(record.github), record.github.commit);
  const sole = (): MergedSolution | undefined => soleMerged(root, repository, branch, posterOf(record.github), merged);
  const withdrawnMerged = standing === null ? sole() : merged.find(solution => solution.n === standing.n);
  if (withdrawnMerged !== undefined) throw new BountyRefused('merged-not-withdrawn', `${mergedWords([withdrawnMerged])}; merged work cannot be withdrawn; nothing was sent; next: omakase-box status ${id}`);
  if (standing === null) {
    // Stopped halfway: the unaccept comment is posted but the issue is still closed. Running again finishes the reopening.
    const last = decisions.at(-1);
    // A removed branch says the bounty was closed afterwards: it is not reopened.
    if (last?.kind === 'unaccept' && issueOf(root, repository, number)['state'] === 'closed' && remoteBranchSha(root, repository, branch) !== null) {
      setIssueState(root, repository, number, 'open');
      return { lines: [`Withdrawn${lastAccept === undefined ? '' : `: #${lastAccept.number}`}. The bounty is open again.`], n: lastAccept?.number ?? null };
    }
    throw new BountyRefused('not-accepted', `${id} has no accepted solution; nothing was sent; next: omakase-box status ${id}`);
  }
  const detail = readBountyDetail(id);
  // A bounty the website does not list for being above the owner's maximum: no payment of it can have started.
  if ('failed' in detail) {
    if (!(detail.notListed === true && aboveMaximumOf(detail.text ?? '', record.github))) throw new BountyRefused('board-unreachable', `Omakase Box cannot be read, so payment cannot be checked; nothing was sent; next: run the same command again later`);
  } else if (paymentStarted(detail.detail)) throw new BountyRefused('payment-started', `payment has started for ${id}; nothing was sent; next: omakase-box status ${id}`);
  postComment(root, repository, number, unacceptText(id));
  // With one merged solution left, that merge stands as the acceptance: the issue stays closed.
  const kept = sole();
  if (kept === undefined) {
    setIssueState(root, repository, number, 'open');
    return { lines: [`Withdrawn: #${standing.n}. The bounty is open again.`], n: standing.n };
  }
  return { lines: [`Withdrawn: #${standing.n}. #${kept.n} is merged, so the bounty stays accepted for it.`], n: standing.n };
}

/**
 * BT107: the last line of `look` on a posted bounty: what merging means, before anyone merges. Nothing accepted: accept or
 * apply both settle it, and the owed amount rides only with a reward. This one accepted: apply. Another solution accepted:
 * unaccept first.
 */
export function mergeMeaningLine(root: string, record: BountyRecord, attempt: { readonly n: number; readonly commit: string; readonly author?: string }): string {
  const pr = attempt.n;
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

/** Whether GitHub marks pull request n merged. A pull request GitHub no longer has is not; any other failed read is no answer. */
export function isMergedOnGitHub(root: string, repository: string, n: number): boolean {
  try {
    const pull = api(root, `repos/${repository}/pulls/${n}`);
    return isObject(pull) && typeof pull['merged_at'] === 'string';
  } catch (error) {
    if (error instanceof BountyRefused && error.reason === 'github-pr-missing') return false;
    throw error;
  }
}
