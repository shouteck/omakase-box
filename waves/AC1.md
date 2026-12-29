# AC1: `accept` records the choice, `close` ends the bounty

Milestone: launch · Base: `0bc0c3a8` (`origin/master`) · Branch: `shouteck/ac1-accept-records-close`
Owner decision: `accept` means this solver is owed, and leaves the issue, the branch and the pull requests as they are.
`close` means the poster is finished: it closes the issue and removes the bounty branch. An open issue no longer means that a
bounty is taking solutions; the acceptance says that.
Horizon: short
Host and model: Claude Code, claude-sonnet-5-6.

## Outcome

`accept` writes the accept comment, tells the website and prints the result. `close` closes the issue and removes the branch
after an accept, after a merge on GitHub, or with nothing accepted. An accepted bounty stays in `status` until it is closed,
with `close` as its next step. No payment rule, amount or payee changes.

## What changed

- `accept.ts`: the acceptance leaves the issue as it is. `look` on a bounty with an accepted solution names it, and ends
  with `close` while the issue is open.
- `close.ts`: after an accept or a merge, `close` closes the issue, then finishes the branch; running it again finishes a
  stop between the two. Its first line is `Closed: <id>.` or `Closed already: <id>.`. JSON fields are unchanged.
- `render.ts`, `collect.ts`: an accepted, open bounty gives `close` as its next step, says one solution is accepted, and its
  list of open pull requests offers no accept command.
- `how-to.ts`: `CLOSE_WORDS` is the one sentence the how-to, the skill, the help screen and `close --help` use.
  `StartGuide.jsx` beside `close`: close the issue and remove the branch.
- `refresh.ts`: a bounty is read every minute while its issue is open, nothing is accepted and nothing is paid (or in
  dispute); every other one hourly. A change to its issue still brings it first in line. A payment taken back or refunded on
  a merged, unaccepted bounty brings the minute pace back. No migration.
- Docs: `BOUNTY.md`, `BOUNTY-FORMAT.md`, `CONTRACTS.md` (states, D5, M15, BD3).

## Not changed

Who is owed, amounts, payment rules, `decisions.ts`, the issue's format block, the database, the website's lists and state
(they already go by the acceptance).

## Done when

- a. Type check and build pass; `ac1.test.ts` (tool and website) and the changed test files pass.
- b. `node scripts/test-edit-gate.mjs --wave AC1` exits 0 and lists every changed test below.
- c. The push run is green, and one full run (`run=full`) on the final commit is green on every job.

## Changed expectations

