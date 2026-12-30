import { parseNameStatus } from './publish-plan.js';
import { titleId } from './task-text.js';
import { bountyPulls, isMergedOnGitHub, posterOf, readStanding } from './accept.js';
import { samePerson } from './decisions.js';
import { dealUnknown, readRecord } from './board.js';
import { invalid,isObject,type GitHubPublication,remoteGit,api,pages,number,redact,login,namesGitHubCause,remoteBranchSha } from './gh.js';
import { NOTHING_RUN,quoteForeign,showPath } from './notice.js';
import { BountyRefused } from './errors.js';
import { dryMergeOnto,git,gitOutcome,mergeBase } from './git.js';
import type { DryMerge } from './git.js';
import { loadRecord,saveRecord } from './record.js';
import type { BountyRecord } from './record.js';
import type { GitHubReadOptions } from './gh.js';

/** The pull requests that wait for the poster's choice: every open one, and every merged one that is not the poster's own. */
export function readWaitingPullRequests(root: string, publication: Pick<GitHubPublication, 'repository' | 'branch' | 'account' | 'accountId'>, options: GitHubReadOptions = { readOnly: true }) {
  const { repository, branch } = publication;
  const data = bountyPulls(root, repository, branch, options);
  // Every fact a listing line prints except the changed-file names — one
  // pull-request listing read, no per-request file calls yet. When this fact
  // set (plus the bounty branch tip below) is unchanged the recorded answers
  // text is still exactly what GitHub would list: it is reused and the
  // per-request `pulls/<n>/files` reads do not run. Any new, re-pushed or
  // collected request — or a moved base — changes the key and pays the
  // full read.
  const facts: { entry: unknown; n: number; commit: string; author: string; at: string; merged: boolean }[] = [];
  for (const entry of data) {
    if (!isObject(entry) || !isObject(entry['user'])) return invalid('github-response-invalid', 'GitHub returned an unreadable pull request; next: check gh and rerun the same command');
    if (entry['draft'] === true) continue;
    const merged = typeof entry['merged_at'] === 'string';
    if (entry['state'] !== 'open' && !merged) continue;
    const author = login(entry['user']['login']);
    if (merged && samePerson({ login: author, id: typeof entry['user']['id'] === 'number' ? entry['user']['id'] : null }, posterOf(publication))) continue;
    const n = number(entry['number']);
    if (!isObject(entry['head']) || typeof entry['head']['sha'] !== 'string' || !/^[a-f\d]{40}$/.test(entry['head']['sha'])) return invalid('github-response-invalid', 'GitHub returned an unreadable solution commit; next: check gh and rerun the same command');
    facts.push({ entry, n, commit: entry['head']['sha'], author, at: typeof entry['created_at'] === 'string' ? entry['created_at'] : '', merged });
  }
  return facts;
}

const NONE_OPEN = '  none open; wait for one or close the bounty';

export function listGitHubAnswers(root: string, id: string, record = loadRecord(root, id)): string {
  const { repository, branch } = record.github;
  const facts = readWaitingPullRequests(root, record.github, {});
  const lines = [`GitHub answers for ${id} against ${branch}:`];
  for (const { n, commit, author, merged } of facts) {
    const files = pages(root, `repos/${repository}/pulls/${n}/files`);
    const names = files.map(file => isObject(file) && typeof file['filename'] === 'string' ? redact(quoteForeign(file['filename'])) : invalid('github-response-invalid', 'GitHub returned unreadable changed files; next: check gh and rerun the same command'));
    const changed = names.length === 0 ? '' : `: ${names.join(', ')}`;
    lines.push(`  #${n} by ${author}${merged ? ', merged' : ''}${changed}; omakase-box look ${id} ${n} or omakase-box accept ${id} ${n} ${commit}`);
  }
  if (facts.length === 0) lines.push(NONE_OPEN);
  record.github.availablePullRequests = facts.filter(fact => !fact.merged).map(({ n, commit, at, author }) => ({ n, commit, at, author }));
  saveRecord(root, record);
  record.merged = facts.filter(fact => fact.merged).map(({ n, commit, author }) => ({ n, head: commit.toLowerCase(), author }));
  return lines.join('\n');
}

const withoutOffers = (id: string, text: string): string => text.split('\n')
  .filter(line => line !== NONE_OPEN)
  .map(line => line.replace(new RegExp(`; omakase-box look ${id} \\d+ or omakase-box accept ${id} \\d+ [a-f\\d]+$`), ''))
  .join('\n');

/** What `status` shows of one posted bounty, read now: the pull requests that wait and the acceptance. */
export function refreshGitHubStatus(root: string, record: BountyRecord): void {
  const publication = record.github;
  if (publication.state !== 'posted' || publication.issue === null) return;
  const closed = publication.issueState === 'closed';
  try {
    if (!publication.body.includes(`<!-- box-bounty:${record.id} -->`) && titleId(publication.title) !== record.id) return invalid('github-issue-mismatch', `the issue is not this bounty's; nothing was read from it; next: omakase-box status`);
    const answers = listGitHubAnswers(root, record.id, record);
    publication.answers = { at: new Date().toISOString(), text: answers };
    const merged = record.merged ?? [];
    // The comments are read only when they can matter: a closed issue, a merged pull request, or an issue with comments.
    // With no usable answer from the website, what is accepted is not worked out here.
    const unknown = dealUnknown(root, record);
    if (unknown) {
      delete record.accepted;
      if (record.stage === 'accepted') record.stage = closed ? 'closed' : 'posted';
    } else {
      const recorded = readRecord(root, record);
      if (recorded !== null || closed || merged.length > 0 || publication.comments !== 0) readStanding(root, record, recorded);
    }
    const accepted = record.accepted;
    // AC1: with a solution accepted, the listing offers no command and no wait; so too when that is not known.
    if (unknown || accepted !== undefined) publication.answers = { ...publication.answers, text: withoutOffers(record.id, publication.answers.text) };
    record.landed = accepted !== undefined && (merged.some(solution => solution.n === accepted.n) || isMergedOnGitHub(root, publication.repository, accepted.n));
    publication.unavailableAt = null;
    publication.unavailableReason = null;
  } catch (error) {
    publication.unavailableAt = new Date().toISOString();
    // The failure's own name, kept so status can say what went wrong rather
    // than one generic label — and so a reason a rerun cannot fix is told
    // apart from one it can (BT14, F6).
    publication.unavailableReason = error instanceof BountyRefused ? error.reason : 'github-status-unavailable';
  }
  saveRecord(root, record);
}

// A pull request's change on the real history: the diff against the commit it
// is compared from, classified changed/added/deleted.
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
// the delta against that commit, numstat only (never patch text, so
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

function renderPullRequestReport(record: BountyRecord, n: number, headCommit: string, at: string, author: string, commits: number, change: { changed: readonly string[]; added: readonly string[]; deleted: readonly string[] }, merge: DryMerge, counts: { added: number; removed: number; binary: number }): string[] {
  const lines: string[] = [];
  lines.push(`report — solution ${n} for ${record.id}`);
  lines.push(`  from: GitHub account ${author} — arrived ${at}`);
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
  lines.push(`  next: omakase-box look ${record.id} ${n} to read the change; omakase-box accept ${record.id} ${n} ${headCommit} to accept it; or omakase-box close ${record.id}`);
  return lines;
}

// What a pull request's head must pass before the tool takes it: tree safety. Collection refuses on it; `close` runs it
// again before moving the bounty branch, because a merged head may never have been collected (BT51).
export function checkSolutionTree(root: string, record: BountyRecord, commit: string): void {
  const tree = gitOutcome(root, ['ls-tree', '-rz', commit]);
  if (tree.status !== 0) return invalid('github-pr-unreadable', `Git could not read the pull request tree; nothing was collected; next: check signed-in Git and rerun the same command`);
  for (const entry of tree.stdout.split('\0')) {
    if (entry === '') continue;
    const match = /^(100644|100755) blob ([a-f\d]{40})\t(.+)$/s.exec(entry);
    if (match === null || match[3] === undefined || match[3].split('/').some(segment => segment === '' || segment === '.' || segment === '..' || segment.toLowerCase() === '.git') || /[\\:\x00-\x1f]/.test(match[3])) return invalid('answer-unsafe-path', `the pull request tree holds a link, a submodule or an unsafe path; nothing was collected; next: do not collect it, or end the bounty with omakase-box close ${record.id}`);
    if (redact(match[3]) !== match[3]) return invalid('github-response-invalid', `a pull request path contains credential-shaped text; nothing was collected; next: do not collect it, or end the bounty with omakase-box close ${record.id}`);
  }
}

/**
 * The one commit a solution is compared from. Candidates, in this order: the bounty branch's present tip, the pull
 * request's base commit as GitHub gives it, the posted commit the issue names. Each one this copy has or can fetch, and
 * that does not already contain the head, gives its merge base with the head; the one closest to the head is used (between
 * unrelated ones, the earlier). So commits the poster added are not shown as the solver's, and a merged solution still
 * shows its own change. Every candidate containing the head leaves nothing to show.
 */
function comparisonBase(root: string, record: BountyRecord, pullBase: unknown, head: string): string {
  const { repository, branch, commit: posted } = record.github;
  const held = (sha: string): boolean => gitOutcome(root, ['cat-file', '-e', `${sha}^{commit}`]).status === 0;
  const bring = (ref: string): void => remoteGit(root, repository, ['fetch', '--no-tags', '--no-recurse-submodules', ref]);
  const candidates: string[] = [];
  const tip = remoteBranchSha(root, repository, branch);
  if (tip !== null) {
    if (!held(tip)) bring(`refs/heads/${branch}`);
    candidates.push(tip);
  }
  for (const sha of [pullBase, posted]) {
    if (typeof sha !== 'string' || !/^[a-f\d]{40}$/.test(sha)) continue;
    // A commit GitHub no longer serves is only one candidate less.
    if (!held(sha)) { try { bring(sha); } catch (error) { if (!(error instanceof BountyRefused)) throw error; } }
    candidates.push(sha);
  }
  let from: string | null = null;
  let contained = false;
  for (const candidate of candidates.filter(held)) {
    if (gitOutcome(root, ['merge-base', '--is-ancestor', head, candidate]).status === 0) { contained = true; continue; }
    const shared = mergeBase(root, candidate, head);
    if (shared !== null && (from === null || gitOutcome(root, ['merge-base', '--is-ancestor', from, shared]).status === 0)) from = shared;
  }
  if (from !== null) return from;
  if (contained) return head;
  return invalid('github-pr-not-descended', `the pull request shares no history with ${branch}, the bounty branch — there is nothing sound to compare it with; nothing was collected; next: ask the solver to start from ${branch}, or do not collect it`);
}

/** A pull request into the bounty branch, read and checked now. Nothing of it is kept. */
export interface Solution {
  readonly n: number;
  readonly pr: number;
  readonly commit: string;
  /** The commit the change is compared from (comparisonBase). */
  readonly from: string;
  readonly author: string;
  readonly readAt: string;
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

// The pull request's commits are the answer. Refusals, each changing nothing: its history shares nothing with the bounty
// branch; its tree holds a link, a submodule or an unsafe name; it changes nothing at all.
export function checkedSolution(root: string, record: BountyRecord, pr: number): Solution {
  const publication = record.github;
  if (record.stage === 'posting' || publication.state !== 'posted') return invalid('not-github-posted', 'this bounty is not posted to GitHub; next: omakase-box status');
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
  const from = comparisonBase(root, record, data['base']['sha'], commit);
  checkSolutionTree(root, record, commit);
  const listed = gitOutcome(root, ['rev-list', '--topo-order', `${from}..${commit}`]);
  if (listed.status !== 0) return invalid('github-pr-unreadable', `Git could not list the commits of the pull request; nothing was collected; next: check signed-in Git and rerun the same command`);
  const newCommits = listed.stdout.split('\n').map(line => line.trim()).filter(sha => /^[a-f\d]{40}$/.test(sha));
  const change = pullRequestChange(root, from, commit);
  if (change.changed.length === 0 && change.added.length === 0 && change.deleted.length === 0) {
    return invalid('answer-empty', `the pull request changes nothing against the bounty branch — a return that changes nothing is no solution; next: ask for a pull request that changes something, or end the bounty with omakase-box close ${record.id}`);
  }
  const readAt = new Date().toISOString();
  const merge = dryMergeOnto(root, commit);
  const report = renderPullRequestReport(record, pr, commit, typeof data['created_at'] === 'string' ? data['created_at'] : readAt, author, newCommits.length, change, merge, pullRequestCounts(root, from, commit));
  return { n: pr, pr, commit, from, author, readAt, changed: change.changed, added: change.added, deleted: change.deleted, conflicts: merge.kind === 'conflict' ? merge.paths : null, report, description: redact(typeof data['body'] === 'string' ? data['body'] : '') };
}
