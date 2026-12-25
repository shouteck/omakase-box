// Argument parsing for `omakase-box`, pure and testable (BT18).
//
// One table — BOUNTY_COMMANDS — is every option each command accepts: an
// option is either listed there and understood, or refused by name. One
// function — parseOptions — applies the same rules to every command:
//
//   1. --help or -h where an option name or a positional is expected: the
//      command prints its usage and does nothing else (parseOptions returns
//      { help: true }). The word after an option that takes a value is that
//      value, whatever it looks like — `close --reason -h` records `-h` as
//      the reason, as git and gh do (BT26).
//   2. --name=value is read exactly as --name value; a switch given a value
//      is a usage error ("--full takes no value").
//   3. The named refusals run before the unknown-option rule: retired,
//      removed and money spellings each keep their own reason.
//   4. --json is an ordinary option: every command but the bare overview
//      takes it (BT61 added the rest to BT19's status, look and config),
//      and the name json-not-supported is retired.
//   5. Any other option is a usage error naming it and the command.
//   6. An option that takes a value, given none, is a usage error — none
//      means the line ends or the next word is another option the command
//      lists; every other word is the value, dashes and all.
//   7. An option given twice is a usage error — --include is the only
//      repeatable one.
//   8. More positionals than the command takes is a usage error naming the
//      extra word.
//   9. "-" alone is a positional (standard input), never an option; any
//      other dash word that names nothing is an unknown option.
//
// allow/deny/config keep their authority-arguments refusal (exit 3) where it
// is about values — a repeated option, a missing amount; unknown options
// there are the same usage error as everywhere else.

import { BountyRefused } from './errors.js';
import { PRICING_LINE } from './wording.js';

export class BountyUsage extends Error {
  /** The usage lines printed after the message; undefined means the whole list. */
  readonly lines?: readonly string[];
  constructor(message: string, lines?: readonly string[]) {
    super(message);
    this.name = 'BountyUsage';
    if (lines !== undefined) this.lines = lines;
  }
}

// Said once on the help screen — the parser keeps it true. (No removed
// command's name may appear here — the help test forbids them.)
export const OPTIONS_NOTE = '--help works on every command, printing that command\'s usage; --name=value is the same as --name value.';

export interface OptionRule {
  /** How the value shows in usage and help, e.g. '<path>' — value options only. */
  readonly arg?: string;
  /** One line on what it does, printed by --help. */
  readonly help: string;
  /** The option may be repeated (only --include is). */
  readonly repeatable?: boolean;
  /** allow/deny/config word a missing value with this phrase ("a path"). */
  readonly missing?: string;
}

export interface CommandSpec {
  /** 'omakase-box status' — how errors and refusals name the command. */
  readonly label: string;
  /** 'omakase-box status [<id>] ...' — the usage line --help and usage errors print. */
  readonly usage: string;
  /** One line on what the command does — its line from `bounty help`. */
  readonly blurb: string;
  /** One command line a newcomer can copy — printed by --help (BT12). */
  readonly example: string;
  /** Positionals accepted; one more is a usage error naming the word. */
  readonly positionals: number;
  readonly values?: Readonly<Record<string, OptionRule>>;
  readonly switches?: Readonly<Record<string, OptionRule>>;
  /** keep authority-arguments (exit 3) for repeated options and missing values. */
  readonly authority?: boolean;
  /**
   * The named refusals that outrank the unknown-option rule, called per
   * option token before the table lookup; `value` is the `--name=value`
   * part or the next word. Return a refusal, or undefined to keep parsing.
   */
  readonly refused?: (flag: string, value: string | undefined) => BountyRefused | undefined;
}

const REPO: OptionRule = { arg: '<path>', missing: 'a path', help: 'the checkout to work in, instead of the current folder' };
const AMOUNT: OptionRule = { arg: '<whole dollars>', missing: 'a whole dollar amount', help: '' };

// Checks were removed on 11 October 2026: a bounty is the task, the note and
// the code, and nothing a solver wrote is ever run. The old command flags —
// --setup, --check and --guard — are not accepted at all: each is a NAMED
// refusal (`checks-removed`), so an agent reusing an old command line gets a
// reason that says checks were removed, never a silent drop.
const RETIRED_FLAGS: Readonly<Record<string, string>> = { '--note': 'put what you tried in the task file', '--job': 'put the unfinished work and the larger job in --resume', '--preview': 'create a private draft; post --preview shows what would become public' };
const REMOVED_FLAGS = new Set(['--setup', '--check', '--guard']);
// Money is named in one place only (BT11a, BT103): `create --reward` states the reward of the bounty it makes; post takes no
// amount, and every other spelling an agent might try is a named refusal, not a silent drop.
const AMOUNT_FLAGS = new Set(['--reward', '--amount', '--price', '--pay', '--payment', '--limit', '--budget', '--dollars']);
const amountRefusal = (flag: string, command: string): BountyRefused | undefined =>
  AMOUNT_FLAGS.has(flag) && !(command === 'create' && flag === '--reward')
    ? new BountyRefused('reward-agent-set', `${flag} names money; ${command} takes no amount; next: omakase-box create --reward <whole dollars>`)
    : undefined;
const folderRefusal = (flag: string): BountyRefused | undefined =>
  flag === '--from'
    ? new BountyRefused('folder-delivery-retired', 'folder solutions were retired; next: collect a pull request with omakase-box look <id> <number> or omakase-box apply <id> <number>. Nothing changed')
    : undefined;

const BASE_COMMANDS: Readonly<Record<string, CommandSpec>> = {
  overview: {
    label: 'omakase-box', usage: 'omakase-box [--repo <path>]',
    blurb: 'the standing picture — every open bounty, what each waits on, and the next step',
    example: 'omakase-box',
    positionals: 0,
    values: { '--repo': REPO }
  },
  help: {
    label: 'omakase-box help', usage: 'omakase-box help',
    blurb: 'the whole journey on one screen — what each command does and the stage it leaves',
    example: 'omakase-box help',
    positionals: 0
  },
  describe: {
    label: 'omakase-box describe', usage: 'omakase-box describe [--rules] [--solving] [--repo <path>]',
    blurb: 'what the tool does, when it is worth using and when not, plus the facts to choose',
    example: 'omakase-box describe',
    positionals: 0,
    values: { '--repo': REPO },
    switches: { '--rules': { help: "print the block for a project's rules file" }, '--solving': { help: 'the solving half: when taking a bounty is worth it, and how' } }
  },
  create: {
    label: 'omakase-box create', usage: 'omakase-box create --task <file|-> --why "<one line>" [--title "<one line>"] [--resume "<context>"] [--reward <whole dollars>] [--repo <path>]',
    blurb: 'save the task and private context and snapshot the working state → drafted',
    example: 'omakase-box create --task TASK.md --why "beyond what this agent can do"',
    positionals: 0,
    values: {
      '--task': { arg: '<file|->', help: 'the task file written for the solver; "-" reads standard input' },
      '--why': { arg: '"<one line>"', help: 'one line on why the work is handed off' },
      '--title': { arg: '"<one line>"', help: 'the bounty title; derived from the task when omitted' },
      '--resume': { arg: '"<context>"', help: 'private context for unfinished work and the larger job' },
      '--part-of': { arg: '"<job or bounty-id>"', help: 'the job or parent bounty this bounty belongs to — kept on the record and matched by find' },
      '--reward': { ...AMOUNT, help: 'the reward this bounty states, in whole dollars; without it the usual reward is stated' },
      '--repo': REPO
    },
    switches: { '--full': { help: 'print the draft preview' } },
    refused: (flag) => {
      if (RETIRED_FLAGS[flag] !== undefined) return new BountyRefused('create-option-retired', `${flag} was retired. Nothing changed; next: ${RETIRED_FLAGS[flag]}`);
      if (flag === '--out') return new BountyRefused('folder-delivery-retired', 'create writes a local record only; next: post to GitHub with omakase-box post <id>. A private repository cannot be handed off with this tool');
      if (REMOVED_FLAGS.has(flag)) return new BountyRefused('checks-removed', `${flag} names a check — checks were removed on 11 October 2026. A bounty carries no command and the tool runs nothing a solver wrote; next: omakase-box create --task <file> --why "<one line>"`);
      return amountRefusal(flag, 'create');
    }
  },
  status: {
    label: 'omakase-box status', usage: 'omakase-box status [<id>] [--full] [--comments] [--history] [--since <iso>] [--wait [--timeout <seconds>]] [--json] [--repo <path>]',
    blurb: 'every open bounty, the pull requests waiting, the attempts and the next step',
    example: 'omakase-box status bt-a1b2c3d4e5f6 --comments',
    positionals: 1,
    values: {
      '--since': { arg: '<iso>', help: 'also print the summary of what changed since that time' },
      '--timeout': { arg: '<seconds>', help: 'with --wait only: integer seconds, 1..3600 (default 600)' },
      '--repo': REPO
    },
    switches: {
      '--full': { help: 'add history and the full reports' },
      '--comments': { help: 'print comments written by others, marked as theirs' },
      '--history': { help: 'with an id: every local change to the bounty, oldest first, by what changed, never the values' },
      '--wait': { help: 'with an id: wait read-only for an unseen solution, polling every 30 seconds, bounded by --timeout' },
      '--json': { help: 'print one JSON document (schema box-bounty/status@1, or box-bounty/status-wait@1 with --wait) instead of text' }
    }
  },
  post: {
    label: 'omakase-box post', usage: 'omakase-box post [<id>] [--with-changes] [--include <file>] [--preview] [--repo <path>]',
    blurb: 'publishes the GitHub issue and branch → posted — or waits on the owner',
    example: 'omakase-box post bt-a1b2c3d4e5f6 --preview',
    positionals: 1,
    values: {
      '--include': { arg: '<file>', repeatable: true, help: 'publish this untracked file too; once per file' },
      '--to': { arg: 'github', help: 'the destination — github is the only one' },
      '--repo': REPO
    },
    switches: {
      '--with-changes': { help: 'the task needs every uncommitted change to tracked files' },
      '--preview': { help: 'show exactly what becomes public; posts nothing' }
    },
    refused: (flag, value) => {
      if (flag === '--to' && value !== 'github') return new BountyRefused('folder-delivery-retired', 'folder delivery was retired; next: post to GitHub with omakase-box post <id>. A private repository cannot be handed off with this tool');
      return amountRefusal(flag, 'post');
    }
  },
  look: {
    label: 'omakase-box look', usage: 'omakase-box look [<id>] <n> [--full] [--export] [--json] [--repo <path>]',
    blurb: 'collect pull request <n> (or show solution <n> already collected) — its change, written by the solver and marked as theirs',
    example: 'omakase-box look bt-a1b2c3d4e5f6 2',
    positionals: 2,
    values: { '--repo': REPO },
    switches: {
      '--full': { help: 'print the whole change, however large' },
      '--export': { help: 'write the whole change and a manifest under .box/local/solutions/ and print none of it' },
      '--json': { help: 'print one JSON document (schema box-bounty/look@1) instead of text' }
    },
    refused: folderRefusal
  },
  apply: {
    label: 'omakase-box apply', usage: 'omakase-box apply [<id>] [<n>] [--repo <path>]',
    blurb: 'merge a solution onto the current code — collects like look when <n> names a pull request → applied',
    example: 'omakase-box apply bt-a1b2c3d4e5f6 2',
    positionals: 2,
    values: { '--repo': REPO },
    refused: (flag) => folderRefusal(flag)
      ?? (/^--(yes|ok|approve|approved|allow|allowed|owner|force|confirm|answered|permit|accept|asked|skip-ask|no-ask|without-ask|i-asked)/.test(flag)
        ? new BountyRefused('merge-approval-agent', `${flag} tries to mark a merge approved — an agent cannot approve a merge. Nothing changed; next: the owner answers a waiting merge with omakase-box allow <id>`)
        : undefined)
  },
  close: {
    label: 'omakase-box close', usage: 'omakase-box close [<id>] [--reason "<text>"] [--repo <path>]',
    blurb: 'end a bounty with nothing merged → rejected with --reason, withdrawn without',
    example: 'omakase-box close bt-a1b2c3d4e5f6 --reason "solved it myself"',
    positionals: 1,
    values: {
      '--reason': { arg: '"<text>"', help: 'the why, kept on the record' },
      '--repo': REPO
    }
  },
  accept: {
    label: 'omakase-box accept', usage: 'omakase-box accept <id> <n> <commit> [--repo <path>]',
    blurb: 'pay for a solution; merging is separate',
    example: 'omakase-box accept bt-a1b2c3d4e5f6 62 3f2a9c1',
    positionals: 3,
    values: { '--repo': REPO }
  },
  unaccept: {
    label: 'omakase-box unaccept', usage: 'omakase-box unaccept <id> [--repo <path>]',
    blurb: 'withdraw the accepted solution until payment starts',
    example: 'omakase-box unaccept bt-a1b2c3d4e5f6',
    positionals: 1,
    values: { '--repo': REPO }
  },
  allow: {
    label: 'omakase-box allow', usage: 'omakase-box allow [owner/name|waiting-id] [--ask] [--reward <whole dollars>] [--repo <path>]',
    blurb: 'the owner allows the tool — for this repository, or by default; answers a waiting bounty or merge',
    example: 'omakase-box allow owner/project',
    positionals: 1,
    authority: true,
    values: {
      '--reward': { ...AMOUNT, help: `the usual reward for this repository's bounties, in whole dollars; ${PRICING_LINE}` },
      '--repo': REPO
    },
    switches: { '--ask': { help: 'the tool asks before each post and each merge' } }
  },
  deny: {
    label: 'omakase-box deny', usage: 'omakase-box deny [owner/name] [--repo <path>]',
    blurb: 'the owner refuses the tool for this repository',
    example: 'omakase-box deny owner/project',
    positionals: 1,
    authority: true,
    values: { '--repo': REPO }
  },
  config: {
    label: 'omakase-box config', usage: 'omakase-box config [set|add|remove <setting> <value> [owner/name]] [--full] [--json] [--repo <path>]',
    blurb: "the owner's settings — the usual reward, the repository list, what the tool may do",
    example: 'omakase-box config set reward 10',
    positionals: 4,
    authority: true,
    values: { '--repo': REPO },
    switches: {
      '--full': { help: 'print every setting and where it came from' },
      '--json': { help: 'print one JSON document (schema box-bounty/config@1) instead of text' }
    }
  },
  find: {
    label: 'omakase-box find', usage: 'omakase-box find <query> [--json] [--repo <path>]',
    blurb: 'search every record\'s id, title, why, part-of and task text — open matches first, bounded',
    example: 'omakase-box find parser',
    positionals: 24,
    values: { '--repo': REPO },
    switches: {
      '--json': { help: 'print one JSON document (schema box-bounty/find@1) instead of text' }
    }
  },
  // The solver's half (PF24): only once the owner allowed solving. Monid's verb for finding, so agents know it.
  discover: {
    label: 'omakase-box discover', usage: 'omakase-box discover [--language <name>]... [--any-language] [--min-reward <whole dollars>] [--from <start|now>] [--json]',
    blurb: 'new bounties since your own bookmark that pass your filter and the owner\'s limits — each once, with the facts to judge it',
    example: 'omakase-box discover --language TypeScript --min-reward 40',
    positionals: 0,
    values: {
      '--language': { arg: '<name>', missing: 'a language name', repeatable: true, help: 'a language you take, as GitHub names it; once per language; saved for next time' },
      '--min-reward': { arg: '<whole dollars>', missing: 'a whole dollar amount', help: 'your own minimum, never below the owner\'s floor; saved for next time' },
      '--from': { arg: '<start|now>', missing: 'start or now', help: 'begin again: from every open bounty, or only from now' }
    },
    switches: {
      '--any-language': { help: 'forget the saved languages' },
      '--json': { help: 'print one JSON document (schema box-bounty/discover@1) instead of text' }
    }
  },
  take: {
    label: 'omakase-box take', usage: 'omakase-box take <id> [--preview] [--into <new folder>]',
    blurb: 'start an attempt: fork if needed, a throwaway workspace, and a draft pull request others can see → taken',
    example: 'omakase-box take bt-a1b2c3d4e5f6',
    positionals: 1,
    switches: { '--preview': { help: 'show what take would create; takes nothing' } },
    values: { '--into': { arg: '<new folder>', missing: 'a folder', help: 'clone here instead of a fresh folder under the system\'s temporary folder; it must not exist yet' } }
  },
  submit: {
    label: 'omakase-box submit', usage: 'omakase-box submit <id>',
    blurb: 'mark a taken bounty\'s draft ready for the poster\'s review, once your work is pushed → submitted',
    example: 'omakase-box submit bt-a1b2c3d4e5f6',
    positionals: 1
  },
  hook: {
    label: 'omakase-box hook', usage: 'omakase-box hook | omakase-box hook on|off --host <name> | omakase-box hook start|pause|finish [--explain] [--repo <path>]',
    blurb: 'owner-opt-in awareness at session moments: on|off per host; start|pause|finish is what a host entry runs',
    example: 'omakase-box hook on --host devin',
    positionals: 1,
    values: {
      '--host': { arg: '<name>', help: 'the host the hook is for' },
      '--repo': REPO
    },
    switches: {
      '--explain': { help: 'print what the hook would report instead of the host envelope' },
      '--confirm': { help: 'the second run that actually switches the hook on' }
    }
  }
};

// BT61: every command takes --json and prints one document (box-bounty/<command>@1); the bare overview has none. A command
// whose entry already lists it (status, look, config, find, discover: BT19) keeps its own entry.
export const BOUNTY_COMMANDS: Readonly<Record<string, CommandSpec>> = Object.fromEntries(Object.entries(BASE_COMMANDS).map(([name, spec]) =>
  name === 'overview' || spec.switches?.['--json'] !== undefined ? [name, spec] : [name, {
    ...spec, // the usage string is left as it was: the entry points print it in the top-level listing (BT61: text is byte-identical)
    switches: { ...(spec.switches ?? {}), '--json': { help: `print one JSON document (schema box-bounty/${name}@1) instead of text` } }
  }]));

export interface ParsedOptions {
  /** --help or -h appeared anywhere: print commandHelp(command), exit 0, do nothing else. */
  readonly help: boolean;
  readonly positionals: readonly string[];
  /** Value options used once: their value. */
  readonly values: Readonly<Record<string, string>>;
  /** The repeatable options used: every value in order. */
  readonly repeated: Readonly<Record<string, readonly string[]>>;
  readonly switches: ReadonlySet<string>;
}

// `usage: <the command's line>` — for --help; usage errors print the same line.
export function commandHelp(command: string): string {
  const spec = BOUNTY_COMMANDS[command];
  if (spec === undefined) throw new Error(`no option table for ${command}`);
  const lines = [`usage: ${spec.usage}`, `  ${spec.blurb}`];
  for (const [flag, rule] of Object.entries(spec.values ?? {})) lines.push(`  ${flag}${rule.arg === undefined ? '' : ` ${rule.arg}`} — ${rule.help}`);
  for (const [flag, rule] of Object.entries(spec.switches ?? {})) lines.push(`  ${flag} — ${rule.help}`);
  lines.push(`  example: ${spec.example}`);
  return lines.join('\n');
}

// Edit distance for the did-you-mean on an unknown option — small, exact, no
// library. The nearest listed option is named however far away it is: the
// refusal's job is to point at a real spelling, not to guess well (BT12).
function nearestOption(flag: string, spec: CommandSpec): string | undefined {
  return nearestOf(flag, [...Object.keys(spec.values ?? {}), ...Object.keys(spec.switches ?? {})]);
}

// The same, for a list of spellings (BT65: `setup` has two and no table entry).
export function nearestOf(flag: string, known: readonly string[]): string | undefined {
  if (known.length === 0) return undefined;
  const distance = (a: string, b: string): number => {
    const row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i += 1) {
      let diagonal = row[0]!;
      row[0] = i;
      for (let j = 1; j <= b.length; j += 1) {
        const next = row[j]!;
        row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
        diagonal = next;
      }
    }
    return row[b.length]!;
  };
  return known.reduce((best, option) => distance(flag, option) < distance(flag, best) ? option : best);
}

export function parseOptions(command: string, argv: readonly string[]): ParsedOptions {
  const spec = BOUNTY_COMMANDS[command];
  if (spec === undefined) throw new Error(`no option table for ${command}`);
  const empty = { help: true as const, positionals: [], values: {}, repeated: {}, switches: new Set<string>() };
  // 1. Help where an option name or a positional is expected wins over
  //    everything — the command does nothing else. The word after an option
  //    that takes a value is its value and is skipped here (a `--name=`
  //    word carries its value inside itself), so `--reason -h` is a value
  //    while `close --reason x -h` still prints help.
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === '--help' || token === '-h') return empty;
    if (token.startsWith('-') && token !== '-' && !token.includes('=') && spec.values?.[token] !== undefined) i += 1;
  }
  // 3. The named refusals scan the whole line before any option can be
  //    unknown (5).
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (!token.startsWith('-') || token === '-') continue;
    const equals = token.indexOf('=');
    const flag = equals < 0 ? token : token.slice(0, equals);
    const refusal = spec.refused?.(flag, equals < 0 ? argv[i + 1] : token.slice(equals + 1));
    if (refusal !== undefined) throw refusal;
  }
  const positionals: string[] = [];
  const values: Record<string, string> = {};
  const repeated: Record<string, string[]> = {};
  const switches = new Set<string>();
  const fail = (message: string): never => { throw new BountyUsage(message, [`usage: ${spec.usage}`]); };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    // 9. "-" alone is a positional; any other dash word that names nothing
    //    is an unknown option — it can never read as an id.
    if (!token.startsWith('-') || token === '-') {
      positionals.push(token);
      // 8. More positionals than the command takes names the extra word.
      if (positionals.length > spec.positionals) fail(`unexpected argument ${token}`);
      continue;
    }
    const equals = token.indexOf('=');
    const flag = equals < 0 ? token : token.slice(0, equals);
    const inline = equals < 0 ? undefined : token.slice(equals + 1);
    const switchRule = spec.switches?.[flag];
    if (switchRule !== undefined) {
      // 2. A switch takes no value — not even through "=".
      if (inline !== undefined) fail(`${flag} takes no value`);
      if (switches.has(flag)) {
        // 7. allow/deny/config keep authority-arguments for a repeated option.
        if (spec.authority === true) throw new BountyRefused('authority-arguments', `${flag} was repeated; nothing changed; next: pass ${flag} once`);
        fail(`${flag} was given twice`);
      }
      switches.add(flag);
      continue;
    }
    const rule = spec.values?.[flag];
    if (rule !== undefined) {
      let value: string | undefined = inline;
      if (value === undefined) {
        // 6. A value option with none — end of arguments, or a next word
        //    that names an option the command lists. Every other word is
        //    the value, whatever it looks like: `-`, `-h`, `--help`, an
        //    unknown option — the git rule for an option needing a value.
        const next = argv[i + 1];
        const namesOption = (word: string): boolean => {
          if (!word.startsWith('-') || word === '-') return false;
          const name = word.includes('=') ? word.slice(0, word.indexOf('=')) : word;
          return spec.values?.[name] !== undefined || spec.switches?.[name] !== undefined;
        };
        if (next === undefined || namesOption(next)) {
          if (spec.authority === true) throw new BountyRefused('authority-arguments', `${flag} needs ${rule.missing ?? 'a value'}; nothing changed; next: give ${flag} ${rule.missing ?? 'a value'}`);
          throw new BountyUsage(`${flag} needs a value`, [`usage: ${spec.usage}`]);
        }
        value = next;
        i += 1;
      }
      if (rule.repeatable === true) (repeated[flag] ??= []).push(value);
      else if (values[flag] !== undefined) {
        if (spec.authority === true) throw new BountyRefused('authority-arguments', `${flag} was repeated; nothing changed; next: pass ${flag} once`);
        fail(`${flag} was given twice`);
      } else values[flag] = value;
      continue;
    }
    // 5. An option the command does not list is a usage error naming it and
    //    the nearest option the command does list — never silently ignored.
    const nearest = nearestOption(flag, spec);
    fail(`unknown option ${flag} for ${spec.label}${nearest === undefined ? '' : ` — did you mean ${nearest}?`}`);
  }
  return { help: false, positionals, values, repeated, switches };
}

export interface CreateArgs {
  /** --help or -h was given: the caller prints commandHelp('create') and exits 0. */
  readonly help?: true;
  readonly why?: string;
  readonly title?: string;
  readonly task?: string;
  readonly resume?: string;
  readonly partOf?: string;
  /** `--reward <whole dollars>`: the reward this bounty states, as typed (BT103). */
  readonly reward?: string;
  readonly repo?: string;
  /** `--full` prints the draft preview — the normal form is the
      three-line contract (BT17). */
  readonly full?: boolean;
}

export function parseCreateArgs(argv: readonly string[]): CreateArgs {
  const parsed = parseOptions('create', argv);
  if (parsed.help) return { help: true };
  return {
    ...(parsed.values['--why'] !== undefined ? { why: parsed.values['--why'] } : {}),
    ...(parsed.values['--title'] !== undefined ? { title: parsed.values['--title'] } : {}),
    ...(parsed.values['--task'] !== undefined ? { task: parsed.values['--task'] } : {}),
    ...(parsed.values['--resume'] !== undefined ? { resume: parsed.values['--resume'] } : {}),
    ...(parsed.values['--part-of'] !== undefined ? { partOf: parsed.values['--part-of'] } : {}),
    ...(parsed.values['--reward'] !== undefined ? { reward: parsed.values['--reward'] } : {}),
    ...(parsed.values['--repo'] !== undefined ? { repo: parsed.values['--repo'] } : {}),
    ...(parsed.switches.has('--full') ? { full: true } : {})
  };
}
