# IM1: `status` reads merges from GitHub only

Milestone: launch · Base: `70f15ad4` (`origin/master`) · Branch: `wave/IM1`
Owner decisions: `status` shows a solution as waiting for `accept` only when GitHub marks its pull request merged (or may be merged)
Horizon: short

## Outcome

`status` lists a solution as waiting for the poster's choice only when GitHub marks its pull request merged, or may be merged.
Open pull requests are read from GitHub's listing as before; `status` no longer compares them with the local Git history of this
copy, so a solution merged by hand into the poster's branch is not named as waiting.

## What changed

- `collect.ts`: the status refresh no longer compares open pull requests with local Git. The function that did (`openInMain`)
  and the imports only it used are gone.
- `record.ts`: the `inMain` field is gone. A record saved with it still loads; the field is simply not read.
- `accept.ts`: `notAccepted` returns the merged solutions only, with states `merged` and `may-be-merged`.
- `render.ts`: `status` prints no `is in main, not accepted` line.
- `tests/box/bounty/SURFACE.txt` and `bt99.test.ts`: the derived values of `box-bounty/status@8` `notAccepted[].state` are
  `may-be-merged|merged`. The schema name `box-bounty/status@8` is unchanged.
- `bt117-merged.test.ts`: the case for an open solution merged by hand into this copy's branch now expects `status` to say nothing
  about it, and `notAccepted` to be empty. The rest of the case (no writes, the bounty still posted) is unchanged.
- Nothing else in the repository, its documents or architecture files mentioned `inMain` or the in-main state. Earlier waves are
  not edited.

## Not changed

- The branch clean-up in `accept` and `close` (`finishMerged`, `held` in `close.ts`).
- Pull requests merged on GitHub: their reading, the merged list and `landed` are as before.
- The website, `SKILL.md`.

## Done when

- a. `node scripts/workspace.mjs check` and `node_modules/.bin/tsc --noEmit -p tsconfig.json` pass on the wave commit.
- b. `node scripts/workspace.mjs build` passes.
- c. `bt117-merged.test.ts`, `bt99.test.ts` and `bt62.test.ts` pass locally (`--maxWorkers=2`).
- d. `node scripts/test-edit-gate.mjs --wave IM1` exits 0 and lists every changed test below.
- e. The push run is green, and one full run (`run=full`) on the final commit is green on every job.

## Changed expectations

- tests/box/bounty/bt117-merged.test.ts::an open solution merged by hand into this copy's branch is not named, and nothing changes by itself — `status` no longer compares open pull requests with local Git, so the case now expects no "not accepted" line and an empty `notAccepted`; the title says the same and the no-writes and still-posted checks stay
- tests/box/bounty/bt99.test.ts::the values lines are derived, including the open stage list and the one closed source list — the derived states of `notAccepted[].state` are now `may-be-merged|merged`; the `in-main` state is removed with the local comparison, and the schema name `box-bounty/status@8` is unchanged
