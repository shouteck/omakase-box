import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { basename, isAbsolute, relative, resolve } from 'node:path';
import { BountyRefused } from './errors.js';
import { canonicalFolder } from './folder.js';
import { gitOutcome } from './git.js';
import { showPath } from './notice.js';
import { writeNewRecord } from './record.js';
import { namedReward, rewardAmountFor } from './money.js';
import { loadSettings } from './settings.js';
import { packageVersion } from '../box-cli/src/version.js';

// BT72: the label stored on every new record (never published): the real package name and version, from the one place the
// build stamps it. Records already written keep what they hold. Read when a record is written, never at load, so a command that
// writes none does not depend on the package file.
export const toolVersion = (): string => `omakase-box@${packageVersion()}`;

export interface CreateOptions {
  readonly repoPath: string;
  /** `--title`: absent or blank, the title is the task's first non-empty line. */
  readonly title?: string;
  readonly taskPath: string;
  /** `--reward "<whole dollars>"`: the reward this bounty states, as typed (BT103). Absent: none is named, and post needs one. */
  readonly reward?: string;
}

export interface BountyPlan {
  readonly resume: import('./record.js').ResumeContext;
  readonly repoRoot: string;
  readonly title: string;
  /** True when deriveTitle shortened the raw text — the preview then states
      the rule so the issue's title is never a surprise. */
  readonly titleShortened: boolean;
  /** The reward this bounty names (BT103), stored on the draft; absent when it names none. */
  readonly reward?: { readonly amount: number };
  readonly task: { readonly file: string; readonly text: string };
}

export interface BountyResult {
  readonly id: string;
  readonly plan: BountyPlan;
  /** Absolute path of the `.box/bounties/<id>.json` record written into the
      repository — the tool writes it; committing it is the agent's flow. */
  readonly recordPath: string;
}

const sha256 = (buffer: Buffer | string): string => createHash('sha256').update(buffer).digest('hex');

const toPosixPath = (path: string): string => path.split('\\').join('/');

// The task file's name as the record keeps it: repository-relative inside the repository, its base name outside.
function readTextFile(path: string, reason: string, repoRoot: string): { file: string; text: string } {
  const absolute = resolve(path);
  if (!statSync(absolute, { throwIfNoEntry: false })?.isFile()) {
    throw new BountyRefused(reason, `file ${showPath(path)} does not exist; next: pass a readable file`);
  }
  const real = canonicalFolder(absolute); // BT64: the same spelling as repoRoot, or a file inside reads as outside
  const offset = toPosixPath(relative(repoRoot, real));
  const inside = !(offset === '' || offset.startsWith('../') || offset === '..' || isAbsolute(offset));
  const text = readFileSync(absolute, 'utf8');
  if (text.trim() === '') throw new BountyRefused(reason, `file ${showPath(path)} is empty; next: pass a file with real content`);
  return { file: inside ? offset : basename(real), text };
}

// What a bounty title is made of (BT14, F4): one short line, stated in the
// preview whenever the raw text was shortened. A leading markdown '#' is
// dropped, the text stops at the first sentence, and it is kept to
// TITLE_LIMIT characters — an issue titled by a whole paragraph read worse
// than one cut to a sentence.
export const TITLE_LIMIT = 80;
export function deriveTitle(raw: string): { readonly title: string; readonly shortened: boolean } {
  const given = raw.trim();
  let title = given.replace(/^#+\s*/, '').trim();
  const sentence = /^(.+?[.!?])(?:\s|$)/.exec(title);
  if (sentence !== null) title = sentence[1]!;
  if (title.length > TITLE_LIMIT) title = `${title.slice(0, TITLE_LIMIT).trimEnd()}…`;
  return { title, shortened: title !== given };
}

export function resolveRepoRoot(repoPath: string, command?: string): string {
  const repo = resolve(repoPath);
  // One rev-parse answers the checkout root and the shared store path. Every CLI command already pays the first;
  // remembering the second keeps BT96 from adding one Git start to each one-shot command.
  const top = gitOutcome(repo, ['rev-parse', '--show-toplevel']);
  const lines = top.stdout.trimEnd().split('\n');
  const topmost = lines[0] ?? '';
  if (top.status !== 0 || topmost === '') {
    const verb = command !== undefined ? `omakase-box ${command}` : 'omakase-box';
    throw new BountyRefused('not-a-repository', `${repo} is not inside a Git checkout — ${verb} needs a repository to work in; next: run ${verb} inside a Git checkout`);
  }
  const root = canonicalFolder(topmost);
  return root;
}

export function planBounty(options: CreateOptions): BountyPlan {
  // A reward typed as a bad amount is refused before anything is read or written (BT103).
  if (options.reward === undefined) throw new BountyRefused('reward-required', '--reward is missing: a bounty states the reward it names; nothing was written; next: omakase-box create --reward <whole dollars> <options as before>');
  const reward = namedReward(options.reward);
  const repoRoot = resolveRepoRoot(options.repoPath, 'create');
  loadSettings(); // a settings file that cannot be read is refused before anything is written, never ignored
  const task = options.taskPath === '-'
    ? { file: 'standard input', text: readFileSync(0, 'utf8') }
    : readTextFile(options.taskPath, 'missing-task', repoRoot);
  if (task.text.trim() === '') throw new BountyRefused('missing-task', 'standard input is empty; a bounty needs real task content; next: give the task content on standard input or with --task <file>');
  // The title comes from the task when none is given: its first non-empty
  // line's first sentence, as deriveTitle states it. --title still wins
  // when supplied — and is shortened by the same stated rule.
  const derived = deriveTitle((options.title ?? '').trim()
    || task.text.split('\n').map(line => line.trim()).find(line => line !== '')!);
  const head = gitOutcome(repoRoot, ['rev-parse', '--verify', '-q', 'HEAD']).stdout.trim();
  return {
    repoRoot,
    resume: {
      kind: 'recorded',
      branch: gitOutcome(repoRoot, ['symbolic-ref', '--short', 'HEAD']).stdout.trim() || '(detached HEAD)',
      commit: head || '(no commits yet)'
    },
    title: derived.title,
    titleShortened: derived.shortened,
    ...(reward !== undefined ? { reward: { amount: reward } } : {}),
    task
  };
}

export function renderPreview(plan: BountyPlan): string {
  const lines: string[] = [];
  lines.push('omakase-box create — local draft');
  lines.push(`  repository: ${plan.repoRoot}`);
  lines.push(`  title: ${plan.title}${plan.titleShortened ? ` (shortened — a leading # and anything past the first sentence or ${TITLE_LIMIT} characters are dropped)` : ''}`);
  // What a post states: the reward named here (BT103, BT110: there is no usual reward) — the same rule `post` applies.
  const stated = rewardAmountFor(plan);
  lines.push(plan.reward !== undefined
    ? `  reward: $${stated}, named for this bounty`
    : '  reward: none set');
  lines.push(`  task: ${plan.task.file === 'standard input' ? plan.task.file : showPath(plan.task.file)}`);
  lines.push(plan.task.file === 'standard input' ? '  standard input creates no task file' : '  the task file stays where it is — the tool reads it and never commits or removes it');
  return lines.join('\n');
}

export function finalizeBounty(plan: BountyPlan): BountyResult {
  const createdAt = new Date().toISOString();
  const id = `bt-${sha256(`${plan.repoRoot}\n${plan.title}\n${plan.task.text}\n${createdAt}`).slice(0, 12)}`;
  const written = writeNewRecord(plan.repoRoot, {
    id, title: plan.title, createdAt,
    ...(plan.reward !== undefined ? { reward: plan.reward } : {}),
    resume: plan.resume,
    content: { task: plan.task, note: null, tool: toolVersion() }
  });
  return { id, plan, recordPath: written.path };
}

// BT20: a draft is local — it never contacts GitHub. What posting would
// publish is `post --preview`'s answer, computed at the moment that matters.
export function createBounty(options: CreateOptions): BountyResult {
  return finalizeBounty(planBounty(options));
}
