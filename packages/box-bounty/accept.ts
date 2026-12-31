// BT105: `accept`. Accepting is final in the tool. It names the one solution the owner pays for and leaves the issue, the
// branch and the pull requests as they are (AC1): merging is a separate step, and `close` ends the bounty. The state is not kept
// on this computer. With a website set it is the website's record, and only that: `accept` posts the poster's comment and has
// the website record it before the command ends. With no website it is the poster's own comment on the issue, read each time.
// What comments and pull requests add up to is decided by decisions.ts, which the website uses too.
import { requireBlock } from './rebuild.js';
import { BountyRefused } from './errors.js';
import { boardAddress, listedHere, listedReward, readBountyDetail, rewardOf, tellAccepted, UNREACHABLE_LINE, websiteDown, websiteRecord, type WebsiteRecord } from './board.js';
import { acceptText, answerOf, decisionOf, samePerson, type Account, type Answer, type Decision, type PullFacts } from './decisions.js';
import { api, invalid, isObject, login, pagesOnce, readOnlyApi, signedAccount, type GitHubPublication, type GitHubReadOptions } from './gh.js';
import { checkedPaying, paymentLine, type Paying } from './pay.js';
import { solverPayee } from './untrusted.js';
import { loadRecord, type Acceptance, type BountyRecord } from './record.js';

export { acceptText };

/** Where one bounty is on GitHub, and who posted it. */
export interface Place { readonly id: string; readonly repository: string; readonly number: number; readonly poster: Account; readonly branch: string }

/** The poster of a bounty: the login, and GitHub's id where this run read the issue. */
export const posterOf = (publication: Pick<GitHubPublication, 'account' | 'accountId'>): Account => ({ login: publication.account, id: publication.accountId });

/** The one listing of a bounty's pull requests (all states, the bounty branch as base): status, look and accept all read it. */
export const bountyPulls = (root: string, repository: string, branch: string, options: GitHubReadOptions = {}): unknown[] =>
  pagesOnce(root, `repos/${repository}/pulls?state=all&base=${encodeURIComponent(branch)}`, options);

/** Every pull request of the listing as facts; one that names no number or no account is left out. */
const pullFacts = (root: string, repository: string, branch: string): PullFacts[] => bountyPulls(root, repository, branch).flatMap(entry => {
  if (!isObject(entry) || !isObject(entry['user']) || typeof entry['number'] !== 'number' || typeof entry['user']['login'] !== 'string') return [];
  const base = isObject(entry['base']) ? entry['base'] : {};
  return [{
    number: entry['number'], author: { login: entry['user']['login'], id: typeof entry['user']['id'] === 'number' ? entry['user']['id'] : null },
    intoBranch: base['ref'] === branch && isObject(base['repo']) && base['repo']['full_name'] === repository
  }];
});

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

/** What is accepted: the website's record; with no website set, the poster's accept that stands, read now. A website that
    gives no record says nothing is accepted, so a caller asks first whether it could be reached (websiteDown). */
export function readChoice(root: string, place: Place, recorded: WebsiteRecord | null): Answer {
  if (recorded !== null) return answerOf([], [], place.poster, recorded);
  if (boardAddress() !== '') return { kind: 'none' };
  return answerFrom(root, place, decisionsOn(root, place));
}

function answerFrom(root: string, place: Place, decisions: readonly Decision[]): Answer {
  // An accept that names a pull request whose solver cannot be read is no answer, never "nothing accepted".
  for (const decision of decisions) if (bountyPulls(root, place.repository, place.branch).some(pull => isObject(pull) && pull['number'] === decision.number)) solverOf(root, place, decision.number);
  return answerOf(decisions, pullFacts(root, place.repository, place.branch), place.poster);
}

const recordedFor = (place: Place): WebsiteRecord | null => websiteRecord(place.id, place.repository, place.number);

/** The solver of a pull request in the listing: one that cannot be read is no answer, never "nothing accepted". */
function solverOf(root: string, { repository, branch }: Place, n: number): string {
  const entry = bountyPulls(root, repository, branch).find(pull => isObject(pull) && pull['number'] === n);
  const user = isObject(entry) && isObject(entry['user']) ? entry['user']['login'] : null;
  if (typeof user !== 'string') throw new BountyRefused('github-response-invalid', 'GitHub returned unreadable pull request facts; nothing was written');
  return login(user);
}

/** The accepted solution of a bounty: the website's record, or with no website set the accept comment that stands. */
export function acceptanceOf(root: string, place: Place, recorded: WebsiteRecord | null = recordedFor(place)): Acceptance | null {
  if (recorded !== null) return { n: recorded.number, commit: recorded.commit, solver: recorded.author };
  if (boardAddress() !== '') return null;
  const answer = readChoice(root, place, null);
  if (answer.kind !== 'accepted') return null;
  return { n: answer.number, commit: answer.commit, solver: solverOf(root, place, answer.number) };
}

const placeOf = (record: BountyRecord): Place => ({
  id: record.id, repository: record.github.repository, number: record.github.issue!.number,
  poster: posterOf(record.github), branch: record.github.branch
});

/** The acceptance of a posted bounty's record, read now. */
export const acceptanceFor = (root: string, record: BountyRecord): Acceptance | null => acceptanceOf(root, placeOf(record));

/** Puts the acceptance on the record: the stage is `accepted` when there is one. */
export function readStanding(root: string, record: BountyRecord): void {
  const accepted = acceptanceFor(root, record);
  if (accepted === null) return;
  record.accepted = accepted;
  record.stage = 'accepted';
}

/** The merged solutions that wait for the poster's choice, as `status` read them. */
export interface NotAccepted { readonly n: number; readonly commit: string; readonly state: 'merged' }
export function notAccepted(record: BountyRecord): NotAccepted[] {
  if (record.accepted !== undefined) return [];
  return (record.merged ?? []).map(solution => ({ n: solution.n, commit: solution.head, state: 'merged' as const }));
}

/** A posted bounty as a command that decides on a solution takes it. */
function postedRecord(root: string, id: string): { record: BountyRecord; repository: string; number: number; poster: string; branch: string } {
  const record = loadRecord(root, id);
  const publication = record.github;
  if (record.stage === 'posting' || publication.issue === null) throw new BountyRefused('not-github-posted', `${id} is not posted to GitHub; nothing was sent`);
  return { record, repository: publication.repository, number: publication.issue.number, poster: publication.account, branch: publication.branch };
}

const issueOf = (root: string, repository: string, number: number): Record<string, unknown> => {
  const issue = api(root, `repos/${repository}/issues/${number}`);
  if (!isObject(issue) || (issue['state'] !== 'open' && issue['state'] !== 'closed')) throw new BountyRefused('github-response-invalid', 'GitHub returned an unreadable issue; nothing was sent');
  return issue;
};

/** The bounty's issue on GitHub, read now: open or closed. A read GitHub refuses is refused with GitHub's own reason (BT117). */
export function issueStateOf(root: string, repository: string, number: number): 'open' | 'closed' {
  const issue = readOnlyApi(root, `repos/${repository}/issues/${number}`);
  const state = isObject(issue) ? issue['state'] : undefined;
  if (state === 'open' || state === 'closed') return state;
  return invalid('github-response-invalid', `GitHub did not say issue #${number} on ${repository} is open or closed; nothing changed`);
}

export function setIssueState(root: string, repository: string, number: number, state: 'open' | 'closed'): void {
  if (issueOf(root, repository, number)['state'] === state) return;
  const changed = api(root, `repos/${repository}/issues/${number}`, { state }, 'PATCH');
  if (!isObject(changed) || changed['state'] !== state) throw new BountyRefused('github-response-invalid', `GitHub did not confirm the issue is ${state}`);
}

/** Posts the comment and returns its id. */
function postComment(root: string, repository: string, number: number, body: string): number {
  const response = api(root, `repos/${repository}/issues/${number}/comments`, { body });
  if (!isObject(response) || response['body'] !== body || typeof response['id'] !== 'number') throw new BountyRefused('github-response-invalid', 'GitHub did not confirm the comment');
  return response['id'];
}

/** What a command knows of the website's record after accepting: true, or null with no website. `detail`: the website's
    answer to being told, where this command told it. */
export interface Website { readonly recorded: true | null; readonly detail?: Record<string, unknown> | null }

/** The lines an acceptance prints: who was accepted, then with a reward one payment line. */
export function acceptedLines(record: BountyRecord, n: number, solver: string, website: Website = { recorded: null }): string[] {
  const id = record.id;
  const amount = rewardOf(record);
  const board = boardAddress();
  const lines = [`Accepted: #${n} by ${solverPayee(solver)}.`];
  if (amount === null || amount <= 0) return lines;
  if (board === '') return [...lines, paymentLine(id, amount, solver, undefined)];
  const paying = website.detail ? payingFrom(website.detail, id, n, solver, board) : payingAfterAccept(id, n, solver, board);
  return [...lines, paymentLine(id, amount, solver, paying)];
}

function payingFrom(detail: Record<string, unknown>, id: string, n: number, solver: string, board: string): Paying {
  const shown = isObject(detail['bounty']) ? detail['bounty']['accepted'] : undefined;
  return isObject(shown) && shown['pull_request'] === n ? checkedPaying(detail, id, solver, board) : { way: 'unknown', board };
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
  if (!Number.isSafeInteger(n) || n < 1) throw new BountyRefused('github-pr-missing', 'that is not a pull request number');
  let pull: unknown;
  try { pull = api(root, `repos/${repository}/pulls/${n}`); }
  catch { throw new BountyRefused('github-pr-missing', `#${n} cannot be read in ${repository}; nothing was sent`); }
  if (!isObject(pull) || !isObject(pull['head']) || typeof pull['head']['sha'] !== 'string' || !isObject(pull['user'])) throw new BountyRefused('github-response-invalid', 'GitHub returned unreadable pull request facts; nothing was sent');
  if (!/^[a-f\d]{7,40}$/i.test(commit)) throw new BountyRefused('commit-missing', 'that is not a commit: seven or more characters are needed; nothing was sent');
  const head = pull['head']['sha'].toLowerCase();
  if (!head.startsWith(commit.toLowerCase())) throw new BountyRefused('pull-request-moved', `#${n} is at ${head.slice(0, 7)}, not ${commit.slice(0, 12)}; nothing was sent`);
  const base = isObject(pull['base']) ? pull['base'] : {};
  const author = { login: String(pull['user']['login']), id: typeof pull['user']['id'] === 'number' ? pull['user']['id'] : null };
  if (base['ref'] !== record.github.branch || !isObject(base['repo']) || base['repo']['full_name'] !== repository || samePerson(author, posterOf(record.github))) throw new BountyRefused('pull-request-not-on-bounty', `#${n} is not a solution to ${id}; nothing was sent`);
  const merged = pull['merged_at'] !== null && pull['merged_at'] !== undefined;
  if (!merged && pull['state'] !== 'open') throw new BountyRefused('pull-request-not-open', `#${n} is closed without a merge; nothing was sent`);
  return { head, solver: login(pull['user']['login']) };
}

/** The acceptance that stands on a bounty, as the pull request and commit it names, or null. */
export interface Standing { readonly n: number; readonly commit: string }

function standingOn(root: string, place: Place, recorded: WebsiteRecord | null): Standing | null {
  const answer = readChoice(root, place, recorded);
  return answer.kind === 'accepted' ? { n: answer.number, commit: answer.commit } : null;
}

/** What an accept settles once the decision is made: where the bounty is, the pull request, its head, and the standing
    accept. `since`: the time of a refunded record this accept is to take the place of. */
export interface PendingAcceptance { readonly place: Place; readonly n: number; readonly head: string; readonly standing: Standing | null; readonly since?: string }

/** The id of the poster's own unedited comment that already accepts this solution at this commit, or undefined: the latest,
    and in place of a refunded record only one made after it. */
function ownComment(root: string, { place, n, head, since }: PendingAcceptance): number | undefined {
  return decisionsOn(root, place).filter(decision => decision.number === n && decision.commit === head
    && (since === undefined || Date.parse(decision.at) > Date.parse(since))).at(-1)?.id;
}

/**
 * Records the acceptance. With no website: posts the comment unless the accept stands. With one: unless its record already
 * holds this solution, posts the comment (or takes the poster's own that is there) and has the website record it; an answer
 * that does not hold this very solution fails the command. The issue is left as it is: `close` closes it. Running again
 * finishes a stop halfway. `posted`: whether it posted.
 */
export function recordAcceptance(root: string, id: string, pending: PendingAcceptance): { posted: boolean; website: Website } {
  const { place, n, head, standing } = pending;
  const board = boardAddress() !== '';
  if (standing !== null) return { posted: false, website: { recorded: board ? true : null } };
  const existing = board ? ownComment(root, pending) : undefined;
  const comment = existing ?? postComment(root, place.repository, place.number, acceptText(id, n, head));
  const posted = existing === undefined;
  if (!board) return { posted, website: { recorded: null } };
  const told = tellAccepted(id, comment, place.repository, place.number);
  const shown = told.listed ? told.record : null;
  // A refunded solution still shown in place of this one is a record that has not changed.
  if (shown === null || shown.refunded && shown.number !== n) throw new BountyRefused('accept-not-recorded', 'Not accepted: Omakase Box did not record it; try again');
  if (shown.number !== n || shown.commit !== head) throw alreadyAccepted(shown.number);
  return { posted, website: { recorded: true, detail: told.listed ? told.detail : null } };
}

const alreadyAccepted = (n: number): BountyRefused => new BountyRefused('already-accepted', `#${n} is accepted; nothing was sent`);

/**
 * Every refusal of `accept`, before anything changes. The poster's account, a readable block,
 * this bounty's pull request at its present commit, and no other solution accepted. A closed bounty with nothing accepted can
 * still be accepted.
 */
export function checkAccept(root: string, id: string, n: number, commit: string): { record: BountyRecord; solver: string; pending: PendingAcceptance } {
  const { record, repository, number, poster } = postedRecord(root, id);
  // Without a block, the bounty's terms are the website's where it lists this very issue.
  if (record.github.noBlock === true && listedReward(id, repository, number) === null) requireBlock(id, record.github);
  if (signedAccount(root) !== poster) throw new BountyRefused('accept-not-yours', `${id} was posted by ${poster}; nothing was sent`);
  const { head, solver } = readSolution(root, id, record, repository, n, commit);
  const place = placeOf(record);
  const recorded = recordedFor(place);
  let standing = standingOn(root, place, recorded);
  // A refunded payment leaves the acceptance unpaid: another solution may be accepted.
  if (recorded?.refunded === true && recorded.number !== n) standing = null;
  if (standing !== null && !(standing.n === n && standing.commit === head)) throw alreadyAccepted(standing.n);
  // The website records the acceptance: without its answer, or where it does not list the bounty, nothing is posted.
  if (boardAddress() !== '') {
    if (websiteDown(id)) throw new BountyRefused('board-unread', 'Not accepted: Omakase Box could not be reached');
    if (!listedHere(id, repository, number)) throw new BountyRefused('not-listed', `Not accepted: Omakase Box does not list ${id}`);
  }
  const since = recorded?.refunded === true && recorded.number !== n ? recorded.at : undefined;
  return { record, solver, pending: { place, n, head, standing, ...since === undefined ? {} : { since } } };
}

/**
 * BT107: the last line of `look` on a posted bounty: what accepting means, before anyone does. Nothing accepted, with a
 * reward: what accepting owes. Nothing accepted otherwise, or with the website unreachable: the solution's number and
 * commit. Empty, no line, when the issue is closed and so is the pull request, without a merge. Accepted: the number.
 */
export function mergeMeaningLine(root: string, record: BountyRecord, attempt: { readonly n: number; readonly commit: string; readonly author?: string }): string {
  const short = attempt.commit.slice(0, 7);
  const isAt = `#${attempt.n} is at ${short}.`;
  const nothingToAccept = (): boolean => record.github.issue !== null && closedUnmerged(root, record.github.repository, record.github.branch, attempt.n)
    && issueStateOf(root, record.github.repository, record.github.issue.number) === 'closed';
  // With no usable answer from the website: no amount, and nothing about what is accepted.
  if (record.github.issue !== null && websiteDown(record.id)) return nothingToAccept() ? '' : `${UNREACHABLE_LINE}\n${isAt}`;
  const accepted = record.github.issue === null ? null : acceptanceFor(root, record);
  if (accepted !== null) return `#${accepted.n} is accepted`;
  if (nothingToAccept()) return '';
  const amount = rewardOf(record);
  return amount !== null && amount > 0
    ? `If you accept #${attempt.n} at ${short}, ${solverPayee(attempt.author ?? null)} earns $${amount}.`
    : isAt;
}

function closedUnmerged(root: string, repository: string, branch: string, n: number): boolean {
  return bountyPulls(root, repository, branch).some(pull => isObject(pull) && pull['number'] === n && pull['state'] === 'closed' && typeof pull['merged_at'] !== 'string');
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
