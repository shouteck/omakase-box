# AP1: remove `apply`; `accept` ends a bounty

Milestone: launch · Base: `3fb0887d` (`wave/ST1`) · Branch: `wave/AP1`
Owner decisions: the command `apply` is removed; the words of the skill text and the next steps, as given in the brief
Horizon: short

## Outcome

Omakase Box delivers solutions. The poster picks one with `accept`, and that ends the bounty. Bringing the code into a branch is
Git's. The tool has ten commands: post, status, look, accept, close, discover, take, submit, setup, help.

## What changed

- The command, its options, help line, JSON document and exports are gone, with `answer.ts`, `ignored.ts` and `ownerMerge`,
  which nothing else used.
- `accept` never merges into or changes the poster's working branch. After it records the acceptance it does the same clean-up
  `close` does (`finishBranch`), only when the accepted commit is contained in HEAD or GitHub marks the pull request merged.
  Running the same `accept` again does the clean-up that became possible since. A clean-up that cannot finish leaves the
  acceptance standing and prints `Branch kept: …`; JSON carries `branchKept`.
- Printed next steps offer `accept` alone; an accepted solution reads `next: #<n> is accepted`.
- The skill text's command block and five bullets are the given words; the skill repository copy is regenerated.
- Docs, the website's `/start` page, the local rehearsal and the sandbox run scripts follow. Sandbox run 6 is "merge, then
  accept".
- The rules for who is owed and the website's payment code are unchanged.

## Surface removals (ordered by the brief)

- command `apply`, its options and positionals
- JSON document `apply@4` and its fields
- refusals `accept-incomplete`, `ignored-file-in-the-way`, `merge-conflict`, `merge-failed`

## Changed expectations
