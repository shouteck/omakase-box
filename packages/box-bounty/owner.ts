import { syncBeforeAction } from './adopt.js';
import { BountyRefused } from './errors.js';
import { postBounty } from './commands.js';
import { listRecords, loadRecord, openRecords, appendEvents, retiredRoute, trackedRecordFiles } from './record.js';
import { wholeDollars } from './money.js';
import { attemptsOf } from './record.js';
import { applyBounty } from './answer.js';
import { gitOutcome } from './git.js';
import { loadSettings, loadState, localFirstMergeLine, markSaid, repoReward, repositoryIdentity, requireRepository, rewardNoticeLine, saidAlready, saidOnce, saveState, settingsFile, unknownSetting, writeMoney } from './settings.js';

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

// BT106: the permission words are gone. Nothing asks permission, so `allow` and `deny` are refused by name, except that
// `allow <id>` still answers a bounty waiting to be taken (PF25: solving keeps its own yes, until its step).
export function allowRemoved(name: string | undefined): string {
  if (name?.startsWith('bt-') && loadTaken(name)?.stage === 'waiting') return approveTake(name);
  throw new BountyRefused('command-removed', 'omakase-box allow was removed; nothing asks permission now. next: omakase-box config set reward <whole dollars> <owner>/<repository> sets a usual reward');
}

// Bare `config` is the working surface (BT14, BT106): the settings in force — the usual reward of each repository, the publish
// lists, the board, instructions, solving and the file they are in. Explanations and history live under `config --full`.
export function renderConfig(repoRoot: string | null, options?: { readonly full?: boolean }): string {
  const full = options?.full === true;
  const settings = loadSettings();
  const lines = [`the owner's settings: ${settingsFile()}`];
  if (repoRoot !== null) {
    const reward = repoReward(repoRoot).amount;
    lines.push(`usual reward here: $${reward}; change: omakase-box config set reward <whole dollars>`);
  }
  for (const [key, entry] of Object.entries(settings.repositories)) {
    lines.push(`  ${key}: usual reward $${entry.reward?.amount ?? 0}; change: omakase-box config set reward <whole dollars> ${key}`);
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
    // Whether the records are committed is a fact needing attention (BT28): tracked records publish owner-only context. Said
    // once per checkout (BT37); --full always states the fact. trackedRecordFiles answers untracked with no Git process.
    const tracked = trackedRecordFiles(repoRoot);
    if (tracked.length > 0) {
      if (full || saidOnce(repoRoot, 'records-tracked')) lines.push(`records: ${tracked.length} file(s) in .box/bounties/ are tracked in Git — bounty records hold owner-only context (why, saved job, local path, scan findings) that pushing to a public remote publishes; untrack with git rm --cached on those files`);
    }
    else if (full) lines.push('legacy record files: none in .box/bounties/ are tracked in Git (local to this checkout)');
  }
  // A board the tool calls is always said; only "off, and nobody chose it" stays off the bare surface.
  const board = boardAddress();
  if (full || board !== '' || settings.board !== undefined) lines.push(`board: ${board === '' ? 'off — the tool makes no call to it' : `${board} — ${BOARD_SENDS}`}; change: omakase-box config set board <address>, or "" for off`);
  // Pay on merge is the one step only the owner's signed-in page takes, as the board says it (PF20).
  if (board !== '') lines.push(...payOnMergeLines(Object.keys(settings.repositories)));
  lines.push(...solvingLines(full));
  if (!full) lines.push('every setting and the commands that change it: omakase-box config --full');
  const rewardNotice = rewardNoticeLine();
  if (rewardNotice !== null) lines.push(rewardNotice);
  const toolState = loadState();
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
  if (name === 'reward') {
    if (verb !== 'set') throw new BountyRefused('config-value-invalid', 'nothing changed; next: omakase-box config set reward <whole dollars> [owner/name]');
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new BountyRefused('reward-amount-invalid', `"${value}" is not a whole dollar amount at or above 0; nothing changed; next: pass a whole dollar amount at or above 0`);
    const amount = Number(value);
    // The usual reward is a fact of one repository: the checkout this runs in, or the repository named after the amount. An
    // entry is created when it has none (BT106): no allow comes first.
    const address = target === undefined
      ? (repoRoot === null ? null : requireRepository(repoRoot))
      : repositoryAddress(target);
    if (address === null) throw new BountyRefused('repository-address-invalid', `config set reward needs a repository; nothing changed; next: run it inside a checkout with one GitHub address or name one — omakase-box config set reward ${value} <owner/name>`);
    // The first amount above 0 is the moment the tool says in plain words
    // what a reward is — once ever, recorded so it is never repeated.
    const firstNaming = amount > 0 && loadState().rewardPromiseSaid === undefined;
    const written = writeMoney(address, { reward: amount });
    if (firstNaming) saveState({ ...loadState(), rewardPromiseSaid: written.at });
    const lines: string[] = [`${address} usual reward: $${amount}, written ${written.at} to ${settingsFile()} — each bounty posted on ${address} that names no reward of its own states it; other repositories are unchanged.`];
    if (firstNaming) lines.push('A bounty reward is a promise, made in your name, that you pay — the tool never moves money.');
    // Bounties already out keep the amount they were posted with — a change
    // here is for later bounties only, and the tool says so while any are
    // open. Only this checkout's records can be counted.
    const open = repoRoot !== null && repositoryIdentity(repoRoot) === address ? openRecords(repoRoot) : [];
    const posted = open.filter(record => record.github !== undefined || record.githubApproval !== undefined).length;
    if (posted > 0) lines.push(`${posted} open ${posted === 1 ? 'bounty keeps' : 'bounties keep'} the amount each was posted with — this changes later bounties only.`);
    else lines.push('a bounty keeps the amount it was posted with — this changes later bounties only.');
    return lines.join('\n');
  }
  // The owner's word on solving (PF24): off, ask or allowed, and the limits the agent cannot loosen.
  if (name === 'solving' || name === 'solving-floor' || name === 'solving-pays-on-merge' || name === 'solving-skip') return changeSolving(verb, name, value);
  return unknownSetting(name);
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
  const posted: string[] = [], merged: string[] = [], closed: string[] = [], findings: string[] = [];
  for (const entry of listRecords(repoRoot)) {
    const record = entry.record;
    if (record === null) continue;
    for (const event of record.events) {
      if (event.at < from) continue;
      if (event.stage === 'posted') posted.push(`${record.id} at ${event.at} (${event.destination ?? 'unspecified destination'})`);
      else if (event.stage === 'applied') merged.push(`${record.id} at ${event.at} (merge ${event.merge ?? 'unnamed'})`);
      else if (['rejected', 'withdrawn', 'undone'].includes(event.stage)) closed.push(`${record.id} ${event.stage} at ${event.at}`);
    }
    // Scan findings are standing facts, not events — a settled one carries no
    // time of its own, so every finding on the record is reported, whatever
    // --since says about the events around it.
    for (const finding of record.scanFindings ?? []) {
      for (const hit of finding.hits) findings.push(`${record.id}: ${hitPlace(hit)} (${hit.rule}) — ${finding.settled ?? 'flagged — unsettled'}`);
    }
  }
  return [`what was done since ${since === undefined ? 'the beginning' : from}: facts from the record`, `  bounties posted: ${posted.length}: ${posted.join('; ')}`, `  solutions merged: ${merged.length}: ${merged.join('; ')}`, `  bounties closed with none: ${closed.length}: ${closed.join('; ')}`, `  scan findings: ${findings.length}: ${findings.join('; ')}`, ].join('\n');
}
