import type { BountyRow } from './query.js';

export function attemptOf(row: Pick<BountyRow, 'id' | 'repository'>) {
  return {
    repository: row.repository,
    pull_request_base: `box-bounty/${row.id}`,
    take: 'Open a draft pull request in this repository against pull_request_base; the board polls GitHub and shows it as an attempt in progress.',
    reserves: false,
    submit: 'Mark the pull request ready for review on GitHub to submit the solution; the board polls its draft status. A draft reserves nothing.'
  };
}
