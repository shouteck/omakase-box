# DK1: the website can say whether a task is already open

Base: `f85b7c51` (`origin/master`) · Branch: `wave/dk1-same-task`

## What changed

- `taskKeyText` in `task-text.ts` is the text two posts of one task share. A bounty's `task_key` is the SHA-256 of it,
  written wherever the website writes the task and emptied with it. It is indexed and not unique: two open bounties may
  hold the same task.
- `POST /api/posting-allowed` takes `{"poster", "reward", "repository", "task"}` and answers, all 200: the open bounty of
  that task (`already-open`, with its issue, reward, commit, whether a solution is accepted and how many solutions by
  others are open), else `above-maximum`, else `{"allowed": true}`. It reads nothing from GitHub and writes nothing.
- `GET /api/posting-allowed` and the tool's `post` are as before: nothing calls the new form yet.
- `migrations/dk1.sql` runs before the deploy, in either order with `cr1.sql`; `migrate.mjs` prints it after `cr1.sql`, so
  that a migrated board has its columns in the order `schema.sql` has them.
- Nothing is filled by the migration. `cr1.sql` marks every bounty the website asks GitHub about, so the first reading
  after the deploy fills `task_key`. Had `cr1.sql` gone out earlier, the marks need clearing once (DEPLOY.md).
- A bounty the website no longer asks about, because it is paid or disputed, keeps an empty `task_key`.

## Tests

- New: `tests/platform/dk1.test.ts`: the tool's and the website's fingerprint of one task, the answers, the migration.
- `pf37`, `cr1-migration` and `lb1` run `dk1.sql` too, so that a migrated board still compares equal to a new one.
- No test is removed and no expected outcome changes.

## Method

- Read no pstack skill file, so no principle is named as changing a decision.
