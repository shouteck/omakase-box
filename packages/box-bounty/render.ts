// The agent-facing text surfaces: the status view (compact and --full),
// the help screen, the overview line, the OPEN file and the instruction-block
// sync every record write refreshes, and the small next-step clauses. All of
// it reads records — none of it is read BY the record store. Moved out of
// record.ts unchanged (BT25).

import { notAccepted } from './accept.js';
import { CLOSE_WORDS } from './how-to.js';
import { solverAccount, solverPayee } from './untrusted.js';
import { GIT_LEAST } from './git.js';
import { GH_LEAST } from './gh.js';
import { refreshGitHubStatus } from './collect.js';
import { aboveMaximum,boardLine,closedPayLines,dealUnknown,payLine,readBoardFacts,onTheWebsite,rewardOf,UNREACHABLE_LINE } from './board.js';
import { listRecords,loadRecord } from './record.js';
import { readAccountBounties,type ClosedBounty } from './rebuild.js';
import type { BountyRecord,ListedBounty } from './record.js';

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

/** The two age facts (BT35): when the bounty opened — when its issue did, else its creation — and when anything last
    happened: that or the newest waiting pull request. Both ISO times or null. A time that does not parse stays
    unknown: no other time is shown in its place, because that would state a date nothing carries. */
export const bountyAge = (record: BountyRecord): { readonly openedAt: string | null; readonly lastActivityAt: string | null } => {
  const openedAt = validAt(record.postedAt ?? record.createdAt);
  const waitingTimes = waitingPullRequests(record).map(pr => validAt(pr.at));
  const times = [record.postedAt === undefined ? null : openedAt, ...waitingTimes].filter((at): at is string => at !== null);
  const latest = waitingTimes.some(at => at === null) ? null : times.sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) ?? openedAt;
  return { openedAt, lastActivityAt: latest };
};

// GitHub was not read and gave no acceptance: nothing is said of what is accepted or waiting.
const unread = (record: BountyRecord): boolean => (record.github.unavailableAt ?? null) !== null && record.accepted === undefined;

// The open line's age clause: `open 12 days; no solution yet`, or how many solutions wait.
const ageClause = (record: BountyRecord): string => {
  const now = nowMs();
  const { openedAt } = bountyAge(record);
  const open = openedAt === null ? 'age unavailable' : daysSince(openedAt, now) === 0 ? 'open today' : `open ${dayWord(daysSince(openedAt, now))}`;
  const waiting = waitingPullRequests(record).length;
  const unchosen = notAccepted(record).length;
  const last = record.accepted !== undefined ? 'one solution accepted' : waiting + unchosen > 0 ? `${waiting + unchosen} solution(s) waiting` : 'no solution yet';
  return `${open}; ${unread(record) ? 'solutions not read' : last}`;
};



// The one `next:` command a bounty prints, shared by the text status and the status --json document (BT19); null when
// the bounty is finished.
export const nextStep = (record: BountyRecord, unlisted = false, unknown = false): string | null => {
  const id = record.id;
  // With the deal not known, no command that decides on a solution or ends the bounty is offered.
  if (unknown && record.stage !== 'posting') return `omakase-box status ${id}`;
  // A reward nobody states is not printed as 0: the agent names one.
  if (record.stage === 'posting') return `omakase-box post --task ${record.content?.task.file === 'standard input' ? '-' : '<file>'} --reward ${rewardOf(record) || '<dollars>'}, or omakase-box close ${id}`;
  const open = record.github.issueState !== 'closed';
  const accepted = record.accepted;
  // Once accepted, what is owed is on the payment line; the issue is the poster's to close, merged or not.
  if (accepted !== undefined) return open ? `omakase-box close ${id}` : null;
  // A merged solution waits for the choice like an open one, on a closed bounty too.
  const merged = notAccepted(record);
  if (merged.length > 0 && (!open || (record.github.availablePullRequests?.length ?? 0) === 0)) {
    return `omakase-box accept ${id} ${merged.length === 1 ? `${merged[0]!.n} ${merged[0]!.commit.slice(0, 12)}` : '<number> <commit>'}`;
  }
  if (!open) return null;
  return merged.length === 0 && record.github.availablePullRequests?.length === 0
    ? unlisted ? null : `wait for a submitted solution — omakase-box status ${id} reads GitHub again`
    : `omakase-box look ${id} <number> shows a pull request's change; omakase-box accept ${id} <number> <commit> accepts it`;
};

// A failed refresh names its reason (BT14); a retry is offered only where a rerun could read a different answer.
const unavailableLines = (record: BountyRecord): string[] => {
  const { unavailableAt, unavailableReason, answers } = record.github;
  if (unavailableAt === null || unavailableAt === undefined) return [];
  const reason = unavailableReason ?? 'github-status-unavailable';
  return [`      the outside state could not be refreshed — ${reason} at ${unavailableAt}; last recorded outside state ${answers?.at ?? 'not yet read'}`,
    reason === 'github-issue-mismatch'
      ? `      rerunning omakase-box status reads the same answer — if the recorded issue is not this bounty's, end it with omakase-box close ${record.id}`
      : '      retry omakase-box status'];
};

// Cold-read surface for a fresh agent: every open bounty with id, stage, its
// waiting solutions and the next step; closed ones one line; an empty project says
// so and says what to do. Never prints nothing.
export function renderStatus(repoRoot: string, options: { readonly id?: string; readonly full?: boolean } = {}): string {
  const account = options.id === undefined ? readAccountBounties(repoRoot) : undefined;
  const listed: ListedBounty[] = options.id === undefined ? listRecords(repoRoot) : [{ record: loadRecord(repoRoot, options.id), file: `${options.id}.json` }];
  // The website first: its record of an acceptance is what the GitHub read goes by.
  const keepBoardFacts = readBoardFacts(repoRoot, options.id, onTheWebsite(listed));
  for (const entry of listed) if (entry.record !== null && entry.record.stage !== 'posting') refreshGitHubStatus(repoRoot, entry.record);
  keepBoardFacts();
  const records = listed.flatMap(entry => entry.record ?? []);
  const open = records.filter(record => record.github.issueState !== 'closed');
  const ended = records.filter(record => record.github.issueState === 'closed');
  const corrupt = listed.filter(entry => entry.record === null);
  const down = records.some(record => dealUnknown(repoRoot, record));
  const githubLine = (record: BountyRecord): string => `github: ${record.github.repository} ${record.github.branch} ${record.github.issue?.url ?? 'issue pending'} (${record.github.state})`;
  const lines: string[] = [...account?.lines ?? []];
  const read = account?.read !== false;
  // A record held here is not named again from the listing.
  const closed: readonly ClosedBounty[] = (account?.closed ?? []).filter(entry => !records.some(held => held.id === entry.id));
  const endedTotal = ended.length + closed.length;
  if (open.length === 0) {
    lines.push(read ? `omakase-box status — no open bounties in ${repoRoot}` : `omakase-box status — no unfinished bounties on this computer in ${repoRoot}`);
    if (options.id === undefined && endedTotal === 0 && read) lines.push('next: omakase-box post --task <file> --reward <dollars>');
  } else {
    lines.push(`omakase-box status — ${open.length} open ${open.length === 1 ? 'bounty' : 'bounties'} in ${repoRoot}`);
    for (const record of open) {
      if (record.stage === 'posting') {
        lines.push(`  ${record.id} — not finished posting — "${record.title}"`, `      next: ${nextStep(record)}`);
        continue;
      }
      lines.push(`  ${record.id}  ${record.stage}  "${record.title}"  — ${ageClause(record)}`);
      // What waits for the agent leads (BT14): each waiting solution with its pay fact and the command beside it.
      const accepted = record.accepted;
      if (accepted !== undefined) lines.push(`      accepted: #${accepted.n} by ${solverPayee(accepted.solver)}${record.landed === true ? ', merged on GitHub' : ''}`);
      const unlisted = aboveMaximum(repoRoot, record);
      const answers = record.github.answers;
      if (answers !== undefined) {
        if (options.full) lines.push(`      outside state recorded ${answers.at}: issue ${record.github.issueState}`);
        // The listing embeds a collect/look command per pull request — in the compact view that is this bounty's one
        // `next:` line below, so the commands are dropped from the listed lines (BT17).
        const noCommands = (line: string): string => line.replace(/; (?:collect|look): (?:box bounty|omakase-box) [^;]+/g, '');
        for (const line of answers.text.split('\n')) {
          if (!options.full && line.startsWith('GitHub answers for ')) continue;
          // When the website does not list the bounty for the maximum, there is nothing to wait for.
          if (unlisted && line.trim() === 'none open; wait for one or close the bounty') continue;
          lines.push(`      ${options.full ? line : noCommands(line)}`);
        }
      }
      const unknown = dealUnknown(repoRoot, record);
      const next = nextStep(record, unlisted, unknown);
      if (next !== null) lines.push(`      next: ${next}`);
      lines.push(...unavailableLines(record));
      const board = boardLine(repoRoot, record);
      if (board !== null) lines.push(`      ${board}`);
      const owed = payLine(repoRoot, record);
      if (owed !== null) lines.push(`      ${owed}`);
      // The github: facts are the long form's — reviews found agents never used them in the short one, unless they are all there is.
      if (options.full || unknown) lines.push(`      ${githubLine(record)}`);
    }
  }
  const items = [...ended.map(record => `${record.id} ${record.stage} "${record.title}"`), ...closed.map(entry => `${entry.id} closed "${entry.title}"`)];
  const shown = options.full ? items : items.slice(0, ENDED_OVERVIEW_LIMIT);
  if (endedTotal === 0) { if (read) lines.push('ended: none'); }
  // Past the limit the compact view names only the most recently closed — `status --full` keeps the whole list.
  else if (shown.length < endedTotal) lines.push(`ended (${endedTotal} total, ${ENDED_OVERVIEW_LIMIT} most recent): ${shown.join(', ')}; all ${endedTotal}: omakase-box status --full`);
  else lines.push(`ended: ${shown.join(', ')}`);
  const paying = closedPayLines(closed.slice(0, ENDED_OVERVIEW_LIMIT).map(entry => entry.id), true);
  for (const [id, line] of paying.lines) lines.push(`  ${id} ${line}`);
  // A closed bounty that was asked for by id: how it stands.
  for (const record of options.id === undefined ? [] : ended) {
    if (unread(record)) { lines.push(...unavailableLines(record)); continue; }
    if (dealUnknown(repoRoot, record)) {
      lines.push(`  next: ${nextStep(record, false, true)}`, `  ${githubLine(record)}`, ...unavailableLines(record));
      continue;
    }
    const accepted = record.accepted;
    lines.push(accepted === undefined ? '  closed, nothing accepted' : `  accepted: #${accepted.n} by ${solverPayee(accepted.solver)}`);
    if (accepted === undefined) for (const { n, author } of record.merged ?? []) lines.push(`  #${n} by ${solverAccount(author)}, merged, not accepted`);
    const owed = payLine(repoRoot, record);
    if (owed !== null) lines.push(`  ${owed}`);
    const next = nextStep(record);
    if (next !== null) lines.push(`  next: ${next}`);
    lines.push(...unavailableLines(record));
  }
  if (open.length === 0 && ended.length === 0 && endedTotal > 0 && read) lines.push('next: omakase-box post --task <file> --reward <dollars>');
  for (const entry of corrupt) lines.push(`  ! ${entry.file} — not a readable record`);
  if (down || paying.down) lines.push(UNREACHABLE_LINE);
  return lines.join('\n');
}

// `omakase-box help` — the whole journey on one screen, for an agent that has
// never seen the tool: what each command does and the stage it leaves, what
// ends a bounty, and the minimum post needs. It reads no repository, so it
// works outside a checkout too. Keep it in step with BOUNTY.md.
export function renderHelp(): string {
  return `omakase-box: hand off coding work for a reward, or solve bounties and get paid

Post a bounty
  post --task <file> --reward <dollars>
                               publish a task on GitHub
                               The task and every commit on your branch become public.
  edit <id> --task <file>      change the task of a bounty you posted
  status [<id>]                see your bounties and their solutions
  look <id> <n>                read a solution
  accept <id> <n> <commit>     accept it; final, you then owe the reward
  close <id>                   ${CLOSE_WORDS}

Solve a bounty
  discover                     list open bounties
  look <id>                    read the task
  take <id>                    get a copy of the code
  submit <id>                  send your commits as a pull request
  status <id>                  follow it until it is paid

More
  <command> --help             every option of a command
  setup [--remove]             add or remove the tool's skill
  https://omakasebox.dev/start/

Needs git ${GIT_LEAST} and GitHub CLI ${GH_LEAST}, signed in.`;
}
