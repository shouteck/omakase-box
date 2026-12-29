// How a poster uses a solution: merge its commit with plain Git, then `accept`. The tool itself merges nothing.
import { spawnSync } from 'node:child_process';
import { acceptBounty, lookBounty } from '../../../packages/box-bounty/index.js';
import { git } from './support.js';

const succeeds = (repo: string, args: readonly string[]): boolean => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).status === 0;

/** A plain `git merge` of pull request n's commit into the current branch; `look` fetches the commit when it is not here. */
export function mergeByHand(repo: string, id: string, n: number, commit: string): void {
  if (!succeeds(repo, ['cat-file', '-e', `${commit}^{commit}`])) lookBounty(repo, id, n);
  if (!succeeds(repo, ['merge-base', '--is-ancestor', commit, 'HEAD'])) git(repo, ['merge', '-q', '--no-ff', '--no-edit', commit]);
}

/** `mergeByHand`, then `accept`: the bounty ends with the solution in the branch. */
export function mergeAndAccept(repo: string, id: string, n: number, options: { readonly commit?: string | undefined; readonly reward?: string | undefined }) {
  const commit = options.commit ?? '';
  mergeByHand(repo, id, n, commit);
  return acceptBounty(repo, id, n, commit, options.reward === undefined ? {} : { reward: options.reward });
}

/** `accept` alone, with the arguments `mergeAndAccept` takes: nothing is merged. */
export function acceptOnly(repo: string, id: string, n: number, options: { readonly commit?: string | undefined; readonly reward?: string | undefined }) {
  return acceptBounty(repo, id, n, options.commit ?? '', options.reward === undefined ? {} : { reward: options.reward });
}
