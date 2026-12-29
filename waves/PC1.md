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
- Words: `SKILL.md`, `how-to.ts`, the `close` help, the Get started page, the website answers and package README, `BOUNTY.md`, `CONTRACTS.md`.

## Not changed

`reconcile.ts`, `decisions.ts`, who is owed, the issue's format block, the database.

## Done when

- a. `node scripts/workspace.mjs check`, `tsc --noEmit -p tsconfig.json` and `node scripts/workspace.mjs build` pass.
- b. `pc1.test.ts` and the changed test files pass.
- c. `node scripts/test-edit-gate.mjs --wave PC1` exits 0 and lists every changed test below.
- d. The push run is green, and one full run (`run=full`) on the final commit is green on every job.

## Changed expectations

- tests/box/bounty/ap1-accept.test.ts::not merged: the working tree, HEAD, index and bounty branch are untouched — `accept` only records the choice, so the branch work is checked after `close`
- tests/box/bounty/ap1-accept.test.ts::accept, then a merge by hand, then accept again: the same end state, still one comment — `accept` only records the choice, so the branch work is checked after `close`
- tests/box/bounty/ap1-accept.test.ts::merged by hand, then accept: owed, the pull request marked merged, the branch gone, one comment — `accept` only records the choice, so the branch work is checked after `close`
- tests/box/bounty/ap1-accept.test.ts::merged on GitHub and in the default branch, then accept: the branch is gone, one comment — `accept` only records the choice, so the branch work is checked after `close`
- tests/box/bounty/ap1-accept.test.ts::merged on GitHub into the bounty branch only, then accept: the branch is its one holder and stays — `accept` only records the choice, so the branch work is checked after `close`
- tests/box/bounty/bt102.test.ts::merged elsewhere and squashed onto main: the accepted pull request is merged on GitHub, so close ends the bounty as accepted with no GitHub write — `close` works after any accept, so it ends an accepted bounty that was not merged here
- tests/box/bounty/bt102.test.ts::a live branch at another commit, or gone, is refused — `look` reads a solution whatever commit the branch is at, or with the branch gone; the title says so
- tests/box/bounty/bt105.test.ts::the website's record wins with every comment gone: status, look, accept and close say the same — `close` works after an accept
- tests/box/bounty/bt105.test.ts::accept tells the website once, the bounty and the comment and nothing else, and says what it holds — `accept` ends with `next: omakase-box close <id>`
- tests/box/bounty/bt105.test.ts::with a reward and no website, the payment line says it is not known whether paid — `accept` ends with `next: omakase-box close <id>`
- tests/box/bounty/bt105.test.ts::accept prints one JSON document with --json, and a refusal is one document too — `accept` ends with `next: omakase-box close <id>`
- tests/box/bounty/bt105.test.ts::close refuses while a solution is accepted — `close` works after an accept that was never merged, removes the branch and keeps the acceptance
- tests/box/bounty/bt115-take.test.ts::a bounty whose branch moved since the board read is refused and no take is recorded — `take` starts at the branch's present tip, whatever commit the board's answer names
- tests/box/bounty/bt116.test.ts::accept without look, after the merge on GitHub: the only comments are the accept comment and Applied, and the branch is kept until the default branch has the merge — `accept` no longer handles the branch, so it has no line about keeping it and ends with the `close` step
- tests/box/bounty/bt119.test.ts::merged on GitHub as a %s counts with no accept comment, and close settles it — the reason a branch stays is now that it has commits that are not in main
- tests/box/bounty/bt119.test.ts::an accepted solution that is merged nowhere is not closed over — `close` closes over an accept that was never merged; the branch goes and the acceptance stays
- tests/box/bounty/bt51.test.ts::a mark a moment after the push, as on real GitHub, finishes in the same command — `accept` only records the choice, so the branch work is checked after `close`
- tests/box/bounty/bt51.test.ts::a late mark keeps the branch at the head; the retry completes without a second push — `accept` only records the choice, so the branch work is checked after `close`
- tests/box/bounty/bt51.test.ts::a rewarded bounty whose branch is kept still says who was accepted — `accept` only records the choice, so the branch work is checked after `close`
- tests/box/bounty/bt51.test.ts::merged by hand then accept: GitHub marks the pull request merged, then the bounty branch goes; never the default branch — `accept` only records the choice, so the branch work is checked after `close`
- tests/box/bounty/bt51.test.ts::accept after a hand merge, the same — `accept` only records the choice, so the branch work is checked after `close`
- tests/box/bounty/bt51.test.ts::a refused push keeps the branch and says so; close pushes and finishes — `accept` only records the choice, so the branch work is checked after `close`
- tests/box/bounty/bt51.test.ts::a missing branch is never recreated: accept stands and pushes nothing — `accept` only records the choice, so the branch work is checked after `close`
- tests/box/bounty/bt51.test.ts::a tip that belongs to no pull request: accept stands, the branch is kept and nothing is pushed — `accept` only records the choice, so the branch work is checked after `close`
- tests/box/bounty/bt61-journey.test.ts::accept: the choice recorded, and the bounty branch finished once the solution is merged — `accept@2`: the choice is recorded and the branch is left for `close`
- tests/box/bounty/bt62.test.ts::the static surface is not empty: the walkers found the table, the codes and the refusals — two refusal names are gone, so the minimum count of refusals is 80
- tests/box/bounty/github-history.test.ts::refuses to collect when the bounty branch was changed outside the tool — `look` reads a solution after a commit is added to the branch; `close` keeps that branch, with the new reason
- tests/box/bounty/pf24.test.ts::an entry needs its id, repository, title and reward; with fewer or more other fields it is still listed — `discover@4` has no `baseCommit`
- tests/box/bounty/pf24.test.ts::a poster's title stays on one quoted line behind its prefix; an entry not in the board's shape is left out and counted — `discover@4`
- tests/box/bounty/pf25.test.ts::a bounty the board no longer lists as open, or whose branch moved, is refused by name — a moved branch is no longer refused; the title and assertions cover the other two refusals
- tests/platform/llms.test.ts::names the no-CLI path; the payment rules are tested where they are made — the website names no starting commit
- tests/platform/pf52.test.ts::names the branch to answer on in the detail and MCP, a draft shown only once ready — the website's answer names the branch and no starting commit
- tests/box/bounty/github.test.ts::lists facts, collects the answer, applies, closes and removes the branch — `close` removes the branch, so the test runs it after `accept`
- tests/box/bounty/bt118-stops.test.ts::makes exactly the calls the table names, and keeps nothing when done — `accept` makes no branch calls; the hand-merged row is now `close`
- tests/box/bounty/k14-start-budget.test.ts::every bounty command stays within its Git and gh start budget — the branch work moved from `accept` to `close`, and `look` compares from one of three commits (+2 Git starts)
- tests/box/bounty/bt40.test.ts::guard: every BountyRefused/invalid message argument contains literal `next: ` — two refusal sites are gone, so the minimum count of sites is 148
- tests/box/bounty/bt61-text.snapshot.json — the `close` help line, and `accept` ending with `next: omakase-box close <id>`
- tests/box/bounty/bt6b.test.ts::look, accept, status and close run no configured program — `close` works after an accept, so it is now run to its end
- tests/box/bounty/pf64.test.ts::accept and its payment line: only what one read of the website supports — `accept` ends with `next: omakase-box close <id>`
