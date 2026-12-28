import { remoteUrl,invalid } from './gh.js';
import { spawnSync } from 'node:child_process';
import { BountyRefused } from './errors.js';
import { git,gitBlob,gitOutcome,gitProgram,gitRefsWrite,ownerGitOutcome } from './git.js';
import { withoutTokens } from './github-auth.js';

// ---------------------------------------------------------------------------
// The history path (BT6a): a bounty is an issue on the code that is already
// there. A post publishes HEAD itself; everything below computes what would
// become public that was not — the newest commit the GitHub repository already
// has and the commits it lacks. Posting and looking never touch the working
// tree, the index or the current branch.
// ---------------------------------------------------------------------------

const BS = String.fromCharCode(92);

// What the remote reports, never a possibly-stale local tracking name: the
// remote's heads and tags are fetched into a wave-named namespace and their
// tips are read back. Leftovers from a crashed run are dropped first so a
// deleted remote branch cannot linger as coverage the remote no longer has.
const tipRefs = (id: string): string => `refs/box-bt6a-scan/${id}`;

function dropTipRefs(root: string, id: string): void {
  const refs = gitOutcome(root, ['for-each-ref', '--format=%(refname)', tipRefs(id)]);
  if (refs.status !== 0) return;
  try {
    gitRefsWrite(root, refs.stdout.split('\n').filter(ref => ref !== '').map(ref => ({ delete: ref })));
  } catch {
    // Best-effort, as the per-ref deletes were: leftovers are the state found.
  }
}

function remoteTips(root: string, repository: string, id: string): string[] {
  dropTipRefs(root, id);
  const held = tipRefs(id);
  const fetch = gitOutcome(root, ['fetch', '--no-tags', '--no-recurse-submodules', remoteUrl(repository), `+refs/heads/*:${held}/heads/*`, `+refs/tags/*:${held}/tags/*`]);
  if (fetch.status !== 0 || fetch.error !== undefined) {
    dropTipRefs(root, id);
    return invalid('github-git-failed', 'Git could not read what the GitHub repository has; next: check signed-in Git and rerun the same command');
  }
  const tips = gitOutcome(root, ['for-each-ref', '--format=%(objectname)', held]);
  if (tips.status !== 0) return invalid('github-git-failed', 'Git could not read what the GitHub repository has; next: check signed-in Git and rerun the same command');
  return [...new Set(tips.stdout.split('\n').map(line => line.trim()).filter(sha => /^[a-f\d]{40}$/.test(sha)))];
}

// git with a stdin payload — the exclusion list for `rev-list --stdin` can be
// longer than a command line allows on this host.
function gitStdin(repo: string, args: readonly string[], input: string): string {
  const result = spawnSync(gitProgram(), ['-c', `safe.directory=${repo.replaceAll(BS, '/')}`, '-c', 'core.hooksPath=/dev/null', '-C', repo, ...args], {
    input,
    encoding: 'utf8',
    env: { ...withoutTokens(process.env), GIT_OPTIONAL_LOCKS: '0' }, // BT59: never the token under its own names
    windowsHide: true,
    // rev-list output grows with history — the same named ceiling every
    // other Git read carries (GitFailed via the check below).
    maxBuffer: 512 * 1024 * 1024
  });
  if (result.status !== 0 || result.error !== undefined) {
    const detail = ((result.stderr ?? '') || (result.stdout ?? '') || result.error?.message || `exit ${result.status}`).trim();
    throw new BountyRefused('github-git-failed', `git ${args.join(' ')} failed: ${detail}; next: fix what git reported, then rerun the same command`);
  }
  return result.stdout ?? '';
}

interface NamedStatus { readonly status: string; readonly path: string }

// `git diff --name-status -z --no-renames` output: STATUS and path as separate
// NUL fields. --no-renames everywhere so a rename's source is never folded away.
export function parseNameStatus(output: string): NamedStatus[] {
  const entries = output.split('\0');
  const parsed: NamedStatus[] = [];
  for (let i = 0; i + 1 < entries.length; i += 2) {
    const status = entries[i]!; const path = entries[i + 1]!;
    if (status === '' || path === '') continue;
    parsed.push({ status, path });
  }
  return parsed;
}

// The empty tree — what a root commit is diffed against, so every path it
// plants appears as 'A' instead of disappearing behind the failed `<sha>^` a
// root has no answer for.
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

// `git diff --name-status` of a commit against its first parent, or against
// the empty tree when it has none. A failed diff is a refusal, never "no paths".
function commitStatuses(root: string, sha: string, parent: string): NamedStatus[] {
  const diff = gitOutcome(root, ['diff', '--name-status', '-z', '--no-renames', parent, sha]);
  if (diff.status !== 0) return invalid('github-git-failed', `Git could not read commit ${sha.slice(0, 12)}; nothing was posted; next: check signed-in Git and rerun the same command`);
  return parseNameStatus(diff.stdout);
}

/** How many uncommitted changes and untracked files a post leaves behind. Ignored files and the task file do not count. */
export function notIncluded(root: string, taskFile: string | undefined): number {
  const status = ownerGitOutcome(root, ['status', '--porcelain', '-z', '--untracked-files=all']);
  if (status.status !== 0) return invalid('github-git-failed', `Git could not read the working state: ${(status.stderr || status.stdout).trim()}; next: check signed-in Git and rerun the same command`);
  const entries = status.stdout.split('\0');
  let count = 0;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (entry.length < 4) continue;
    if (entry[0] === 'R' || entry[0] === 'C' || entry[1] === 'R' || entry[1] === 'C') i += 1; // -z renames carry the source as a second entry
    if (entry.slice(3) !== taskFile) count += 1;
  }
  return count;
}

export const notIncludedLine = (count: number): string => `Not included: ${count} uncommitted file(s).`;

export interface GitHubPlan {
  /** The newest commit on the current branch the GitHub repository already has. */
  readonly base: string;
  /** HEAD: the commit the bounty branch points at. */
  readonly head: string;
  /** Commits the branch would publish that GitHub lacks, oldest first. */
  readonly pushed: readonly { readonly sha: string; readonly subject: string }[];
  readonly publishedFiles: readonly { readonly commit: string; readonly files: readonly NamedStatus[] }[];
  readonly licence: { readonly file: string | null; readonly declared: string | null };
}

const LICENCE_NAME = /^licen[cs]e([._ -].*)?$/i;

export function planGitHub(root: string, repository: string, id: string): GitHubPlan {
  const head = gitOutcome(root, ['rev-parse', 'HEAD']).stdout.trim();
  if (!/^[a-f\d]{40}$/.test(head)) {
    return invalid('github-no-public-base', 'the current branch has no commits yet — there is nothing the GitHub repository can already have; next: commit the work, then run omakase-box post again');
  }
  const tips = remoteTips(root, repository, id);
  try {
    if (tips.length === 0) {
      return invalid('github-no-public-base', 'the GitHub repository reports no branches or tags — there is nothing public to point solvers at; next: push a branch to the GitHub repository first, then run omakase-box post again');
    }
    // The commits on the current branch the remote lacks, newest first — read
    // from what the remote itself reports, never a local tracking name.
    // --parents rides the same walk: each line's second field is the commit's
    // first parent, so no per-commit `rev-list --parents` is needed below.
    const stdin = `HEAD\n${tips.map(sha => `^${sha}`).join('\n')}\n`;
    const firstParents = new Map<string, string>();
    const unpushed = gitStdin(root, ['rev-list', '--stdin', '--topo-order', '--parents'], stdin)
      .split('\n').map(line => line.trim().split(/\s+/)).filter(fields => /^[a-f\d]{40}$/.test(fields[0] ?? ''))
      .map(fields => {
        if (fields[1] !== undefined) firstParents.set(fields[0]!, fields[1]!);
        return fields[0]!;
      });
    const unpushedSet = new Set(unpushed);
    // The newest commit the repository already has: the first commit in
    // topological order on the current branch that is not in the unpushed set.
    const base = gitOutcome(root, ['rev-list', '--topo-order', 'HEAD']).stdout
      .split('\n').map(line => line.trim()).find(sha => sha !== '' && !unpushedSet.has(sha));
    if (base === undefined) {
      return invalid('github-no-public-base', 'the current branch shares no commit with the GitHub repository — there is nothing public to point solvers at; next: fetch from the GitHub repository so the branches share a commit, or check origin');
    }
    const publishedFiles = unpushed.map(sha => ({ commit: sha, files: commitStatuses(root, sha, firstParents.get(sha) ?? EMPTY_TREE) }));
    // The licence fact, from the tree solvers will see: a licence file at the
    // branch root, plus the licence a package.json there declares.
    const rootEntries = gitOutcome(root, ['-c', 'core.quotepath=false', 'ls-tree', '-z', '--name-only', head]).stdout.split('\0');
    const licenceFile = rootEntries.find(entry => LICENCE_NAME.test(entry)) ?? null;
    let declared: string | null = null;
    // The root listing already answered whether package.json is there — the
    // blob is read only when it is.
    const packageJson = rootEntries.includes('package.json') ? gitBlob(root, head, 'package.json') : null;
    if (packageJson !== null) {
      try {
        const pkg = JSON.parse(packageJson.toString('utf8')) as { license?: unknown };
        if (typeof pkg.license === 'string' && pkg.license.trim() !== '') declared = pkg.license.trim();
      } catch { /* an unreadable package.json leaves declared null — a fact, not an error */ }
    }
    // One log --no-walk answers every commit-subject question, in the same
    // oldest-first order the pushed list is built in.
    const subjectShas = [...unpushed].reverse();
    const subjects = unpushed.length === 0
      ? []
      : git(root, ['log', '--no-walk=unsorted', '--format=%s', ...subjectShas]).split('\n');
    const pushed = subjectShas.map((sha, index) => ({ sha, subject: subjects[index] ?? '' }));
    return { base, head, pushed, publishedFiles, licence: { file: licenceFile, declared } };
  } finally {
    dropTipRefs(root, id);
  }
}
