// SQL conditions that both store.ts and to-do.ts build their own constants from, so they sit in a file that imports neither.

/** A paid_clicks row is a record of payment only when the solver wrote it about themself ("I got paid") and has not withdrawn it. */
export const SOLVER_SAID = (row = 'paid_clicks'): string => `${row}.withdrawn = 0 AND ${row}.by_login = ${row}.to_login COLLATE NOCASE`;
/** Not settled: no provider has the payment, and the solver has not said they got paid. `b` is a row of bounties. */
export const UNSETTLED_WHERE = [`NOT EXISTS (SELECT 1 FROM charges c WHERE c.bounty_id = b.id AND c.state IN ('paid', 'disputed'))`,
  `NOT EXISTS (SELECT 1 FROM paid_clicks k WHERE k.bounty_id = b.id AND ${SOLVER_SAID('k')})`];

/** False for a bounty kept only for its payment (PF74, KA1): its issue or repository can no longer be read. Every list has this. */
export const ON_GITHUB = 'b.gone_at IS NULL';

/** DK1: an open bounty of one task: what the question answers and what stops a second one being saved. A settled bounty is
    not one, whatever its issue says here: it left the circle, so a close on GitHub is not read. `b` is a row of bounties.
    Takes the repository, the poster's id and the task's key. */
export const OPEN_SAME_TASK = ['b.repository = ?', 'b.poster_id = ?', 'b.task_key = ?', `b.issue_state = 'open'`, ON_GITHUB, ...UNSETTLED_WHERE].join(' AND ');
