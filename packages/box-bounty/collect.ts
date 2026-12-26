import { parseNameStatus,neverShipViolations,commitStatuses,EMPTY_TREE } from './publish-plan.js';
import { acceptanceOf, mergedOf, shownAcceptance, shownInMain, shownLanded, shownMerged } from './accept.js';
import { invalid,isObject,type GitHubPublication,remoteBranchSha,remoteGit,api,pages,pagesOnce,number,redact,login,READABLE_LOGIN,namesGitHubCause,apiOnce } from './gh.js';
import { NOTHING_RUN,quoteForeign,showPath } from './notice.js';
import { BountyRefused } from './errors.js';
import { bountyPulls, branchChangeExplained } from './merged-solutions.js';
import { dryMergeOnto,git,gitOutcome } from './git.js';
import type { DryMerge } from './git.js';
import { shipRules } from './never-ship.js';
import { isOpenStage,loadRecord,appendEvents,requireCurrentDelivery,retiredRoute } from './record.js';
import type { BountyRecord,MergedPull } from './record.js';
import { boundAmount,formatFact,formatFor } from './format.js';
import { parsePayTo,payToLine,type PayToFact } from './pay.js';
import { mainHolds,mainBranch } from './github-bounty.js';
import { settleFromGitHub, listedIssue } from './rebuild.js';
import type { GitHubReadOptions } from './gh.js';

// Whether GitHub's default branch has the commit; a read that fails answers no.
function onDefaultBranch(root: string, repository: string, commit: string): boolean {
  try {
    const info = apiOnce(root, `repos/${repository}`);
    const base = isObject(info) && typeof info['default_branch'] === 'string' ? info['default_branch'] : null;
    if (base === null) return false;
    const compared = apiOnce(root, `repos/${repository}/compare/${encodeURIComponent(base)}...${commit}`);
    return isObject(compared) && (compared['status'] === 'behind' || compared['status'] === 'identical');
  } catch { return false; }
}

export function readOpenPullRequests(root: string, publication: Pick<GitHubPublication, 'repository' | 'branch'>, options: GitHubReadOptions = { readOnly: true }) {
  const { repository, branch } = publication;
  // BT116: one listing of every state; the open ones are answers, the merged ones are read by merged-solutions from the same list.
  const data = bountyPulls(root, repository, branch, options);
  // Every fact a listing line prints except the changed-file names — one
  // pull-request listing read, no per-request file calls yet. When this fact
  // set (plus the bounty branch tip below) is unchanged the recorded answers
  // text is still exactly what GitHub would list: it is reused and the
  // per-request `pulls/<n>/files` reads do not run. Any new, re-pushed or
  // collected request — or a moved base — changes the key and pays the
  // full read.
  const facts: { entry: unknown; n: number; commit: string; author: string; payTo: PayToFact; at: string }[] = [];
  for (const entry of data) {
    if (!isObject(entry) || !isObject(entry['user'])) return invalid('github-response-invalid', 'GitHub returned an unreadable pull request; next: check gh and rerun the same command');
    if (entry['draft'] === true) continue;
    if (entry['state'] !== 'open') continue;
    const n = number(entry['number']);
    if (!isObject(entry['head']) || typeof entry['head']['sha'] !== 'string' || !/^[a-f\d]{40}$/.test(entry['head']['sha'])) return invalid('github-response-invalid', 'GitHub returned an unreadable solution commit; next: check gh and rerun the same command');
    facts.push({ entry, n, commit: entry['head']['sha'], author: login(entry['user']['login']), payTo: parsePayTo(typeof entry['body'] === 'string' ? entry['body'] : ''), at: typeof entry['created_at'] === 'string' ? entry['created_at'] : '' });
  }
  return facts;
}

export function listGitHubAnswers(root: string, id: string, record = loadRecord(root, id)): string {
  if (record.github === undefined) return invalid('not-github-posted', `this bounty has no GitHub post; next: post it with omakase-box post ${id}, or end it with omakase-box close ${id}`);
  if (retiredRoute(record) !== null) return `This bounty used a retired delivery route; end it with omakase-box close ${id}`;
  const { repository, branch } = record.github;
  const facts = readOpenPullRequests(root, record.github, {});
  const pays = boundAmount(record) !== undefined && boundAmount(record)! > 0;
  const lines = [`GitHub answers for ${id} against ${branch}:`];
  for (const { n, commit, author, payTo } of facts) {
    const files = pages(root, `repos/${repository}/pulls/${n}/files`);
    const names = files.map(file => isObject(file) && typeof file['filename'] === 'string' ? redact(quoteForeign(file['filename'])) : invalid('github-response-invalid', 'GitHub returned unreadable changed files; next: check gh and rerun the same command'));
    // The `pay-to:` line is read only from the pull request description — a
    // comment or a changed file never carries it — and only the fact is kept.
    const paid = pays ? `; ${payToLine(payTo)}` : '';
    lines.push(`  #${n} by ${author}: ${names.join(', ')}; collect: omakase-box look ${id} ${n} or omakase-box apply ${id} ${n} ${commit}${paid}`);
  }
  if (facts.length === 0) lines.push('  none open; wait for one or close the bounty');
  record.github.availablePullRequests = facts.map(({ n, commit, at, author, payTo }) => ({ n, commit, at, author, payTo }));
  appendEvents(root, record);
  return lines.join('\n');
}

// A solution merged by hand into this copy's own branch is unknown to GitHub. Local Git says which open heads are there; a
// commit missing here is simply not in main. A head the posted commit already contains is the bounty's own history.
function openInMain(root: string, publication: GitHubPublication): { n: number; commit: string }[] {
  const open = (publication.availablePullRequests ?? []).filter(pr => pr.author?.toLowerCase() !== publication.account.toLowerCase());
  if (open.length === 0) return [];
  // One read: every commit in this copy's current or main branch that the posted commit does not contain.
  const refs = ['HEAD', ...mainBranch(root, publication.repository)?.refs ?? []];
  const beyond = new Set(gitOutcome(root, ['rev-list', ...refs, `^${publication.commit}`]).stdout.split('\n'));
  return open.filter(pr => beyond.has(pr.commit.toLowerCase())).map(pr => ({ n: pr.n, commit: pr.commit }));
}

export function refreshGitHubStatus(root: string, record: BountyRecord): void {
  const publication = record.github;
  if (publication?.state !== 'posted' || publication.issue === null) return;
  shownAcceptance.delete(record.id);
  shownMerged.delete(record.id);
  shownLanded.delete(record.id);
  shownInMain.delete(record.id);
  try {
    const issue = listedIssue(root, publication.repository, publication.issue.number) ?? api(root, `repos/${publication.repository}/issues/${publication.issue.number}`);
    if (!isObject(issue) || issue['state'] !== 'open' && issue['state'] !== 'closed') return invalid('github-response-invalid', 'GitHub returned an unreadable issue state; next: check gh and rerun the same command');
    // A closed issue on an open record: it may have ended on another copy (BT52).
    if (issue['state'] === 'closed') {
      settleFromGitHub(root, record, 'merge', issue);
      if (!isOpenStage(record.stage)) return;
    }
    observeIssueFormat(record, publication, issue);
    const answers = listGitHubAnswers(root, record.id, record);
    const comments = issueComments(root, record, issue); // the issue read above — status asks GitHub for it once
    const unnamed = comments.filter(comment => comment.author === null).length;
    const fromPoster = comments.filter(comment => comment.fromPoster).length;
    publication.questions = { count: comments.length, latestAt: comments.map(comment => comment.at).sort().at(-1) ?? null, ...(unnamed > 0 ? { unnamed } : {}), ...(fromPoster > 0 ? { fromPoster } : {}) };
    publication.outside = { at: new Date().toISOString(), issueState: issue['state'], answers };
    // BT105: a closed issue with an accepted solution is open bounty, not an ending; status shows the acceptance it reads.
    // BT116: the acceptance is read whatever the issue says, so a merged solution shows as accepted before anyone writes anything.
    // An unreadable GitHub is said as such by the catch below; no acceptance is guessed.
    // The comments are read only when they can matter: a closed issue, or a merged solution (the listing read is shared).
    const merged = mergedOf(root, record);
    const accepted = issue['state'] === 'closed' || merged.length > 0 ? acceptanceOf(root, record.id, publication.repository, publication.issue.number, publication.account, publication.branch, publication.commit) : null;
    if (accepted === null) shownAcceptance.delete(record.id); else shownAcceptance.set(record.id, accepted);
    if (accepted === null && merged.length > 0) shownMerged.set(record.id, merged); else shownMerged.delete(record.id);
    const inMain = openInMain(root, publication);
    if (inMain.length > 0) shownInMain.set(record.id, inMain);
    // BT112: an accepted solution GitHub already shows merged: status offers close, not accept or merge.
    if (accepted !== null && merged.some(solution => solution.n === accepted.n)) shownLanded.add(record.id); else shownLanded.delete(record.id);
    publication.unavailableAt = null;
    publication.unavailableReason = null;
  } catch (error) {
    publication.unavailableAt = new Date().toISOString();
    // The failure's own name, kept so status can say what went wrong rather
    // than one generic label — and so a reason a rerun cannot fix is told
    // apart from one it can (BT14, F6).
    publication.unavailableReason = error instanceof BountyRefused ? error.reason : 'github-status-unavailable';
  }
  appendEvents(root, record);
}

// `author` is null when GitHub returned an account name the tool will not
// print: the comment still counts and is still shown, marked as such.
function observeIssueFormat(record: BountyRecord, publication: GitHubPublication, issue: unknown): void {
  if (!isObject(issue) || issue['number'] !== publication.issue?.number || typeof issue['body'] !== 'string' || !isObject(issue['user']) || issue['user']['login'] !== publication.account) return invalid('github-issue-mismatch', 'the issue body or author could not be bound to this bounty; next: check the issue on GitHub, then rerun the same command');
  publication.formatRead = formatFact(issue['body'], formatFor(record));
  publication.formatReadAt = new Date().toISOString();
  publication.formatUnavailableAt = null;
}

export function refreshGitHubFormat(root: string, record: BountyRecord): void {
  const publication = record.github;
  if (publication === undefined || publication.issue === null) return;
  try { observeIssueFormat(record, publication, api(root, `repos/${publication.repository}/issues/${publication.issue.number}`)); }
  catch { publication.formatUnavailableAt = new Date().toISOString(); }
  appendEvents(root, record);
}

// `fromPoster`: written under the account that posted the bounty, which may be
// a solver or the agent itself, so its words are still another's, never the tool's.
export type IssueComment = { readonly author: string | null; readonly body: string; readonly at: string; readonly fromPoster: boolean };

function boundIssue(root: string, record: BountyRecord, fetched?: unknown): { repository: string; number: number; account: string } {
  const publication = record.github;
  if (publication === undefined || publication.issue === null) return invalid('not-github-posted', `this bounty has no GitHub issue; next: omakase-box status`);
  const issue = fetched ?? api(root, `repos/${publication.repository}/issues/${publication.issue.number}`);
  if (!isObject(issue) || issue['number'] !== publication.issue.number || typeof issue['body'] !== 'string' || !issue['body'].includes(`<!-- box-bounty:${record.id} -->`) || !isObject(issue['user']) || issue['user']['login'] !== publication.account) return invalid('github-issue-mismatch', `the issue is not this bounty's; nothing was read from it; next: omakase-box status`);
  return { repository: publication.repository, number: publication.issue.number, account: publication.account };
}

export function issueComments(root: string, record: BountyRecord, fetched?: unknown): IssueComment[] {
  const issue = boundIssue(root, record, fetched);
  // The tool's own comments end in its marker and come from the posting
  // account (`close.ts`). Both are required: anyone can type the marker.
  const toolMarker = `<!-- box-bounty:${record.id}:`;
  const fromTool = (body: unknown, fromPoster: boolean): boolean => fromPoster && typeof body === 'string' && body.slice(body.lastIndexOf('\n') + 1).startsWith(toolMarker);
  return pagesOnce(root, `repos/${issue.repository}/issues/${issue.number}/comments`).flatMap(entry => {
    if (!isObject(entry) || !isObject(entry['user'])) return [];
    const fromPoster = entry['user']['login'] === issue.account;
    if (fromTool(entry['body'], fromPoster)) return [];
    if (typeof entry['body'] !== 'string' || typeof entry['created_at'] !== 'string' || !Number.isFinite(Date.parse(entry['created_at']))) return invalid('github-response-invalid', 'GitHub returned an unreadable comment; next: omakase-box status');
    const author = entry['user']['login'];
    return [{ author: typeof author === 'string' && READABLE_LOGIN.test(author) ? author : null, body: redact(entry['body']), at: entry['created_at'], fromPoster }];
  });
}

// Reading what other accounts wrote is folded into `status --comments` —
// issueComments above is what it renders, bound to this bounty's own issue
// first, so a record pointed at the wrong issue refuses by name.

// A pull request's change on the real history: the diff against the bounty
// branch tip it descends from, classified changed/added/deleted.
function pullRequestChange(root: string, base: string, head: string): { changed: readonly string[]; added: readonly string[]; deleted: readonly string[] } {
  const diff = gitOutcome(root, ['diff', '--name-status', '-z', '--no-renames', base, head]);
  if (diff.status !== 0) return invalid('github-pr-unreadable', 'Git could not read the pull request change; nothing was collected; next: check signed-in Git and rerun the same command');
  const changed: string[] = [];
  const added: string[] = [];
  const deleted: string[] = [];
  for (const { status, path } of parseNameStatus(diff.stdout)) {
    if (status === 'A') added.push(path);
    else if (status === 'D') deleted.push(path);
    else changed.push(path);
  }
  return { changed: changed.sort(), added: added.sort(), deleted: deleted.sort() };
}

// Added/removed line counts across the pull request's commits — git's read of
// the delta against the bounty branch tip, numstat only (never patch text, so
// no foreign .gitattributes can select a diff driver).
function pullRequestCounts(root: string, base: string, head: string): { added: number; removed: number; binary: number } {
  const run = gitOutcome(root, ['diff', '--numstat', '-z', base, head]);
  let added = 0; let removed = 0; let binary = 0;
  for (const entry of run.stdout.split('\0')) {
    if (entry === '') continue;
    const [a, d] = entry.split('\t');
    if (a === '-') binary += 1;
    else { added += Number.parseInt(a ?? '0', 10) || 0; removed += Number.parseInt(d ?? '0', 10) || 0; }
  }
  return { added, removed, binary };
}

// The stated test-file rule, for the flag: a path counts as a test when a
// segment is `test`, `tests` or `__tests__`, or the basename matches
// `test_*`, `*_test.*`, `*.test.*` or `*.spec.*` — the same rule the folder
// path states.
const isTestPath = (path: string): boolean => {
  const segments = path.toLowerCase().split('/');
  if (segments.slice(0, -1).some(segment => segment === 'test' || segment === 'tests' || segment === '__tests__')) return true;
  const base = segments[segments.length - 1]!;
  return base.startsWith('test_') || /_test\.[^.]+$/.test(base) || /\.(?:test|spec)\.[^.]+$/.test(base);
};

// Flags are plain observations, deliberately eager — the same stated rules as
// the folder path's report. No flag blocks anything.
const LARGE_FILES = 20;
const LARGE_LINES = 400;
function pullRequestFlags(change: { changed: readonly string[]; added: readonly string[]; deleted: readonly string[] }, counts: { added: number; removed: number }): string[] {
  const flags: string[] = [];
  const touched = [...change.changed, ...change.added, ...change.deleted];
  const testLike = touched.filter(isTestPath);
  if (testLike.length > 0) flags.push(`the solution touches ${testLike.map(showPath).join(', ')}, marked as a test by the stated rule (a test/, tests/ or __tests__/ segment, or a test_*, *_test.*, *.test.* or *.spec.* basename)`);
  if (change.added.length > 0) flags.push(`the solution adds ${change.added.length} file(s)`);
  if (change.deleted.length > 0) flags.push(`the solution deletes ${change.deleted.length} file(s)`);
  if (touched.length > LARGE_FILES || counts.added + counts.removed > LARGE_LINES) {
    flags.push(`the change is above the stated size (${LARGE_FILES} files or ${LARGE_LINES} lines): ${touched.length} files, ${counts.added + counts.removed} lines`);
  }
  return flags;
}

function renderPullRequestReport(record: BountyRecord, n: number, headCommit: string, at: string, author: string, commits: number, change: { changed: readonly string[]; added: readonly string[]; deleted: readonly string[] }, merge: DryMerge, counts: { added: number; removed: number; binary: number }, payTo: PayToFact = { state: 'none' }): string[] {
  const lines: string[] = [];
  lines.push(`report — attempt ${n} for ${record.id}`);
  lines.push(`  from: GitHub account ${author} — arrived ${at}`);
  if ((boundAmount(record) ?? 0) > 0) lines.push(`  ${payToLine(payTo)}`);
  lines.push(`  change: ${commits} commit(s) on the bounty branch — ${change.changed.length} changed, ${change.added.length} added, ${change.deleted.length} deleted — ${counts.added} lines added, ${counts.removed} removed${counts.binary > 0 ? ` (${counts.binary} binary file(s))` : ''}`);
  if (merge.kind === 'clean') {
    lines.push('  current code: the solution would merge cleanly onto the current branch');
  } else if (merge.kind === 'conflict') {
    lines.push(`  current code: merging onto the current branch would conflict in ${merge.paths.map(showPath).join(', ')}`);
  } else {
    lines.push(`  current code: cannot tell — ${merge.detail}`);
  }
  const flags = pullRequestFlags(change, counts);
  if (flags.length === 0) lines.push('  flags: none');
  else for (const flag of flags) lines.push(`  flag: ${flag}`);
  lines.push(`  ${NOTHING_RUN}`);
  lines.push(`  next: omakase-box look ${record.id} ${n} to read the change; omakase-box apply ${record.id} ${n} ${headCommit} to merge it; or omakase-box close ${record.id} --reason "<why>"`);
  return lines;
}

type Consequence = 'nothing was collected' | 'nothing was merged';

// What a pull request's head must pass before the tool takes it: tree safety
// and never-ship across its new history. Collection refuses on it; the closing
// step runs it again before moving the bounty branch, because a merged
// head may never have been collected (BT51); `apply` runs it again just before
// the merge, under the rules in force then (BT80). `consequence` names what a
// refusal left undone: "nothing was collected" or "nothing was merged".
// Returns the new commits.
export function checkSolutionHistory(root: string, record: BountyRecord, publication: GitHubPublication, commit: string, consequence: Consequence = 'nothing was collected'): string[] {
  const tree = gitOutcome(root, ['ls-tree', '-rz', commit]);
  if (tree.status !== 0) return invalid('github-pr-unreadable', `Git could not read the pull request tree; ${consequence}; next: check signed-in Git and rerun the same command`);
  for (const entry of tree.stdout.split('\0')) {
    if (entry === '') continue;
    const match = /^(100644|100755) blob ([a-f\d]{40})\t(.+)$/s.exec(entry);
    if (match === null || match[3] === undefined || match[3].split('/').some(segment => segment === '' || segment === '.' || segment === '..') || /[\\:\x00-\x1f]/.test(match[3])) return invalid('answer-unsafe-path', `the pull request tree holds a link, a submodule or an unsafe path; ${consequence}; next: do not collect it, or end the bounty with omakase-box close ${record.id} --reason "<why>"`);
    if (redact(match[3]) !== match[3]) return invalid('github-response-invalid', `a pull request path contains credential-shaped text; ${consequence}; next: do not collect it, or end the bounty with omakase-box close ${record.id} --reason "<why>"`);
  }
  // Never-ship on everything the pull request introduces: a path it touches
  // anywhere in its new history — added, changed or deleted — is refused,
  // so a file planted deep in the history and removed in the last commit
  // still cannot land.
  const rules = shipRules(root);
  // --parents rides the same walk: each new commit's first parent comes back
  // in the same line, so no per-commit `rev-list --parents` is needed.
  const firstParents = new Map<string, string>();
  const walk = (...range: readonly string[]): string[] => {
    const listed = gitOutcome(root, ['rev-list', '--topo-order', '--parents', ...range]);
    if (listed.status !== 0 && record.adopted?.reward !== undefined) return invalid('github-pr-unreadable', `Git could not list the commits of the pull request; ${consequence}; next: check signed-in Git and rerun the same command`);
    return listed.stdout.split('\n').map(line => line.trim().split(/\s+/)).filter(fields => /^[a-f\d]{40}$/.test(fields[0] ?? ''))
    .map(fields => {
      if (fields[1] !== undefined) firstParents.set(fields[0]!, fields[1]!);
      return fields[0]!;
    });
  };
  const newCommits = walk(`${publication.commit}..${commit}`);
  // BT102: a commit read from GitHub can carry others beneath it that no post on this machine ever scanned.
  const beneath = record.adopted?.reward === undefined ? [] : walk(publication.commit, ...mainHolds(root, publication.repository));
  const violations: { path: string; rule: string }[] = [];
  const touching: string[] = [];
  for (const sha of [...newCommits, ...beneath]) {
    const before = violations.length;
    violations.push(...neverShipViolations(commitStatuses(root, sha, consequence, firstParents.get(sha) ?? EMPTY_TREE), rules));
    if (violations.length > before) touching.push(sha);
  }
  if (violations.length > 0) {
    // Every one sits in a commit GitHub's main branch has and this copy lacks: the copy is behind, the solution is not at fault.
    if (touching.every(sha => beneath.includes(sha) && onDefaultBranch(root, publication.repository, sha))) return invalid('answer-never-ship', `this copy is behind GitHub's main branch, whose newer commits touch never-ship paths; ${consequence}; next: git pull, then run the same command again`);
    const named = [...new Map(violations.map(v => [v.path, v])).values()];
    const list = named.map(v => `${showPath(v.path)} (rule '${v.rule}')`).join(', ');
    if (consequence === 'nothing was merged') return invalid('answer-never-ship', `the solution touches paths the never-ship rules name now in its history — refused, nothing was merged: ${list}; next: end the bounty with omakase-box close ${record.id} --reason "<why>", or ask the solver for a version without these paths`);
    return invalid('answer-never-ship', `the pull request touches never-ship paths in its history — refused, nothing was collected: ${list}; next: end the bounty with omakase-box close ${record.id} --reason "<why>" — never-ship paths cannot be collected`);
  }
  return newCommits;
}

/** A pull request into the bounty branch, read and checked now. Nothing of it is kept. */
export interface Solution extends MergedPull {
  readonly n: number;
  readonly changed: readonly string[];
  readonly added: readonly string[];
  readonly deleted: readonly string[];
  /** Paths a dry merge onto the current branch flags; null when it would merge cleanly or cannot be tested. */
  readonly conflicts: readonly string[] | null;
  /** Facts only, never a verdict. */
  readonly report: readonly string[];
  /** The pull request's own description, credential-redacted: stranger-written, shown only under `fromOthers`. */
  readonly description: string;
}

// The pull request's commits are the answer. Refusals, each changing nothing: its history does not descend from the bounty
// branch; its tree holds a link, a submodule or an unsafe name; a path it carries matches never-ship anywhere in its new
// history; it changes nothing at all.
export function checkedSolution(root: string, record: BountyRecord, pr: number, consequence: Consequence = 'nothing was collected', accepted = false): Solution {
  requireCurrentDelivery(record);
  const publication = record.github;
  if (!isOpenStage(record.stage)) return invalid('not-posted', `bounty ${record.id} is ${record.stage} — a solution can only come back to a bounty that is still open; next: omakase-box status ${record.id}`);
  if (publication === undefined) return invalid('not-github-posted', `bounty ${record.id} has no GitHub post; next: post it with omakase-box post ${record.id}, or end it with omakase-box close ${record.id}`);
  if (publication.state !== 'posted') return invalid('not-github-posted', 'this bounty is not posted to GitHub; next: omakase-box status');
  if (!Number.isSafeInteger(pr) || pr < 1) return invalid('github-pr-missing', 'next: name an existing pull request number');
  const { repository, branch } = publication;
  let data: unknown;
  try { data = api(root, `repos/${repository}/pulls/${pr}`); }
  catch (error) { if (namesGitHubCause(error)) throw error; return invalid('github-pr-missing', 'that pull request cannot be read in the project repository; nothing was collected; next: rerun the command with a pull request number that exists in the project repository'); }
  if (!isObject(data) || !isObject(data['base']) || !isObject(data['base']['repo']) || data['base']['ref'] !== branch || data['base']['repo']['full_name'] !== repository) return invalid('github-pr-wrong-branch', 'the pull request targets another branch or repository; nothing was collected; next: name a pull request that targets the project repository');
  if (!isObject(data['head']) || typeof data['head']['sha'] !== 'string' || !/^[a-f\d]{40}$/.test(data['head']['sha']) || !isObject(data['user'])) return invalid('github-response-invalid', 'GitHub returned unreadable pull request facts; next: check gh and rerun the same command');
  const author = login(data['user']['login']);
  // The pull request's head lands on FETCH_HEAD alone — no scratch ref to create and delete around the read.
  remoteGit(root, repository, ['fetch', '--no-tags', '--no-recurse-submodules', `refs/pull/${pr}/head`]);
  const commit = git(root, ['rev-parse', 'FETCH_HEAD']);
  if (commit !== data['head']['sha']) return invalid('github-pr-changed', 'the pull request changed during collection; next: rerun the same command to collect its current version');
  const body = typeof data['body'] === 'string' ? data['body'] : '';
  const payTo = parsePayTo(body);
  if (gitOutcome(root, ['merge-base', '--is-ancestor', publication.commit, commit]).status !== 0) {
    return invalid('github-pr-not-descended', `the pull request's history does not descend from ${publication.branch}, the bounty branch — there is nothing sound to compare it with; nothing was collected; next: ask the solver to rebase the pull request on ${publication.branch}, or do not collect it`);
  }
  const remoteTip = remoteBranchSha(root, publication.repository, publication.branch);
  // BT116: a tip that is the merge commit of a pull request GitHub merged into this branch explains the change.
  // An ended bounty's branch is removed: the poster's standing accept of this head lets another copy still merge it.
  if (remoteTip !== publication.commit && !(accepted && remoteTip === null) && !branchChangeExplained(root, publication.repository, publication.branch, publication.account, publication.commit, remoteTip)) {
    return invalid('github-branch-changed', `${publication.branch} on the remote is ${remoteTip ?? 'gone'}, not the ${publication.commit} this tool posted — it was changed outside the tool; nothing was collected; next: ask the owner — the remote branch was changed outside the tool`);
  }
  const newCommits = checkSolutionHistory(root, record, publication, commit, consequence);
  const change = pullRequestChange(root, publication.commit, commit);
  if (change.changed.length === 0 && change.added.length === 0 && change.deleted.length === 0) {
    return invalid('answer-empty', `the pull request changes nothing against the bounty branch — a return that changes nothing is no solution; next: ask for a pull request that changes something, or end the bounty with omakase-box close ${record.id} --reason "<why>"`);
  }
  const readAt = new Date().toISOString();
  const merge = dryMergeOnto(root, commit);
  const report = renderPullRequestReport(record, pr, commit, typeof data['created_at'] === 'string' ? data['created_at'] : readAt, author, newCommits.length, change, merge, pullRequestCounts(root, publication.commit, commit), payTo);
  return { n: pr, pr, commit, author, readAt, payTo, changed: change.changed, added: change.added, deleted: change.deleted, conflicts: merge.kind === 'conflict' ? merge.paths : null, report, description: redact(body) };
}
