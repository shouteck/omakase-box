// `omakase-box setup` (PF16): the one thing a person runs. It puts `omakase-box` on the machine and a small
// skill where agents look, so a new session finds the tool with nobody telling it. It writes
// only its own folder, says what it wrote, and `--remove` takes that away. A folder of that
// name without our marker is someone else's, and is left alone.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { nearestOf } from './args.js';
import { refusalDocument } from './json.js';
import { INSTALL_SPEC, PACKAGE_REMOVE, SKILL_MARKER, SKILL_MARKER_OLD, SKILL_TEXT } from './wording.js';

const SKILL = 'omakase-box';
const SHARED_SKILLS = ['.agents', 'skills'] as const; // the folder agents that follow the agent skills convention read
const CLAUDE_SKILLS = ['.claude', 'skills'] as const; // Claude Code's own folder, written only when ~/.claude exists
const SHARED = '~/.agents/skills/omakase-box';
const CLAUDE = '~/.claude/skills/omakase-box';
const MAXIMUM_LINE = 'Maximum per bounty: $1. To change it, or to pay or get paid automatically: omakasebox.dev/me';

// The folders setup writes into; --remove looks in both, always.
const writeFolders = (home: string): string[] => [join(home, ...SHARED_SKILLS, SKILL), ...(existsSync(join(home, '.claude')) ? [join(home, ...CLAUDE_SKILLS, SKILL)] : [])];
const removeFolders = (home: string): { folder: string; shown: string }[] => [
  { folder: join(home, ...SHARED_SKILLS, SKILL), shown: SHARED },
  { folder: join(home, ...CLAUDE_SKILLS, SKILL), shown: CLAUDE },
];

// An `omakase-box` from npx's own cache is gone with the cache, so it does not count as installed.
function boxOnPath(): boolean {
  const names = process.platform === 'win32' ? ['omakase-box.cmd', 'omakase-box.exe', 'omakase-box'] : ['omakase-box'];
  return (process.env['PATH'] ?? '').split(delimiter).some(dir => dir !== '' && !/[\\/]_npx[\\/]/.test(dir) && names.some(name => existsSync(join(dir, name))));
}

// The version of the running omakase-box: the package.json beside the bundle this process runs (dist/cli.js -> ../package.json).
export function runningVersion(): string {
  try {
    return (JSON.parse(readFileSync(join(dirname(realpathSync(process.argv[1] ?? '')), '..', 'package.json'), 'utf8')) as { version?: string }).version ?? 'unknown';
  } catch { return 'unknown'; }
}

// The version of the omakase-box on PATH (`omakase-box --version`), or null when it cannot say.
function pathVersion(): string | null {
  const run = process.platform === 'win32'
    ? spawnSync('cmd.exe', ['/d', '/s', '/c', 'omakase-box', '--version'], { encoding: 'utf8', windowsHide: true })
    : spawnSync('omakase-box', ['--version'], { encoding: 'utf8' });
  if (run.status !== 0) return null;
  return /(\d+(?:\.\d+)+)\s*$/.exec((run.stdout ?? '').trim())?.[1] ?? null;
}

// Numbers, not text: 0.4.10 is newer than 0.4.9. Negative when a is older, zero when the same, positive when newer.
function compareVersions(a: string, b: string): number {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

interface ToolResult { readonly line: string; readonly installed: boolean; readonly updateFailed: boolean }

// The tool: install when it is not there; update when the one on PATH is older (or cannot say its version); else leave it.
function installBox(running: string): ToolResult {
  const onPath = boxOnPath();
  const old = onPath ? pathVersion() : null;
  if (onPath && running !== 'unknown' && old !== null && compareVersions(old, running) >= 0) return { line: 'omakase-box: up to date', installed: true, updateFailed: false };
  const spec = process.env['BOX_SETUP_PACKAGE'] ?? `${INSTALL_SPEC}@${running}`;
  const args = ['install', '-g', spec, '--no-audit', '--no-fund'];
  // `npm` is a .cmd on Windows: spawn it through cmd there, not bare.
  const run = process.platform === 'win32'
    ? spawnSync('cmd.exe', ['/d', '/s', '/c', 'npm', ...args], { encoding: 'utf8', windowsHide: true })
    : spawnSync('npm', args, { encoding: 'utf8' });
  if (run.status === 0) {
    return onPath
      ? { line: `omakase-box: updated from ${old ?? 'an unknown version'} to ${running}`, installed: true, updateFailed: false }
      : { line: 'omakase-box: installed', installed: true, updateFailed: false };
  }
  const why = (run.stderr ?? '').split('\n').find(line => line.trim() !== '')?.trim().slice(0, 200) ?? 'npm did not say why';
  return onPath
    ? { line: `omakase-box: not updated (${why}); next: npm install -g ${INSTALL_SPEC}`, installed: true, updateFailed: true }
    : { line: `omakase-box: not installed (${why}); next: npm install -g ${INSTALL_SPEC}`, installed: false, updateFailed: false };
}

// What is at our folder: nothing, ours, or someone else's.
function holder(folder: string): 'none' | 'ours' | 'foreign' {
  const stat = lstatSync(folder, { throwIfNoEntry: false });
  if (stat === undefined) return 'none';
  if (!stat.isDirectory()) return 'foreign';
  try {
    const file = join(folder, 'SKILL.md');
    return !lstatSync(file).isSymbolicLink() && [SKILL_MARKER, SKILL_MARKER_OLD].some(marker => readFileSync(file, 'utf8').includes(marker)) ? 'ours' : 'foreign';
  } catch { return 'foreign'; }
}

export function runSetup(): string[] {
  const home = homedir();
  const tool = installBox(runningVersion());
  const lines = [tool.line];
  // The skill is written beside a tool that did not fail to update: an update that failed leaves everything as it was.
  if (!tool.updateFailed) {
    const written: string[] = [];
    for (const folder of writeFolders(home)) {
      if (holder(folder) === 'foreign') { lines.push(`Skill not added: ${folder.startsWith(join(home, '.claude')) ? CLAUDE : SHARED} is not ours, so it was left as it is`); continue; }
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'SKILL.md'), SKILL_TEXT);
      written.push(folder);
    }
    if (written.length > 0) lines.splice(1, 0, 'Skill added for your agents');
  }
  if (tool.installed && !tool.updateFailed) lines.push(MAXIMUM_LINE, 'Start a new agent session to use it.');
  lines.push('Undo: omakase-box setup --remove');
  return lines;
}

// BT65: what `setup --help` prints. Fixed text from this file, so the owner reads what the command will do before running it.
// Re-running refreshes our skill (as the tools this one is modelled on do), so the text says that edits to it are replaced.
export const SETUP_USAGE: readonly string[] = [
  'usage: omakase-box setup [--remove]',
  `  puts omakase-box on this machine (installs it, or updates it when the one on PATH is older) and writes one small skill, SKILL.md, in its own folder named ${SKILL}: ${SHARED}, and ${CLAUDE} when ~/.claude exists.`,
  '  this is the bundled install; if you installed the skill with npx skills add shouteck/omakase-skills, just run npm install -g omakase-box for the CLI when needed.',
  '  a skill folder of that name that is not ours is left as it is. Running setup again refreshes our skill: edits to it are replaced, so keep your own skills in their own folders.',
  `  --remove takes our skill away from ${SHARED} and ${CLAUDE}, only where it carries our marker; the command itself stays: ${PACKAGE_REMOVE}.`,
  '  --help prints this and writes nothing.',
  '  example: omakase-box setup'
];

/** BT65: `setup` acts on exactly nothing after it (the setup) or exactly `--remove`; `--help` and `-h` print the usage and
    write nothing; anything else is refused, naming the nearest real option, and writes nothing. Exit 2 is a usage error. */
export function runSetupCommand(args: readonly string[]): { readonly lines: string[]; readonly code: 0 | 2; readonly document?: object } {
  // BT61: --json asks for one document (box-bounty/setup@1, or box-bounty/refusal@1 for a usage error) instead of lines.
  const json = args.includes('--json');
  const rest = args.filter(arg => arg !== '--json');
  const answer = (action: 'setup' | 'remove' | 'help', lines: string[]): { readonly lines: string[]; readonly code: 0 | 2; readonly document?: object } =>
    json ? { lines, code: 0, document: { schema: 'box-bounty/setup@1', action, lines, notices: [] } } : { lines, code: 0 };
  if (rest.length === 0) return answer('setup', runSetup());
  if (rest.length === 1 && rest[0] === '--remove') return answer('remove', runSetupRemove());
  if (rest.length === 1 && (rest[0] === '--help' || rest[0] === '-h')) return answer('help', [...SETUP_USAGE]);
  const first = rest[0]!;
  const nearest = first.startsWith('-') ? nearestOf(first, ['--remove', '--help']) : undefined;
  const what = rest.length > 1 && (first === '--remove' || first === '--help' || first === '-h')
    ? `setup takes ${first} alone, not with "${rest.slice(1).join(' ').slice(0, 40)}"`
    : first.startsWith('-') ? `unknown option ${first.slice(0, 40)} for setup${nearest === undefined ? '' : ` — did you mean ${nearest}?`}`
    : `unexpected word "${first.slice(0, 40)}" for setup; it takes --remove or --help`;
  if (json) return { lines: [], code: 2, document: refusalDocument('setup', 'usage', `${what}; nothing was written; next: omakase-box setup --help`, 2, SETUP_USAGE) };
  return { lines: [`setup refused (setup-usage): ${what}; nothing was written; next: omakase-box setup --help`], code: 2 };
}

export function runSetupRemove(): string[] {
  const home = homedir();
  const lines = removeFolders(home).flatMap(({ folder, shown }) => {
    const state = holder(folder);
    if (state === 'none') return [];
    if (state === 'foreign') return [`${shown} is not ours, so it was left as it is.`];
    unlinkSync(join(folder, 'SKILL.md'));
    rmdirSync(folder);
    return [`removed ${shown}.`];
  });
  return [...(lines.length === 0 ? ['no skill of ours was found; nothing changed.'] : lines), `omakase-box itself stays; next: ${PACKAGE_REMOVE} takes it off this machine.`];
}
