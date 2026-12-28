import type { BountyRow } from './query.js';

export function attemptOf(row: Pick<BountyRow, 'id' | 'repository'>) {
  return {
    repository: row.repository,
    pull_request_base: `box-bounty/${row.id}`,
    take: 'Open a pull request in this repository against pull_request_base. A draft is not shown as a solution yet.',
    reserves: false,
    submit: 'Mark the pull request ready for review on GitHub to submit the solution. A draft reserves nothing.'
  };
}
