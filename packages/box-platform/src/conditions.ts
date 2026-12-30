// SQL conditions that both store.ts and to-do.ts build their own constants from, so they sit in a file that imports neither.

/** A paid_clicks row is a record of payment only when the solver wrote it about themself ("I got paid") and has not withdrawn it. */
export const SOLVER_SAID = (row = 'paid_clicks'): string => `${row}.withdrawn = 0 AND ${row}.by_login = ${row}.to_login COLLATE NOCASE`;
/** Not settled: no provider has the payment, and the solver has not said they got paid. `b` is a row of bounties. */
export const UNSETTLED_WHERE = [`NOT EXISTS (SELECT 1 FROM charges c WHERE c.bounty_id = b.id AND c.state IN ('paid', 'disputed'))`,
  `NOT EXISTS (SELECT 1 FROM paid_clicks k WHERE k.bounty_id = b.id AND ${SOLVER_SAID('k')})`];

/** A bounty kept only for what is owed (PF74): its issue or repository can no longer be read. Every public read has this. */
export const ON_GITHUB = 'b.gone_at IS NULL';
