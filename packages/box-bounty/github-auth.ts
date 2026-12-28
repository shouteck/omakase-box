// Git and gh are always the same account: a Git call that reaches github.com is given, in its environment only, exactly one
// credential helper, gh's own, so no other helper, header or password prompt answers for it. This module imports nothing of
// gh.ts, so git.ts can ask it without a cycle.
//
// A GH_TOKEN or GITHUB_TOKEN in the environment is gh's to read: it is withheld from every other Git call, and it is never
// put in an argument, a file or output.
import { BountyRefused } from './errors.js';
import { resolveProgram } from './program.js';

const TOKENS = ['GH_TOKEN', 'GITHUB_TOKEN'] as const;

export const GH_LEAST = '2.0';
/** The one refusal when there is no gh. */
export const ghMissing = (): BountyRefused => new BountyRefused('github-cli-missing', `GitHub CLI gh ${GH_LEAST} or later, signed in, is required and none was found on PATH (https://cli.github.com); nothing was sent; next: install gh from https://cli.github.com and sign in with gh auth login, then rerun the same command`);

/** An environment for a child that must not see a token. */
export function withoutTokens(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept = { ...env };
  for (const name of TOKENS) delete kept[name];
  return kept;
}

export const GITHUB_HTTPS = 'https://github.com/';

/** `!<command>` is run by Git's shell, which gets the path inside single quotes: spaces and backslashes stay as they are. */
export const helperCommand = (program: string, platform: NodeJS.Platform = process.platform): string =>
  `!'${(platform === 'win32' ? program.replaceAll('\\', '/') : program).replaceAll("'", "'\\''")}' auth git-credential`;

/** What a Git call adds to its environment when its arguments reach github.com over HTTPS; {} otherwise. The empty values
    clear every helper and Authorization header configured elsewhere (`git help config`, `git help credential`). The pairs
    follow any the environment already gives. */
export function gitCredentialEnvironment(args: readonly string[], env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  if (!args.some(arg => arg.startsWith(GITHUB_HTTPS))) return {};
  let gh: string;
  try { gh = resolveProgram('gh').path; } catch { throw ghMissing(); }
  const pairs = [
    ['credential.https://github.com.helper', ''],
    ['credential.https://github.com.helper', helperCommand(gh)],
    ['http.https://github.com/.extraheader', '']
  ] as const;
  const given = Number(env['GIT_CONFIG_COUNT'] ?? 0) || 0;
  return {
    ...Object.fromEntries(TOKENS.flatMap(name => env[name] === undefined ? [] : [[name, env[name]!]])),
    ...Object.fromEntries(pairs.flatMap(([key, value], index) => [[`GIT_CONFIG_KEY_${given + index}`, key], [`GIT_CONFIG_VALUE_${given + index}`, value]])),
    GIT_CONFIG_COUNT: String(given + pairs.length),
    GIT_CONFIG_PARAMETERS: '', // read after the pairs above: a helper given there would be a second one
    GIT_ASKPASS: '',
    GIT_TERMINAL_PROMPT: '0'
  };
}
