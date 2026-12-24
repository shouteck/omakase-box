// Recognising a merged solution. A solution the tool handed out can reach the
// bounty's branch without a clean `apply` — the agent merges with its own Git
// under the owner's own settings, or merges the pull request directly. The
// tool keeps no merge state of its own: the next time any bounty command
// reads a record, every open bounty is checked — is one of its recorded
// solution commits (a collected attempt, or a pull-request head the tool has
// already seen) part of the branch the bounty was created on? Git answers
// that question — ancestry, never commit text, tree similarity or PR
// metadata alone.
//
// When one is, the bounty ends exactly as a clean apply ends it: the record
// goes `applied` with the landed commit named, the closing comment and issue
// close go out, and the durability refs drop. While nothing has merged the
// scan costs one `git rev-list` per open bounty — it is invoked from
// loadRecord/listRecords, so every command that reads a record runs it
// first, and it runs at most once per repository per process.
import { resolve } from 'node:path';
import { canonicalFolder } from './folder.js';
import { gitOutcome,gitProgram } from './git.js';
import { shipRules } from './never-ship.js';
import { attemptsOf,baseCommitOf,dropDurabilityRefs,isOpenStage,openRecords,appendEvents,setRecordReadScan,transitionTo } from './record.js';
import { api,isObject } from './gh.js';
import type { Attempt,BountyRecord } from './record.js';
import { adoptedWithoutPermission } from './adopt.js';
import { BountyRefused } from './errors.js';
import { settleFromGitHub } from './rebuild.js';
import { owe } from './store.js';
import { inRead, sendDecision } from './reconcile.js';
import { payNotice,rewardDoubts } from './pay.js';
import { emitMergeNotice as emit,showPath } from './notice.js';
import { readDecision,recordFirstMerge } from './settings.js';
import { boundAmount } from './format.js';
import { noteMerged, shareMerged } from './chain.js';
import { payComesWithClosingLine } from './wording.js';

// One line per recognised merge or un-checkable record, printed by whichever
// command noticed. The CLI registers a printer; library callers see the same
// truth in the record's events. The listener lives with the emit path in
// answer.ts so the GitHub close-up can share it (BT21).
export { setMergeNoticeListener } from './notice.js';

// Every record read runs this scan first — registered into record.ts at
// load rather than imported by it, so the edge stays one-directional and no
// import cycle runs through the store (BT25).
setRecordReadScan(noticeMergedSolutions);

let noticing = false;
const noticed = new Set<string>();

// The check every record-reading command runs first. Guarded against
// re-entry: closing a bounty persists its record, and persisting reads the
// records back for the OPEN line — without the flag the scan would recurse.
// Memoised once per repository per process: a command is one process, and
// nothing outside the tool changes the repository during a single read.
// A caller needing the check again inside one process calls
// checkMergedSolutions directly.
export function noticeMergedSolutions(repoRoot: string): void {
  if (noticing) return;
  let key: string;
  try { key = resolve(canonicalFolder(repoRoot)); } catch { key = resolve(repoRoot); }
  if (noticed.has(key)) return;
  noticed.add(key);
  // BT32: the shared bounty memory refreshes only where the brief names it —
  // `omakase-box`, `status`, `find`, `status --json` and `hook start` call
  // refreshSharedMemory themselves; every other record reader runs this scan
  // against the last imported cache and never touches the remote.
  noticing = true;
  try { scan(repoRoot); } finally { noticing = false; }
}

interface MergeCandidate {
  readonly commit: string;
  readonly attempt?: Attempt;
  readonly pr?: number;
}

// The scan itself, exported for a caller that needs the check on demand
// inside one process (a test that just pushed a merge, a long-lived caller).
// The memoised notice above is what commands get. Guarded the same way:
// persisting a close reads the records back.
export function checkMergedSolutions(repoRoot: string): void {
  if (noticing) return;
  noticing = true;
  try { scan(repoRoot); } finally { noticing = false; }
}

function scan(repoRoot: string): void {
  const open = openRecords(repoRoot)
    .map(record => ({ record, candidates: candidatesOf(record) }))
    .filter(entry => entry.candidates.length > 0 || (entry.record.github?.seenPullRequests?.length ?? 0) > 0);
  if (open.length === 0) return;
  // The check itself needs Git — a missing or too-old binary is the
  // command's named refusal here, not a silently skipped scan.
  gitProgram();
  for (const { record, candidates } of open) checkOne(repoRoot, record, candidates);
}

// The commits a merged solution could be: every collected attempt's answer
// commit, plus the head of every pull request the tool has already seen —
// an uncollected PR the agent merged itself is still its solution landing.
// A pull request the tool never listed leaves no commit to check; the next
// `answer` listing records it and the command after that closes the bounty.
//
// BT56: a commit that was already on the branch when its pull request was first recorded here is no solution's landing
// (the owner may have pushed it after posting): it is skipped in both lists, so an attempt collected from such a pull
// request is skipped too.
function candidatesOf(record: BountyRecord): MergeCandidate[] {
  const candidates: MergeCandidate[] = [];
  const seen = new Set<string>();
  const alreadyThere = new Set((record.github?.seenPullRequests ?? []).filter(pr => pr.onBranch === true).map(pr => pr.commit));
  for (const attempt of attemptsOf(record)) {
    if (seen.has(attempt.commit) || alreadyThere.has(attempt.commit)) continue;
    seen.add(attempt.commit);
    candidates.push({ commit: attempt.commit, attempt });
  }
  for (const pr of record.github?.seenPullRequests ?? []) {
    if (seen.has(pr.commit) || alreadyThere.has(pr.commit)) continue;
    seen.add(pr.commit);
    candidates.push({ commit: pr.commit, pr: pr.n });
  }
  return candidates;
}

function checkOne(repoRoot: string, record: BountyRecord, candidates: readonly MergeCandidate[]): void {
  // "The branch the bounty was created on" is a fact the record carries —
  // HEAD today is not the answer. A record that names no branch (older
  // records, or a bounty drafted on a detached HEAD) cannot be checked:
  // stated, and nothing closes.
  const branch = record.resume?.kind === 'recorded' ? record.resume.branch : null;
  if (branch === null || branch === '(detached HEAD)') {
    emit(`${record.id} — a merged solution cannot be recognised: the record names no branch the bounty was created on`);
    return;
  }
  // One rev-list answers both questions the check needs: the branch exists,
  // and which candidate commits it reaches — a merge on any other branch is
  // simply absent from the set and is never mentioned. `refs/heads/<name>`
  // keeps a strange recorded name from reading as a flag. `--parents` adds
  // each commit's parents to this same one read, so the ancestry questions
  // below are walked on that output and cost no extra Git start (BT44).
  const listed = gitOutcome(repoRoot, ['rev-list', '--parents', `refs/heads/${branch}`]);
  if (listed.status !== 0 || listed.error !== undefined) {
    emit(`${record.id} — a merged solution cannot be recognised: ${branch}, the branch it was created on, is gone or unreadable`);
    return;
  }
  const parents = new Map<string, readonly string[]>();
  for (const line of listed.stdout.split('\n')) {
    const columns = line.trim().split(' ').filter(column => column !== '');
    if (columns.length === 0) continue;
    parents.set(columns[0]!, columns.slice(1));
  }
  const onBranch: ReadonlySet<string> = new Set(parents.keys());
  // Being on the branch is not landing (BT44): a candidate counts only when
  // it is new work on top of the commit the bounty was posted on — it must
  // descend from that base (the same descent `collect` demands before it
  // records a pull request) and must not already be the base or part of its
  // history. Otherwise a pull request pointing at a commit the branch
  // already contains — the posted commit itself, or anything older — would
  // close the bounty and fire the pay message for work that added nothing.
  // The base is the publication's commit for a history post, else the
  // record's base commit; a record that can name neither keeps the plain
  // membership check. A candidate whose commit is not reachable from the
  // branch fails the descent walk by absence and is skipped.
  const base = record.github?.kind === 'history' ? record.github.commit : baseCommitOf(record);
  const eligible = base === null
    ? candidates
    : candidates.filter(candidate =>
      reachesThrough(parents, candidate.commit, base)
      && !reachesThrough(parents, base, candidate.commit));
  const merged = eligible.filter(candidate => onBranch.has(candidate.commit));
  if (merged.length === 0) {
    checkRewritten(repoRoot, record, branch, parents, base);
    return;
  }

  // A solution landed — finding which commit carried it spends more git,
  // spent only here. The branch's first-parent chain is the story of what
  // was merged into it and when.
  const chain = gitOutcome(repoRoot, ['rev-list', '--first-parent', `refs/heads/${branch}`]).stdout
    .split('\n').map(line => line.trim()).filter(line => line !== '');
  const chainIndex = new Map<string, number>(chain.map((sha, index) => [sha, index]));
  const entries = merged.map(candidate => ({ candidate, merge: entryCommit(repoRoot, chain, candidate.commit, chainIndex) }));
  // Several landed solutions: the one merged first in the branch's
  // first-parent history wins — the deepest entry, furthest from the tip.
  entries.sort((a, b) => (chainIndex.get(b.merge) ?? chain.length) - (chainIndex.get(a.merge) ?? chain.length));
  closeOne(repoRoot, record, branch, entries[0]!.candidate, entries[0]!.merge);
}

function checkRewritten(repoRoot: string, record: BountyRecord, branch: string, parents: ReadonlyMap<string, readonly string[]>, base: string | null): void {
  const publication = record.github;
  const checks: NonNullable<BountyRecord['landingChecks']> = [];
  const landed: { candidate: MergeCandidate; landing: string }[] = [];
  const tip = parents.keys().next().value;
  if (publication !== undefined && base !== null && tip !== undefined && tip !== base && parents.has(base) && reachesThrough(parents, tip, base)) {
    for (const seen of publication.seenPullRequests ?? []) {
      if (parents.has(seen.commit)) continue;
      const cached = record.landingChecks?.find(check => check.pr === seen.n && check.head === seen.commit && check.tip === tip && check.state !== 'unknown');
      if (cached !== undefined) {
        checks.push(cached);
        continue;
      }
      let state: NonNullable<BountyRecord['landingChecks']>[number]['state'] = 'unknown';
      let data: unknown;
      try { data = api(repoRoot, `repos/${publication.repository}/pulls/${seen.n}`); } catch { /* Unknown; retry on the next scan. */ }
      if (isObject(data) && data['merged'] === false) state = data['state'] === 'closed' ? 'not-merged' : data['state'] === 'open' ? 'waiting' : 'unknown';
      else if (isObject(data) && data['merged'] === true) {
        state = 'not-landed';
        if (isObject(data['base']) && data['base']['ref'] === publication.branch
          && isObject(data['base']['repo']) && typeof data['base']['repo']['full_name'] === 'string'
          && data['base']['repo']['full_name'].toLowerCase() === publication.repository.toLowerCase()
          && isObject(data['head']) && data['head']['sha'] === seen.commit
          && typeof data['merge_commit_sha'] === 'string' && /^[0-9a-f]{40}$/i.test(data['merge_commit_sha'])) {
          const landing = data['merge_commit_sha'].toLowerCase();
          if (landing !== base && parents.has(landing) && reachesThrough(parents, landing, base)) {
            const attempt = attemptsOf(record).find(entry => entry.pullRequest === seen.n && entry.commit === seen.commit);
            landed.push({ candidate: { commit: seen.commit, pr: seen.n, ...(attempt === undefined ? {} : { attempt }) }, landing });
            continue;
          }
        }
      }
      checks.push({ pr: seen.n, head: seen.commit, tip, state });
    }
  }
  if (landed.length > 0) {
    const chain = gitOutcome(repoRoot, ['rev-list', '--first-parent', `refs/heads/${branch}`]).stdout.split('\n').filter(line => line !== '');
    const chainIndex = new Map(chain.map((sha, index) => [sha, index]));
    const entries = landed.map(entry => ({ ...entry, merge: entryCommit(repoRoot, chain, entry.landing, chainIndex) }));
    entries.sort((a, b) => (chainIndex.get(b.merge) ?? chain.length) - (chainIndex.get(a.merge) ?? chain.length));
    const first = entries[0]!;
    closeOne(repoRoot, record, branch, first.candidate, first.merge, first.landing);
    return;
  }
  if (JSON.stringify(record.landingChecks ?? []) !== JSON.stringify(checks)) {
    if (checks.length === 0) delete record.landingChecks;
    else record.landingChecks = checks;
    appendEvents(repoRoot, record, 'landing-checked');
  }
}

// Is `older` an ancestor of (or equal to) `newer` — the question
// `git merge-base --is-ancestor` answers, walked on the branch's own parent
// map so the scan's single rev-list pays for it. A commit outside the map
// reaches nothing. Git history is acyclic; the seen set only keeps a corrupt
// map from looping.
function reachesThrough(parents: ReadonlyMap<string, readonly string[]>, newer: string, older: string): boolean {
  if (newer === older) return true;
  const seen = new Set<string>([newer]);
  const stack = [...(parents.get(newer) ?? [])];
  while (stack.length > 0) {
    const next = stack.pop()!;
    if (next === older) return true;
    if (seen.has(next)) continue;
    seen.add(next);
    stack.push(...(parents.get(next) ?? []));
  }
  return false;
}

// The commit that carried a solution onto the branch: the commit itself when
// it sits on the first-parent chain (a fast-forward land), else the deepest
// first-parent commit that has it as an ancestor — the merge that brought it
// in, however it got there. A solution merged into a side branch first still
// lands where that branch was merged in: `rev-list --first-parent
// --ancestry-path` cannot see that (the candidate is no first-parent
// descendant), so the landing point is found by asking the ancestry question
// directly — `merge-base --is-ancestor` on a binary search of the chain.
// Containment is monotone along the chain (everything tip-ward of the
// landing contains the candidate, nothing root-ward does), so the search
// needs log2(chain length) probes, and only ever runs when a candidate has
// actually landed — the steady-state scan stays at one git start per open
// bounty.
function entryCommit(repoRoot: string, chain: readonly string[], commit: string, chainIndex: ReadonlyMap<string, number>): string {
  if (chainIndex.has(commit)) return commit;
  const contains = (index: number): boolean =>
    gitOutcome(repoRoot, ['merge-base', '--is-ancestor', commit, chain[index]!]).status === 0;
  let lo = 0; // contains(chain[lo]) — the tip always contains a landed candidate
  let hi = chain.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (contains(mid)) lo = mid; else hi = mid;
  }
  return contains(hi) ? chain[hi]! : chain[lo]!;
}

// The bounty ends exactly as a clean apply ends it: `applied`, refs dropped,
// GitHub told. The landed delta is also read once for never-ship paths the
// collected solution did not carry — named as facts, never a reason to keep
// the bounty open or to rewrite the owner's history.
function closeOne(repoRoot: string, record: BountyRecord, branch: string, candidate: MergeCandidate, merge: string, landing?: string): void {
  // BT102: the merge can be another copy's, pulled in here; when its issue says so, that ending is taken and nothing is sent.
  try { settleFromGitHub(repoRoot, record, 'read'); }
  catch (error) { if (!(error instanceof BountyRefused)) throw error; }
  if (!isOpenStage(record.stage)) return;
  // One read of the landed delta serves the never-ship scan and the partial
  // fact: which of the solution's own paths the merge left as they were —
  // the hand merge kept only part of the solution (BT13).
  const touched = mergeTouched(repoRoot, merge);
  const extras = neverShipExtras(repoRoot, touched, candidate.attempt);
  const partial = candidate.attempt === undefined || landing !== undefined
    ? []
    : [...candidate.attempt.changed, ...candidate.attempt.added, ...candidate.attempt.deleted]
        .filter(path => !touched.has(path.toLowerCase()));
  // A hand merge lands outside the tool's gate. When the decision asked to
  // be asked — or nothing was written, or a merge wait still stood — the
  // owner was not asked before it, and the closing output, status and the
  // pay message all say so. The merge still closes the bounty: closing
  // never waits (BT13). One conservative edge, also recorded at BT13: a
  // merge the owner answered whose tool apply then conflicted — the agent
  // hand-merging afterwards — still reads "not asked", because the wait
  // was never released; wrong but conservative on that narrow path.
  const decision = readDecision(repoRoot);
  const unasked = record.waiting?.for === 'merge' || decision.decision !== 'allowed' || rewardDoubts(record).length > 0;
  const label = candidate.attempt !== undefined ? `solution ${candidate.attempt.n}` : `a solution from pull request #${candidate.pr}`;
  record.conflicts = null;
  delete record.landingChecks;
  transitionTo(repoRoot, record, 'applied', {
    ...(candidate.attempt !== undefined ? { attempt: candidate.attempt.n } : {}),
    command: 'merged',
    merge,
    ...(landing === undefined ? {} : { landing }),
    reason: `commit ${candidate.commit}${candidate.pr !== undefined ? `, pull request #${candidate.pr}` : ''}`,
    ...(unasked ? { unasked: true } : {}),
    ...(partial.length > 0 ? { partial } : {})
  });
  dropDurabilityRefs(repoRoot, record);
  // BT101 stage 3: inside a read the ending is owed, never sent: the decision row and the merged chain event wait for the
  // next close or apply of this bounty, which sends them and prints the pay message. Any other command sends them now.
  const reading = inRead();
  if (record.github !== undefined) {
    if (inRead()) owe(repoRoot, record.id, 'decision');
    if (!inRead()) record = sendDecision(repoRoot, record.id);
  }
  if (!adoptedWithoutPermission(repoRoot, record)) {
    if (inRead()) noteMerged(repoRoot, record, candidate.attempt?.n, merge, unasked);
    if (!inRead()) shareMerged(repoRoot, record, candidate.attempt?.n, merge, unasked);
  }
  emit(`${record.id} — ${label} is merged on ${branch} at ${merge.slice(0, 12)} — the bounty is closed (recorded applied)`);
  if (record.github !== undefined) emit(`${record.id} — this merge counts for the solver once ${branch} is pushed to the default branch on GitHub; the tool never pushes it`);
  if (unasked) emit(`${record.id} — fact: the owner was not asked before this merge`);
  if (partial.length > 0) emit(`${record.id} — fact: of the files the solution changed, the merge left these as they were: ${partial.map(showPath).join(', ')}`);
  const author = candidate.attempt?.author ?? record.github?.seenPullRequests?.find(pr => pr.n === candidate.pr && pr.commit === candidate.commit)?.author;
  const firstMerge = (candidate.attempt !== undefined && author === undefined || author !== undefined && author !== record.github?.account) ? recordFirstMerge(repoRoot, merge) : null;
  // A bounty with a reward hands the owner message to the command that sent the decision — whom to pay and where
  // (BT11b), read from the pull request at that send; a recorded first-merge fact rides inside that same block (BT14).
  // A read sent nothing, so it names the command that will (BT101 stage 3).
  const pay = reading ? null : payNotice(record, boundAmount(record), { firstMerge: firstMerge?.recorded === true });
  pay?.forEach(emit);
  if (firstMerge !== null && (firstMerge.recorded !== true || pay === null)) emit(firstMerge.line);
  if (reading && record.github !== undefined && (boundAmount(record) ?? 0) > 0) emit(payComesWithClosingLine(record.id));
  for (const hit of extras) {
    emit(`${record.id} — fact: the merge also carries ${showPath(hit.path)}, which the never-ship rule '${hit.rule}' keeps out — the history stays as the owner made it`);
  }
}

// Every path the landed merge changed, lowercase — `merge^1..merge` under
// the repository's own view. An empty set means the diff could not be read
// (or nothing was touched); on a failed read the partial fact in closeOne
// then names EVERY solution path as left-as-were — wrong but conservative
// on a rare diff failure, recorded at BT13 and kept deliberately.
function mergeTouched(repoRoot: string, merge: string): ReadonlySet<string> {
  const diff = gitOutcome(repoRoot, ['diff', '--name-only', '-z', '--no-renames', `${merge}^1`, merge]);
  if (diff.status !== 0 || diff.error !== undefined) return new Set();
  return new Set(diff.stdout.split('\0').filter(name => name !== '').map(name => name.toLowerCase()));
}

// Never-ship paths the landed merge carries beyond the solution's own
// touched paths — the solver's files were checked at collection; the agent's
// own resolution commits are the owner's history either way.
function neverShipExtras(repoRoot: string, touched: ReadonlySet<string>, attempt: Attempt | undefined): { path: string; rule: string }[] {
  const solution = new Set(attempt === undefined ? [] : [...attempt.changed, ...attempt.added, ...attempt.deleted].map(path => path.toLowerCase()));
  const rules = shipRules(repoRoot);
  const hits = new Map<string, { path: string; rule: string }>();
  for (const path of touched) {
    if (solution.has(path) || hits.has(path)) continue;
    const rule = rules.find(candidate => candidate.match(path));
    if (rule !== undefined) hits.set(path, { path, rule: rule.name });
  }
  return [...hits.values()];
}
