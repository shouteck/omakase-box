// A taken attempt, followed to its end (PF26): `submit` marks the draft ready for the poster's review, and `status`
// says where it stands — the pull request on GitHub, what others wrote on it (marked as theirs), merged or closed,
// and whether it is paid and how. GitHub is the only record of what was submitted. Payment is read from the website's
// public answers only: the tool holds no session and needs none. Connecting a way to be paid is a person's step there.
import { tmpdir } from 'node:os';
import { acceptanceOf } from './accept.js';
import { boardAddress, readBountyView } from './board.js';
import { BountyRefused } from './errors.js';
import { api, invalid, isObject, pages, pushOrRefuse, READABLE_LOGIN, readOnlyApi, redact, remoteUrl, signedAccount } from './gh.js';
import { git, gitOutcome } from './git.js';
import { repositoryAddress } from './repository.js';
import { publicText } from './format.js';
import { bountyFacts, ID, loadTaken, takenBounties, type Facts, type Taken } from './take.js';
import { solverAccount, solverBlock, solverPayee } from './untrusted.js';

type BountyView = NonNullable<ReturnType<typeof readBountyView>>;

/** What someone wrote on the pull request: a comment, a review, or a review's comment on a line. */
interface Note { readonly author: string | null; readonly at: string; readonly kind: 'comment' | 'review' | 'line comment'; readonly verdict: string | null; readonly path: string | null; readonly body: string }
interface Notes { readonly notes: readonly Note[]; readonly notShown: number }

const SHOWN = 50;
const QUERY = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){
comments(last:${SHOWN}){totalCount nodes{author{login} body createdAt}}
reviews(last:${SHOWN}){totalCount nodes{author{login} body state submittedAt comments(first:${SHOWN}){totalCount nodes{author{login} body path createdAt}}}}}}}`;

const loginOf = (value: unknown): string | null => isObject(value) && typeof value['login'] === 'string' && READABLE_LOGIN.test(value['login']) ? value['login'] : null;
const unreadable = (): never => invalid('github-response-invalid', 'GitHub returned an unreadable pull request; nothing changed; next: check gh auth status, then run the same command again');

/** What others wrote on a pull request, in one read. */
function readNotes(root: string, repository: string, number: number): Notes {
  const [owner, name] = repository.split('/');
  const data = api(root, 'graphql', { query: QUERY, variables: { owner, name, number } });
  const pr = isObject(data) && isObject(data['data']) && isObject(data['data']['repository']) ? data['data']['repository']['pullRequest'] : undefined;
  if (!isObject(pr) || !isObject(pr['comments']) || !isObject(pr['reviews'])) return unreadable();
  const notes: Note[] = [];
  let total = 0;
  const list = (connection: unknown): unknown[] => {
    if (!isObject(connection) || !Array.isArray(connection['nodes']) || !Number.isSafeInteger(connection['totalCount'])) return unreadable();
    total += connection['totalCount'] as number;
    return connection['nodes'];
  };
  const at = (value: unknown): string => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : unreadable();
  const text = (value: unknown): string => typeof value === 'string' ? redact(value) : unreadable();
  for (const node of list(pr['comments'])) {
    if (!isObject(node)) return unreadable();
    notes.push({ author: loginOf(node['author']), at: at(node['createdAt']), kind: 'comment', verdict: null, path: null, body: text(node['body']) });
  }
  for (const review of list(pr['reviews'])) {
    if (!isObject(review) || typeof review['state'] !== 'string') return unreadable();
    // A review with no words of its own still says something when it approves or asks for changes.
    const verdict = review['state'] === 'APPROVED' ? 'approved' : review['state'] === 'CHANGES_REQUESTED' ? 'asked for changes' : null;
    if (text(review['body']) !== '' || verdict !== null) notes.push({ author: loginOf(review['author']), at: at(review['submittedAt']), kind: 'review', verdict, path: null, body: text(review['body']) });
    else total -= 1;
    for (const line of list(review['comments'])) {
      if (!isObject(line)) return unreadable();
      notes.push({ author: loginOf(line['author']), at: at(line['createdAt']), kind: 'line comment', verdict: null, path: typeof line['path'] === 'string' ? line['path'] : null, body: text(line['body']) });
    }
  }
  notes.sort((a, b) => a.at.localeCompare(b.at));
  return { notes, notShown: Math.max(0, total - notes.length) };
}

function takenOrRefuse(id: string): Taken {
  const taken = loadTaken(id);
  if (taken === null) throw new BountyRefused('not-taken', `${id} is not a bounty you took; nothing changed; next: omakase-box take ${id}, or omakase-box status inside the checkout that posted it`);
  return taken;
}

/** The bounty's issue on GitHub, read now: open or closed. A read GitHub refuses is refused with GitHub's own reason (BT117). */
function issueStateOf(root: string, repository: string, number: number): 'open' | 'closed' {
  const issue = readOnlyApi(root, `repos/${repository}/issues/${number}`);
  const state = isObject(issue) ? issue['state'] : undefined;
  if (state === 'open' || state === 'closed') return state;
  return invalid('github-response-invalid', `GitHub did not say issue #${number} on ${repository} is open or closed; nothing changed; next: check gh auth status, then run the same command again`);
}

/** The issue's state as `status` reads it. A read that fails is null: `status` says GitHub could not be read rather than guess. */
function issueNow(taken: Taken): 'open' | 'closed' | null {
  try { return issueStateOf(taken.workspace, taken.repository, taken.issue); }
  catch (error) { if (error instanceof BountyRefused) return null; throw error; }
}

/** What `submit` did, as facts (BT61), beside the text it prints. */
export interface SubmitResult {
  readonly id: string;
  readonly outcome: 'submitted' | 'updated' | 'already-submitted';
  readonly pullRequest: number;
  readonly url: string;
  readonly changedFiles: number;
  readonly target: string | null;
  readonly branch: string | null;
  readonly text: string;
}

/** `submit` (BT115): the solver's work goes to GitHub and becomes one pull request, ready for review. Each refusal comes before
    anything is written. Running it again after a stop finishes only what is missing; new commits go to the same pull request. */
export function submitTaken(id: string): string {
  return submitTakenResult(id).text;
}

/** The commits after the bounty's commit, and how many of them change a file. Read from Git alone, never from GitHub. */
function committedWork(taken: Taken): { readonly commits: number; readonly files: number } {
  const workspace = taken.workspace;
  const listing = gitOutcome(workspace, ['log', '--format=COMMIT %H', '--name-only', `${taken.baseCommit}..HEAD`]);
  if (listing.status !== 0 || listing.error !== undefined) throw new BountyRefused('github-git-failed', `Git could not read the commits in ${workspace}; nothing changed; next: check that folder with git status, then omakase-box submit ${taken.id} again`);
  const blocks = listing.stdout.split('COMMIT ').slice(1).map(block => block.split('\n').slice(1).filter(line => line.trim() !== ''));
  const changing = blocks.filter(files => files.length > 0);
  return { commits: changing.length, files: new Set(changing.flat()).size };
}

/** Git's own check, before anything is sent: the folder is clean. Untracked files count: commit or remove them. */
function uncommittedChanges(workspace: string): boolean {
  const status = gitOutcome(workspace, ['status', '--porcelain']);
  if (status.status !== 0 || status.error !== undefined) throw new BountyRefused('github-git-failed', `Git could not read the status of ${workspace}; nothing changed; next: check that folder with git status, then omakase-box submit again`);
  return status.stdout.trim() !== '';
}

/** The fork of the repository under this account, when one exists (BT109: a repeat submit uses it, never makes a second).
    A repository of this name that is not a fork of this one is refused, not used. */
function existingFork(root: string, repository: string, login: string): string | null {
  const name = repository.split('/')[1]!;
  const found = missingOr(() => readOnlyApi(root, `repos/${login}/${name}`));
  if (found === null) return null;
  const parent = isObject(found) && isObject(found['parent']) ? found['parent']['full_name'] : undefined;
  if (!isObject(found) || found['fork'] !== true || typeof parent !== 'string' || parent.toLowerCase() !== repository.toLowerCase()) {
    throw new BountyRefused('fork-name-taken', `${login}/${name} exists on GitHub and is not a fork of ${repository}; nothing was sent; next: rename or remove that repository on GitHub, then submit again`);
  }
  return `${login}/${name}`;
}

/** Asks GitHub for the fork, then the push below waits briefly for it: GitHub makes forks asynchronously. */
function forkOf(root: string, repository: string, login: string): string {
  const made = api(root, `repos/${repository}/forks`, {});
  const name = isObject(made) && typeof made['full_name'] === 'string' ? repositoryAddress(made['full_name']) : null;
  if (name === null || name.split('/')[0]!.toLowerCase() !== login.toLowerCase()) return invalid('github-fork-failed', `GitHub did not answer with a fork of ${repository} under ${login}; nothing was sent; next: fork it on GitHub, then submit again`);
  return name;
}

/** A GitHub read that answers "not there" (a 404) as null; any other failure still refuses. */
function missingOr<T>(read: () => T): T | null {
  try { return read(); }
  catch (error) { if (error instanceof BountyRefused && error.reason === 'github-repository-missing') return null; throw error; }
}

/** The commit the solver branch points to on a repository, or null when that branch is not there (`git ls-remote`, no write). */
function remoteHead(root: string, target: string, branch: string): string | null {
  const remote = gitOutcome(root, ['ls-remote', remoteUrl(target), `refs/heads/${branch}`]);
  if (remote.status !== 0 || remote.error !== undefined) throw new BountyRefused('github-git-failed', `Git could not read ${branch} on ${target}; nothing was sent; next: check the sign-in with git, then omakase-box submit again`);
  const sha = remote.stdout.trim().split(/\s+/)[0] ?? '';
  return /^[a-f\d]{40}$/.test(sha) ? sha : null;
}

/** This account's pull request into a bounty's branch: the one reading of what was submitted. */
export interface OwnPull {
  readonly number: number; readonly url: string; readonly state: 'open' | 'merged' | 'closed';
  /** Null: GitHub names no repository for the head (it was deleted). */
  readonly headRepository: string | null; readonly headBranch: string; readonly headSha: string; readonly draft: boolean; readonly nodeId: string;
}

/** Every page of the pull requests into the bounty branch; of the signed-in account's, an open one, else a merged one, else
    the newest closed one. */
export function ownPull(root: string, repository: string, id: string, login: string): OwnPull | null {
  const base = `box-bounty/${id}`;
  const mine = pages(root, `repos/${repository}/pulls?state=all&base=${base}`, { readOnly: true }).flatMap((pr): OwnPull[] => {
    if (!isObject(pr) || !isObject(pr['user']) || typeof pr['user']['login'] !== 'string' || pr['user']['login'].toLowerCase() !== login.toLowerCase()) return [];
    if (!isObject(pr['base']) || pr['base']['ref'] !== base) return [];
    const head = isObject(pr['head']) ? pr['head'] : {};
    const number = pr['number'];
    const url = pr['html_url'];
    if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1 || typeof url !== 'string' || !url.startsWith('https://github.com/')
      || typeof head['ref'] !== 'string' || typeof head['sha'] !== 'string') return unreadable();
    const headRepository = isObject(head['repo']) && typeof head['repo']['full_name'] === 'string' ? repositoryAddress(head['repo']['full_name']) : null;
    return [{ number, url, state: pr['state'] === 'open' ? 'open' : typeof pr['merged_at'] === 'string' ? 'merged' : 'closed',
      headRepository, headBranch: head['ref'], headSha: head['sha'], draft: pr['draft'] === true, nodeId: typeof pr['node_id'] === 'string' ? pr['node_id'] : '' }];
  });
  const rank = { open: 2, merged: 1, closed: 0 };
  return mine.sort((a, b) => rank[b.state] - rank[a.state] || b.number - a.number)[0] ?? null;
}

/** A merged or closed one is never reopened, and nothing is pushed for it. */
function openOrRefuse(pr: OwnPull | null, id: string): OwnPull | null {
  if (pr === null || pr.state === 'open') return pr;
  throw new BountyRefused('pull-request-closed', `pull request #${pr.number} from ${pr.headBranch} is ${pr.state} on GitHub, so nothing was pushed or opened; nothing changed; next: ${pr.state === 'merged' ? `omakase-box status ${id}` : `reopen it on GitHub at ${pr.url}`}`);
}

/** Where an open pull request is pushed to: the repository itself or this account's fork of it, and there never the default
    branch or a bounty branch, where a push would land the work without a review. */
function pushTargetOf(pr: OwnPull, id: string, repository: string, login: string, defaultBranch: unknown): { readonly target: string; readonly branch: string } {
  const head = pr.headRepository;
  const refuse = (why: string): never => { throw new BountyRefused('pull-request-head', `pull request #${pr.number} is from ${why}; nothing was pushed; next: close it on GitHub at ${pr.url}, then omakase-box submit ${id}`); };
  if (head === null) return refuse('a repository GitHub no longer names');
  if (head !== repository && head.split('/')[0] !== login.toLowerCase()) return refuse(`${head}, which is not ${repository} or your fork of it`);
  if (head === repository && (pr.headBranch === defaultBranch || pr.headBranch.startsWith('box-bounty/'))) return refuse(`the branch ${JSON.stringify(pr.headBranch.slice(0, 100))} of ${repository}, which submit does not push to`);
  return { target: head, branch: pr.headBranch };
}

/** An https origin, or this machine's loopback for a local board; nothing with a path, query, newline or Markdown. */
const PLAIN_ORIGIN = /^(?:https:\/\/[a-z0-9.-]+|http:\/\/(?:127\.0\.0\.1|localhost))(?::\d{1,5})?$/;
/** The pull request's words (BT115, owner's text). The bounty's title is another account's text: one line, the board's escape, 256 characters at most. */
export function pullRequestText(id: string, facts: Facts, login: string, board: string): { readonly title: string; readonly body: string } {
  const oneLine = (text: string): string => publicText(text.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim());
  const title = [...`Solution: ${oneLine(facts.title)}`].slice(0, 256).join('');
  const issue = `#${String(facts.issueNumber)}`;
  // The website address comes from this computer's environment: only a plain origin is written. Anything else leaves the link out.
  const link = PLAIN_ORIGIN.test(board) ? [`[See the bounty on Omakase Box](${board}/b/${id}/)`] : [];
  const paragraphs = facts.reward > 0
    ? [`For the **$${facts.reward}** bounty in ${issue}.`, `Merging or accepting this means @${login} is owed the $${facts.reward}.`, ...link]
    : [`For the bounty in ${issue}.`, ...link];
  return { title, body: paragraphs.join('\n\n') };
}

/** `submit`: the solver's commits are pushed and one pull request is open, ready for review. Refusals come before any write. */
export function submitTakenResult(id: string): SubmitResult {
  const taken = takenOrRefuse(id);
  const workspace = taken.workspace;
  // 1. The folder has a commit after the bounty's commit that changes a file, and nothing uncommitted.
  if (committedWork(taken).commits === 0) throw new BountyRefused('nothing-to-submit', `${id} has no commit after ${taken.baseCommit.slice(0, 12)} that changes a file in ${workspace}; nothing changed; next: commit your work there, then omakase-box submit ${id}`);
  if (uncommittedChanges(workspace)) throw new BountyRefused('uncommitted-changes', `${workspace} has uncommitted changes; nothing changed; next: commit or discard them first, then omakase-box submit ${id}`);
  // 2. GitHub first (BT117): the bounty's issue is read there before anything is pushed, and a closed one is refused here.
  if (issueStateOf(workspace, taken.repository, taken.issue) === 'closed') throw new BountyRefused('bounty-not-open', `${id} is closed on GitHub; nothing changed; next: omakase-box status ${id}`);
  // 2b. The bounty is still open on the website.
  const facts = bountyFacts(id);
  if (!facts.open) throw new BountyRefused('bounty-not-open', `${id} is no longer open on the board; nothing changed; next: omakase-box status ${id}`);
  if (facts.issueNumber === null) throw new BountyRefused('board-unread', `the board's answer for ${id} names no issue number, so the pull request cannot say which bounty it answers; nothing changed; next: the owner checks the bounty on the board, then submit again`);
  const login = signedAccount(workspace);
  const text = pullRequestText(id, facts, login, boardAddress());
  const info = readOnlyApi(workspace, `repos/${facts.repository}`);
  const canPush = isObject(info) && isObject(info['permissions']) && info['permissions']['push'] === true;
  // 3. This account's pull request is read before anything is pushed: an open one is the one updated. Without one, the
  // branch goes to the repository (with push access) or to the solver's fork (the existing one, or a new one).
  const existing = openOrRefuse(ownPull(workspace, facts.repository, id, login), id);
  const { target, branch } = existing !== null
    ? pushTargetOf(existing, id, facts.repository, login, isObject(info) ? info['default_branch'] : undefined)
    : canPush ? { target: facts.repository, branch: `box-solve/${id}-${login}` }
      : { target: existingFork(workspace, facts.repository, login) ?? forkOf(workspace, facts.repository, login), branch: `box-solve/${id}` };
  // 4. The push. Never forced: a branch with commits this folder does not have is refused.
  const local = git(workspace, ['rev-parse', 'HEAD']);
  const remote = remoteHead(workspace, target, branch);
  let pushed = false;
  if (remote !== local) {
    if (remote !== null) {
      git(workspace, ['fetch', '--quiet', remoteUrl(target), `refs/heads/${branch}`]);
      const fetched = git(workspace, ['rev-parse', 'FETCH_HEAD']);
      const ahead = fetched === remote && gitOutcome(workspace, ['merge-base', '--is-ancestor', fetched, 'HEAD']).status === 0;
      if (!ahead) {
        const missing = fetched === remote ? git(workspace, ['rev-list', '--count', `HEAD..${fetched}`]) : '?';
        throw new BountyRefused('branch-moved', `${branch} on ${target} has ${missing} commit(s) this folder does not have; nothing was pushed; next: bring them into ${workspace} (fetch, then merge or rebase), then omakase-box submit ${id} again`);
      }
    }
    pushBranch(workspace, target, branch, target === facts.repository && canPush);
    pushed = true;
  }
  // 5. One pull request from the branch into the bounty branch, ready for review.
  const pr = existing ?? openPullRequest(workspace, id, facts, target, branch, text, login);
  if (existing?.draft === true) markReady(workspace, id, existing);
  const outcome: SubmitResult['outcome'] = existing === null ? 'submitted' : pushed ? 'updated' : 'already-submitted';
  const changedFiles = gitOutcome(workspace, ['diff', '--name-only', taken.baseCommit, 'HEAD']).stdout.split('\n').filter(line => line.trim() !== '').length;
  const heading = outcome === 'submitted' ? 'Submitted' : outcome === 'updated' ? 'Updated' : 'Already submitted';
  return {
    id, outcome, pullRequest: pr.number, url: pr.url, changedFiles, target, branch,
    text: [`${heading}: #${pr.number} ${pr.url}`, `next: omakase-box status ${id}`].join('\n')
  };
}

/** Pushes the solver branch with the solver's own sign-in. A fork GitHub has only just made is tried again briefly. */
function pushBranch(workspace: string, target: string, branch: string, canPush: boolean): void {
  for (let attempt = 1; ; attempt += 1) {
    try { pushOrRefuse(workspace, target, `HEAD:refs/heads/${branch}`); return; }
    catch (error) {
      if (attempt >= 5 || canPush || error instanceof BountyRefused && error.reason === 'github-push-refused') throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
    }
  }
}

/** GitHub may show a push a moment late, so it can refuse a new pull request for a branch it has not yet read: the create is
    tried again after 1, 2, 3 and 4 seconds, and an open pull request from the branch found meanwhile is used. Nothing here
    decides "nothing to submit" from GitHub's count; that is Git's (committedWork). */
export const SUBMIT_WAITS = [1, 2, 3, 4];
let pauseSeconds = (seconds: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000); };
/** Tests replace the pause; null restores the real wait. */
export function setSubmitPauseForTests(pause: ((seconds: number) => void) | null): void {
  pauseSeconds = pause ?? ((seconds: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000); });
}

/** GitHub's answer that the head branch is not there yet, or has no commits to open a pull request from: the only refusals retried. */
const NOT_YET = /No commits between|\bhead\b[^;]*\b(invalid|does not exist|not found)|\binvalid\b[^;]*\bhead\b/i;
/** The pull request a create answers with. */
interface OpenPull { readonly number: number; readonly url: string; readonly nodeId: string; readonly draft: boolean }
function openPullRequest(workspace: string, id: string, facts: Facts, target: string, branch: string, text: { readonly title: string; readonly body: string }, login: string): OpenPull {
  const owner = target.split('/')[0]!;
  const payload = { title: text.title, head: target === facts.repository ? branch : `${owner}:${branch}`, base: facts.bountyBranch, body: text.body, draft: false };
  for (const seconds of [0, ...SUBMIT_WAITS]) {
    if (seconds > 0) pauseSeconds(seconds);
    let opened: unknown;
    try { opened = api(workspace, `repos/${facts.repository}/pulls`, payload); }
    catch (error) {
      if (!(error instanceof BountyRefused)) throw error;
      // One look for the pull request first: an open one from this account is used, whatever the refusal was.
      const found = openOrRefuse(ownPull(workspace, facts.repository, id, login), id);
      if (found !== null) return found;
      if (error.reason === 'github-rejected' && NOT_YET.test(error.message)) continue;
      throw error;
    }
    const number = isObject(opened) ? opened['number'] : undefined;
    const url = isObject(opened) ? opened['html_url'] : undefined;
    const nodeId = isObject(opened) ? opened['node_id'] : undefined;
    // A new pull request is ready for review, so its node id is only needed for a draft (markReady); an answer without it is read anyway.
    if (typeof number === 'number' && Number.isSafeInteger(number) && number > 0 && typeof url === 'string' && url.startsWith('https://github.com/')) {
      return { number, url, nodeId: typeof nodeId === 'string' ? nodeId : '', draft: false };
    }
    return invalid('github-response-invalid', `GitHub did not answer with the pull request; the branch ${branch} is on ${target}; next: omakase-box submit ${id} again`);
  }
  throw new BountyRefused('github-behind', `GitHub did not open the pull request for your push yet; nothing else changed; next: omakase-box submit ${id} again`);
}

function markReady(workspace: string, id: string, pr: OwnPull): void {
  const data = api(workspace, 'graphql', { query: 'mutation($id:ID!){ready:markPullRequestReadyForReview(input:{pullRequestId:$id}){pullRequest{isDraft}}}', variables: { id: pr.nodeId } });
  const ready = isObject(data) && isObject(data['data']) && isObject(data['data']['ready']) && isObject(data['data']['ready']['pullRequest']) ? data['data']['ready']['pullRequest']['isDraft'] : undefined;
  if (ready !== false) invalid('github-response-invalid', `GitHub did not say pull request #${pr.number} is ready for review; it stays a draft; next: mark it ready at ${pr.url}, then omakase-box submit ${id} again`);
}

// ---- payment, from the solver's side, as the board's public answers say it ----

/** The payment part of an accepted solution's line, from the board's public answer only (BT109). Never a guess: an unreadable
    answer says so, and an amount the board does not state is not invented. */
function acceptedLine(id: string, view: BountyView | null, poster: string | null, solver: string | null): string {
  const who = poster === null ? 'the poster' : `@${poster}`;
  if (view === null || view.fact.kind === 'unreachable') return `${id} accepted; the website could not be read, so payment is not stated`;
  if (view.fact.kind === 'not-listed') return `${id} accepted; the website does not list this bounty yet, so payment is not stated`;
  if (view.fact.kind !== 'listed') return `${id} accepted; payment is not stated`;
  const fact = view.fact;
  const amount = fact.amount === null ? null : `$${fact.amount}`;
  const notReady = fact.charge === 'solver-not-ready' || fact.charge === 'solver-disconnected';
  switch (fact.payment) {
    case 'recorded': case 'says-not-received':
      if (fact.stripe === true) return `${id} paid${amount === null ? '' : ` ${amount}`} through Stripe`;
      if (fact.paypal === true) return `${id} paid${amount === null ? '' : ` ${amount}`} through PayPal`;
      return `${id} marked as paid; confirm it: ${fact.page}`;
    case 'confirmed': return `${id} paid${amount === null ? '' : ` ${amount}`}; you said you received it`;
    case 'owed': {
      if (fact.to === null) return `${id} accepted, ${who} owes ${amount ?? 'an amount the website does not state'}`;
      const to = fact.to.toLowerCase() === solver?.toLowerCase() ? 'you' : solverPayee(fact.to);
      const owed = `${id} accepted, ${who} owes ${to}${amount === null ? '' : ` ${amount}`}`;
      return `${owed}${notReady ? '; next: omakasebox.dev/me/#get-paid' : ''}`;
    }
    case 'no-reward': return `${id} accepted; no reward, so nothing is owed`;
    case 'nothing-owed': case 'merged-not-on-default': return `${id} accepted; the website has not read it yet`;
    case 'owner-decides': case 'owner-chooses': return `${id} accepted; ${who} chooses whom to pay`;
  }
}

/** The notes a `status --comments` shows after its line: what others wrote, marked as theirs (PF26). */
function commentLines(attempt: Notes, poster: string | null, solver: string | null): string[] {
  const same = (a: string | null, b: string | null): boolean => a !== null && b !== null && a.toLowerCase() === b.toLowerCase();
  const fromPoster = attempt.notes.filter(note => same(note.author, poster)).length;
  const yours = attempt.notes.filter(note => same(note.author, solver) && !same(note.author, poster)).length;
  const lines = [`  on the pull request: ${attempt.notes.length} comment(s) and review(s)${poster === null ? '' : `, ${fromPoster} from the account that posted this bounty`}${yours === 0 ? '' : `, ${yours} of your own`}; latest ${attempt.notes.at(-1)?.at ?? 'none'}${attempt.notShown > 0 ? `; ${attempt.notShown} more on GitHub, not shown` : ''}`];
  lines.push(`  ${attempt.notes.length} written on GitHub, not by the tool:`);
  for (const note of attempt.notes) {
    const who = note.author === null ? 'an account whose name could not be read' : solverAccount(note.author);
    const role = same(note.author, poster) && same(note.author, solver) ? ' (you; you also posted this bounty)' : same(note.author, poster) ? ' (the account that posted this bounty)' : same(note.author, solver) ? ' (you)' : '';
    const what = note.kind === 'review' ? `review${note.verdict === null ? '' : `, ${note.verdict}`}` : note.kind === 'line comment' ? `comment on ${note.path === null ? 'a line' : JSON.stringify(note.path.slice(0, 200))}` : 'comment';
    lines.push(`    ${who}${role}, ${what}, at ${note.at}:`);
    if (note.body !== '') lines.push(...solverBlock('other account', note.body.split('\n'), '      '));
  }
  return lines;
}

// ---- status ----

/** A closed issue whose website answer names no accepted solution (BT117): the acceptance GitHub shows for the bounty, read from the
    work folder. Its own pull request is accepted; another's is named as the accepted one; none is nothing accepted. */
function closedLine(taken: Taken, poster: string, view: BountyView | null, solver: string): string {
  const { id } = taken;
  const shown = acceptanceOf(taken.workspace, id, taken.repository, taken.issue, poster, `box-bounty/${id}`, taken.baseCommit);
  if (shown === null) return `${id} closed, nothing accepted`;
  if (shown.solver.toLowerCase() === solver.toLowerCase()) return acceptedLine(id, view, poster, solver);
  return `${id} not accepted, #${shown.n} was`;
}

/** A taken bounty with no pull request (BT117): the website's answer first, then the issue on GitHub. Nothing is written. A closed
    issue is read for its acceptance from the work folder, whether or not the website could be read. */
function takenStatus(taken: Taken, view: BountyView | null): string {
  const { id, workspace } = taken;
  if (view?.accepted != null) return `${id} closed, #${view.accepted} was accepted`;
  const issue = issueNow(taken);
  if (issue === 'open') return `${id} in progress in ${workspace}; next: omakase-box submit ${id}`;
  if (issue === null) return `${id} in progress in ${workspace}; GitHub could not be read`;
  const shown = acceptanceOf(workspace, id, taken.repository, taken.issue, view?.poster ?? taken.poster, `box-bounty/${id}`, taken.baseCommit);
  return shown === null ? `${id} closed, nothing accepted` : `${id} closed, #${shown.n} was accepted`;
}

/** The solver's line for a pull request, and with --comments what others wrote on it. `taken` is null without the work folder. */
function pullStatus(id: string, root: string, repository: string, pull: OwnPull, view: BountyView | null, login: string, taken: Taken | null, comments: boolean): string {
  const poster = view?.poster ?? taken?.poster ?? null;
  const who = poster === null ? 'the poster' : `@${poster}`;
  // A merge into the bounty branch counts as accepted, with or without an accept (BT109).
  const accepted = pull.state === 'merged' || view?.accepted === pull.number;
  // BT117: the issue is closed on GitHub, and the website names no accepted solution: GitHub says who, if anyone, was accepted.
  const closed = !accepted && view?.accepted == null && taken !== null && poster !== null && issueNow(taken) === 'closed' ? closedLine(taken, poster, view, login) : null;
  const line = accepted ? acceptedLine(id, view, poster, login)
    : closed !== null ? closed
    : view !== null && view.accepted !== null ? `${id} not accepted, #${view.accepted} was`
    : view?.state === 'closed' ? `${id} closed, nothing accepted`
    : pull.state === 'closed' ? `${id} pull request #${pull.number} closed on GitHub without a merge; nothing accepted`
    : pull.draft ? `${id} draft #${pull.number}; next: omakase-box submit ${id}`
    : `${id} submitted #${pull.number}, waiting for ${who}`;
  return comments ? [line, ...commentLines(readNotes(root, repository, pull.number), poster, login)].join('\n') : line;
}

// ---- status ----

/** `status <id>` with the work folder there (BT109): one line that says how it stands, read from GitHub and the website's
    public answer; with --comments, what others wrote follows it. */
export function attemptStatus(id: string, options: { readonly comments?: boolean } = {}): string {
  const taken = takenOrRefuse(id);
  let login: string;
  let pull: OwnPull | null;
  try {
    login = signedAccount(taken.workspace);
    pull = ownPull(taken.workspace, taken.repository, id, login);
  } catch (error) {
    if (error instanceof BountyRefused) return `${id} in progress in ${taken.workspace}; GitHub could not be read`;
    throw error;
  }
  const view = readBountyView(id);
  return pull === null ? takenStatus(taken, view) : pullStatus(id, taken.workspace, taken.repository, pull, view, login, taken, options.comments === true);
}

/** `status <id>` without the work folder: the bounty as the website names it, and this account's pull request on it, so a
    solver who deleted the folder still follows payment. Null: the website names no such bounty, or there is no pull request. */
export function submittedStatus(id: string, options: { readonly comments?: boolean } = {}): string | null {
  if (!ID.test(id)) return null;
  const view = readBountyView(id);
  if (view === null || view.repository === null) return null;
  const login = signedAccount(tmpdir());
  const pull = ownPull(tmpdir(), view.repository, id, login);
  return pull === null ? null : pullStatus(id, tmpdir(), view.repository, pull, view, login, null, options.comments === true);
}

/** The takes on this computer, from their folders alone: no GitHub read. */
export function takenOverview(): string[] {
  const all = takenBounties();
  if (all.length === 0) return [];
  return [
    `bounties you took (${all.length}):`,
    ...all.map(taken => `  ${taken.id} on ${taken.repository} — ${taken.workspace}`),
    'next: omakase-box status <id>'
  ];
}
