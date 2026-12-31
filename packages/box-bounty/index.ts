import { asOneCommand } from './git.js';
import { forgetRecord, locked } from './keep.js';
export { asWholeRun } from './git.js';
import { checkedSolution as checkedSolutionCommand,listGitHubAnswers as listGitHubAnswersCommand } from './collect.js';
import { takeBounty as takeBountyCommand } from './take.js';
import { postBounty as postBountyCommand } from './post.js';
import { editBounty as editBountyCommand } from './edit.js';
import { tellChanged } from './board.js';
import { acceptBounty as acceptBountyCommand, closeBounty as closeBountyCommand } from './close.js';
import { renderStatus as renderStatusCommand } from './render.js';
import { lookBounty as lookBountyCommand } from './look.js';
import { statusDocument as statusDocumentCommand } from './json.js';

// Each command the package offers is one command to Git's pins: the names of
// configured filters and merge drivers are read once per repository path for
// its length and forgotten when it returns (see asOneCommand in git.ts).
const command = <A extends unknown[], R>(run: (...args: A) => R) => (...args: A): R => asOneCommand(() => run(...args));
// A command that changes a bounty holds its lock: a second one on the same bounty refuses at once.
const holding = <A extends [string, string, ...unknown[]], R>(run: (...args: A) => R) => (...args: A): R => locked(args[0], args[1], () => run(...args));
// The collection primitives are library internals, not commands: `look`
// runs them through its target, and tests and the GitHub fixture use
// them to stand a solver's answer where the real network would.
export const checkedSolution = command(checkedSolutionCommand);
export const listGitHubAnswers = command(listGitHubAnswersCommand);
export const postBounty = command(postBountyCommand);
// The website is told last, outside the bounty's lock: it may take its time.
export const closeBounty = command((root: string, id: string) => {
  const result = holding(closeBountyCommand)(root, id);
  tellChanged(id);
  return result;
});
export const editBounty = command((root: string, id: string, taskPath: string) => {
  const result = holding(editBountyCommand)(root, id, taskPath);
  if (result.outcome === 'changed') tellChanged(id);
  return result;
});
export { editLine } from './edit.js';
export type { EditResult } from './edit.js';
export const acceptBounty = command(holding(acceptBountyCommand));
export { mergeMeaningLine, standingAccept } from './accept.js';
export const renderStatus = command(renderStatusCommand);
export const lookBounty = command(lookBountyCommand);
// `take` reads who is signed in, so it too forgets what an earlier command of the process read.
export const takeBounty = command(takeBountyCommand);
// The --json documents (BT19): same reads the text views make, so the same
// pin-window treatment. `lookDocument` is a pure map of the LookResult —
// no reads — and rides unwrapped.
export const statusDocument = command(statusDocumentCommand);
export { acceptDocument, closeDocument, editDocument, lookDocument, lookTaskDocument, postDocument, refusalDocument, splitNext, submitDocument, takeDocument, textDocument } from './json.js';
export type { StatusDocumentOptions } from './json.js';
export type { LookResult } from './look.js';
export { LOOK_BYTES_MAX, LOOK_DIFF_LIMIT } from './look.js';
export { escapeControls, quoteForeign, showPath } from './notice.js';
// The reading boundary (BT43): the one renderer for a stranger's text.
export { blockFooter, blockHeader, LOOK_FOREIGN_FIELDS, solverAccount, solverBlock, solverLine, SOLVER_WORDS, STATUS_FOREIGN_FIELDS, conflictLine } from './untrusted.js';
export type { ForeignField, ForeignSource } from './untrusted.js';
export type { GitHubPublication } from './gh.js';
export { notIncludedLine } from './publish-plan.js';
export type { GitHubPlan } from './publish-plan.js';
export { BountyUsage, parseOptions, commandHelp, BOUNTY_COMMANDS, UNKNOWN_USAGE } from './args.js';
export type { ParsedOptions } from './args.js';
export { alreadyOpenLines, deriveTitle, resolveRepoRoot, TITLE_LIMIT, toolVersion } from './post.js';
export type { OpenBounty, PostOptions, PostResult } from './post.js';
export { BountyRefused } from './errors.js';
export { GitFailed, git, gitOutcome, ownerGit, ownerGitOutcome } from './git.js';
export { ProgramLaunchUnsupported, ProgramUnavailable, resolveProgram } from './program.js';
export type { ResolvedProgram } from './program.js';
export { NOTHING_RUN } from './notice.js';
export { isOpenStage, listRecords, loadRecord, openRecords, saveRecord, refName } from './record.js';
export { dropStored, forgetRecords as closeStores, recordExists, recordIds, readStored, storedRaw } from './keep.js';
export { forgetRecord };
export { bountyFolder } from './bounty-file.js';
export { ENDED_OVERVIEW_LIMIT, renderHelp } from './render.js';
export { boundAmount } from './format.js';
export type { Acceptance, BountyRecord, BountyStage, ListedBounty } from './record.js';
export type { AcceptResult, CloseResult } from './close.js';
export { actingOn, chooseRepository, githubRemotes, repositoryAddress, repositoryIdentity, requireRepository } from './repository.js';
export type { RemoteCandidate, RepositoryChoice } from './repository.js';
export { readGitPinsOncePerProcess } from './git.js';
export { INSTALL_PACKAGE, SKILL_MARKER, SKILL_TEXT } from './wording.js';
export { rebuildOpen } from './rebuild.js';
export { setMergeNoticeListener } from './notice.js';
export { BOARD_DEFAULT, boardAddress, boardFact, boardLine, payLine, readBoardFacts, readBountyFact } from './board.js';
export type { BoardFact } from './board.js';
export { runSetup, runSetupCommand, runSetupRemove, SETUP_USAGE } from './setup.js';
export { discover, DISCOVER_PAGE, discoverDocument, readTask, renderDiscover, renderTask } from './solving.js';
export type { BountyTask, DiscoveredBounty, DiscoverResult } from './solving.js';
export { loadTaken } from './take.js';
export { attemptStatus, submittedStatus, submitTaken, submitTakenResult, takenOverview } from './attempt.js';
export type { Taken, TakeResult } from './take.js';
export { paymentLine } from './pay.js';
export { paymentOf } from './board.js';
export { GIT_LEAST } from './git.js';
export { GH_LEAST } from './gh.js';
export { metaGet, metaSet } from './board.js';
