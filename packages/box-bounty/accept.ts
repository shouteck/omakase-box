// BT105: `accept`. Accepting is final in the tool, as merging is. It names the one solution the owner pays for and closes the issue; merging is
// a separate step. The state is not kept on this computer: it is the poster's own comment on the issue, read each time.
// What the comments and pull requests add up to is decided by decisions.ts, which the website uses too.
import { requireBlock } from './rebuild.js';
import { BountyRefused } from './errors.js';
import { boardAddress, readBountyDetail, tellAccepted, websiteDisputed, websiteRecord, type Told, type WebsiteRecord } from './board.js';
import { acceptText, answerOf, decisionOf, samePerson, type Account, type Answer, type Decision } from './decisions.js';
import { boundAmount } from './format.js';
import { api, isObject, login, pagesOnce, remoteBranchSha, signedAccount } from './gh.js';
import { checkedPaying, paymentLine, requireStatedReward, type Paying } from './pay.js';
import { solverPayee } from './untrusted.js';
import { bountyPulls, mergedSolutions, mergedWords, posterOf, pullFacts, type MergedSolution } from './merged-solutions.js';
import { loadRecord, type Acceptance, type BountyRecord } from './record.js';

export { acceptText };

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

/** What is accepted: the website's record where it has one, else what the poster's accepts and the pull requests add up to, all read now. */
export function readChoice(root: string, place: Place, recorded: WebsiteRecord | null): Answer {
  if (recorded !== null) return answerOf([], [], place.poster, recorded);
  return answerFrom(root, place, decisionsOn(root, place));
}

function answerFrom(root: string, place: Place, decisions: readonly Decision[]): Answer {
  // An accept that names a pull request whose solver cannot be read is no answer, never "nothing accepted".
  for (const decision of decisions) if (bountyPulls(root, place.repository, place.branch).some(pull => isObject(pull) && pull['number'] === decision.number)) solverOf(root, place, decision.number);
  return answerOf(decisions, pullFacts(root, place.repository, place.branch), place.poster);
}

const recordedFor = (place: Place): WebsiteRecord | null => websiteRecord(place.id, place.repository, place.number);

/** The solver of a pull request in the listing: one that cannot be read is no answer, never "nothing accepted". */
function solverOf(root: string, { repository, branch }: Place, n: number): { solver: string; head: string } {
  const entry = bountyPulls(root, repository, branch).find(pull => isObject(pull) && pull['number'] === n);
  const user = isObject(entry) && isObject(entry['user']) ? entry['user']['login'] : null;
  const head = isObject(entry) && isObject(entry['head']) && typeof entry['head']['sha'] === 'string' ? entry['head']['sha'].toLowerCase() : '';
  if (typeof user !== 'string') throw new BountyRefused('github-response-invalid', 'GitHub returned unreadable pull request facts; nothing was written; next: check gh and run the same command again');
  return { solver: login(user), head };
}

/** The accepted solution of a bounty: the website's record, the accept comment that stands, or the one solution merged alone. */
export function acceptanceOf(root: string, place: Place, recorded: WebsiteRecord | null = recordedFor(place)): Acceptance | null {
  if (recorded !== null) return { n: recorded.number, commit: recorded.commit, solver: recorded.author };
  const answer = readChoice(root, place, null);
  if (answer.kind !== 'accepted' && answer.kind !== 'merged') return null;
  const { solver, head } = solverOf(root, place, answer.number);
  return { n: answer.number, commit: answer.kind === 'accepted' ? answer.commit : head, solver };
}

const placeOf = (record: BountyRecord): Place => ({
  id: record.id, repository: record.github.repository, number: record.github.issue!.number,
  poster: posterOf(record.github), branch: record.github.branch
});

/** The acceptance of a posted bounty's record, read now. */
export const acceptanceFor = (root: string, record: BountyRecord): Acceptance | null => acceptanceOf(root, placeOf(record));

/** Puts the acceptance on the record, from the website's record already read or else GitHub: the stage is `accepted` when there is one. */
export function readStanding(root: string, record: BountyRecord, recorded: WebsiteRecord | null): void {
  const accepted = acceptanceOf(root, placeOf(record), recorded);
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

/** Posts the comment and returns its id. */
function postComment(root: string, repository: string, number: number, body: string): number | undefined {
  const response = api(root, `repos/${repository}/issues/${number}/comments`, { body });
  if (!isObject(response) || response['body'] !== body) throw new BountyRefused('github-response-invalid', 'GitHub did not confirm the comment; next: run the same command again, which posts nothing twice');
  return typeof response['id'] === 'number' ? response['id'] : undefined;
}

/** What the website holds after a command accepted: its answer to being told, and `recorded` as `--json` says it. */
export interface Website { readonly recorded: boolean | null; readonly told?: Told }

/**
 * The lines an acceptance prints: who was accepted, then what the website holds when it is not this acceptance, then with
 * a reward one payment line. A page that shows this acceptance says who pays. One that shows none yet is believed only
 * when it says the payment is automatic or the owner's. One that shows another pull request, or cannot be read, says
 * neither.
 */
export function acceptedLines(record: BountyRecord, n: number, solver: string, website: Website = { recorded: null }): string[] {
  const id = record.id;
  const amount = boundAmount(record);
  const paid = amount !== undefined && amount > 0;
  const board = boardAddress();
  const { told } = website;
  const lines = [`Accepted: #${n} by ${solverPayee(solver)}.`];
  const held = told?.listed === true ? told.record : null;
  if (held !== null && held.number !== n) return [...lines, `The website has #${held.number} as accepted.`];
  const pending = told?.listed === true && held === null;
  if (pending) lines.push('The website has not recorded it yet; it will follow by itself.');
  if (!paid) return lines;
  if (board === '') return [...lines, paymentLine(id, amount, solver, undefined)];
  const paying: Paying = pending ? { way: 'unknown', board }
    : told?.listed === true && told.detail !== null ? payingFrom(told.detail, id, n, solver, board)
      : payingAfterAccept(id, n, solver, board);
  return [...lines, paymentLine(id, amount, solver, paying)];
}

function payingFrom(detail: Record<string, unknown>, id: string, n: number, solver: string, board: string): Paying {
  const unknown: Paying = { way: 'unknown', board };
  const shown = isObject(detail['bounty']) ? detail['bounty']['accepted'] : undefined;
  const paying = checkedPaying(detail, id, solver, board);
  if (isObject(shown)) return shown['pull_request'] === n ? paying : unknown;
  return shown === null && (paying.way === 'automatic' || paying.way === 'owner') ? paying : unknown;
}

function payingAfterAccept(id: string, n: number, solver: string, board: string): Paying {
  const read = readBountyDetail(id);
  return 'failed' in read ? { way: 'unknown', board } : payingFrom(read.detail, id, n, solver, board);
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

/**
 * The acceptance that stands on a bounty, as the pull request and commit it names, or null. `comment`: the id of the
 * accept comment, when a comment is what says it stands.
 */
export interface Standing { readonly n: number; readonly commit: string; readonly comment?: number }

function standingOn(root: string, place: Place, recorded: WebsiteRecord | null): Standing | null {
  if (recorded !== null) return { n: recorded.number, commit: recorded.commit };
  const decisions = decisionsOn(root, place);
  const answer = answerFrom(root, place, decisions);
  if (answer.kind !== 'accepted') return null;
  const comment = decisions.find(decision => decision.at === answer.at && decision.number === answer.number && decision.commit === answer.commit)!.id;
  return { n: answer.number, commit: answer.commit, comment };
}

/** The acceptance that stands on a posted bounty by the website's record or a comment, read now, or null. */
export function standingAccept(root: string, record: BountyRecord): Standing | null {
  if (record.github.issue === null) return null;
  const place = placeOf(record);
  return standingOn(root, place, recordedFor(place));
}

/** What an accept settles once the decision is made: the pull request, its head, and the standing accept. */
export interface PendingAcceptance { readonly repository: string; readonly number: number; readonly n: number; readonly head: string; readonly standing: Standing | null }

/**
 * Settles the acceptance: posts the comment when none stands (a standing one for the same pull request is never posted
 * again), tells the website of it, then closes the issue. Running again finishes a stop halfway. `posted`: whether it
 * posted. `uncommented` names the refusal when the comment cannot be written.
 */
export function recordAcceptance(root: string, id: string, pending: PendingAcceptance, uncommented?: (failed: BountyRefused) => BountyRefused): { posted: boolean; website: Website } {
  let comment = pending.standing?.comment;
  const posted = pending.standing === null;
  if (posted) {
    try { comment = postComment(root, pending.repository, pending.number, acceptText(id, pending.n, pending.head)); }
    catch (error) { throw error instanceof BountyRefused && uncommented !== undefined ? uncommented(error) : error; }
  }
  const website = tell(id, pending, comment);
  setIssueState(root, pending.repository, pending.number, 'closed');
  return { posted, website };
}

/** A standing acceptance with no comment to name is the website's own record, or one merge the website reads for itself. */
function tell(id: string, { repository, number, n }: PendingAcceptance, comment: number | undefined): Website {
  if (boardAddress() === '') return { recorded: null };
  if (comment === undefined) return { recorded: websiteRecord(id, repository, number)?.number === n };
  const told = tellAccepted(id, comment, repository, number);
  return { recorded: told.listed ? told.record?.number === n : null, told };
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
  const place = placeOf(record);
  const recorded = recordedFor(place);
  let standing = standingOn(root, place, recorded);
  // A refunded payment leaves the acceptance unpaid: another solution may be accepted, unless the recorded one is merged.
  if (recorded?.refunded === true && recorded.number !== n && !mergedOf(root, record).some(solution => solution.n === recorded.number && !solution.unconfirmed)) standing = null;
  if (standing !== null && !(standing.n === n && standing.commit === head)) {
    throw new BountyRefused('already-accepted', `#${standing.n} is accepted; nothing was sent`);
  }
  // A payment in dispute: nothing is accepted on it. With no record the merged solution is the one paid for.
  const paidFor = standing === null && websiteDisputed(id) ? mergedOf(root, record)[0] : undefined;
  if (paidFor !== undefined) throw new BountyRefused('already-accepted', `#${paidFor.n} is accepted; nothing was sent`);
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

export interface AcceptResult { readonly lines: readonly string[]; readonly n: number; readonly commit: string; readonly solver: string; readonly posted: boolean; readonly amount: number | undefined; readonly recorded: boolean | null }

export function acceptBounty(root: string, id: string, n: number, commit: string, options: { readonly reward?: string } = {}): AcceptResult {
  const { record, solver, pending } = checkAccept(root, id, n, commit, options.reward, `omakase-box accept ${id} ${n} ${commit}`);
  const { posted, website } = recordAcceptance(root, id, pending);
  return { lines: acceptedLines(record, n, solver, website), n, commit: pending.head, solver, posted, amount: boundAmount(record), recorded: website.recorded };
}

/**
 * BT107: the last line of `look` on a posted bounty: what merging means, before anyone merges. Nothing accepted: accept or
 * apply both settle it, and the owed amount rides only with a reward. This one accepted: apply. Another solution accepted:
 * the line names it.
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
  return `next: #${standing.n} is accepted`;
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
