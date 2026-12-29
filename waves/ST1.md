# ST1: the new text of the skill

Milestone: launch · Base: `61f00790` (origin/master) · Branch: `wave/ST1`
Owner decisions: the words given in the brief, word for word; the three facts proven by the tests named below
Horizon: short

## Outcome

The words an agent gets on how to use the tool are the decided text. The text is one source, `packages/box-bounty/how-to.ts`,
and the installed skill, the skill repository copy, `/llms.txt` and the MCP `how_to_use` answer are made from it.

## Scope

- Write: `packages/box-bounty/how-to.ts`, `packages/box-bounty/render.ts` (the help line), the two READMEs, `docs/box-v4/BOUNTY.md`
  (the one sentence), the generated skill copy, and the tests and snapshot that quote the replaced words.
- Do not touch: the live site, Install, the Solve section and the closing help line of the skill text.

## Done when

- The skill text has the sections Install, Post a bounty, Solve a bounty, Payment, Rules and the closing help line, and the
  three sections named in the brief carry the decided words (`bt61-text.test.ts`, `pf16.test.ts`, `pf6.test.ts`).
- `node scripts/launch-skill.mjs --check` passes on the generated skill copy (`pf6-listings.test.ts`).
- `/llms.txt` and the MCP answer render the same text on the address asked; the address in the new text is replaced
  (`llms.test.ts`, `account.test.ts`, `machine.test.ts`).
- The three facts in the brief have a test each (below).
- The push run and one full run are green on the final commit.

## Facts

- a. `post` publishes the current commit with its history, unpushed commits included:
  `github-history.test.ts::publishes unpushed commits unchanged — count, identifiers and order preserved`.
- b. `post` publishes none of the uncommitted changes, staged, unstaged or untracked:
  `github-history.test.ts::uncommitted changes and untracked files stay home, and post counts them` (unstaged, untracked) and
  `github-history.test.ts::staged changes stay home as well: the branch is HEAD, and post counts the staged file` (staged, new).
- c. After `look <id> <n>` and `accept <id> <n> <commit>`, `git checkout <commit shown by look> -- <file>` brings the solver's
  version of the file into the poster's checkout:
  `github-history.test.ts::after look and accept, git checkout of the commit look shows brings the solver's file into the poster's checkout` (new).
  The commit shown by look is the full commit in the `next:` line of its report; the test reads it from there.

## What changed

- `packages/box-bounty/how-to.ts`: Post a bounty, Payment and Rules are the decided text. Install, Solve a bounty and the
  closing line are as they were.
- `packages/box-bounty/render.ts`: the help line reads "The task and every commit on your branch become public."
- `README.md` and `docs/box-v4/launch/skill-repo/README.md`: the payment line reads "Set up payment on ..." and the
  "To solve" line is the decided one. Nothing else in them changed.
- `docs/box-v4/BOUNTY.md`: the same one sentence as the help line.
- `docs/box-v4/launch/skill-repo/skills/omakase-box/SKILL.md`: regenerated with `node scripts/launch-skill.mjs --write`.
- `StartGuide.jsx` ("What becomes public?") is not changed: "Your task and everything you commit" does not contradict the new
  text.
- Post a bounty's bullets are the five the owner set in the final handoff: `post` (TASK.md and every commit on the current branch), the solver's view, the maximum, merging and accepting, and that nothing notifies a poster of new solutions. The merge bullet is two bullets in the final handoff: `apply`, or merging the pull request on GitHub, also accepts the solution, and a plain `git merge` does not; accepting is final, and the owner then owes the reward. That makes six bullets. The bullet on taking part of a solution with Git is gone from the text; fact c is proven by its test alone.
- New tests: the staged-change test and the look-and-accept checkout test in `github-history.test.ts`.

## Changed expectations

- tests/box/bounty/bt53.test.ts::5. the solving half is in the README: find a bounty, and connect Stripe to be paid; no permission step — the README's "To solve" line is the decided one; the test checks its new first sentence
- tests/box/bounty/bt61-text.snapshot.json::help text — the help line under Post a bounty (`omakase-box help`) now reads "The task and every commit on your branch become public."; the rest of the snapshot is unchanged
- tests/box/bounty/pf16.test.ts::states the decision facts, carries the marker, and steers nobody — the Stripe fact is the decided sentence on the poster's setting; the word check sets that one sentence aside and checks the rest
- tests/box/bounty/pf6.test.ts::the skill is a trusted front door to local execution and read-only discovery — the Stripe fact is the decided sentence; the promise check sets that one sentence aside and checks the rest
- tests/box/bounty/pf6-listings.test.ts::the README stays within five lines and covers both needs — the decided "To solve" line says the poster "must have it turned on"; the promise check sets that one sentence aside and checks the rest
- tests/platform/account.test.ts::the how-to text tells a solver where to connect a way to be paid, on the address asked — the Posting and Solving rule lines are removed by the decided text; the test checks the decided Payment paragraph and the maximum line on the address asked, and that no other address is named
- tests/platform/llms.test.ts::is plain text in the llms.txt shape: a title, a summary, then sections of links — the decided text adds the Payment section between Solve a bounty and Rules
