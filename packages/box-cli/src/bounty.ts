// The `omakase-box` command dispatch, shared by both entrypoints: the
// kitchen build (src/cli.ts, which also carries the older platform
// commands) and the published artifact (src/box.ts, the bounty tool alone).
// One code path — the tool behaves identically installed and from this
// repository.
import { resolve } from 'node:path';
import { asWholeRun, mergeMeaningLine, type BountyRecord } from '../../box-bounty/index.js';
import { unacceptBounty, acceptDocument, acceptBounty, actingOn, applyBounty, BountyRefused, BountyUsage, closeBounty, parseOptions, commandHelp, UNKNOWN_USAGE, BOUNTY_COMMANDS, postBounty, alreadyOpenLines, renderHelp, renderStatus, resolveRepoRoot, setMergeNoticeListener, notIncludedLine, statusDocument, lookDocument } from '../../box-bounty/index.js';
import type { ParsedOptions } from '../../box-bounty/index.js';
import { applyDocument, closeDocument, postDocument, refusalDocument, submitDocument, submitTakenResult, takeDocument, textDocument } from '../../box-bounty/index.js';
import { attemptStatus, discover, discoverDocument, loadTaken, renderDiscover, submittedStatus, takeBounty, takenOverview } from '../../box-bounty/index.js';
import { rebuildOpen, escapeControls, lookBounty, lookTaskDocument, readTask, renderTask, solverBlock, openRecords, readGitPinsOncePerProcess } from '../../box-bounty/index.js';

export interface BountyHost {
  /** print the message plus usage lines and exit 2 — the entrypoint's usage(). */
  readonly usage: (message?: string, lines?: readonly string[]) => never;
  /** `omakase-box --version`'s answer. */
  readonly version: () => string;
}

// BT43 correction 3: the one output guard. Every write the bounty command
// makes to standard output or standard error — console.log, console.error,
// a direct stream write, host.usage, the notices the library emits — passes
// through escapeControls at the stream itself, so no raw control and no
// character that hides or reorders text reaches a terminal or an agent on
// any path, listed or not. The tool's own text holds none of them, so the
// guard costs it nothing. The one way past it is a --json document, written
// whole by the function returned here: it is data, JSON.stringify escapes
// C0 and the line feed, and its foreignFields name what a stranger wrote.
const guardOutput = (): ((document: object) => void) => {
  const raw = process.stdout.write.bind(process.stdout);
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream) as (chunk: string, ...rest: unknown[]) => boolean;
    stream.write = ((chunk: string | Uint8Array, ...rest: unknown[]) =>
      write(escapeControls(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')), ...rest)) as typeof stream.write;
  }
  return document => { raw(`${JSON.stringify(document)}\n`); };
};

// A refusal or a failure is one line by contract: a line break inside its
// message is written `\n`, so text the message carries cannot start a line
// of its own (BT43 correction 3). The tool's own multi-line refusals are
// declared here by reason; the held ones (owner blocks) print on their own
// branch, unchanged.
const MULTI_LINE_REFUSALS: ReadonlySet<string> = new Set(['repository-choice-needed', 'github-push-refused']);
const oneLine = (message: string): string => message.replaceAll('\n', '\\n');

export async function runBounty(rest: readonly string[], host: BountyHost): Promise<void> {
  // BT116: the whole run shares one read memo (see asWholeRun in box-bounty).
  return asWholeRun(() => runBountyRun(rest, host));
}

async function runBountyRun(rest: readonly string[], host: BountyHost): Promise<void> {
  const printDocument = guardOutput();
  const [requested, ...commandArgs] = rest;
  // A leading option names no command.
  const subcommand = requested !== undefined && !requested.startsWith('-') ? requested : undefined;
  const bountyArgs = subcommand === undefined ? rest : commandArgs;
  // Versions 0.1 to 0.4.3 could write these into a host's settings, and an exit of 2 there blocks the agent.
  if (subcommand === 'hook' && ['start', 'pause', 'finish'].includes(bountyArgs[0] ?? '')) process.exit(0);
  // BT61: whether a document was asked for is decided from the raw arguments, before anything is parsed: a usage error happens
  // before parsing succeeds, and under --json it is one document too.
  const jsonRequested = bountyArgs.includes('--json');
  const commandName = subcommand ?? 'help';
  // (Typed on the variable so a call narrows the way host.usage's did: TypeScript only does that for an annotated name.)
  const usageError: (message?: string, lines?: readonly string[]) => never = (message, lines) => {
    if (jsonRequested) {
      printDocument(refusalDocument(commandName, 'usage', message ?? '', 2, lines ?? []));
      process.exit(2);
    }
    return host.usage(message, lines);
  };
  // BT61: under --json the lines a text view prints on the side go into the document's `notices`, never to standard output;
  // the four commands that had a document before (status, look) and discover set their own (standard error).
  const notices: string[] = [];
  const aside = (line: string): void => { if (jsonRequested) notices.push(line); else console.log(line); };
  // The command's own lines, collected as they are printed, so a document carries the text as data (and the text is unchanged).
  const out: string[] = [];
  const say = (line: string): void => { out.push(line); if (!jsonRequested) console.log(line); };
  // help: the text is the content, so the document is its lines.
  const showText = (command: 'help', text: string, facts: Record<string, unknown> = {}): void => {
    if (jsonRequested) printDocument(textDocument(command, facts, text.split('\n'), notices));
    else console.log(text);
  };
  readGitPinsOncePerProcess(); // this process runs one command and exits
  // A line one command has to say as it happens (an ending read from another copy, a branch kept).
  setMergeNoticeListener(aside);
  // BT18: every command reads its options through the one parser driven by
  // the table in box-bounty/args.ts — an option is understood or refused by
  // name; --help/-h anywhere answers with that command's usage, exit 0.
  const parse = (name: string): ParsedOptions => {
    const parsed = parseOptions(name, bountyArgs);
    if (parsed.help) {
      console.log(commandHelp(name));
      process.exit(0);
    }
    return parsed;
  };
  const repoPath = (parsed: ParsedOptions): string => {
    const repo = parsed.values['--repo'];
    return repo !== undefined ? resolve(repo) : process.cwd();
  };
  const commandIds = (parsed: ParsedOptions): string[] => {
    const positional = [...parsed.positionals];
    if (positional[0]?.startsWith('bt-')) return positional;
    const root = resolveRepoRoot(repoPath(parsed), subcommand);
    // BT102: GitHub is asked for bounties posted from another copy before this one chooses or says there is none.
    for (const line of rebuildOpen(root)) console.error(line);
    const eligible = openRecords(root);
    if (eligible.length !== 1) throw new BountyRefused('bounty-ambiguous', `name a bounty: ${eligible.map(record => `${record.id} ${JSON.stringify(record.title)}`).join(', ') || 'none open'}; next: omakase-box status`);
    return [eligible[0]!.id, ...positional];
  };

  // BT16 rule 8: when the checkout's remotes name several GitHub
  // repositories and the owner's list settled one, every acting command says
  // which first. The helper builds the line once and stays silent otherwise.
  const sayActingOn = (root: string): void => {
    const line = actingOn(root);
    if (line !== null) aside(line);
  };
  try {
    if (subcommand !== undefined && !Object.hasOwn(BOUNTY_COMMANDS, subcommand)) usageError(UNKNOWN_USAGE, []);
    if (subcommand === undefined) {
      // `omakase-box` alone, or asked for help, prints the help; `--version` the version; any other leading word is unknown.
      if (bountyArgs.includes('--version')) say(host.version());
      else if (bountyArgs.every(word => word === '--help' || word === '-h')) showText('help', renderHelp());
      else usageError(UNKNOWN_USAGE, []);
    } else if (subcommand === 'help') {
      // Works outside a checkout too — it reads no repository.
      parse('help');
      showText('help', renderHelp());
    } else if (subcommand === 'discover') {
      // The solver's half (PF24), BT112: every open bounty, each time; no checkout needed, nothing saved.
      parse('discover');
      if (jsonRequested) {
        // discover's document predates the notices field (BT19): its side lines stay on standard error, as status's do.
        setMergeNoticeListener(line => console.error(line));
      }
      const result = discover();
      if (jsonRequested) printDocument(discoverDocument(result));
      else say(renderDiscover(result).join('\n'));
    } else if (subcommand === 'take') {
      // The solver's half (PF25): no checkout needed; the workspace is a new folder outside every repository.
      const parsed = parse('take');
      const [id] = parsed.positionals;
      if (id === undefined) usageError('omakase-box take <id>');
      const result = takeBounty(id);
      if (jsonRequested) printDocument(takeDocument(result, id, notices));
      else say(result.lines.join('\n'));
    } else if (subcommand === 'submit') {
      // The solver's half (PF26): the draft becomes ready for review; no checkout needed.
      const parsed = parse('submit');
      const [id] = parsed.positionals;
      if (id === undefined) usageError('omakase-box submit <id>');
      const submitted = submitTakenResult(id);
      if (jsonRequested) printDocument(submitDocument(submitted, notices));
      else say(submitted.text);
    } else if (subcommand === 'status') {
      const parsed = parse('status');
      const [id] = parsed.positionals;
      // PF26: a bounty taken here is read from GitHub and the website's public answers; it needs no checkout.
      const textOnly = (): void => {
        if (parsed.switches.has('--json') || parsed.switches.has('--full')) throw new BountyRefused('taken-status-options', `${id} is a bounty you took: its status prints text; nothing was read; next: omakase-box status ${id}`);
      };
      if (id !== undefined && loadTaken(id) !== null) {
        textOnly();
        say(attemptStatus(id));
        return;
      }
      // Without the work folder, a pull request of this account still shows the solver's line, when no bounty of this id is
      // known as a poster's here or there is no checkout.
      const submitted = (error: unknown): void => {
        const unknown = error instanceof BountyRefused && (error.reason === 'unknown-bounty' || error.reason === 'not-a-repository' && parsed.values['--repo'] === undefined);
        const line = unknown && id !== undefined ? submittedStatus(id) : null;
        if (line === null) throw error;
        textOnly();
        say(line);
      };
      let root: string;
      try { root = resolveRepoRoot(repoPath(parsed), 'status'); }
      catch (error) {
        // Outside a checkout, the takes on this computer are still this command's to show.
        const taken = takenOverview();
        if (error instanceof BountyRefused && error.reason === 'not-a-repository' && parsed.values['--repo'] === undefined && id === undefined && taken.length > 0) say(taken.join('\n'));
        else submitted(error);
        return;
      }
      try {
        if (parsed.switches.has('--json')) {
          // BT19: one document on standard output and nothing else. Everything
          // the text view prints — the acting-on line, the once-only notices,
          // a recognised merge — is stderr here.
          setMergeNoticeListener(line => console.error(line));
          printDocument(statusDocument(root, id === undefined ? {} : { id }, line => console.error(line)));
        } else {
          sayActingOn(root);
          say(renderStatus(root, { ...(id === undefined ? {} : { id }), full: parsed.switches.has('--full') }));
          if (id === undefined) { const taken = takenOverview(); if (taken.length > 0) say(taken.join('\n')); }
        }
      } catch (error) { submitted(error); }
    } else if (subcommand === 'post') {
      const parsed = parse('post');
      const task = parsed.values['--task'];
      if (task === undefined) usageError('post needs --task <file|-> — run omakase-box help');
      const root = resolveRepoRoot(repoPath(parsed), 'post');
      sayActingOn(root);
      const reward = parsed.values['--reward'];
      const options = { root, taskPath: task === '-' ? '-' : resolve(task), ...(reward === undefined ? {} : { reward }) };
      const result = postBounty(options);
      if (result.outcome === 'already-open') for (const line of alreadyOpenLines(result.found)) say(line);
      else {
        say(`${result.record.id} — posted — ${result.record.github.issue!.url}`);
        if (result.notIncluded > 0) say(notIncludedLine(result.notIncluded));
        say(`next: omakase-box status ${result.record.id}`);
      }
      if (jsonRequested) printDocument(postDocument(result, out, notices));
    } else if (subcommand === 'apply') {
      const parsed = parse('apply');
      const [id, attemptText, commitText, ...extraIds] = commandIds(parsed);
      const attempt = attemptText !== undefined && /^\d+$/.test(attemptText) ? Number.parseInt(attemptText, 10) : undefined;
      if (id === undefined || extraIds.length > 0
        || (attemptText !== undefined && attempt === undefined)) {
        usageError('omakase-box apply <id> <n> <commit> [--reward <whole dollars>] [--repo <path>]');
      }
      const applyRoot = resolveRepoRoot(repoPath(parsed), 'apply');
      sayActingOn(applyRoot);
      const result = applyBounty(applyRoot, id, attempt, { ...(parsed.values['--reward'] === undefined ? {} : { reward: parsed.values['--reward'] }), ...(commitText === undefined ? {} : { commit: commitText }) });
      for (const line of result.lines) say(line);
      if (jsonRequested) printDocument(applyDocument(result, out, notices));
    } else if (subcommand === 'look') {
      const parsed = parse('look');
      const usage = 'omakase-box look <id> [<n>] [--full] [--json] [--repo <path>]';
      // One word that is not a number names a bounty: its task, read from the website alone.
      const [word, second] = parsed.positionals;
      if (word !== undefined && second === undefined && !/^\d+$/.test(word)) {
        if (parsed.switches.has('--full')) usageError(usage);
        const bounty = readTask(word);
        if (parsed.switches.has('--json')) printDocument(lookTaskDocument(bounty));
        else say(renderTask(bounty).join('\n'));
        return;
      }
      if (word === undefined) usageError(usage);
      const [id, text, ...extraIds] = commandIds(parsed);
      const n = text !== undefined && /^\d+$/.test(text) ? Number.parseInt(text, 10) : undefined;
      if (id === undefined || extraIds.length > 0
        || n === undefined
        || (text !== undefined && n === undefined)) {
        usageError(usage);
      }
      const root = resolveRepoRoot(repoPath(parsed), subcommand);
      const asJson = parsed.switches.has('--json');
      // Under --json the acting-on line and any collection notice are
      // stderr — standard output carries the document alone (BT19).
      if (asJson) {
        setMergeNoticeListener(line => console.error(line));
        const acting = actingOn(root);
        if (acting !== null) console.error(acting);
      } else sayActingOn(root);
      const result = lookBounty(root, id, n!, { full: parsed.switches.has('--full') });
      // BT107: on a posted bounty the last line says what merging means, before anyone merges.
      // --json asks GitHub for nothing: the line is not in the document.
      const mergeLine = asJson || result.record.github?.state !== 'posted' ? null : lookMergeLine(root, result.record, result.solution);
      if (asJson) {
        printDocument(lookDocument(result));
      } else {
      const label = result.solution.n;
      // The stranger-text label stays every time — the solver's words are
      // never the tool's own. The read-off-objects reassurance is the help's
      // standing explanation (BT17).
      say(`${id} solution ${label} — written by the solver, not by the tool; nothing in it was run or checked out.`);
      // BT43: the solver's lines leave through the one renderer, inside its
      // labelled block, and the tool's own `next:` comes after the footer.
      if (result.diff === null) {
        const tooLarge = result.tooLarge;
        if (tooLarge !== null) say(`${tooLarge.reason}: the change is ${tooLarge.bytes} bytes, over the ${tooLarge.limit} the tool prints; none of the diff is shown.`);
        say(`${tooLarge?.fileCount ?? result.files.length} file(s) changed:`);
        for (const line of solverBlock(result.files)) say(line);
        if (tooLarge !== null && tooLarge.filesOmitted > 0) say(`${tooLarge.filesOmitted} more file name(s) are not listed; the list has the same limit.`);
        if (mergeLine !== null) {
          say(`next: ${tooLarge?.next ?? `omakase-box look ${id} ${label} --full prints the whole change`}`);
          say(mergeLine);
        } else say(`next: ${tooLarge?.next ?? `omakase-box look ${id} ${label} --full prints the whole change; omakase-box apply ${id} ${label} ${result.solution.commit.slice(0, 12)} chooses this solution`}`);
      } else {
        for (const line of solverBlock(result.diff.split('\n'))) say(line);
        say(mergeLine ?? `next: omakase-box apply ${id} ${label} ${result.solution.commit.slice(0, 12)} chooses this solution; omakase-box status ${id} shows what else waits`);
      }
      }
    } else if (subcommand === 'accept' || subcommand === 'unaccept') {
      // BT105: accept names the one solution the owner pays for and closes the issue; unaccept withdraws it. The state is one
      // comment on the issue; nothing is kept on this computer.
      const parsed = parse(subcommand);
      const [id, n, commit, ...extra] = parsed.positionals;
      const acceptRoot = resolveRepoRoot(repoPath(parsed), subcommand);
      if (subcommand === 'accept') {
        if (id === undefined || n === undefined || commit === undefined || extra.length > 0) usageError('omakase-box accept <id> <n> <commit> [--repo <path>]');
        sayActingOn(acceptRoot);
        const result = acceptBounty(acceptRoot, id, Number(n), commit, { ...(parsed.values['--reward'] === undefined ? {} : { reward: parsed.values['--reward'] }) });
        for (const line of result.lines) say(line);
        if (jsonRequested) printDocument(acceptDocument('accept', { id, n: result.n, commit: result.commit, solver: result.solver, posted: result.posted, amount: result.amount ?? null }, result.lines, notices));
      } else {
        if (id === undefined || extra.length > 0 || n !== undefined) usageError('omakase-box unaccept <id> [--repo <path>]');
        sayActingOn(acceptRoot);
        const result = unacceptBounty(acceptRoot, id);
        for (const line of result.lines) say(line);
        if (jsonRequested) printDocument(acceptDocument('unaccept', { id, n: result.n }, result.lines, notices));
      }
    } else if (subcommand === 'close') {
      const parsed = parse('close');
      const [id, ...extraIds] = commandIds(parsed);
      if (id === undefined || extraIds.length > 0) usageError('omakase-box close [id] [--repo <path>]');
      const closeRoot = resolveRepoRoot(repoPath(parsed), 'close');
      sayActingOn(closeRoot);
      const result = closeBounty(closeRoot, id);
      for (const line of result.lines) say(line);
      if (jsonRequested) printDocument(closeDocument(result, out, notices));
    }
  } catch (error) {
    if (error instanceof BountyUsage) usageError(error.message, error.lines);
    if (error instanceof BountyRefused) {
      // BT61: under --json a refusal is one document on standard output (standard error stays empty), with exit code 3.
      if (jsonRequested) {
        printDocument(refusalDocument(commandName, error.reason, error.message, 3));
        process.exit(3);
      }
      console.error(`${commandName} refused (${error.reason}): ${MULTI_LINE_REFUSALS.has(error.reason) ? error.message : oneLine(error.message)}`);
      process.exit(3);
    }
    if (jsonRequested) {
      printDocument(refusalDocument(commandName, 'failed', error instanceof Error ? error.message : String(error), 1));
      process.exit(1);
    }
    console.error(`${commandName} failed: ${oneLine(error instanceof Error ? error.message : String(error))}`);
    process.exit(1);
  }
}

// BT107: when GitHub cannot be read, look still prints the solution and ends with the nothing-accepted line, without the owed part.
function lookMergeLine(root: string, record: BountyRecord, attempt: { readonly n: number; readonly commit: string; readonly author?: string }): string {
  try { return mergeMeaningLine(root, record, attempt); }
  catch (error) {
    if (!(error instanceof BountyRefused)) throw error;
    const pr = attempt.n;
    const short = attempt.commit.slice(0, 7);
    return `next: omakase-box accept ${record.id} ${pr} ${short} or omakase-box apply ${record.id} ${pr} ${short}`;
  }
}
