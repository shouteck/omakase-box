# PC1: a bounty is always the commit it was posted with

Milestone: launch · Base: `c1b2b2e0` (`origin/master`) · Branch: `wave/PC1`
Owner decisions: the issue names the posted commit; commits added to the bounty branch afterwards are ignored by `take` and `look`
Horizon: short

## Outcome

`take` gives a folder at the posted commit, `look` compares a solution with that commit, and both work when commits are added to
the bounty branch after posting. A branch that does not contain the posted commit is refused by `take`.

## What changed

- `take.ts`: the clone checks nothing out; `take` requires the posted commit to be in the branch (`bounty-branch-moved`
  otherwise) and makes `box-solve/<id>` at that commit. `take.json` and the result name it.
- `collect.ts`: `checkedSolution` requires only that the solution descends from the posted commit, and compares with it. Its
  refusal names that commit. The `accepted` parameter is gone.
- `look.ts`: the read of the branch tip and of the acceptance, which fed that parameter, is gone.
- `merged-solutions.ts`: `requireBranchUnchanged` is gone.
- `close.ts`: before the accepted commit is pushed to the branch, the branch tip must be contained in it; otherwise the branch
  is kept as `changed outside the tool` and nothing is pushed. The push is never forced.
- `github-bounty.ts`: a header comment.
- `BOUNTY.md`, `CONTRACTS.md` (R6, M13, the refusal list).
- `tests/box/bounty/pc1.test.ts`: new.

## Not changed

`reconcile.ts`, `rebuild.ts`, `keptBy`, who is owed, `submit`, `status`, the website, `SKILL.md`.

## Done when

- a. `node scripts/workspace.mjs check`, `tsc --noEmit -p tsconfig.json` and `node scripts/workspace.mjs build` pass.
- b. `pc1.test.ts` and the changed test files pass.
- c. `node scripts/test-edit-gate.mjs --wave PC1` exits 0 and lists every changed test below.
- d. The push run is green, and one full run (`run=full`) on the final commit is green on every job.

## Changed expectations

- tests/box/bounty/bt102.test.ts::a live branch at another commit, or gone, is refused — `look` compares with the posted commit, so a commit added to the branch, or a removed branch, does not stop it; the test is now titled "a commit added to the live branch, or the branch gone, does not stop look: the solution is compared with the posted commit"
- tests/box/bounty/github-history.test.ts::refuses to collect when the bounty branch was changed outside the tool — `look` now reads the solution after a commit is added to the branch; `close` still keeps that branch; new title "a commit added to the bounty branch does not stop look, and close keeps that branch"
- tests/box/bounty/bt51.test.ts::a tip that belongs to no pull request: accept stands, the branch is kept and nothing is pushed — the reason is now `changed outside the tool`, decided before any push, instead of a refused push
- tests/box/bounty/pf25.test.ts::a bounty the board no longer lists as open, or whose branch moved, is refused by name — the title states the new rule: the branch does not contain the listed commit; the assertions are unchanged
- tests/box/bounty/bt115-take.test.ts::a bounty whose branch moved since the board read is refused and no take is recorded — the title states the new rule; the assertions are unchanged
