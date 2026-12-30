// A taken attempt, followed to its end (PF26): `submit` marks the draft ready for the poster's review, and `status`
// says where it stands — the pull request on GitHub, merged or closed,
// and whether it is paid and how. GitHub is the only record of what was submitted. Payment is read from the website's
// public answers only: the tool holds no session and needs none. Connecting a way to be paid is a person's step there.
import { tmpdir } from 'node:os';
import { acceptanceOf, issueStateOf, type Place } from './accept.js';
import { boardAddress, boardUnreachable, readBountyView, UNREACHABLE_LINE } from './board.js';
import { BountyRefused } from './errors.js';
import { api, gitFromGitHub, invalid, isObject, pages, pushOrRefuse, readOnlyApi, refuseIfUnreachable, remoteUrl, signedAccount } from './gh.js';
import { git, gitOutcome, mergeBase } from './git.js';
import type { Acceptance } from './record.js';
import { repositoryAddress } from './repository.js';
import { publicText } from './format.js';
import { bountyFacts, ID, loadTaken, takenBounties, type Facts, type Taken } from './take.js';
import { solverPayee } from './untrusted.js';

type BountyView = NonNullable<ReturnType<typeof readBountyView>>;

const unreadable = (): never => invalid('github-response-invalid', 'GitHub returned an unreadable pull request; nothing changed; next: check gh auth status, then run the same command again');

function takenOrRefuse(id: string): Taken {
  const taken = loadTaken(id);
  if (taken === null) throw new BountyRefused('not-taken', `${id} is not a bounty you took; nothing changed; next: omakase-box take ${id}, or omakase-box status inside the checkout that posted it`);
  return taken;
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

/**
 * The commit the solver's own work is counted from: where HEAD left the bounty branch as this folder last fetched it, or
 * the commit taken, whichever is closer to HEAD. So a newer bounty branch merged into the work is not counted as the
 * solver's. A branch merged from another ref only makes the count larger.
 */
function countingBase(taken: Taken): string {
  const shared = mergeBase(taken.workspace, 'HEAD', `refs/remotes/origin/box-bounty/${taken.id}`);
  if (shared === null) return taken.baseCommit;
  const within = (commit: string, of: string): boolean => gitOutcome(taken.workspace, ['merge-base', '--is-ancestor', commit, of]).status === 0;
  return within(shared, taken.baseCommit) && within(taken.baseCommit, 'HEAD') ? taken.baseCommit : shared;
}

/** The solver's commits, and how many of them change a file. Read from Git alone, never from GitHub. */
function committedWork(taken: Taken): { readonly commits: number; readonly files: number } {
  const workspace = taken.workspace;
  const listing = gitOutcome(workspace, ['log', '--format=COMMIT %H', '--name-only', `${countingBase(taken)}..HEAD`]);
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
  if (remote.status !== 0 || remote.error !== undefined) refuseIfUnreachable(remote.stderr);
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
    ? [`For the **$${facts.reward}** bounty in ${issue}.`, `If this is accepted, @${login} is owed the $${facts.reward}.`, ...link]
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
  if (!facts.open) throw new BountyRefused('bounty-not-open', `${id} is no longer open on Omakase Box; nothing changed; next: omakase-box status ${id}`);
  if (facts.issueNumber === null) throw new BountyRefused('board-unread', `Omakase Box's answer for ${id} names no issue number, so the pull request cannot say which bounty it answers; nothing changed; next: the owner checks the bounty on Omakase Box, then submit again`);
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
      gitFromGitHub(workspace, ['fetch', '--quiet', remoteUrl(target), `refs/heads/${branch}`]);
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
  const changedFiles = gitOutcome(workspace, ['diff', '--name-only', countingBase(taken), 'HEAD']).stdout.split('\n').filter(line => line.trim() !== '').length;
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
    case 'disputed': return `${id} accepted; the payment is in dispute`;
    case 'recorded':
      if (fact.stripe === true) return `${id} paid${amount === null ? '' : ` ${amount}`} through Stripe`;
      if (fact.paypal === true) return `${id} paid${amount === null ? '' : ` ${amount}`} through PayPal`;
      return `${id} marked as paid; confirm it: ${fact.page}`;
    case 'confirmed': return `${id} paid${amount === null ? '' : ` ${amount}`}; you said you received it`;
    case 'owed': {
      const to = fact.to !== null && fact.to.toLowerCase() === solver?.toLowerCase() ? 'you' : solverPayee(fact.to);
      const owed = `${id} accepted, ${who} owes ${to}${amount === null ? '' : ` ${amount}`}`;
      return `${owed}${notReady ? '; next: omakasebox.dev/me/#get-paid' : ''}`;
    }
    case 'no-reward': return `${id} accepted; no reward, so nothing is owed`;
    case 'nothing-owed': return `${id} accepted; the website has not read it yet`;
  }
}

// ---- status ----

/** Where a taken bounty is, as the acceptance is read. */
const placeTaken = (taken: Taken, poster: string): Place => ({ id: taken.id, repository: taken.repository, number: taken.issue, poster: { login: poster }, branch: `box-bounty/${taken.id}` });

/** Where to read the acceptance of a bounty from: the work folder, or without one the website's names for it. */
interface Source { readonly root: string; readonly place: Place }

/** Whether the website is set and gave no usable answer: then no one is named accepted or owed. */
const down = (view: BountyView | null): boolean => view?.fact.kind === 'unreachable';

/** How the work stands on GitHub alone. */
const unanswered = (stands: string): string => `${stands}. ${UNREACHABLE_LINE}`;

/** A closed issue whose website answer names no accepted solution (BT117): the acceptance GitHub shows for the bounty.
    This pull request's solver accepted is said so; another's is named as the accepted one; none is nothing accepted. */
function closedLine({ root, place }: Source, view: BountyView | null, solver: string): string {
  const { id, poster } = place;
  const shown = acceptanceOf(root, place);
  if (shown === null) return `${id} closed, nothing accepted`;
  if (shown.solver.toLowerCase() === solver.toLowerCase()) return acceptedLine(id, view, poster.login, solver);
  return `${id} not accepted, #${shown.n} was`;
}

/** The source for a solver without the work folder; null when the website's answer does not name enough. */
function listedSource(id: string, view: BountyView): Source | null {
  const { repository, poster, issue } = view;
  if (repository === null || poster === null || issue === null) return null;
  return { root: tmpdir(), place: { id, repository, number: issue, poster: { login: poster }, branch: `box-bounty/${id}` } };
}

/** Whether the issue reads as closed. A read that fails is no. */
function closedOnGitHub({ root, place }: Source): boolean {
  try { return issueStateOf(root, place.repository, place.number) === 'closed'; }
  catch (error) { if (error instanceof BountyRefused) return false; throw error; }
}

/** A taken bounty with no pull request (BT117): the website's answer first, then GitHub. Nothing is written. The acceptance is
    read from the work folder whether the issue is open or closed, and whether or not the website could be read. */
function takenStatus(taken: Taken, view: BountyView | null): string {
  const { id, workspace } = taken;
  if (view?.accepted != null) return `${id}: #${view.accepted} was accepted`;
  const issue = issueNow(taken);
  if (issue === null) return unreadStatus(id, undefined, view);
  if (down(view)) return unanswered(issue === 'open' ? `${id} no pull request, issue open; next: omakase-box submit ${id}` : `${id} no pull request, issue closed`);
  let shown;
  try { shown = acceptanceOf(workspace, placeTaken(taken, view?.poster ?? taken.poster)); }
  catch (error) { if (error instanceof BountyRefused) return unreadStatus(id, error, view); throw error; }
  if (shown !== null) return `${id}: #${shown.n} was accepted`;
  return issue === 'open' ? `${id} in progress in ${workspace}; next: omakase-box submit ${id}` : `${id} closed, nothing accepted`;
}

/** `status <id>` when GitHub could not be read: no claim about the stage. A sign-in refusal keeps its own next step. */
function unreadStatus(id: string, error: BountyRefused | undefined, view: BountyView | null): string {
  const signIn = error !== undefined && (error.reason === 'github-not-signed-in' || error.reason.startsWith('github-cli-'));
  return `${id}: GitHub could not be read; ${down(view) ? 'Omakase Box could not be reached; ' : ''}next: ${signIn ? error.message.slice(error.message.lastIndexOf('; next: ') + '; next: '.length) : `omakase-box status ${id}`}`;
}

/** The solver's line for a pull request. */
function pullStatus(id: string, pull: OwnPull, view: BountyView | null, login: string, source: Source | null): string {
  const poster = view?.poster ?? source?.place.poster.login ?? null;
  const who = poster === null ? 'the poster' : `@${poster}`;
  if (down(view)) {
    const stands = pull.draft && pull.state === 'open' ? `draft #${pull.number}; next: omakase-box submit ${id}`
      : `pull request #${pull.number} ${pull.state === 'open' ? 'is open on GitHub' : pull.state === 'merged' ? 'is merged on GitHub' : 'is closed on GitHub without a merge'}`;
    return unanswered(`${id} ${stands}`);
  }
  if (view?.accepted === pull.number) return acceptedLine(id, view, poster, login);
  if (pull.state === 'merged') return mergedStatus(id, pull.number, view, login, source, who);
  // BT117: the issue is closed on GitHub, and the website names no accepted solution: GitHub says who, if anyone, was accepted.
  // `close` removes the branch, and GitHub then closes the pull request, so this comes before what the pull request says.
  const closed = view?.accepted == null && source !== null && closedOnGitHub(source) ? closedLine(source, view, login) : null;
  return closed !== null ? closed
    : view !== null && view.accepted !== null ? `${id} not accepted, #${view.accepted} was`
    : view?.state === 'closed' ? `${id} closed, nothing accepted`
    : pull.state === 'closed' ? `${id} pull request #${pull.number} closed on GitHub without a merge; nothing accepted`
    : pull.draft ? `${id} draft #${pull.number}; next: omakase-box submit ${id}`
    : `${id} submitted #${pull.number}, waiting for ${who}`;
}

/** A merged pull request the website does not name as accepted: GitHub's accept comment, if any, then how it stands. */
function mergedStatus(id: string, number: number, view: BountyView | null, login: string, source: Source | null, who: string): string {
  if (view !== null && view.accepted !== null) return `${id} not accepted, #${view.accepted} was`;
  let shown: Acceptance | null = null;
  try { shown = source === null ? null : acceptanceOf(source.root, source.place); }
  catch (error) { if (error instanceof BountyRefused) return unreadStatus(id, error, view); throw error; }
  if (shown !== null) return shown.solver.toLowerCase() === login.toLowerCase() ? acceptedLine(id, view, source!.place.poster.login, login) : `${id} not accepted, #${shown.n} was`;
  const closed = view?.state === 'closed' || (source !== null && closedOnGitHub(source));
  return `${id} submitted #${number}, merged, not accepted yet; ${closed ? 'the bounty is closed' : `waiting for ${who}`}`;
}

/** `status <id>` with the work folder there (BT109): one line that says how it stands, read from GitHub and the website's
    public answer. Without GitHub, a solution the website names as accepted is still said. */
export function attemptStatus(id: string): string {
  const taken = takenOrRefuse(id);
  let login: string;
  let pull: OwnPull | null;
  try {
    login = signedAccount(taken.workspace);
    pull = ownPull(taken.workspace, taken.repository, id, login);
  } catch (error) {
    if (!(error instanceof BountyRefused)) throw error;
    const view = readBountyView(id);
    return view?.accepted != null ? takenStatus(taken, view) : unreadStatus(id, error, view);
  }
  const view = readBountyView(id);
  return pull === null ? takenStatus(taken, view) : pullStatus(id, pull, view, login, { root: taken.workspace, place: placeTaken(taken, view?.poster ?? taken.poster) });
}

/** `status <id>` without the work folder: the bounty as the website names it, and this account's pull request on it, so a
    solver who deleted the folder still follows payment. Null: the website names no such bounty, or there is no pull request. */
export function submittedStatus(id: string): string | null {
  if (!ID.test(id)) return null;
  const view = readBountyView(id);
  // Without the work folder, only the website names the repository.
  if (down(view)) throw boardUnreachable();
  if (view === null || view.repository === null) return null;
  const login = signedAccount(tmpdir());
  const pull = ownPull(tmpdir(), view.repository, id, login);
  return pull === null ? null : pullStatus(id, pull, view, login, listedSource(id, view));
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
