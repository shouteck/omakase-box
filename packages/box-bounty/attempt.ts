// A taken attempt, followed to its end (PF26): `submit` marks the draft ready for the poster's review, and `status`
// says where it stands — the pull request on GitHub, what others wrote on it (marked as theirs), merged or closed,
// and whether it is paid and how. Payment is read from the board's public answers only: the tool holds no board
// session and needs none. Connecting a way to be paid is a person's step on the board; status names it once.
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readBountyView } from './board.js';
import { scanCommits } from './commit-scan.js';
import { BountyRefused } from './errors.js';
import { api, invalid, isObject, READABLE_LOGIN, redact, remoteUrl } from './gh.js';
import { gitOutcome } from './git.js';
import { BUILTIN_RULES, safePublishList } from './never-ship.js';
import { showPath } from './notice.js';
import { commitStatuses, EMPTY_TREE, neverShipViolations } from './publish-plan.js';
import { hitPlace } from './scan.js';
import { settingsDir, writeToolFile } from './settings.js';
import { DRAFT_BODY, loadTaken, saveTaken, takenIds, type Taken } from './take.js';
import { solverAccount, solverBlock, solverPayee } from './untrusted.js';

type BountyView = NonNullable<ReturnType<typeof readBountyView>>;

/** What someone wrote on the pull request: a comment, a review, or a review's comment on a line. */
interface Note { readonly author: string | null; readonly at: string; readonly kind: 'comment' | 'review' | 'line comment'; readonly verdict: string | null; readonly path: string | null; readonly body: string }
interface Attempt {
  readonly nodeId: string; readonly draft: boolean; readonly state: 'open' | 'closed' | 'merged'; readonly mergedAt: string | null;
  readonly base: string; readonly head: string; readonly headSha: string; readonly author: string | null; readonly body: string; readonly changedFiles: number;
  readonly notes: readonly Note[]; readonly notShown: number;
}

const SHOWN = 50;
const QUERY = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){id isDraft state merged mergedAt baseRefName headRefName headRefOid author{login} body changedFiles
comments(last:${SHOWN}){totalCount nodes{author{login} body createdAt}}
reviews(last:${SHOWN}){totalCount nodes{author{login} body state submittedAt comments(first:${SHOWN}){totalCount nodes{author{login} body path createdAt}}}}}}}`;

const loginOf = (value: unknown): string | null => isObject(value) && typeof value['login'] === 'string' && READABLE_LOGIN.test(value['login']) ? value['login'] : null;
const unreadable = (): never => invalid('github-response-invalid', 'GitHub returned an unreadable pull request; nothing changed; next: check gh auth status, then run the same command again');
const workRoot = (taken: Taken): string => taken.workspace !== undefined && existsSync(taken.workspace) ? taken.workspace : tmpdir();

/** The attempt's pull request in one read, bound to the branch the take pushed: a record pointing elsewhere is refused by name. */
function readAttempt(taken: Taken): Attempt {
  const [owner, name] = taken.repository.split('/');
  const data = api(workRoot(taken), 'graphql', { query: QUERY, variables: { owner, name, number: taken.pullRequest!.number } });
  const pr = isObject(data) && isObject(data['data']) && isObject(data['data']['repository']) ? data['data']['repository']['pullRequest'] : undefined;
  if (!isObject(pr) || typeof pr['id'] !== 'string' || typeof pr['isDraft'] !== 'boolean' || !['OPEN', 'CLOSED', 'MERGED'].includes(String(pr['state'])) || typeof pr['baseRefName'] !== 'string'
    || typeof pr['headRefName'] !== 'string' || typeof pr['headRefOid'] !== 'string' || !/^[a-f\d]{40}$/.test(pr['headRefOid']) || typeof pr['body'] !== 'string' || !Number.isSafeInteger(pr['changedFiles']) || !isObject(pr['comments']) || !isObject(pr['reviews'])) return unreadable();
  if (pr['headRefName'] !== taken.branch) throw new BountyRefused('attempt-mismatch', `pull request #${taken.pullRequest!.number} on ${taken.repository} is from ${JSON.stringify(pr['headRefName'].slice(0, 100))}, not ${taken.branch}, so it is not this attempt; nothing changed; next: check ${taken.pullRequest!.url}`);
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
  return {
    nodeId: pr['id'], draft: pr['isDraft'], state: pr['state'] === 'MERGED' ? 'merged' : pr['state'] === 'CLOSED' ? 'closed' : 'open', mergedAt: typeof pr['mergedAt'] === 'string' ? pr['mergedAt'] : null,
    base: pr['baseRefName'], head: pr['headRefName'], headSha: pr['headRefOid'], author: loginOf(pr['author']), body: pr['body'], changedFiles: pr['changedFiles'] as number, notes, notShown: Math.max(0, total - notes.length)
  };
}

function takenOrRefuse(id: string): Taken {
  const taken = loadTaken(id);
  if (taken === null) throw new BountyRefused('not-taken', `${id} is not a bounty you took; nothing changed; next: omakase-box take ${id}, or omakase-box status inside the checkout that posted it`);
  return taken;
}

const retargeted = (taken: Taken, attempt: Attempt): string => `pull request #${taken.pullRequest!.number} now targets ${JSON.stringify(attempt.base.slice(0, 100))}, not the bounty's branch ${taken.bountyBranch} — someone changed it`;

/** What `submit` did, as facts (BT61), beside the text it prints. */
export interface SubmitResult {
  readonly id: string;
  readonly outcome: 'submitted' | 'already-ready';
  readonly pullRequest: number;
  readonly url: string;
  readonly changedFiles: number;
  readonly target: string | null;
  readonly branch: string | null;
  readonly text: string;
}

// BT78: the solver's commits meet the same scan as a poster's, read from the workspace before GitHub is asked anything, so
// `submit` run before a push says so while the secret is still here. A push is the agent's own `git push`, which the tool
// does not see: what was already pushed is public, and the refusal says what to do then.
// Returns what was not read, for the agent to know; a hit refuses.
function scanWorkspace(taken: Taken): string | null {
  if (taken.workspace === undefined || !existsSync(join(taken.workspace, '.git')) || taken.baseCommit === undefined) return 'the workspace is gone, so its commits were not scanned for secrets';
  const unread = (): never => { throw new BountyRefused('github-git-failed', `Git could not read the commits in ${taken.workspace} for the secret scan; nothing changed; next: check that folder with git status, then omakase-box submit ${taken.id} again`); };
  // Everything the bounty's branch has was public before this attempt.
  const walk = gitOutcome(taken.workspace, ['rev-list', '--parents', 'HEAD', '--branches', '--not', taken.baseCommit, `--glob=refs/remotes/origin/${taken.bountyBranch}`]);
  if (walk.status !== 0) return unread();
  const commits = walk.stdout.split('\n').filter(line => line !== '').map(line => line.trim().split(' ')).map(([sha, parent]) => ({ sha: sha!, parent, files: commitStatuses(taken.workspace!, sha!, 'nothing changed', parent ?? EMPTY_TREE).map(file => file.path) }));
  const scanned = scanCommits(taken.workspace, commits, safePublishList(taken.workspace));
  if (scanned === null) return unread();
  const refused = neverShipViolations(commits.flatMap(commit => commit.files.map(path => ({ status: 'A', path }))), BUILTIN_RULES);
  if (scanned.hits.length === 0 && refused.length === 0) return null;
  const found = [...scanned.hits.map(hit => `${hitPlace(hit)} — ${hit.rule} in commit ${hit.commit?.slice(0, 12)}`), ...[...new Map(refused.map(each => [each.path, each])).values()].map(({ path, rule }) => `${showPath(path)} — a file never published ('${rule}')`)];
  throw new BountyRefused('submit-held', `${taken.id} held: ${found.join('; ')}; nothing changed on GitHub; next: take it out of the commits (a new commit does not), then omakase-box submit ${taken.id} again; if it was already pushed it is public — replace that key first; for a false alarm in a file, the owner runs omakase-box config add safe-to-publish <path> in ${taken.workspace}`);
}

/** `submit`: the draft becomes ready for the poster's review. Only work already pushed counts. */
export function submitTaken(id: string): string {
  return submitTakenResult(id).text;
}

// BT108 (Part 1): GitHub's summary of a pull request can lag a moment behind a push. `submit` decides from the branch as Git reads it on
// the target, and reads GitHub again after each wait until its head and count show that commit (SUBMIT_WAITS, in seconds).
export const SUBMIT_WAITS = [1, 2, 3, 4];
const pauseRealSeconds = (seconds: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000); };
let pauseSeconds: (seconds: number) => void = pauseRealSeconds;
/** Tests replace the pause (as the mark waits are replaced); null restores the real wait. */
export function setSubmitPauseForTests(pause: ((seconds: number) => void) | null): void { pauseSeconds = pause ?? pauseRealSeconds; }

/** The commit the solver's branch has on the target, read by Git (ls-remote), as the rest of the tool reads remotes. null when the branch is not there. */
function pushedTip(taken: Taken): string | null {
  const unreadable = (): never => { throw new BountyRefused('github-git-failed', `Git could not read ${taken.branch ?? 'your branch'} on ${taken.target ?? 'its remote'}; nothing changed; next: check that folder with git status, then omakase-box submit ${taken.id} again`); };
  if (taken.workspace === undefined || !existsSync(taken.workspace) || taken.target === undefined || taken.branch === undefined) return unreadable();
  const remote = gitOutcome(taken.workspace, ['ls-remote', remoteUrl(taken.target), `refs/heads/${taken.branch}`]);
  if (remote.status !== 0 || remote.error !== undefined) return unreadable();
  const sha = remote.stdout.trim().split(/\s+/)[0] ?? '';
  return /^[a-f\d]{40}$/.test(sha) ? sha : null;
}

/** The tip is the empty start commit take pushed: its parent is the base commit, and its tree is the base commit's tree. Commits, not times. */
function isStartTip(taken: Taken, tip: string): boolean {
  if (taken.workspace === undefined || taken.baseCommit === undefined) return false;
  const parent = gitOutcome(taken.workspace, ['rev-parse', '--verify', '-q', `${tip}^`]);
  if (parent.status !== 0 || parent.stdout.trim() !== taken.baseCommit) return false;
  const treeOf = (rev: string): string => gitOutcome(taken.workspace!, ['rev-parse', '--verify', '-q', `${rev}^{tree}`]).stdout.trim();
  const tree = treeOf(tip);
  return tree !== '' && tree === treeOf(taken.baseCommit);
}

export function submitTakenResult(id: string): SubmitResult {
  const taken = takenOrRefuse(id);
  if (taken.stage === 'withdrawn') throw new BountyRefused('attempt-withdrawn', `${id} was withdrawn; nothing changed; next: omakase-box take ${id} starts a new attempt`);
  const unscanned = scanWorkspace(taken);
  const number = taken.pullRequest!.number;
  const pushHint = `commit in ${taken.workspace ?? 'your workspace'} and push to ${taken.target} ${taken.branch}, then omakase-box submit ${id} again`;
  const nothingToSubmit = (): never => { throw new BountyRefused('nothing-to-submit', `pull request #${number} changes no file on GitHub — only the empty start commit is there; nothing changed; next: ${pushHint}`); };
  // GitHub shows the pushed commit as its head, and still counts no file: the push changed nothing (a change pushed and then undone).
  const headShowsNoChange = (): never => { throw new BountyRefused('nothing-to-submit', `pull request #${number} changes no file on GitHub; nothing changed; next: ${pushHint}`); };
  const checkEnded = (read: Attempt): void => {
    if (read.state !== 'open') throw new BountyRefused('attempt-ended', `pull request #${number} is already ${read.state} on GitHub; nothing changed; next: omakase-box status ${id}`);
    if (read.base !== taken.bountyBranch) throw new BountyRefused('attempt-retargeted', `${retargeted(taken, read)}; nothing changed; next: set its base back to ${taken.bountyBranch} at ${taken.pullRequest!.url}, then submit again`);
  };
  let attempt = readAttempt(taken);
  checkEnded(attempt);
  const tip = pushedTip(taken);
  if (tip === null || isStartTip(taken, tip)) nothingToSubmit();
  // Shows the push: GitHub's head is the pushed commit and its count is not zero. Read again after each wait until it does.
  const shows = (read: Attempt): boolean => read.headSha === tip && read.changedFiles > 0;
  for (const seconds of SUBMIT_WAITS) {
    if (shows(attempt)) break;
    pauseSeconds(seconds);
    attempt = readAttempt(taken);
  }
  if (!shows(attempt)) {
    if (attempt.headSha === tip) headShowsNoChange();
    throw new BountyRefused('github-behind', `GitHub does not show your push yet; nothing changed; next: omakase-box submit ${id} again`);
  }
  checkEnded(attempt);
  if (!attempt.draft) {
    if (taken.stage !== 'submitted') saveTaken({ ...taken, stage: 'submitted', at: new Date().toISOString() });
    return { id, outcome: 'already-ready', pullRequest: number, url: taken.pullRequest!.url, changedFiles: attempt.changedFiles, target: taken.target ?? null, branch: taken.branch ?? null, text: `${id} — pull request #${number} is already ready for review; nothing more to do. next: omakase-box status ${id}` };
  }
  // The tool's own draft sentence is replaced; words the solver wrote in the description stay as they are.
  const draftText = DRAFT_BODY(id);
  const body = attempt.body.includes(draftText) ? attempt.body.replace(draftText, `A solution to bounty ${id}, ready for review.`) : null;
  const data = api(workRoot(taken), 'graphql', {
    query: `mutation($id:ID!${body === null ? '' : ',$body:String!'}){ready:markPullRequestReadyForReview(input:{pullRequestId:$id}){pullRequest{isDraft}}${body === null ? '' : ' described:updatePullRequest(input:{pullRequestId:$id,body:$body}){pullRequest{body}}'}}`,
    variables: { id: attempt.nodeId, ...(body === null ? {} : { body }) }
  });
  const ready = isObject(data) && isObject(data['data']) && isObject(data['data']['ready']) && isObject(data['data']['ready']['pullRequest']) ? data['data']['ready']['pullRequest']['isDraft'] : undefined;
  if (ready !== false) return invalid('github-response-invalid', `GitHub did not say pull request #${number} is ready for review; the attempt stays a draft on record; next: mark it ready at ${taken.pullRequest!.url}, then omakase-box submit ${id}`);
  saveTaken({ ...taken, stage: 'submitted', at: new Date().toISOString() });
  return {
    id, outcome: 'submitted', pullRequest: number, url: taken.pullRequest!.url, changedFiles: attempt.changedFiles, target: taken.target ?? null, branch: taken.branch ?? null,
    text: [
      `${id} — submitted: pull request #${number} is ready for the poster's review, ${attempt.changedFiles} file(s) changed · ${taken.pullRequest!.url}`,
      ...(unscanned === null ? [] : [unscanned]),
      `next: omakase-box status ${id} follows it — review comments, merged or closed, and payment; to answer a review, push to ${taken.target} ${taken.branch}`
    ].join('\n')
  };
}

// ---- payment, from the solver's side, as the board's public answers say it ----

/** The payment part of an accepted solution's line, from the board's public answer only (BT109). Never a guess: an unreadable
    answer says so, and an amount the board does not state is not invented. */
function acceptedLine(id: string, view: BountyView | null, number: number, mergedHere: boolean, poster: string | null, solver: string | null): string {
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
    case 'nothing-owed': case 'merged-not-on-default': return `${id} accepted; nothing owed yet`;
    case 'owner-decides': case 'owner-chooses': return `${id} accepted; ${who} chooses whom to pay`;
  }
}

/** The notes a `status --comments` shows after its line: what others wrote, marked as theirs (PF26). */
function commentLines(attempt: Attempt, poster: string | null, solver: string | null): string[] {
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

const stageWords = (taken: Taken): string => ({ taken: 'taken', submitted: 'submitted', withdrawn: 'withdrawn' })[taken.stage];

/** `status <id>` on a bounty this account took (BT109): one line that says how it stands, read from GitHub and the board's
    public answer; with --comments, what others wrote follows it. The order matters: GitHub first, then the board's answer. */
export function attemptStatus(id: string, options: { readonly comments?: boolean } = {}): string {
  const taken = takenOrRefuse(id);
  if (taken.stage === 'withdrawn') return `${id} withdrawn by you${taken.pullRequest === undefined ? '' : `; pull request #${taken.pullRequest.number} is closed`}`;
  const number = taken.pullRequest!.number;
  const attempt = readAttempt(taken);
  const view = readBountyView(id);
  const poster = view?.poster ?? null;
  const solver = attempt.author;
  const who = poster === null ? 'the poster' : `@${poster}`;
  const mergedHere = attempt.state === 'merged' && attempt.base === taken.bountyBranch;
  // A merge into the bounty branch counts as accepted, with or without an accept (BT109).
  const accepted = mergedHere || view?.accepted === number;
  const line = accepted ? acceptedLine(id, view, number, mergedHere, poster, solver)
    : view !== null && view.accepted !== null ? `${id} not accepted, #${view.accepted} was`
    : view?.state === 'closed' ? `${id} closed, nothing accepted`
    : attempt.state === 'open' && attempt.base !== taken.bountyBranch ? `${id} ${retargeted(taken, attempt)}`
    : attempt.state === 'closed' ? `${id} pull request #${number} closed on GitHub without a merge; nothing accepted`
    : attempt.state === 'merged' ? `${id} pull request #${number} merged into ${attempt.base}, not ${taken.bountyBranch}; nothing accepted`
    : attempt.draft ? `${id} draft #${number}; next: omakase-box submit ${id}`
    : `${id} submitted #${number}, waiting for ${who}`;
  return options.comments === true ? [line, ...commentLines(attempt, poster, solver)].join('\n') : line;
}

/** The attempts this account took, from the local record alone: no GitHub read. */
export function takenOverview(): string[] {
  const all = takenIds().flatMap(id => { const taken = loadTaken(id); return taken === null || taken.stage === 'withdrawn' ? [] : [taken]; });
  if (all.length === 0) return [];
  return [
    `bounties you took (${all.length}):`,
    ...all.map(taken => `  ${taken.id} on ${taken.repository} — ${stageWords(taken)}${taken.pullRequest === undefined ? '' : `, pull request #${taken.pullRequest.number} ${taken.pullRequest.url}`}`),
    'next: omakase-box status <id> reads one: the pull request, what was written on it, and payment'
  ];
}
