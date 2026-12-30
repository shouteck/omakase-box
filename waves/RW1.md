# RW1: the reward a bounty was posted with is the only one that counts

Milestone: launch · Base: `42988769` (`origin/master`) · Branch: `wave/RW1`
Horizon: short

A bounty has one reward: the amount the website read when it first listed it. Editing the issue afterwards changes
nothing: not what is shown, owed, charged or accepted. To offer another reward, the poster closes the bounty and posts
again. No command changes a reward.

## What changed

Website (`packages/box-platform`):

- The stored amount stays as first read, also for a bounty that disappears and comes back. A repository that stops being
  public has left the site and nothing of its unowed bounties is kept; public again, it is a new listing.
- The `reward_changed` mark is neither written nor read; a mark already stored is ignored. No migration.
- Automatic payment, one-click Stripe (page and saved card), PayPal and "I got paid" all use the posted amount. A
  request to pay needs no amount; one that names another amount is refused and nothing is charged.
- The pay window, payment panel, public answers (`/bounties/<id>.json`, feeds, account, MCP, OpenAPI) state one amount.
- The $1 minimum applies to a bounty not listed yet. A bounty above the poster's maximum is listed when the issue's
  reward is lowered or the maximum raised, and that amount is then the one.
- A payment on its way or recorded keeps its own amount. Payment records are not touched.

Tool (`packages/box-bounty`, `packages/box-cli`):

- For a listed bounty every amount printed or compared is the website's (`board.ts` `rewardOf`). When the website does
  not list the bounty or cannot be reached, it is the issue's.
- One `status` asks the website for all its listed bounties in one child process, under one 2.5 s deadline for the
  batch; the calls inside it run at the same time. A bounty the batch did not answer for has the issue's amount and is
  not asked again in that command. Payment facts stay at five bounties a command, fresh for five minutes. Closed
  bounties keep their own one batch. No amount is stored on the computer.
- Where neither the website nor the issue states a reward, `status --json` says `reward: null`, and the `next:` line of
  an unfinished post says `--reward <dollars>`.
- `accept` takes no `--reward`; the refusal `reward-edited`, `rewardDoubts` and the reads of the issue's edit history
  are gone. `post --reward` is unchanged.

Records: CONTRACTS.md states the rule as PY2 (hard stop 3) and drops D4 and M14; D5 says what `accept` records when the
issue's task or commit was edited. BOUNTY.md and BOUNTY-FORMAT.md state the rule once. The two guard breaks for D4 and
M14 are replaced by two for PY2 (the stored amount follows an edit; a request naming another amount is accepted), and
PY2 leaves the list of guarantees without a test.
`tests/box/bounty/SURFACE.txt` drops `accept --reward` and `reward-edited` by hand: the surface check's `--write` does
not write a removal without a new schema version, and the removal is ordered. `node scripts/surface.mjs` matches it.

## Changed expectations

- bt102.test.ts::reading is usable on its own: it returns the checked bounty and saves nothing — the bounty read from GitHub has no `editedByOther` field; edit history is not read
- bt102.test.ts::edited by an account GitHub does not name counts as another account — removed: it covers reading who edited the issue, which the tool does not do
- bt102.test.ts::a commit of its own under the bounty: the look names it, and an accept stated again with the amount is written — renamed to "…, and accept is written": accept takes no amount
- bt102.test.ts::the commit in the issue changed after the look: refused — renamed to "…: accept still names the solution looked at": no hold on an edited issue
- bt102.test.ts::it keeps nothing once posted: status lists the account's issues once, and an edit by another account needs --reward — renamed to "…holds nothing": accept is written
- bt106.test.ts::reward-edited names the present amount; a stated amount must equal it — removed: the refusal and the option do not exist
- bt107.test.ts::every refusal changes nothing: a moved or short commit, no commit, an accept of another pull request, a reward edited by another account — the edited-reward case leaves the list; the others are unchanged
- bt117.test.ts::a reward another account edited refuses a merge without --reward on the copy that posted it — replaced by "…holds nothing: accept on the copy that posted it is written"
- bt119.test.ts::a reward another account may have edited: nothing is accepted until the amount is stated — removed: nothing is stated again
- fx1.test.ts::says both figures and sends nothing — removed: it covers the message of `accept --reward`
- bt82.test.ts::lists every outward call exactly — the two GraphQL reads of edit history are not made
- accept.test.ts::reward edited on the issue: not charged — now "…the posted reward is charged, once"
- lk1-calls.test.ts::covers the states and the parts that come and go — the answer has no `issue_amount`; the reward equals the posted amount
- pages-board-and-pay.test.ts::PF63: when the issue says another reward, everyone reads both amounts and each of the owner's buttons names the one it pays — replaced: with an old mark, everyone reads the posted reward alone and the buttons name no amount
- pages-s12-pay-window.test.ts::a changed reward: the two buttons, the sum follows, and every payment sends it — removed: the pay window has no choice of amount
- pf74.test.ts::a page no longer payable — the row "the reward lowered under the minimum" is replaced by "the reward lowered in the issue: the page stays with the locked reward, which is charged, once"
- pf63.test.ts::an unedited reward still opens the one-click page at that reward, and the click needs no extra answer — the answer has no `reward_changed` field
- pf63.test.ts::a repository gone private leaves nothing of its rewards, keeps its payment record and shows neither: %s — the two rows count the stored rewards of a listed and of an already removed bounty without a second amount
- pf63.test.ts::an edit %s the merge to exactly the approved amount charges nothing on merge — now "…changes nothing: the posted reward is charged on merge, once"
- pf63.test.ts::an edit away from the approved amount stops the automatic charge, says so, and an edit back lets it run, once — removed: the previous case covers an edit, and nothing stops
- pf63.test.ts::a click on an edited bounty charges nothing until the owner names one of the two amounts — now "…pays the posted reward, once, and refuses any other named amount"
- pf63.test.ts::the owner's explicit choice of $%i is what is paid and recorded, once — removed: there is no choice of amount
- pf63.test.ts::changing the choice leaves only the last page payable — removed: there is no choice of amount
- pf63.test.ts::the board does not take an amount the issue no longer says: a stale choice is refused — removed: the amount does not come from the issue; "a $0 edit leaves the bounty listed at its posted reward" is added
- pf63.test.ts::taking the bounty off the board with a $0 edit does not reset the promise — replaced by "a bounty that disappears and comes back keeps its posted reward"
- pf63.test.ts::a charge already started is only looked up, never made, while the amounts disagree — now "a charge already started is made at its own recorded amount, whatever the issue says now"
- pf63.test.ts::the feed and the detail state both amounts while they differ, and only then — now "…state the posted reward alone, edited issue or not"
- k64-proof-map.test.ts::10. this repository: every hard-stop guarantee has at least one test, every id is real, the untagged list is exact — the floor of hard-stop guarantees goes from 6 to 5: D4 and M14 are one rule, PY2
- k66-guard-audit.test.ts::7. this repository: every hard-stop guarantee has a break, every break is current (find present once, test files exist and carry a tag for it) — the same floor, 6 to 5
- bt40.test.ts::guard: every BountyRefused/invalid message argument contains literal `next: ` — the floor of refusal sites goes from 148 to 147: the refusal `reward-edited` (`accept` on an edited reward) does not exist
- bt118-status.test.ts::is pinned for 1 and 5 open bounties, and status <id> does not grow with the number open — one outward call fewer in each count: the GraphQL read of edit history
- bt118-stops.test.ts::makes exactly the calls the table names, and keeps nothing when done — the four `accept` and `close` rows lose the `POST graphql` call, the read of edit history
- bt118-stops.test.ts::stopped after call %i (%s), the rerun finishes it — the same four rows, so one stop fewer in each
- pf68.test.ts::6b. a listed bounty removed, then back under a lower maximum, is listed again at its first reward — the removal is the issue being deleted: an edit of the reward does not remove a listed bounty
- bt60.test.ts::11. a row stored at 5 and read again at 0 is removed — now "…stays listed at 5": an edit of the reward changes nothing
- pf5.test.ts::asks at most five reads per command and speaks of a stated number of merged bounties — renamed to "reads the payment facts of at most five bounties…": all six open records are asked in the one batch, for their rewards; the sixth still has no payment fact and says "not read yet"

Test setup, with the same expectations: `finish.ts` passes no reward to accept.

## Done when

- a. Type check and build pass.
- b. `rw1.test.ts` (platform and tool) and the changed test files pass.
- c. `node scripts/test-edit-gate.mjs --wave RW1 --base origin/master` exits 0.
- d. The push run is green, and one full run (`run=full`) on the final commit is green on every job.

## Method

pstack feature playbook. `principle-subtract-before-you-add`: the second amount and the edit-history reads were removed
first; what was added is one function for the tool's amount (`rewardOf`).
