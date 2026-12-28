// Argument parsing for `omakase-box`, pure and testable (BT18).
//
// One table — BOUNTY_COMMANDS — is every option each command accepts. One function — parseOptions — applies the same rules
// to every command:
//
//   1. --help or -h where an option name or a positional is expected: the command prints its usage and does nothing else.
//      The word after an option that takes a value is that value, whatever it looks like (BT26).
//   2. --name=value is read exactly as --name value; a switch given a value is a usage error.
//   3. An option the command does not list is the one generic usage error, as an unknown command is.
//   4. An option that takes a value, given none, is a usage error — none means the line ends or the next word is another
//      option the command lists; every other word is the value, dashes and all.
//   5. An option given twice is a usage error.
//   6. More positionals than the command takes is a usage error naming the extra word.
//   7. "-" alone is a positional (standard input), never an option.

/** The whole answer to a command or an option that does not exist. */
export const UNKNOWN_USAGE = 'omakase-box help lists the commands';

export class BountyUsage extends Error {
  /** The usage lines printed after the message; undefined means the whole list. */
  readonly lines?: readonly string[];
  constructor(message: string, lines?: readonly string[]) {
    super(message);
    this.name = 'BountyUsage';
    if (lines !== undefined) this.lines = lines;
  }
}

export interface OptionRule {
  /** How the value shows in usage and help, e.g. '<path>' — value options only. */
  readonly arg?: string;
  /** One line on what it does, printed by --help. */
  readonly help: string;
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
}

const REPO: OptionRule = { arg: '<path>', help: 'the checkout to work in, instead of the current folder' };
const AMOUNT: OptionRule = { arg: '<whole dollars>', help: '' };

const BASE_COMMANDS: Readonly<Record<string, CommandSpec>> = {
  help: {
    label: 'omakase-box help', usage: 'omakase-box help',
    blurb: 'the whole journey on one screen — what each command does and the stage it leaves',
    example: 'omakase-box help',
    positionals: 0
  },
  status: {
    label: 'omakase-box status', usage: 'omakase-box status [<id>] [--full] [--json] [--repo <path>]',
    blurb: 'your bounties, their solutions and the next step',
    example: 'omakase-box status bt-a1b2c3d4e5f6',
    positionals: 1,
    values: { '--repo': REPO },
    switches: {
      '--full': { help: 'add the full reports' },
      '--json': { help: 'print one JSON document (schema box-bounty/status@4) instead of text' }
    }
  },
  post: {
    label: 'omakase-box post', usage: 'omakase-box post --task <file|-> --reward <whole dollars> [--json] [--repo <path>]',
    blurb: 'publish a task on GitHub: an issue and a branch',
    example: 'omakase-box post --task TASK.md --reward 25',
    positionals: 0,
    values: {
      '--task': { arg: '<file|->', help: 'the task file written for the solver; "-" reads standard input' },
      '--reward': { ...AMOUNT, help: 'the reward the bounty states, in whole dollars, at least 1' },
      '--repo': REPO
    },
    switches: { '--json': { help: 'print one JSON document (schema box-bounty/post@2) instead of text' } }
  },
  look: {
    label: 'omakase-box look', usage: 'omakase-box look [<id>] <n> [--full] [--json] [--repo <path>]',
    blurb: 'read a solution; nothing in it is run',
    example: 'omakase-box look bt-a1b2c3d4e5f6 2',
    positionals: 2,
    values: { '--repo': REPO },
    switches: {
      '--full': { help: 'print the whole change, however large' },
      '--json': { help: 'print one JSON document (schema box-bounty/look@2) instead of text' }
    }
  },
  apply: {
    label: 'omakase-box apply', usage: 'omakase-box apply [<id>] [<n> <commit>] [--reward <whole dollars>] [--repo <path>]',
    blurb: 'merge a solution into your code; this also accepts it',
    example: 'omakase-box apply bt-a1b2c3d4e5f6 62 3f2a9c1',
    positionals: 3,
    values: { '--repo': REPO, '--reward': { ...AMOUNT, help: 'the reward the bounty states as read now; needed when another account may have edited it' } }
  },
  close: {
    label: 'omakase-box close', usage: 'omakase-box close [<id>] [--reason "<text>"] [--repo <path>]',
    blurb: 'end a bounty without a solution',
    example: 'omakase-box close bt-a1b2c3d4e5f6 --reason "solved it myself"',
    positionals: 1,
    values: {
      '--reason': { arg: '"<text>"', help: 'why it ends; shown publicly in the closing comment' },
      '--repo': REPO
    }
  },
  accept: {
    label: 'omakase-box accept', usage: 'omakase-box accept <id> <n> <commit> [--reward <whole dollars>] [--repo <path>]',
    blurb: 'accept a solution, which starts the payment; merging is separate',
    example: 'omakase-box accept bt-a1b2c3d4e5f6 62 3f2a9c1',
    positionals: 3,
    values: { '--repo': REPO, '--reward': { ...AMOUNT, help: 'the reward the bounty states as read now; needed when another account may have edited it' } }
  },
  unaccept: {
    label: 'omakase-box unaccept', usage: 'omakase-box unaccept <id> [--repo <path>]',
    blurb: 'withdraw the accepted solution until payment starts',
    example: 'omakase-box unaccept bt-a1b2c3d4e5f6',
    positionals: 1,
    values: { '--repo': REPO }
  },
  // The solver's half (PF24); BT112: every open bounty, each time, and nothing is saved.
  discover: {
    label: 'omakase-box discover', usage: 'omakase-box discover [--json]',
    blurb: 'list every open bounty',
    example: 'omakase-box discover',
    positionals: 0,
    switches: {
      '--json': { help: 'print one JSON document (schema box-bounty/discover@2) instead of text' }
    }
  },
  take: {
    label: 'omakase-box take', usage: 'omakase-box take <id>',
    blurb: 'get a copy of the code in a new folder; nothing is written to GitHub',
    example: 'omakase-box take bt-a1b2c3d4e5f6',
    positionals: 1,
    switches: { '--json': { help: 'print one JSON document (schema box-bounty/take@2) instead of text' } }
  },
  submit: {
    label: 'omakase-box submit', usage: 'omakase-box submit <id>',
    blurb: 'push your commits and open one pull request',
    example: 'omakase-box submit bt-a1b2c3d4e5f6',
    positionals: 1
  }
};

// BT61: every command takes --json and prints one document (box-bounty/<command>@1). A command
// whose entry already lists it (status, look, discover: BT19) keeps its own entry.
export const BOUNTY_COMMANDS: Readonly<Record<string, CommandSpec>> = Object.fromEntries(Object.entries(BASE_COMMANDS).map(([name, spec]) =>
  spec.switches?.['--json'] !== undefined ? [name, spec] : [name, {
    ...spec, // the usage string is left as it was: the entry points print it in the top-level listing (BT61: text is byte-identical)
    switches: { ...(spec.switches ?? {}), '--json': { help: `print one JSON document (schema box-bounty/${name}@1) instead of text` } }
  }]));

export interface ParsedOptions {
  /** --help or -h appeared anywhere: print commandHelp(command), exit 0, do nothing else. */
  readonly help: boolean;
  readonly positionals: readonly string[];
  /** Value options used once: their value. */
  readonly values: Readonly<Record<string, string>>;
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

export function parseOptions(command: string, argv: readonly string[]): ParsedOptions {
  const spec = BOUNTY_COMMANDS[command];
  if (spec === undefined) throw new Error(`no option table for ${command}`);
  const empty = { help: true as const, positionals: [], values: {}, switches: new Set<string>() };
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
  const positionals: string[] = [];
  const values: Record<string, string> = {};
  const switches = new Set<string>();
  const fail = (message: string): never => { throw new BountyUsage(message, [`usage: ${spec.usage}`]); };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    // 7. "-" alone is a positional; any other dash word that names nothing is an unknown option — it can never read as an id.
    if (!token.startsWith('-') || token === '-') {
      positionals.push(token);
      // 6. More positionals than the command takes names the extra word.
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
      if (switches.has(flag)) fail(`${flag} was given twice`);
      switches.add(flag);
      continue;
    }
    const rule = spec.values?.[flag];
    if (rule !== undefined) {
      let value: string | undefined = inline;
      if (value === undefined) {
        // 4. A value option with none — end of arguments, or a next word
        //    that names an option the command lists. Every other word is
        //    the value, whatever it looks like: `-`, `-h`, `--help`, an
        //    unknown option — the git rule for an option needing a value.
        const next = argv[i + 1];
        const namesOption = (word: string): boolean => {
          if (!word.startsWith('-') || word === '-') return false;
          const name = word.includes('=') ? word.slice(0, word.indexOf('=')) : word;
          return spec.values?.[name] !== undefined || spec.switches?.[name] !== undefined;
        };
        if (next === undefined || namesOption(next)) fail(`${flag} needs a value`);
        value = next;
        i += 1;
      }
      if (values[flag] !== undefined) fail(`${flag} was given twice`);
      values[flag] = value!;
      continue;
    }
    throw new BountyUsage(UNKNOWN_USAGE, []); // 3.
  }
  return { help: false, positionals, values, switches };
}
