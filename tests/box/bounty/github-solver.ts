import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { applyBounty, closeBounty, gitOutcome, loadRecord, lookBounty, postBounty, renderStatus } from '../../../packages/box-bounty/index.js';
import { gitBlobs, gitIndexWrite, gitWriteBlob } from '../../../packages/box-bounty/git.js';
import type { IndexChange } from '../../../packages/box-bounty/git.js';
import { commitFor, githubRepository, prHead } from './github-fixture.js';
import { nextReward } from './owner-settings.js';

// BT107: apply on a posted bounty names its pull request and commit. A call that names no number takes the one pull request.
const appliedTo = (repo: string, n?: number): { n: number; commit: string } | undefined => {
  const prs = worlds.get(repo)?.state().prs ?? [];
  const named = n ?? (prs.length === 1 ? prs[0]!.number : undefined);
  return named === undefined ? undefined : { n: named, commit: worlds.get(repo)!.run(() => commitFor(repo, '', named)) ?? '' };
};
/** The head pull request n holds on this repository's stand-in, for a command line run outside it. */
export const shownCommit = (repo: string, n: number): string => worlds.get(repo)!.run(() => prHead(n)) ?? '';
import { CLI_DIST, git, ownerSays, runRoot } from './support.js';

type World = ReturnType<typeof githubRepository>;
const worlds = new Map<string, World>();
const worldFor = (repo: string): World => {
  let world = worlds.get(repo);
  if (world === undefined) { world = githubRepository(repo); worlds.set(repo, world); }
  return world;
};

export interface Posting {
  /** The first line of the task; without one, TASK.md is the task as it stands. */
  readonly title?: string;
  readonly reward?: string;
}

/** Post a bounty from this repository through the real `post`, against its own stand-in. */
export function post(repo: string, options: Posting = {}) {
  let taskPath = join(repo, 'TASK.md');
  if (options.title !== undefined) {
    const file = join(runRoot('task'), 'TASK.md');
    writeFileSync(file, `${options.title}\n\n${readFileSync(taskPath, 'utf8')}`);
    taskPath = file;
  }
  const result = worldFor(repo).run(() => postBounty({ root: repo, taskPath, reward: options.reward ?? nextReward() }));
  if (result.outcome !== 'posted') throw new Error(`post: ${result.outcome}`);
  return { id: result.record.id, record: result.record, destination: result.record.github.issue!.url };
}

// These fixtures represent a contributor's plain working tree. Posting and
// collecting always exercise the GitHub adapter, its publication and a PR.
export function postToGitHub(repo: string, options: Posting = {}) {
  const result = post(repo, options);
  const tip = result.record.github!.commit;
  const destination = join(runRoot('BT15-solver'), 'working');
  mkdirSync(join(destination, 'repo'), { recursive: true });
  const listing = git(repo, ['ls-tree', '-r', '-z', tip]);
  const files: string[] = [];
  for (const entry of listing.split('\0')) {
    const match = /^\d+ blob [a-f\d]+\t(.+)$/s.exec(entry);
    if (match?.[1] !== undefined) files.push(match[1]);
  }
  // One cat-file --batch reads every blob — a solver copy used to pay one
  // process per file (K23).
  const blobs = gitBlobs(repo, tip, files);
  for (const file of files) {
    const bytes = blobs.get(file) ?? null;
    if (bytes === null) throw new Error('solver fixture blob missing');
    const target = join(destination, 'repo', ...file.split('/'));
    mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, bytes);
  }
  return { ...result, destination };
}

export function pullRequestFor(repo: string, id: string, working: string): number {
  const world = worldFor(repo);
  const changes: IndexChange[] = [];
  const walk = (dir: string, parent = ''): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = parent === '' ? entry.name : `${parent}/${entry.name}`;
      const absolute = join(dir, entry.name);
      if (entry.isSymbolicLink()) changes.push({ path, mode: '120000', sha: gitWriteBlob(repo, Buffer.from(readlinkSync(absolute))) });
      else if (entry.isDirectory()) walk(absolute, path);
      else changes.push({ path, mode: '100644', sha: gitWriteBlob(repo, readFileSync(absolute)) });
    }
  };
  walk(join(working, 'repo'));
  const index = join(runRoot('BT15-solver-index'), 'index');
  const env = { GIT_INDEX_FILE: index };
  const base = world.run(() => loadRecord(repo, id).github!.commit);
  gitOutcome(repo, ['read-tree', '--empty'], env);
  gitIndexWrite(repo, index, changes);
  const tree = gitOutcome(repo, ['write-tree'], env).stdout.trim();
  const n = world.state().prs.length + 1;
  const commit = git(repo, ['commit-tree', tree, '-p', base, '-m', `BT15 solver PR ${n}`]);
  world.run(() => world.prCommit(commit, 'solver', changes.map(change => change.path), `box-bounty/${id}`));
  return n;
}

export function collectPullRequest(repo: string, id: string, working: string) {
  const n = pullRequestFor(repo, id, working);
  return worldFor(repo).run(() => lookBounty(repo, id, n));
}
export function applyPullRequest(repo: string, id: string, working: string) {
  const n = pullRequestFor(repo, id, working);
  return worldFor(repo).run(() => applyBounty(repo, id, n));
}
export const applyGitHub = (repo: string, id: string, n?: number) => {
  const world = worlds.get(repo);
  const target = appliedTo(repo, n);
  const run = () => applyBounty(repo, id, target?.n, target === undefined ? undefined : { commit: target.commit });
  return world === undefined ? run() : world.run(run);
};
export const closeGitHub = (repo: string, id: string, reason?: string) => {
  const world = worlds.get(repo);
  return world === undefined ? closeBounty(repo, id, reason) : world.run(() => closeBounty(repo, id, reason));
};
/** A read of a posted bounty asks GitHub, so it runs where that bounty's stand-in answers. */
export const onGitHub = <T>(repo: string, read: () => T): T => worlds.get(repo)!.run(read);
export const statusGitHub = (repo: string, options?: Parameters<typeof renderStatus>[1]) => {
  const world = worlds.get(repo);
  return world === undefined ? renderStatus(repo, options) : world.run(() => renderStatus(repo, options));
};
export function solverCli(repo: string, ...args: string[]) {
  const world = worlds.get(repo);
  const run = () => spawnSync(process.execPath, [CLI_DIST, 'bounty', ...args, '--repo', repo], { encoding: 'utf8', env: process.env });
  return world === undefined ? run() : world.run(run);
}
