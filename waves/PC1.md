# PC1: a bounty is its branch

Milestone: launch · Base: `c1b2b2e0` (`origin/master`) · Branch: `wave/PC1`
Owner decision: a bounty is its branch, whatever commit it is at. The poster may push to it like to any branch. `accept` only
records the choice; `close` finishes the bounty and removes the branch.
Horizon: short

## Outcome

`take` gives a folder at the branch's present tip. `look` shows the solver's own change, with the poster's commits left out.
`accept` touches no branch. `close` works with or without an accept, and removes the branch only when nothing on it would be lost.

## What changed

- `take.ts`: `box-solve/<id>` starts at the branch's present tip; `take.json` and the result name it.
- `collect.ts`: a solution is compared from one commit (`comparisonBase`): of the merge bases of its head with the branch tip,
  the pull request's base commit and the commit the issue names, the one closest to the head. `rebuild.ts`, `look.ts` follow.
- `attempt.ts`: `submit` counts from where the work left the bounty branch, or from the commit taken, whichever is closer to
  `HEAD`. `status` without the work folder reads an acceptance from GitHub.
- `close.ts`: `accept` no longer pushes or deletes; `close` accepts no refusal for a standing accept, marks a solution the
  poster merged, and removes the branch conditionally on the tip it checked. `merged-solutions.ts` loses the reading that
  only fed the old branch rule.
- Schemas: `accept@2` (no `branchKept`), `discover@4` (no `baseCommit`). Refusals `accepted` and `bounty-branch-moved` are gone.
- Website: the answers name the branch and no starting commit. The database column stays.
- Words: `SKILL.md`, `how-to.ts`, the `close` help, the website and package README, `BOUNTY.md`, `CONTRACTS.md`.

## Not changed

`reconcile.ts`, `decisions.ts`, who is owed, the issue's format block, the database.

## Done when

- a. `node scripts/workspace.mjs check`, `tsc --noEmit -p tsconfig.json` and `node scripts/workspace.mjs build` pass.
- b. `pc1.test.ts` and the changed test files pass.
- c. `node scripts/test-edit-gate.mjs --wave PC1` exits 0 and lists every changed test below.
- d. The push run is green, and one full run (`run=full`) on the final commit is green on every job.

## Changed expectations

