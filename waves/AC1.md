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
- `kitchen/demo/bt11b-replay.mjs`: the narration says the issue stays open after `accept` and is closed by `close`.
- `scripts/sandbox-runs.mjs`: a finished run closes its bounty, so the next run of the same task posts a new one.
  `local-board-rehearsal.mjs` reads `close`'s new first line.
- Docs: `BOUNTY.md`, `BOUNTY-FORMAT.md`, `CONTRACTS.md` (states, D5, M15, BD3).

## Not changed

Who is owed, amounts, payment rules, `decisions.ts`, the issue's format block, the database, the website's lists and state
(they already go by the acceptance).

## Done when

- a. Type check and build pass; `ac1.test.ts` (tool and website) and the changed test files pass.
- b. `node scripts/test-edit-gate.mjs --wave AC1` exits 0 and lists every changed test below.
- c. The push run is green, and one full run (`run=full`) on the final commit is green on every job.

## Added to an existing file

- `tests/box/bounty/json-agreement.test.ts`: the test "the closed view", where `next` is null.
- `tests/box/bounty/bt115-submit.test.ts`: `submit` and solver `status` on an accepted bounty whose issue is open.

## Changed expectations

- tests/box/bounty/ap1-accept.test.ts::not merged: the working tree, HEAD, index and bounty branch are untouched — `accept` leaves the issue open, and the test now says so.
- tests/box/bounty/bt10.test.ts::accept leaves the issue text, edits included, exactly as it was — `accept` leaves the issue open, so the closed issue is asserted after `close`.
- tests/box/bounty/bt102.test.ts::a first copy commented and never closed the issue: the second copy closes it and posts nothing — `accept` leaves the issue open, so the closed issue is asserted after `close`.
- tests/box/bounty/bt104.test.ts::with no permission ever given, post and accept run without a prompt or a refusal — `accept` leaves the issue open, so the closed issue is asserted after `close`.
- tests/box/bounty/bt105.test.ts::accept posts the exact comment, closes the issue, keeps the bounty open, and prints the acceptance — renamed to "accept posts the exact comment, leaves the issue open, and prints the acceptance": `accept` no longer closes the issue.
- tests/box/bounty/bt105.test.ts::a repeat of the same accept sends nothing; a stop after the comment finishes the close and never posts twice — renamed to "a repeat of the same accept sends nothing and leaves the issue as it is, open or closed by hand": there is no close left for `accept` to finish; a stopped close is covered in ac1.test.ts.
- tests/box/bounty/bt105.test.ts::an accept the poster deletes or edits no longer counts, and another can be accepted on the closed issue — the issue is now closed by hand in the setup, since `accept` leaves it open.
- tests/box/bounty/bt105.test.ts::an `omakase unaccept` comment changes nothing — `accept` leaves the issue open.
- tests/box/bounty/bt105.test.ts::the website's record wins with every comment gone: status, look, accept and close say the same — `look` on an accepted bounty with an open issue names the solution and ends with `close`.
- tests/box/bounty/bt105.test.ts::accept tells the website once, the bounty and the comment and nothing else, and says what it holds — `accept` leaves the issue open.
- tests/box/bounty/bt105.test.ts::accept still ends the accepted solution while the issue is closed — the issue is closed by `close` before the second accept, since `accept` leaves it open.
- tests/box/bounty/bt107.test.ts::accept, then merge and accept the same pull request again: the accept stands, and GitHub has one comment — the bounty ends at `close`, not at `accept`.
- tests/box/bounty/bt107.test.ts::accept 61, then accept 62: refused already-accepted with the accept words, and nothing is posted — the bounty ends at `close`, so the closed issue is asserted after it.
- tests/box/bounty/bt107.test.ts::merged then accepted, with nothing accepted before: GitHub gets the same one comment — `accept` leaves the issue open, so the closed issue is asserted after `close`.
- tests/box/bounty/bt107.test.ts::look ends with the line that says what merging means: accept, with the reward then owed; the accepted one is named once accepted; another is told which is accepted — while the issue is open `look` names the accepted solution and ends with `close`; once closed it ends as before.
- tests/box/bounty/bt116.test.ts::accept of the merged pull request sends the accept comment and closes the issue once; accepting it again sends nothing — renamed to "accept of the merged pull request sends the accept comment once and leaves the issue open; close closes it": the rule changed.
- tests/box/bounty/bt116.test.ts::accept without look, after the merge on GitHub: the only comments are the accept comment and Applied, and the branch is kept until the default branch has the merge — `accept` leaves the issue open, so the closed issue is asserted after `close`.
- tests/box/bounty/bt118-stops.test.ts::BT118: $command, stopped after each outside call — the call table: `accept` no longer reads and patches the issue state, and `close` after an accept patches it.
- tests/box/bounty/bt119.test.ts::merged on GitHub as a %s counts with no accept comment, and close settles it — `close` now says `Closed:` or `Closed already:` before the accepted line.
- tests/box/bounty/bt19.test.ts::reads the whole journey as one document that agrees with the text view — accepted, --full unchanged — `close` ends the bounty before the ended view is read.
- tests/box/bounty/bt51.test.ts::a tip that belongs to no pull request: accept stands, close keeps the branch and pushes nothing — `accept` leaves the issue open, so the closed issue is asserted after `close`.
- tests/box/bounty/bt52.test.ts::the posting machine runs afterwards: it sees the bounty ended, and nothing is done twice — the other machine now runs `close` to end the bounty.
- tests/box/bounty/github.test.ts::lists facts, collects the answer, applies, closes and removes the branch — `accept` leaves the issue open, so the closed issue is asserted after `close`.
- tests/box/bounty/github.test.ts::a stranger comment carrying the exact accept words cannot stand in for the poster's — `accept` leaves the issue open, so the closed issue is asserted after `close`.
- tests/box/bounty/github.test.ts::routes the built CLI post, status and PR commands through the adapter — `accept` leaves the issue open, so the closed issue is asserted after `close`.
- tests/box/bounty/k14-start-budget.test.ts::every bounty command stays within its Git and gh start budget — `close` after an accept is one `gh` start more (9 to 10): it now closes the issue.
- tests/box/bounty/pf64.test.ts::accept and its payment line: only what one read of the website supports — an accepted, unclosed bounty gives `close` as its next step.
- tests/box/bounty/bt61-text.test.ts::the journey, command by command — a comment in the test: its `close` step now ends the accepted bounty.
- tests/box/bounty/bt61-text.snapshot.json — the help screen's `close` line is the new sentence; `status` after `accept` shows the bounty open with `close` next; `close` says `Closed:`.
- tests/platform/payment-history.test.ts::a bounty taken off by its own issue and put back is still paid — a paid bounty is read hourly, so the run waits 70 minutes, not 40, for the unreadable issue to be read.
- tests/box/bounty/answer.test.ts::an answer lands at answered and waits; a merge and `accept` end it — the bounty ends at `close`, which the test now runs before reading the ended list.
- tests/box/bounty/answer.test.ts::a conflict with .box/ untracked — the default state — is left to Git, and the bounty stays open — the same: `close` before the ended list is read.
- tests/box/bounty/pf15.test.ts::an owed payment shows in the overview and when asked about the bounty — `close` ends the bounty before the overview of a closed one is read.
- tests/platform/accept.test.ts::refunded, and the solver says they were paid: nothing is replaced until that is withdrawn — an accepted bounty is read hourly, so the run after the withdrawal is an hour on.
