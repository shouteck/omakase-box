// The agent-facing text surfaces: the status view (compact and --full),
// the help screen, the overview line, the OPEN file and the instruction-block
// sync every record write refreshes, and the small next-step clauses. All of
// it reads records — none of it is read BY the record store. Moved out of
// record.ts unchanged (BT25).

import { notAccepted, shownAcceptance, shownInMain, shownLanded, shownMerged } from './accept.js';
import { mergedWords } from './merged-solutions.js';
import { solverPayee } from './untrusted.js';
import { existsSync,mkdirSync,readFileSync,writeFileSync } from 'node:fs';
import { BountyRefused } from './errors.js';
import { basename,join,resolve } from 'node:path';
import { foreignJson,quoteForeign,showPath } from './notice.js';
import { hitPlace } from './scan.js';
import { solverAccount,solverBlock } from './untrusted.js';
import { boundAmount } from './format.js';
import { GIT_LEAST } from './git.js';
import { GH_LEAST } from './gh.js';
import { issueComments,refreshGitHubFormat,refreshGitHubStatus } from './collect.js';
import { rewardAmountFor } from './money.js';
import { boardAddress,boardLine,payLine } from './board.js';
import { NO_PAYEE } from './pay.js';
import { endedCount,endedRecords,isOpenStage,listRecords,loadRecord,openRecords,appendEvents,recordDir,retiredRoute,trackedRecordFiles } from './record.js';
import { carriesPatch } from './fold.js';
import { corruptFiles,endedContaining,localEvents } from './store.js';
import { rebuildOpen } from './rebuild.js';
import { loadState, localFirstMergeLine, saidOnce } from './settings.js';
import type { BountyRecord,ListedBounty,StageEvent } from './record.js';

// The saved job context, under the bounty it belongs to: `indent` places it
// inside that bounty's lines. The commit hash is the full form's detail —
// the compact form names the branch and the work in flight (BT17).
export function renderResume(record: BountyRecord, indent = '', full = false): string {
  const context = record.resume;
  if (context?.kind !== 'recorded') return [`${indent}Return to your job`, `${indent}  The branch, commit and changed files were not recorded for this older bounty.`].join('\n');
  if (record.adopted !== undefined) return [`${indent}Picked up on this machine (${record.id}) — where the work stood stayed on the machine that posted it`, `${indent}  branch here: ${showPath(context.branch)}`].join('\n');
  return [`${indent}Saved job context (${record.id}) — where the work stood when the bounty was created`, `${indent}  branch: ${showPath(context.branch)}${full ? `; commit: ${context.commit}` : ''}`, `${indent}  changed files: ${context.changed.length === 0 ? 'none' : context.changed.map(showPath).join(', ')}`].join('\n');
}




// The compact status's ended list names at most this many records (BT28):
// past it, the five most recently ended are joined and the rest are one
// `status --full` away — the overview stays constant at any record count.
export const ENDED_OVERVIEW_LIMIT = 5;

// ---- BT35: how long an open bounty has waited -----------------------------


// Test-only clock (BT35): tests pin "now" through BOX_BOUNTY_NOW so the
// durations and the 14-day line are exact; a real run never sets it and the
// machine's clock is used.
const NOW_ENV = 'BOX_BOUNTY_NOW';
const nowMs = (): number => {
  const pinned = process.env[NOW_ENV];
  const ms = pinned === undefined ? Number.NaN : Date.parse(pinned);
  return Number.isFinite(ms) ? ms : Date.now();
};

const daysSince = (at: string, now: number): number => Math.max(0, Math.floor((now - Date.parse(at)) / 86_400_000));
const dayWord = (n: number): string => `${n} ${n === 1 ? 'day' : 'days'}`;

// A timestamp the age facts may trust (BT35): `asRecord` shape-checks the
// fields it knows but not every `at`, and a record file can arrive through a
// merged solution or a tampered checkout (BT9). The age contract is the same
// ISO date-time shape the record reader documents, with real calendar and
// clock values; Date.parse's convenience forms (`2026/10/01`, `1`) and its
// rollover dates (`2026-02-30`) never reach a rendered duration or the
// promised-ISO JSON fields. An invalid value makes the fact absent
// (null/unavailable), never NaN, a non-ISO echo, or an invented substitute.
const ISO_AT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
// Exported for status --json's paidAt, which answers under the same contract.
export const validAt = (at: string | null | undefined): string | null => {
  if (typeof at !== 'string') return null;
  const match = ISO_AT.exec(at);
  if (match === null) return null;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, zone] = match;
  const year = Number(yearText), month = Number(monthText), day = Number(dayText);
  const hour = Number(hourText), minute = Number(minuteText), second = Number(secondText ?? '0');
  if (month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) return null;
  if (zone !== undefined && zone !== 'Z') {
    const offset = zone.slice(1).replace(':', '');
    if (Number(offset.slice(0, 2)) > 14 || Number(offset.slice(2)) > 59) return null;
  }
  const calendar = new Date(0);
  calendar.setUTCHours(0, 0, 0, 0);
  calendar.setUTCFullYear(year, month - 1, day);
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) return null;
  return Number.isFinite(Date.parse(at)) ? at : null;
};

// Pull requests waiting (BT37): the current listing, a solver's latest head each. A waiting pull request is real activity:
// status never reads "no solution yet" beside one.
export const waitingPullRequests = (record: BountyRecord): readonly { readonly n: number; readonly commit: string; readonly at: string }[] =>
  record.github?.availablePullRequests ?? [];

/** The two age facts (BT35): when the bounty opened — its `posted` event, a draft's create — and when anything last
    happened: the posted event or the newest waiting pull request. Both ISO times or null. A time that does not parse stays
    unknown: no other time is shown in its place, because that would state a date nothing carries. */
export const bountyAge = (record: BountyRecord): { readonly openedAt: string | null; readonly lastActivityAt: string | null } => {
  const postedEvent = record.events.find(event => event.stage === 'posted');
  const openedAt = postedEvent === undefined ? validAt(record.createdAt) : validAt(postedEvent.at);
  const waitingTimes = waitingPullRequests(record).map(pr => validAt(pr.at));
  const times = [postedEvent === undefined ? null : validAt(postedEvent.at), ...waitingTimes].filter((at): at is string => at !== null);
  const latest = waitingTimes.some(at => at === null) ? null : times.sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) ?? openedAt;
  return { openedAt, lastActivityAt: latest };
};

// The open line's age clause: `open 12 days; no solution yet`, or how many solutions wait.
const ageClause = (record: BountyRecord): string => {
  const now = nowMs();
  const { openedAt } = bountyAge(record);
  const open = openedAt === null ? 'age unavailable' : daysSince(openedAt, now) === 0 ? 'open today' : `open ${dayWord(daysSince(openedAt, now))}`;
  const waiting = waitingPullRequests(record).length;
  const last = waiting > 0 ? `${waiting} solution(s) waiting` : shownAcceptance.has(record.id) ? 'one solution accepted' : notAccepted(record.id).length > 0 ? `${notAccepted(record.id).length} solution(s) waiting` : 'no solution yet';
  return `${open}; ${last}`;
};

const staleTopic = (id: string): string => `stale-posted-${id}`;


// Closed on GitHub, and this copy cannot tell how (a merge squashed onto main, an issue closed by hand): only
// `close` goes on from here (BT102).
const endingUnknown = (id: string): string => `closed on GitHub; this copy cannot confirm how it ended; omakase-box close ${id} ends it here`;
const unconfirmed = (record: BountyRecord): boolean => record.github?.unavailableReason === 'github-ending-unconfirmed';

// The one `next:` command a bounty prints, shared by the text status and
// the status --json document (BT19).
export const nextStep = (record: BountyRecord): string => {
  if (retiredRoute(record) !== null) {
    return `this delivery route was retired; end it with omakase-box close ${record.id}`;
  }
  if (unconfirmed(record)) return endingUnknown(record.id);
  // What waits for the poster's choice leads: merged solutions nobody accepted, then solutions already in this copy's branch.
  if (isOpenStage(record.stage) && shownLanded.has(record.id)) return `omakase-box close ${record.id}`;
  const waiting = notAccepted(record.id);
  if (isOpenStage(record.stage) && waiting.length > 0) return `omakase-box accept ${record.id} ${waiting.length === 1 ? `${waiting[0]!.n} ${waiting[0]!.commit.slice(0, 12)}` : '<number> <commit>'}`;
  switch (record.stage) {
    case 'drafted':
    case 'confirmed': return `deliver it — omakase-box post ${record.id} (preview first with --preview)`;
    case 'waiting': return 'held — see its scan finding';
    case 'posted':
    case 'taken':
    case 'answered': return record.github?.availablePullRequests?.length === 0 && shownAcceptance.has(record.id)
      ? shownLanded.has(record.id) ? `omakase-box close ${record.id}` : `#${shownAcceptance.get(record.id)!.n} is accepted — omakase-box look ${record.id} ${shownAcceptance.get(record.id)!.n} shows it; omakase-box close ${record.id} ends the bounty once it is merged on GitHub`
      : record.github?.availablePullRequests?.length === 0
      ? `wait for a submitted solution — omakase-box status ${record.id} reads GitHub again`
      : `omakase-box look ${record.id} <number> shows a pull request's change; omakase-box apply ${record.id} <number> <commit> merges it`;
    default: return 'ended — nothing to do';
  }
};

export const UNKNOWN_ROLLBACK = 'rollback range unknown; inspect the landed commits before choosing what to revert';

export function appliedRevert(record: BountyRecord): string | null {
  const applied = record.events.findLast(event => event.stage === 'applied' && event.command !== 'shared');
  return record.stage === 'applied' && applied?.command === 'apply' && applied.merge !== undefined
    ? `git revert -m 1 ${applied.merge}`
    : null;
}

// The one `next:` an ended bounty prints — the job to go back to, the
// revert when its merge landed, and the ways to look again or start fresh.
// Shared by the text status and the status --json document (BT19).
export const endedNextStep = (record: BountyRecord): string => {
  const revert = appliedRevert(record);
  const head = record.stage === 'applied' ? [revert === null ? UNKNOWN_ROLLBACK : `to reverse the merge: ${revert}`] : [];
  return [...head, `inspect: omakase-box status ${record.id} --full`, 'or create another with omakase-box create --task <file> --reward <dollars>'].join('; ');
};

// History events record the command that drove them, and records written
// while older commands existed keep those names on disk — history is never
// rewritten. Status prints the vocabulary the agent can act on, so the view
// maps each removed name to what replaced it ('revert' reads as plain Git —
// undo has no replacement command).
const EVENT_COMMAND_VIEW: Record<string, string> = { answer: 'look', reject: 'close', withdraw: 'close', undo: 'revert', confirm: 'post', 'owner answer': 'allow', 'owner allow': 'allow', 'owner ask': 'allow --ask', 'owner off': 'deny', 'owner on': 'allow', 'owner setup': 'config' };
const historyJson = (event: StageEvent): string =>
  foreignJson(event.command === undefined || EVENT_COMMAND_VIEW[event.command] === undefined ? event : { ...event, command: EVENT_COMMAND_VIEW[event.command] });
// Every scan finding on the record, one line per hit — what was flagged and
// what happened. Open bounties print these inside their block; ended ones
// print them on the asked-for or last-ended detail (every one under --full),
// so a settled hit stays visible for as long as the record does.
const scanFindingLines = (record: BountyRecord, indent: string): string[] => {
  const out: string[] = [];
  for (const finding of record.scanFindings ?? []) {
    for (const hit of finding.hits) {
      out.push(`${indent}scan finding${finding.where === 'create' ? ' (recorded at create)' : ''}: ${hitPlace(hit)} (${hit.rule}) — ${finding.settled ?? 'flagged — unsettled'}`);
    }
  }
  return out;
};


// Cold-read surface for a fresh agent: every open bounty with id, stage, its
// attempts (passing first), the top attempt's fact report, a fresh merge read
// of the current code, and the next step; ended bounties one compact line; an
// empty project says so and says what to do. `--comments` prints the issue's
// comments marked as written by others. Never prints nothing.
// BT101: what changed in the owner's name, from the local log alone. Each change by kind and the paths it touched; never a
// value, since a value can hold a stranger's text or a secret the scan held.
export function renderHistory(repoRoot: string, id: string): string {
  loadRecord(repoRoot, id); // an unknown id refuses by name, as status <id> does
  const what = (kind: string, json: string): string => {
    if (carriesPatch(kind)) {
      const patch = JSON.parse(json) as { set: [string[], unknown][]; unset: string[][]; events: { stage?: string }[] };
      const paths = [...patch.set.map(([path]) => path.join('.')), ...patch.unset.map(path => `${path.join('.')} (removed)`)];
      const stages = patch.events.map(event => event.stage).filter(Boolean).map(stage => `stage → ${stage}`);
      return [...paths, ...stages].join(', ') || 'no change';
    }
    // BT101 stage 2: what was owed outside and how it ended, by the row's key (the tool's own `kind:id`) and, for a
    // refusal, the reason's name — never the detail, which can quote GitHub's answer.
    if (kind === 'owed' || kind === 'sent' || kind === 'refused') {
      const said = JSON.parse(json) as { key?: unknown; reason?: unknown };
      const key = typeof said.key === 'string' && /^[a-z]+:bt-[a-f\d]{12}$/.test(said.key) ? said.key : '(unnamed row)';
      return kind === 'refused' && typeof said.reason === 'string' && /^[a-z-]+$/.test(said.reason) ? `${key} (${said.reason})` : key;
    }
    return kind === 'dropped' ? 'the record was removed' : 'the whole record';
  };
  return [
    `${id}: every local change, oldest first; values are not shown`,
    ...localEvents(repoRoot, id).map(event => `  ${String(event.seq).padStart(3)}  ${event.at}  ${event.kind.padEnd(8)}  ${what(event.kind, event.json)}`)
  ].join('\n');
}

export function renderStatus(repoRoot: string, options: { readonly id?: string; readonly full?: boolean; readonly comments?: boolean } = {}): string {
  // BT52: an open bounty another copy posted becomes a local record here,
  // so the refresh below sees its pull requests; one that will not bind says so.
  const notPickedUp = options.id === undefined ? rebuildOpen(repoRoot) : [];
  const single = options.id === undefined ? undefined : loadRecord(repoRoot, options.id);
  // BT31: the compact overview never parses every record — it asks the
  // store for the open ones, the five most recently ended (the cap this
  // view ever joins), any ended record still carrying `pending` work, any
  // ended record a first-merge notice names, and the corrupt files' names.
  // `status --full` and `status <id>` keep the complete listing.
  const bounded = options.id === undefined && options.full !== true;
  const merges = Object.entries(loadState().firstMerges);
  const asEntry = (record: BountyRecord | null, file?: string): ListedBounty => ({ record, file: file ?? `${record!.id}.json` });
  let listed: ListedBounty[];
  let recent: ListedBounty[] = [];
  let endedShown: ListedBounty[] = [];
  let endedTotal: number;
  if (bounded) {
    const seen = new Set<string>();
    const keep = (records: readonly BountyRecord[]): ListedBounty[] => records.flatMap(record => seen.has(record.id) ? [] : (seen.add(record.id), [asEntry(record)]));
    const opens = keep(openRecords(repoRoot));
    recent = keep(endedRecords(repoRoot, ENDED_OVERVIEW_LIMIT));
    endedShown = [...recent, ...keep(endedContaining(repoRoot, '"pending": "')), ...keep(merges.flatMap(([, notice]) => endedContaining(repoRoot, notice.commit)))];
    listed = [...opens, ...endedShown, ...corruptFiles(repoRoot).map(file => asEntry(null, file))];
    endedTotal = endedCount(repoRoot);
  } else if (single !== undefined) {
    listed = [asEntry(single)];
    const allEnded = listed.filter(entry => entry.record !== null && !isOpenStage(entry.record.stage));
    recent = allEnded;
    endedShown = allEnded;
    endedTotal = allEnded.length;
  } else {
    listed = listRecords(repoRoot);
    const allEnded = listed.filter(entry => entry.record !== null && !isOpenStage(entry.record.stage));
    recent = allEnded;
    endedShown = allEnded;
    endedTotal = allEnded.length;
  }
  for (const entry of listed) {
    if (entry.record !== null && isOpenStage(entry.record.stage)) refreshGitHubStatus(repoRoot, entry.record);
    else if (entry.record !== null && options.full) refreshGitHubFormat(repoRoot, entry.record);
  }
  const open = listed.filter(entry => entry.record !== null && isOpenStage(entry.record.stage));
  // A bounty the refresh found ended on another machine moves to the ended side.
  for (const entry of listed) {
    if (entry.record !== null && !isOpenStage(entry.record.stage) && !endedShown.includes(entry)) { endedShown.push(entry); endedTotal += 1; }
  }
  const ended = endedShown;
  const corrupt = listed.filter(entry => entry.record === null);
  const lines: string[] = [...notPickedUp];
  for (const entry of listed) {
    const record = entry.record;
    if (record?.github === undefined) continue;
    const publication = record.github;
    // Format reads and repairs are cache details — the long form's only
    // (BT14); the compact form carries one pointer on a closed record.
    if (options.full) {
      if (publication.formatUnavailableAt !== undefined && publication.formatUnavailableAt !== null) lines.push(`${record.id} current GitHub format read unavailable at ${publication.formatUnavailableAt}; cached last comparison ${publication.formatRead ?? 'not read'} at ${publication.formatReadAt ?? 'time not recorded'}; local record governs`);
      else if (publication.formatRead !== undefined) lines.push(`${record.id} GitHub format block: ${publication.formatRead} (last issue-body observation ${publication.formatReadAt ?? 'time not recorded'}; local record governs)`);
      if (publication.formatRepair !== undefined) lines.push(`${record.id} GitHub format update: ${publication.formatRepair}`);
    }
  }
  // The standing state lines: each prints only when it has something that
  // needs attention — a flat "allowed" and a $0 reward are silent in the
  // compact view and both print in the full one (BT17).
  const localMerge = localFirstMergeLine(repoRoot);
  if (localMerge !== null) lines.push(localMerge);
  // Whether the records are committed is a fact needing attention (BT28):
  // tracked records on a repository that posts to GitHub publish owner-only
  // context, so tracking warns on every form; untracked is the quiet norm
  // and prints only under --full. trackedRecordFiles answers untracked
  // without starting a Git process.
  if (options.id === undefined) {
    const tracked = trackedRecordFiles(repoRoot);
    // Said once per checkout (BT37, the BT17 said-once mechanism, one topic
    // shared with `config`): on every status it cried wolf where records are
    // tracked on purpose. --full still always states the fact, and
    // --json's records field always carries it.
    if (tracked.length > 0) {
      if (options.full === true || saidOnce(repoRoot, 'records-tracked')) lines.push(`records: ${tracked.length} file(s) in .box/bounties/ are tracked in Git — bounty records hold owner-only context (saved job, local path, scan findings) that pushing to a public remote publishes; untrack with git rm --cached -r .box/bounties`);
    }
    else if (options.full === true) lines.push('legacy record files: none in .box/bounties/ are tracked in Git (local to this checkout)');
  }
  for (const [address, notice] of Object.entries(loadState().firstMerges)) {
    if (listed.some(entry => entry.record?.events.some(event => event.stage === 'applied' && event.merge === notice.commit))) {
      lines.push(`first outside solution merged in ${address}: commit ${notice.commit} at ${notice.at}`);
    }
  }
  if (open.length === 0) {
    lines.push(`omakase-box status — no open bounties in ${repoRoot}`);
    if (options.id === undefined && endedTotal === 0) lines.push('next: create one with omakase-box create --task <file> --reward <dollars>');
  } else {
    lines.push(`omakase-box status — ${open.length} open ${open.length === 1 ? 'bounty' : 'bounties'} in ${repoRoot}`);
    for (const entry of open) {
      const record = entry.record!;
      lines.push(`  ${record.id}  ${record.stage}  "${record.title}"  — ${ageClause(record)}`);
      // What an unposted bounty states when posted (BT103): the reward it names (BT110: there is no usual reward).
      if ((options.id !== undefined || options.full === true) && record.github === undefined) {
        lines.push(`      reward: ${record.reward !== undefined ? `$${rewardAmountFor(record)}, named for this bounty` : 'none named — post needs --reward'}`);
      }
      if (unconfirmed(record)) {
        lines.push(`      ${endingUnknown(record.id)}`);
        continue;
      }
      // What waits for the agent leads (BT14): a pending outside action,
      // then each waiting solution with its pay fact and the collect
      // command beside it. `0 collected` beside waiting pull requests read
      // as "nothing waiting" — the count now only prints when there is one.
      if (!options.full && record.github?.pending !== null && record.github?.pending !== undefined) lines.push(`      github: ${record.github.pending}`);
      // BT116: a merged solution is accepted whatever the issue says, so the acceptance is shown from what collect read.
      const accepted = shownAcceptance.get(record.id);
      if (accepted !== undefined) lines.push(`      accepted: #${accepted.n} by ${solverPayee(accepted.solver)}${shownLanded.has(record.id) ? ', merged on GitHub' : ''}`);
      const unchosen = accepted === undefined ? (shownMerged.get(record.id) ?? []) : [];
      if (unchosen.length > 0) lines.push(`      ${mergedWords(unchosen)}`);
      for (const held of accepted === undefined ? shownInMain.get(record.id) ?? [] : []) if (!unchosen.some(solution => solution.n === held.n)) lines.push(`      #${held.n} is in main, not accepted`);
      if (record.github?.outside !== undefined) {
        if (options.full) lines.push(`      outside state recorded ${record.github.outside.at}: issue ${record.github.outside.issueState}`);
        // The recorded listing embeds a collect/look command per pull
        // request — in the compact view that is this bounty's one `next:`
        // line below, so the commands are dropped from the listed lines and
        // kept in the record (BT17).
        const noCommands = (line: string): string => line.replace(/; (?:collect|look): (?:box bounty|omakase-box) [^;]+/g, '');
        for (const line of record.github.outside.answers.split('\n')) {
          if (!options.full && line.startsWith('GitHub answers for ')) continue;
          // BT112: with a solution accepted, nothing is open to wait for: the line is not said.
          if ((shownAcceptance.has(record.id) || notAccepted(record.id).length > 0) && line.trim() === 'none open; wait for one or close the bounty') continue;
          lines.push(`      ${options.full ? line : noCommands(line)}`);
        }
      }
      lines.push(...scanFindingLines(record, '      '));
      lines.push(`      next: ${nextStep(record)}`);
      // A failed refresh names its reason (BT14); a retry is offered only
      // where a rerun could read a different answer.
      if (record.github?.unavailableAt !== null && record.github?.unavailableAt !== undefined) {
        const reason = record.github.unavailableReason ?? 'github-status-unavailable';
        lines.push(`      the outside state could not be refreshed — ${reason} at ${record.github.unavailableAt}; last recorded outside state ${record.github.outside?.at ?? 'not yet read'}`);
        lines.push(reason === 'github-issue-mismatch'
          ? `      rerunning omakase-box status reads the same answer — if the recorded issue is not this bounty's, end it with omakase-box close ${record.id}`
          : '      retry omakase-box status');
      }
      // A zero count is nothing to say; comments that exist need attention.
      if (record.github?.questions !== undefined && (record.github.questions.count > 0 || options.full === true)) lines.push(`      comments from other accounts: ${record.github.questions.count - (record.github.questions.fromPoster ?? 0)}${record.github.questions.fromPoster === undefined ? '' : `; from the account that posted this bounty: ${record.github.questions.fromPoster}`}${record.github.questions.unnamed === undefined ? '' : ` (${record.github.questions.unnamed} from an account whose name could not be read)`}; latest: ${record.github.questions.latestAt ?? 'none'}; read: omakase-box status ${record.id} --comments`);
      // `--comments` prints the issue's comments, each line marked as written
      // by another account — the issue is bound to this bounty first, so a
      // record pointed at the wrong issue is a named refusal, not a leak.
      if (options.comments === true && record.github !== undefined && record.github.issue !== null) {
        const comments = issueComments(repoRoot, record);
        lines.push(`      ${comments.length} comment(s) written by others, not by the tool:`);
        for (const comment of comments) {
          lines.push(`        ${comment.author === null ? 'an account whose name could not be read' : quoteForeign(comment.author)}${comment.fromPoster ? ' (the account that posted this bounty)' : ''} at ${comment.at}:`);
          lines.push(...solverBlock('other account', comment.body.split('\n'), '          '));
        }
        lines.push(`      next: answer on issue ${record.github.issue.number} in your own words with your own gh — gh issue comment ${record.github.issue.number} --body "<your own words>"; or omakase-box status ${record.id}`);
      }
      // Saved context follows the work it explains (BT14).
      lines.push(renderResume(record, '      ', options.full === true));
      const board = boardLine(repoRoot, record);
      if (board !== null) lines.push(`      ${board}`);
      const owed = payLine(repoRoot, record);
      if (owed !== null) lines.push(`      ${owed}`);
      // The github: facts are the long form's — reviews found agents never
      // used them in the short one.
      if (options.full && record.github !== undefined) lines.push(`      github: ${record.github.repository} ${record.github.branch} ${record.github.issue?.url ?? 'issue pending'} (${record.github.state}${record.github.kind !== 'history' ? ', snapshot-posted — from before the bounty became an issue on the code that is already there' : ''})${record.github.pending !== null ? `; ${record.github.pending}` : ''}`);
      if (options.full) for (const event of record.events) lines.push(`      history: ${historyJson(event)}`);
    }
  }
  const asked = options.id !== undefined || options.full === true;
  const endedItem = (entry: ListedBounty): string => {
    const record = entry.record!;
    // A bounty that once flagged secret-shaped content keeps the fact on this
    // line, so the compact list still tells the owner to look — the finding
    // itself prints on the detail below (or under status <id> / --full).
    const finding = (record.scanFindings ?? []).length > 0 ? ' — scan finding recorded' : '';
    // The title is the only human name left on the line once the job label is gone.
    return `${record.id} ${record.stage}${finding} "${record.title}"`;
  };
  if (endedTotal === 0) lines.push('ended: none');
  // Past the limit the compact view joins only the most recently ended —
  // `status --full` (and `status <id>`) keeps the whole list (BT28).
  else if (!options.full && options.id === undefined && endedTotal > ENDED_OVERVIEW_LIMIT) {
    lines.push(`ended (${endedTotal} total, ${ENDED_OVERVIEW_LIMIT} most recent): ${recent.map(endedItem).join(', ')}; all ${endedTotal}: omakase-box status --full`);
  }
  else lines.push(`ended: ${[...ended].sort((a, b) => (a.record!.createdAt).localeCompare(b.record!.createdAt) || a.record!.id.localeCompare(b.record!.id)).map(endedItem).join(', ')}`);
  // The job to go back to stays on show after a bounty ends: for the bounty that
  // was asked for by id, or else for the one that ended last.
  const lastEnded = [...ended].sort((a, b) => (a.record!.events.at(-1)?.at ?? '').localeCompare(b.record!.events.at(-1)?.at ?? '')).at(-1)?.record ?? null;
  for (const entry of ended) {
    if (entry.record === null) continue;
    const detailed = options.id !== undefined || entry.record === lastEnded;
    // Asked about, a merged bounty says what is owed, and nothing once it is paid. Unasked it says nothing: an agent is
    // never reminded of an owner's payment (PF15).
    const owed = !asked ? null : entry.record.github?.pay?.unattributed !== undefined ? NO_PAYEE : payLine(repoRoot, entry.record);
    if (owed !== null) lines.push(options.id !== undefined ? `  ${owed}` : `  ${entry.record.id} ${owed}`);
    if (detailed) {
      lines.push(renderResume(entry.record, '  ', options.full === true));
      // The finding stays visible after the bounty ends — the owner learns a
      // flagged file sat in their working tree even when the agent stopped it.
      lines.push(...scanFindingLines(entry.record, '  '));
      // With a bounty still open, that bounty's line above is the next step.
      if (open.length === 0) lines.push(`  next: ${endedNextStep(entry.record)}`);
    } else if (options.full) {
      lines.push(...scanFindingLines(entry.record, '  '));
    }
    if (options.full && entry.record !== null) {
      for (const event of entry.record.events) lines.push(`  history: ${historyJson(event)}`);
    }
    if (entry.record?.github?.pending !== null && entry.record?.github?.pending !== undefined) lines.push(`  ${entry.record.id}: ${entry.record.github.pending}`);
  }
  for (const entry of corrupt) lines.push(`  ! ${entry.file} — not a readable record`);
  return lines.join('\n');
}

// `omakase-box help` — the whole journey on one screen, for an agent that has
// never seen the tool: what each command does and the stage it leaves, what
// ends a bounty, and the minimum create needs. It reads no repository, so it
// works outside a checkout too. Keep it in step with BOUNTY.md.
export function renderHelp(): string {
  return `omakase-box: hand off coding work for a reward, or solve bounties and get paid

Post a bounty
  create --task <file> --reward <dollars>   save the task
  post <id> --preview          show what becomes public
  post <id>                    publish it on GitHub
  status [<id>]                see your bounties and their solutions
  look <id> <n>                read a solution
  accept <id> <n> <commit>     accept it, which starts the payment
  unaccept <id>                undo that, until payment starts
  apply <id> <n> <commit>      merge it, which also accepts it
  close <id>                   end the bounty without a solution

Solve a bounty
  discover                     list open bounties
  take <id>                    get a copy of the code
  submit <id>                  send your commits as a pull request
  status <id>                  follow it until it is paid

More
  <command> --help             every option of a command
  setup [--remove]             add or remove the tool's skill
  https://omakasebox.dev/start/

Needs git ${GIT_LEAST} and GitHub CLI ${GH_LEAST}, signed in (or GH_TOKEN).`;
}


export function renderOverview(repoRoot: string): string {
  return ['omakase-box can hand work to an outside solver.', renderStatus(repoRoot)].join('\n');
}

// The write side of the surfaces: every record write re-renders them. The
// store calls this through a registered trigger — record.ts cannot import
// this module without a cycle (this module needs the store's functions), so
// it is registered at load (BT25; the setMergeNoticeListener seam's shape).
