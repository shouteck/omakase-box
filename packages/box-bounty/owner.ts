import { syncBeforeAction } from './adopt.js';
import { BountyRefused } from './errors.js';
import { postBounty } from './commands.js';
import { listRecords, loadRecord, openRecords, appendEvents, retiredRoute, trackedRecordFiles } from './record.js';
import { promisedTotal } from './money.js';
import { DECISION_WORDS, ownerBlock } from './owner-text.js';
import { attemptsOf } from './record.js';
import { applyBounty } from './answer.js';
import { gitOutcome } from './git.js';
import { askMergeNoticeLine, loadSettings, loadState, localFirstMergeLine, markSaid, readDecision, repositoryIdentity, requireRepository, rewardNoticeLine, saidAlready, saidOnce, saveState, settingsFile, unknownSetting, writeDecision, writeMergeAnswer, writeMoney, writeRepository } from './settings.js';
import type { DecisionRead } from './settings.js';
import type { BountyRecord, WaitingFor } from './record.js';
import { relative } from 'node:path';
import { checkInstructionFile, checkInstructionMarkers, discoverInstructions, instructionNotices, syncInstructions } from './instructions.js';
import { checkInstructionSettingsWrite, readInstructions, writeInstructions } from './settings.js';
import { changePublishList, neverPublishEntries, neverScopeText, publishLists } from './never-ship.js';
import { githubRemotes, repositoryAddress } from './repository.js';
import { boundAmount } from './format.js';
import { boardAddress, payOnMergeLines } from './board.js';
import { BOARD_SENDS } from './wording.js';
import { boardAddressOf, saveSettings } from './settings.js';
import { endedElsewhere,paymentOf,UNATTRIBUTED } from './pay.js';
import { sharePaid } from './chain.js';
import { showPath } from './notice.js';
import { hitPlace } from './scan.js';
import { solverAccountOr } from './untrusted.js';
import { changeSolving, solvingLines } from './solving.js';
import { approveTake, loadTaken } from './take.js';

// What `allow` prints before it writes: the owner block first — the plain
// sentences that say what a bounty is, that it is public under the owner's
// account, that the answer covers this repository only, what each bounty
// pays, and whether the owner is asked before posts and merges (BT13 — the
// merge sentences are part of the choice itself). The agent's part after
// the block says what the settings are not.
const disclosure = (address: string, amount: number, limit: number | null, ask: boolean): string[] => [
  ...ownerBlock([
    'A bounty asks people outside the project to fix something, and it is posted publicly on GitHub under your account.',
    'Your answer covers this repository only. A solution your agent chooses is merged into your code.',
    amount === 0
      ? `No reward is set on ${address}: a bounty is not posted without one.`
      : `Each bounty on ${address} promises $${amount}, which you pay — at most $${limit} promised across its open bounties at once.`,
    ask
      ? 'You will be asked before each post and before each merge.'
      : 'You will not be asked before a post or a merge.',
    `You agreed to this; omakase-box deny ${address} takes it back.`
  ]),
  'for you — the answer is recorded in the owner\'s own settings, outside the repository.'
];

// What the settings are not is a standing explanation: said once ever,
// recorded, and kept in help and describe (BT17).
const NOT_A_LOCK = 'the settings stop accidents and record changes; they are not a lock against an agent that deliberately changes them.';

const wholeDollars = (flag: string, value: string): number => {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new BountyRefused('reward-amount-invalid', `${flag} "${value}" is not a whole dollar amount at or above 0; nothing changed; next: pass a whole dollar amount at or above 0`);
  return Number(value);
};

export interface AllowMoney {
  readonly reward?: string;
  readonly rewardLimit?: string;
}

export function allowRepository(repoRoot: string | null, name?: string, ask = false, money?: AllowMoney, emitDisclosure?: (text: string) => void): string {
  if (name?.startsWith('bt-')) {
    // PF25: the owner's yes on one bounty an agent wants to take, under "ask each time". Needs no checkout.
    if (!ask && money === undefined && loadTaken(name)?.stage === 'waiting') return approveTake(name);
    if (ask || repoRoot === null || money?.reward !== undefined || money?.rewardLimit !== undefined) throw new BountyRefused('allow-arguments', 'a waiting bounty requires a repository and takes no money options; nothing changed; next: run omakase-box allow inside the checkout, without money options');
    return allowBounty(repoRoot, name);
  }
  const address = name === undefined ? (repoRoot === null ? null : requireRepository(repoRoot)) : repositoryAddress(name);
  if (address === null) throw new BountyRefused('repository-address-invalid', 'allow needs a GitHub repository address, owner/name, or a waiting bounty; nothing changed; next: omakase-box allow --help');
  // Allowing a repository and stating what its bounties promise is one
  // command: --reward and --reward-limit write this entry's own money
  // (BT11c). With neither, the repository is allowed at $0 — unless the
  // entry already states an amount, which a bare allow keeps.
  const previous = loadSettings().repositories[address];
  const reward = money?.reward === undefined ? previous?.reward?.amount ?? 0 : wholeDollars('--reward', money.reward);
  const limit = money?.rewardLimit === undefined ? previous?.rewardLimit?.amount ?? null : wholeDollars('--reward-limit', money.rewardLimit);
  if (reward > 0 && limit === null) throw new BountyRefused('reward-needs-limit', `a reward above $0 needs the most that may be promised across ${address}'s open bounties; nothing changed; next: add --reward-limit <whole dollars> or set it first with omakase-box config set reward-limit <whole dollars> ${address}`);
  if (reward > 0 && limit !== null && limit < reward) throw new BountyRefused('limit-below-reward', `--reward-limit $${limit} sits below a $${reward} reward for ${address}; nothing changed; next: raise the limit with omakase-box config set reward-limit <whole dollars> ${address}, or lower the reward`);
  const words = disclosure(address, reward, limit, ask);
  // The once-ever explanation is decided now but recorded only after the
  // decision write — recording it first would write the owner's settings
  // before the disclosure the owner reads was shown (the BT8a order guard).
  const sayNotALock = !saidAlready(null, 'settings-not-a-lock');
  const wordsForOwner = sayNotALock ? [...words, NOT_A_LOCK] : words;
  writeRepository(address, ask ? 'ask' : 'allowed', emitDisclosure === undefined ? undefined : () => emitDisclosure(wordsForOwner.join('\n')), money === undefined ? undefined : { reward, rewardLimit: limit });
  if (sayNotALock) markSaid(null, 'settings-not-a-lock');
  // What this checkout now resolves to — computed after the write, because
  // in a several-remote checkout the write is what settles the choice (BT16
  // rule 7). A checkout whose remotes still cannot settle releases nothing.
  let currentAddress: string | null = null;
  let namesRemote = false;
  if (repoRoot !== null) {
    try {
      namesRemote = githubRemotes(repoRoot)?.some(candidate => candidate.address === address) ?? false;
      currentAddress = repositoryIdentity(repoRoot);
    } catch { /* named addresses work outside this checkout */ }
  }
  const lines = [...(emitDisclosure === undefined ? wordsForOwner : []), `${ask ? 'ask me each time' : 'allowed'}: ${address} — written to the owner's settings.`, reward === 0 ? `no reward is set on ${address}: a bounty is not posted without one — set its limit with omakase-box config set reward-limit <whole dollars> ${address}, then the reward with omakase-box config set reward <whole dollars> ${address}` : `bounties on ${address} state $${reward} — a promise you pay; at most $${limit} promised open at once`];
  // Instructions stay off unless the owner turns them on (BT41): the tool
  // offers the one command here and never writes the block itself.
  if (repoRoot !== null && !readInstructions(repoRoot).enabled) lines.push('an agent omakase-box setup does not cover learns of the tool only once instructions are on — omakase-box config set instructions true writes the block into this project\'s instruction files');
  if (ask) lines.push('This covers each post and each merge — the owner is asked before either.');
  // The one step after setup that only the owner takes, named with its page (PF20).
  lines.push(...payOnMergeLines([address]));
  const retiredNotice = rewardNoticeLine();
  if (retiredNotice !== null) lines.push(retiredNotice);
  const askNotice = askMergeNoticeLine();
  if (askNotice !== null) lines.push(askNotice);
  // A name this checkout's remotes do not carry is still written — `allow`
  // names any repository — but it cannot release this checkout's waits;
  // that is said plainly (BT16 rule 7).
  if (name !== undefined && repoRoot !== null && !namesRemote) lines.push(`${address} is not one of this checkout's remotes; nothing here was released`);
  // A named repository may be allowed from outside any checkout. Release
  // waits only when the current checkout has that same address.
  if (!ask && repoRoot !== null && currentAddress === address) {
    for (const record of openRecords(repoRoot)) {
      // A bounty held for a merge runs its merge on the next `apply` — the
      // new decision already covers it; the wait's binding still applies.
      if (record?.stage === 'waiting' && record.waiting?.for === 'merge') {
        if (record.waiting.reason === 'owner-reward') { lines.push(`${record.id} still waits: the owner confirms the reward read from GitHub with omakase-box allow ${record.id}`); continue; }
        lines.push(`${record.id} waits for a merge — omakase-box apply ${record.id} ${record.waiting.merge?.n ?? '<n>'} runs it now`);
        continue;
      }
      if (record?.stage !== 'waiting' || record.waiting?.for !== 'post' || record.waiting.to === undefined) continue;
      if (record.waiting.reason === 'secrets') {
        lines.push(`${record.id} still waits on the pre-publish scan — an answer cannot release it; decide in omakase-box config: the path goes on safe to publish or never publish.`);
        continue;
      }
      if (record.waiting.reason === 'untracked-file') {
        lines.push(`${record.id} still waits on the pre-publish check; omakase-box allow ${record.id} answers that one hold.`);
        continue;
      }
      try {
        const posted = postBounty(repoRoot, record.id, record.waiting.to, { ...(record.waiting.choice === undefined ? {} : { choice: record.waiting.choice }) });
        // The released bounty states its amount in the same breath (BT14) —
        // what went out is what it pays.
        lines.push(`${record.id}: the waiting bounty went out: ${posted.destination} — it states $${boundAmount(posted.record) ?? 0}`);
      } catch (error) {
        lines.push(`${record.id} still waits: ${error instanceof BountyRefused ? `${error.reason}: ${error.message}` : error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  return lines.join('\n');
}
export function denyRepository(repoRoot: string | null, name?: string): string {
  const address = name === undefined ? (repoRoot === null ? null : requireRepository(repoRoot)) : repositoryAddress(name);
  if (address === null) throw new BountyRefused('repository-address-invalid', 'deny needs a GitHub repository address, owner/name; nothing changed; next: omakase-box deny <owner/name>');
  // deny returns the repository to nothing written — its reward and limit go
  // with the entry, so a re-allowed repository states $0 again.
  const previous = loadSettings().repositories[address];
  writeRepository(address, null);
  // The removal's consequence is named in the same breath (BT14): the
  // reward and the limit that went with the entry, so a later re-allow
  // knows what to state again.
  const money = previous !== undefined && (previous.reward !== undefined || previous.rewardLimit !== undefined)
    ? ` Its reward ($${previous.reward?.amount ?? 0})${previous.rewardLimit !== undefined ? ` and limit ($${previous.rewardLimit.amount})` : ''} went with the entry — re-allow states them again.` : '';
  const retiredNotice = rewardNoticeLine();
  const askNotice = askMergeNoticeLine();
  return `${address}: not allowed — removed from the active list; all-projects does not re-allow it; open bounties are untouched.${money}\nnext: omakase-box allow ${address} re-allows it${retiredNotice === null ? '' : `\n${retiredNotice}`}${askNotice === null ? '' : `\n${askNotice}`}`;
}
export function allowBounty(repoRoot: string, id: string): string {
  syncBeforeAction(repoRoot, id, 'merge');
  const record = loadRecord(repoRoot, id);
  const waiting = record.waiting;
  if (record.stage === 'waiting' && waiting?.for === 'merge') return allowMerge(repoRoot, record, waiting);
  if (record.stage !== 'waiting' || waiting?.for !== 'post' || waiting.to === undefined) throw new BountyRefused('owner-answer-not-waiting', `${id} is not waiting for a post; nothing changed; next: omakase-box status ${id} shows its state`);
  const retired = retiredRoute(record);
  if (retired !== null) throw new BountyRefused(retired, `this bounty waited for retired folder delivery; nothing changed; next: end it with omakase-box close ${id}`);
  if (waiting.reason === 'secrets') throw new BountyRefused('allow-scan-held', `${id} waits on the pre-publish scan — an owner answer cannot release it; nothing changed; next: the owner decides in omakase-box config — the path goes on safe to publish or never publish, or the flagged content is removed and the post run again`);
  // A one-bounty yes cannot say which repository it covers (BT16 rule 6):
  // in a checkout whose remotes name several GitHub repositories the list
  // has not settled, this refuses repository-choice-needed before the
  // answer is recorded — nothing changes, and the refusal lists the
  // candidates and their commands.
  requireRepository(repoRoot);
  // The answer is recorded bound to what the owner was shown before the held
  // post reruns: a wait the rerun uncovers carries it forward for the same
  // post, and a later `post` reuses it only while the published state still
  // matches — drift drops it (github-preview-stale or a fresh wait).
  record.waiting = { ...waiting, answered: { at: new Date().toISOString(), ...(waiting.shown === undefined ? {} : { shown: waiting.shown }) } };
  appendEvents(repoRoot, record, 'owner-answered');
  const posted = postBounty(repoRoot, id, waiting.to, { answered: true, ...(waiting.choice === undefined ? {} : { choice: waiting.choice }) });
  return `${id}: answered once; posted to ${posted.destination} — it states $${boundAmount(posted.record) ?? 0}. No repository decision changed.`;
}

// `allow <id>` on a merge wait (BT13): the owner's answer releases the
// merge, and only the merge — nothing is written to the owner's settings.
// The answer is bound to what the owner was shown: which attempt, at which
// commit, onto which branch tip. A changed solution or a moved branch is a
// named refusal that changes nothing — the owner answers again on the new
// state, recorded by a fresh `apply`.
function allowMerge(repoRoot: string, record: BountyRecord, waiting: WaitingFor): string {
  const bound = waiting.merge;
  if (bound === undefined) throw new BountyRefused('merge-approval-stale', `${record.id} waits for a merge approval that names nothing it is bound to; nothing changed; next: run omakase-box apply ${record.id} again so the wait records the current state for the owner`);
  const attempt = attemptsOf(record).find(candidate => candidate.n === bound.n);
  const head = gitOutcome(repoRoot, ['rev-parse', 'HEAD']).stdout.trim();
  if (attempt === undefined || attempt.commit !== bound.commit || head !== bound.head) {
    throw new BountyRefused('merge-approval-stale', `${record.id}: the solution or the branch changed underneath the waiting merge — the owner's answer was for what they were shown, so it does not carry over; nothing changed; next: run omakase-box apply ${record.id} again so the wait records the new state`);
  }
  // The answer is written to the owner's settings — outside the repository
  // — before the merge reruns: a conflict keeps it so the owner is not
  // asked twice for the same bound state, and a drift then makes the
  // stale check above refuse it. Nothing on the record marks a merge
  // approved, so a record edited inside the checkout cannot forge one.
  writeMergeAnswer(repoRoot, record.id, bound);
  const result = applyBounty(repoRoot, record.id, bound.n, { answered: true });
  const lines = result.outcome === 'applied'
    ? [`${record.id}: answered once; solution ${bound.n} merged as ${result.mergeCommit}. No repository decision changed.`]
    : [`${record.id}: answered once; the merge conflicted in ${(result.conflicts ?? []).map(showPath).join(', ')} — worktree and index are exactly as before; the answer stands while the solution and this branch's state are unchanged. No repository decision changed.`];
  if (result.firstMergeNotice !== undefined) lines.push(result.firstMergeNotice);
  if (result.payMessage !== undefined) lines.push(...result.payMessage);
  return lines.join('\n');
}
// Bare `config` is the working surface (BT14): what is in force, the
// repository table, the publish lists, the waiting answers — and never a
// never-set-off setting rendered as if written. The long explanations, the
// history and the all-projects row live under `config --full`, which the
// bare surface names on its last line.
export function renderConfig(repoRoot: string | null, options?: { readonly full?: boolean }): string {
  const full = options?.full === true;
  const settings = loadSettings();
  let address: string | null = null;
  let current: DecisionRead | null = null;
  let identityFact = 'no checkout selected';
  if (repoRoot !== null) {
    try { address = repositoryIdentity(repoRoot); identityFact = address ?? 'no GitHub address'; if (address !== null) current = readDecision(repoRoot); }
    catch (error) { identityFact = error instanceof BountyRefused ? `${error.reason}: ${error.message}` : String(error); }
  }
  const active = Object.entries(settings.repositories).filter(([, entry]) => entry.bounty === 'allowed' || entry.bounty === 'ask');
  // The promise count lives in each repository's own records — readable only
  // for the checkout this command runs in.
  let promisedHere: number | null = null;
  if (repoRoot !== null) promisedHere = promisedTotal(openRecords(repoRoot));
  const global = settings.default?.bounty === 'allowed' ? 'true' : settings.default?.bounty === 'ask' ? 'ask' : 'false (off by default)';
  const undecided: string[] = [];
  if (address === null) undecided.push('a GitHub address for this checkout');
  else if (current?.decision === null && !current.denied) undecided.push('no repository permission for this repository');
  if (settings.default === undefined) undecided.push('all-projects (nothing written; defaults to off)');
  const effective = current === null ? 'permission cannot be read without one GitHub address' : current.denied || current.decision === 'off' && current.level === 'project'
    ? `not allowed; ${current.denied ? 'denied' : 'marked off'} at ${current.at}; the all-projects setting does not override this decision`
    : current.decision === null || current.decision === 'off' ? 'not allowed; no repository permission is written'
      : `${current.decision === 'ask' ? DECISION_WORDS.ask : 'allowed'}${current.level === 'default' ? ' by the all-projects setting' : ' by this repository entry'}, changed ${current.at}`;
  const lines = [
    `the owner's settings: ${settingsFile()}`,
    // What allowing means is a standing explanation — said on `allow` and
    // kept in help and describe; the bare surface names facts in force (BT17).
    ...(full ? ['Allowing a repository means bounties are public under your GitHub account and a solution the agent chooses is merged into your code. Each repository entry covers that repository only.'] : []),
    `this repository: ${identityFact}; ${effective}`,
    // A never-set all-projects is not a setting — nothing was written, so
    // the bare surface omits the row (BT14). --full always shows it.
    ...(full || settings.default !== undefined ? [
      `all-projects: ${global}${settings.default === undefined ? ', nothing written' : `, changed ${settings.default.at}`}; change: omakase-box config set all-projects <true|false|ask>`,
      '  true grants publication permission in repositories without their own decision; false grants no blanket permission; ask asks before each post and each merge in repositories without their own decision.',
      '  A repository entry overrides all-projects. A dated deny removal keeps that repository not allowed even when all-projects is true or ask; omakase-box allow <owner/name> re-allows it.'
    ] : []),
    `repositories: ${active.length} active — each entry carries its own reward and its own limit; allow: omakase-box allow <owner/name>; deny: omakase-box deny <owner/name>`,
    ...(full ? [
      '  a repository with no reward written has none set, and a bounty is not posted there without one. Set one: omakase-box config set reward <whole dollars> [owner/name]; its limit: omakase-box config set reward-limit <whole dollars> [owner/name] — run inside its checkout or name the repository. The all-projects extra never carries a reward.',
      'ask me each time covers each post and each merge: the tool\'s own post or merge waits for the owner\'s answer; a merge the agent lands by hand still closes the bounty and is stated as not asked. Closing never waits.'
    ] : []),
    `not decided yet: ${undecided.length === 0 ? 'nothing among the settings shown' : undecided.join('; ')}`
  ];
  if (address !== null) {
    if (current?.decision !== 'allowed') lines.push(`  ${DECISION_WORDS.allow}: omakase-box allow ${address}`);
    if (current?.decision !== 'ask') lines.push(`  ${DECISION_WORDS.ask}: omakase-box allow ${address} --ask`);
  }
  if (repoRoot !== null) {
    const publish = publishLists(repoRoot);
    // Every listed path is quoted (BT43 correction 5): the owner lists the
    // names a scan hold showed, and after an apply those can be a solver's.
    // BT77: each entry says where it holds — every copy of the repository, or this folder only.
    const never = neverPublishEntries(repoRoot);
    lines.push(`never publish: ${never.length === 0 ? 'none listed' : never.map(entry => `${showPath(entry.path)} (${neverScopeText(entry.scope)})`).join(', ')} — kept out of every bounty; change: omakase-box config add never-publish <path>, or remove never-publish <path>`);
    lines.push(`safe to publish: ${publish.safe.length === 0 ? 'none listed' : publish.safe.map(showPath).join(', ')} — paths the pre-publish scan does not hold a bounty over; change: omakase-box config add safe-to-publish <path>, or remove safe-to-publish <path>`);
    const choice = readInstructions(repoRoot);
    lines.push(`instructions: ${choice.enabled ? 'on' : 'off'}; change: omakase-box config set instructions <true|false>`);
    lines.push(`instruction-file: ${choice.file === undefined ? 'none chosen' : showPath(choice.file)}; choose any existing file: omakase-box config set instruction-file <existing-path>`);
    const found = discoverInstructions(repoRoot);
    lines.push(`instruction files found: ${found.length === 0 ? 'none; name an existing file with omakase-box config set instruction-file <existing-path>' : found.map(file => `${showPath(file.path)}${file.refusal === undefined ? '' : ` (refused: ${file.refusal})`}`).join(', ')}`);
    lines.push(...instructionNotices(repoRoot, false));
    // Whether the records are committed is a fact needing attention (BT28):
    // tracked records on a repository that posts to GitHub publish owner-only
    // context — the warning is said once per checkout (BT37, the
    // 'records-tracked' topic `status` shares); --full still always states
    // the fact, and untracked says so under --full only.
    // trackedRecordFiles answers untracked with no Git process.
    const tracked = trackedRecordFiles(repoRoot);
    if (tracked.length > 0) {
      if (full || saidOnce(repoRoot, 'records-tracked')) lines.push(`records: ${tracked.length} file(s) in .box/bounties/ are tracked in Git — bounty records hold owner-only context (why, saved job, local path, scan findings) that pushing to a public remote publishes; untrack with git rm --cached -r .box/bounties`);
    }
    else if (full) lines.push('legacy record files: none in .box/bounties/ are tracked in Git (local to this checkout)');
    const listed = openRecords(repoRoot);
    if (address === null || settings.repositories[address] === undefined) {
      lines.push(`promised across this repository's open bounties: $${promisedHere ?? 0} — this repository is not listed, so no bounty is posted here until the owner allows it with a reward`);
    }
    const waiting = listed.flatMap(record => record.stage === 'waiting' ? [record] : []);
    for (const record of waiting) {
      const held = record!.waiting!;
      lines.push(held.for === 'merge'
        ? `  ${record!.id} waits for a merge — ${DECISION_WORDS.once}: omakase-box allow ${record!.id}`
        : held.reason === 'secrets'
          ? `  ${record!.id} waits on the pre-publish scan — decide with the lists above: safe to publish or never publish the path`
          : `  ${DECISION_WORDS.once}: omakase-box allow ${record!.id}`);
    }
    if (waiting.length === 0) lines.push('waiting actions: none; see current actions with omakase-box status');
  }
  // The repository table: one line each — address, its decision, its reward,
  // its limit, and what its open bounties promise now. The promise count is
  // readable only in this checkout; every other repository's lives in its own
  // records. The commands that change each sit on the header lines above.
  for (const [key, entry] of Object.entries(settings.repositories)) {
    const state = entry.bounty === null || entry.bounty === 'off'
      ? `not allowed; denied at ${entry.at}; all-projects does not apply after deny`
      : `${entry.bounty === 'ask' ? DECISION_WORDS.ask : 'allowed'}, added ${entry.changes[0]?.at ?? entry.at}, changed ${entry.at}`;
    const reward = entry.reward?.amount ?? 0;
    const limit = entry.rewardLimit?.amount ?? null;
    const promise = key === address && promisedHere !== null
      ? (limit === null ? `open bounties here promise $${promisedHere}; no limit set` : `open bounties here promise $${promisedHere} of a $${limit} limit — ${promisedHere <= limit ? `$${limit - promisedHere} left` : `$${promisedHere - limit} over`}`)
      : 'open-promise count lives in that repository\'s own records';
    // A denied entry offers a re-allow, never a second remove for a
    // repository already gone (BT14); its history is the long form's.
    const change = entry.bounty === null || entry.bounty === 'off'
      ? `re-allow: omakase-box allow ${key}`
      : `change: omakase-box allow ${key}${entry.bounty === 'ask' ? '' : ' --ask'}; remove: omakase-box deny ${key}`;
    lines.push(`  ${key}: ${state}; reward $${reward}${limit === null ? ', no limit set' : `, limit $${limit}`}; ${promise}; ${change}`);
    if (full) for (const previous of entry.changes) lines.push(`    history: ${previous.bounty ?? 'denied'} at ${previous.at}`);
  }
  // A board the tool calls is always said; only "off, and nobody chose it" stays off the bare surface.
  const board = boardAddress();
  if (full || board !== '' || settings.board !== undefined) lines.push(`board: ${board === '' ? 'off — the tool makes no call to it' : `${board} — ${BOARD_SENDS}`}; change: omakase-box config set board <address>, or "" for off`);
  // Pay on merge is the one step only the owner's signed-in page takes: each allowed repository's state, as the board says it (PF20).
  if (board !== '') lines.push(...payOnMergeLines(Object.entries(settings.repositories).filter(([, entry]) => entry.bounty !== null && entry.bounty !== 'off').map(([key]) => key)));
  lines.push(...solvingLines(full));
  if (!full) lines.push('every setting, its history and the commands that change it: omakase-box config --full');
  const rewardNotice = rewardNoticeLine();
  if (rewardNotice !== null) lines.push(rewardNotice);
  const askNotice = askMergeNoticeLine();
  if (askNotice !== null) lines.push(askNotice);
  // Migration and first-merge facts are the tool's records, kept in its own
  // state file — the render is the same, the source is not the owner's file.
  const toolState = loadState();
  for (const notice of toolState.migrations) lines.push(`migration ${notice.at}: ${JSON.stringify(notice.path)} ${notice.detail}; re-add: omakase-box allow ${notice.repository ?? '<owner/name>'}`);
  for (const [key, notice] of Object.entries(toolState.firstMerges)) lines.push(`first outside solution merged in ${key}: commit ${notice.commit} at ${notice.at}; see: omakase-box status --full`);
  const localMerge = repoRoot === null ? null : localFirstMergeLine(repoRoot);
  if (localMerge !== null) lines.push(localMerge);
  return lines.join('\n');
}
export function changeConfig(repoRoot: string | null, verb: string, name: string, value: string, emitDisclosure?: (text: string) => void, target?: string): string {
  if (name === 'instructions' || name === 'instruction-file') {
    if (repoRoot === null || verb !== 'set') throw new BountyRefused('config-value-invalid', 'instruction settings require a checkout and config set; nothing changed; next: run omakase-box config set inside a checkout');
    checkInstructionSettingsWrite(repoRoot);
    const previous = readInstructions(repoRoot);
    if (name === 'instructions') {
      if (value !== 'true' && value !== 'false') throw new BountyRefused('config-value-invalid', 'nothing changed; next: omakase-box config set instructions <true|false>');
      writeInstructions(repoRoot, { ...previous, enabled: value === 'true' });
      // The tool never creates a host's file, so "on" with none would change nothing: said plainly (PF15).
      const noFile = value === 'true' && discoverInstructions(repoRoot).length === 0 ? ['no instruction file in this project, so no block was written and later sessions will not know the tool; next: create the file your agent reads, such as AGENTS.md, then run omakase-box config set instructions true again'] : [];
      return [`instructions: ${value === 'true' ? 'on' : 'off'}; owner's settings outside the repository. Existing blocks remain when off.`, ...noFile, ...syncInstructions(repoRoot, true)].join('\n');
    }
    const file = checkInstructionFile(repoRoot, value);
    checkInstructionMarkers(file);
    writeInstructions(repoRoot, { ...previous, file: relative(repoRoot, file).replaceAll('\\', '/') });
    return [`instruction-file: ${showPath(value)}; saved in the owner's settings. Enable or add the block: omakase-box config set instructions true`, ...syncInstructions(repoRoot, true)].join('\n');
  }
  if ((name === 'never-publish' || name === 'safe-to-publish') && (verb === 'add' || verb === 'remove')) {
    if (repoRoot === null) throw new BountyRefused('config-value-invalid', `${name} lists paths inside one repository; nothing changed; next: run omakase-box config inside a checkout`);
    return changePublishList(repoRoot, name, verb, value);
  }
  if (name === 'never-publish' || name === 'safe-to-publish') throw new BountyRefused('config-value-invalid', `nothing changed; next: omakase-box config add ${name} <path> or omakase-box config remove ${name} <path>`);
  // `config add/remove repositories` is retired (BT14): the verbs live on
  // `allow`/`deny` now, so the old command is a named refusal that points
  // there rather than silently still working. Any other verb on the same
  // name gets the same pointer — never the "not a setting" wall.
  if (name === 'repositories') {
    const target = verb === 'remove' ? `omakase-box deny ${value ?? '<owner/name>'}` : `omakase-box allow ${value ?? '<owner/name>'}`;
    throw new BountyRefused('config-command-removed', `omakase-box config ${verb} repositories ${verb === 'add' || verb === 'remove' ? 'was removed' : 'is not how a repository is listed'} — ${verb === 'remove' ? 'denying' : 'allowing'} a repository is its own command; nothing changed; next: ${target}`);
  }
  // `config set paid <bounty-id>` is the owner's word that a merged bounty's
  // solver was paid (BT36); `... no` withdraws a mistaken record. The amount
  // is the bound reward — never typed — and the fact stays private: the
  // record and the shared memory carry it, the issue never hears of it.
  if (name === 'paid') {
    if (repoRoot === null) throw new BountyRefused('config-value-invalid', 'paid records on a bounty in this checkout; nothing changed; next: run omakase-box config inside the checkout');
    if (verb !== 'set' || (target !== undefined && target !== 'no')) throw new BountyRefused('config-value-invalid', `nothing changed; next: omakase-box config set paid <bounty-id> records the solver was paid, or omakase-box config set paid <bounty-id> no withdraws a mistaken record`);
    return recordPaid(repoRoot, value, target === 'no');
  }
  if (name === 'board') {
    const address = boardAddressOf(value);
    if (verb !== 'set' || address === null) throw new BountyRefused('config-value-invalid', 'the board is a web address with nothing after the host: https, or http on this machine; nothing changed; next: omakase-box config set board <address>, or omakase-box config set board "" turns it off');
    saveSettings({ ...loadSettings(), board: address });
    return address === ''
      ? 'board: off — the tool makes no call to it; nothing else changes.'
      : `board: ${address} — ${BOARD_SENDS}`;
  }
  if (name === 'reward' || name === 'reward-limit') {
    if (verb !== 'set') throw new BountyRefused('config-value-invalid', `nothing changed; next: omakase-box config set ${name} <whole dollars> [owner/name]`);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new BountyRefused('reward-amount-invalid', `"${value}" is not a whole dollar amount at or above 0; nothing changed; next: pass a whole dollar amount at or above 0`);
    const amount = Number(value);
    // Money is a fact of one repository entry — the checkout this runs in, or
    // the repository named after the amount. A repository not on the owner's
    // list cannot be paid on; the all-projects extra never carries a reward.
    if (target === 'all-projects') throw new BountyRefused('reward-all-projects', `the all-projects extra is not a repository and never carries a reward; nothing changed; next: omakase-box config set ${name} ${value} <owner/name>`);
    const address = target === undefined
      ? (repoRoot === null ? null : repositoryIdentity(repoRoot))
      : repositoryAddress(target);
    if (address === null) throw new BountyRefused('repository-address-invalid', `config set ${name} needs a repository; nothing changed; next: run it inside a checkout with one GitHub address or name one — omakase-box config set ${name} ${value} <owner/name>`);
    const settings = loadSettings();
    const entry = settings.repositories[address];
    if (entry === undefined || entry.bounty === null || entry.bounty === 'off') throw new BountyRefused('reward-repository-unlisted', entry === undefined
      ? `${address} is not on the owner's list — allow it first, with its amounts in the same breath: omakase-box allow ${address} --reward <whole dollars> --reward-limit <whole dollars>; nothing changed; next: omakase-box allow ${address} --reward <whole dollars> --reward-limit <whole dollars>`
      : `${address} is denied — allow it again before setting what it pays; nothing changed; next: allow it again with omakase-box allow ${address}, then set what it pays`);
    const lines: string[] = [];
    if (name === 'reward') {
      const limit = entry.rewardLimit?.amount ?? null;
      if (amount > 0 && (limit === null || limit < amount)) throw new BountyRefused('reward-needs-limit', limit === null
        ? `a reward above $0 on ${address} first needs the most that may be promised across that repository's open bounties — set it: omakase-box config set reward-limit <whole dollars> ${address}; nothing changed; next: omakase-box config set reward-limit <whole dollars> ${address}`
        : `${address}'s open-bounty limit is $${limit}, below a $${amount} reward — raise it first: omakase-box config set reward-limit <whole dollars> ${address}; nothing changed; next: omakase-box config set reward-limit <whole dollars> ${address}`);
      // The first amount above 0 is the moment the tool says in plain words
      // what a reward is — once ever, recorded so it is never repeated.
      const firstNaming = amount > 0 && loadState().rewardPromiseSaid === undefined;
      const written = writeMoney(address, { reward: amount });
      if (firstNaming) saveState({ ...loadState(), rewardPromiseSaid: written.at });
      lines.push(`${address} reward: $${amount}, written ${written.at} to ${settingsFile()} — each bounty posted on ${address} now states it; other repositories are unchanged.`);
      if (firstNaming) lines.push('A bounty reward is a promise, made in your name, that you pay — the tool never moves money.');
    } else {
      const reward = entry.reward?.amount ?? 0;
      if (amount < reward) throw new BountyRefused('limit-below-reward', `${address}'s reward is $${reward} — the limit on what its open bounties may promise cannot be set below it; nothing changed; next: omakase-box config set reward-limit <whole dollars> ${address} at or above the $${reward} reward`);
      const written = writeMoney(address, { rewardLimit: amount });
      lines.push(`${address} reward limit: $${amount}, written ${written.at} to ${settingsFile()} — the most that may be promised across ${address}'s open bounties; other repositories are unchanged.`);
    }
    // Bounties already out keep the amount they were posted with — a change
    // here is for later bounties only, and the tool says so while any are
    // open. Only this checkout's records can be counted; another repository's
    // promise lives in its own records.
    const open = repoRoot !== null && repositoryIdentity(repoRoot) === address
      ? openRecords(repoRoot)
      : [];
    const posted = open.filter(record => boundAmount(record) !== undefined).length;
    if (posted > 0) lines.push(`${posted} open ${posted === 1 ? 'bounty keeps' : 'bounties keep'} the amount each was posted with — this changes later bounties only.`);
    else lines.push('a bounty keeps the amount it was posted with — this changes later bounties only.');
    if (repoRoot !== null && repositoryIdentity(repoRoot) === address) {
      const promised = promisedTotal(open);
      const limit = name === 'reward-limit' ? amount : entry.rewardLimit?.amount ?? null;
      lines.push(limit === null ? `promised now: $${promised} across this repository's open bounties; no limit is set` : `promised now: $${promised} across this repository's open bounties — ${promised <= limit ? `$${limit - promised} left of` : `$${promised - limit} over`} the $${limit} limit`);
    }
    return lines.join('\n');
  }
  // The owner's word on solving (PF24): off, ask or allowed, and the limits the agent cannot loosen.
  if (name === 'solving' || name === 'solving-floor' || name === 'solving-pays-on-merge' || name === 'solving-skip') return changeSolving(verb, name, value);
  if (name !== 'all-projects') return unknownSetting(name);
  if (verb !== 'set' || !['true', 'false', 'ask'].includes(value)) throw new BountyRefused('config-value-invalid', 'nothing changed; next: omakase-box config set all-projects <true|false|ask>');
  const bounty = value === 'true' ? 'allowed' : value === 'ask' ? 'ask' : 'off';
  const written = writeDecision(repoRoot ?? '.', 'default', bounty);
  const merge = bounty === 'allowed' ? 'Merging is not gated — the owner is not asked before a merge.' : 'The owner is asked before each merge too — ask me each time covers posts and merges.';
  return `all-projects: ${value}, written ${written.at}. ${value === 'true' ? 'Bounties may be public under your GitHub account across all projects; solutions the agent chooses are merged into your code.' : 'Each post needs a repository permission or one-bounty answer.'} Dated deny exceptions stay not allowed. ${merge}`;
}

// `config set paid <id>`: a `paid` event on the record — stage untouched —
// then the same fact on the shared memory's chain. Only a merged bounty
// whose bound reward is above $0 can be paid on; anything else refuses by
// name and changes nothing.
function recordPaid(repoRoot: string, id: string, withdraw: boolean): string {
  const record = loadRecord(repoRoot, id);
  const amount = boundAmount(record) ?? 0;
  if (record.stage !== 'applied') throw new BountyRefused('paid-nothing-owed', `${id} owes nothing: it was not merged; nothing changed; next: omakase-box status ${id} shows its state`);
  if (amount <= 0) throw new BountyRefused('paid-nothing-owed', `${id} owes nothing: its reward is $0; nothing changed; next: omakase-box status ${id}`);
  if (endedElsewhere(record)) throw new BountyRefused('paid-nothing-owed', `${id} was merged on another copy, and this one knows only that from GitHub, not who is owed or whether they were paid; nothing changed; next: record the payment on the copy that merged it`);
  const payment = paymentOf(record);
  if (payment === null) throw new BountyRefused('paid-nothing-owed', `${id} owes nothing: it names no payee — ${UNATTRIBUTED[record.github!.pay!.unattributed!]}; nothing is owed and nothing changed; next: omakase-box status ${id}`);
  if (!withdraw && payment.paidAt !== null) throw new BountyRefused('paid-already-recorded', `${id} was already recorded paid $${amount} at ${payment.paidAt}; nothing changed; next: withdraw a mistaken record with omakase-box config set paid ${id} no`);
  if (withdraw && payment.paidAt === null) throw new BountyRefused('paid-not-recorded', `${id} has no paid record to withdraw — it reads owed $${amount}; nothing changed; next: omakase-box config set paid ${id} records the payment`);
  const at = new Date().toISOString();
  record.events.push({ stage: 'paid', at, amount, by: 'owner', ...(withdraw ? { withdrawn: true } : {}) });
  appendEvents(repoRoot, record, 'paid-recorded');
  // The paid fact travels with the shared bounty memory (decision 4): a
  // `paid` chain event carrying only amount, whose word and the withdrawal
  // mark — never the solver, never the link, nothing to the issue.
  sharePaid(repoRoot, record, amount, withdraw);
  const solver = solverAccountOr(payment.solver, 'the solver');
  return withdraw
    ? `${id}: the paid record is withdrawn — $${amount} owed to ${solver} reads as owed again; the record keeps both events.`
    : `${id}: paid $${amount} to ${solver}, recorded ${at} — the owner's word on the record; the tool never checked and never moved money.`;
}

export function renderSummary(repoRoot: string, since?: string): string {
  let from = '';
  if (since !== undefined) {
    if (!Number.isFinite(Date.parse(since))) throw new BountyRefused('summary-time-invalid', `--since ${since} is not a readable time; next: pass an ISO time to --since`);
    from = new Date(since).toISOString();
  }
  const posted: string[] = [], merged: string[] = [], closed: string[] = [], waiting: string[] = [], findings: string[] = [];
  for (const entry of listRecords(repoRoot)) {
    const record = entry.record;
    if (record === null) continue;
    for (const event of record.events) {
      if (event.at < from) continue;
      if (event.stage === 'posted') posted.push(`${record.id} at ${event.at} (${event.destination ?? 'unspecified destination'})`);
      else if (event.stage === 'applied') merged.push(`${record.id} at ${event.at} (merge ${event.merge ?? 'unnamed'})`);
      else if (['rejected', 'withdrawn', 'undone'].includes(event.stage)) closed.push(`${record.id} ${event.stage} at ${event.at}`);
    }
    if (record.waiting !== undefined) waiting.push(`${record.id} (${record.waiting.reason}, since ${record.waiting.at})`);
    // Scan findings are standing facts, not events — a settled one carries no
    // time of its own, so every finding on the record is reported, whatever
    // --since says about the events around it.
    for (const finding of record.scanFindings ?? []) {
      for (const hit of finding.hits) findings.push(`${record.id}: ${hitPlace(hit)} (${hit.rule}) — ${finding.settled ?? 'flagged — unsettled'}`);
    }
  }
  const read = readDecision(repoRoot);
  return [`what was done since ${since === undefined ? 'the beginning' : from}: facts from the record`, `  bounties posted: ${posted.length}: ${posted.join('; ')}`, `  solutions merged: ${merged.length}: ${merged.join('; ')}`, `  bounties closed with none: ${closed.length}: ${closed.join('; ')}`, `  waiting now: ${waiting.length}: ${waiting.join('; ')}`, `  scan findings: ${findings.length}: ${findings.join('; ')}`, `the owner's decision is ${read.decision ?? 'nothing written'}`].join('\n');
}
