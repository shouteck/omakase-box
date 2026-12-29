# FX3: one rule for what is accepted, used by the tool and the website

Milestone: launch · Station: packaging · Base: `d8f34532`, with master `946041ca` merged in · Branch: `wave/FX3`
Owner decisions: the rule as written in the brief
Horizon: short

## Outcome

The tool and the website decide what is accepted with one module, `packages/box-bounty/decisions.ts`. The poster's
comment asks for the acceptance; the website's record of it is final. There is no `unaccept` command.

## Scope

- Write: `packages/box-bounty`, `packages/box-platform` (its sources, stand-in, migration and texts), the product texts
  that state the rule, the live-run script, tests.
- Do not touch: anything live.

## Done when

- One table of cases gives one answer through the module, the tool's reading and the website's reading, and the query
  form of "counts as merged" picks the same rows as the shared function (`decisions.test.ts`).
- The website cases hold: long lists over several runs, a list that fails halfway, a record that stays when the comment
  is edited or deleted, the one case after a full refund (`accept.test.ts`).
- The tool goes by the website's record where it has one, and by comments and merges where it does not (`bt105.test.ts`).
- The push run and one full run are green on the final commit.

## Lenses

- [x] **Security:** only the poster's own unedited comment is a decision; another account's comments are never held, so
  they grow nothing (tested with 600). The record is written by one statement that carries its conditions. The website's
  answer counts in the tool only for the same bounty, repository and issue number.
- [x] **User experience:** `unaccept` is gone from help and docs, and the words say an accept is final before it is made.

## What changed

- `decisions.ts`: what a decision comment is, what a solution is, what counts as merged, which one stands, and that a
  recorded acceptance wins.
- Tool: `accept`, `apply`, `close`, `status`, `look` and the rebuild read through it, with one read of the website per
  bounty per command; `status` keeps its limit of reads. `accept` and `apply` refuse the poster's own pull request
  (`pull-request-not-on-bounty`). `unaccept`, its options, JSON document, exports and refusals are removed.
- Website: the first standing accept is inserted into `acceptances` and no later reading changes or deletes it. Without
  a row, the comments are read to their end; a long list keeps the accepts in `decision_scan/<id>`. After a full refund,
  while no other payment is under way and the solver has not said they were paid, a later accept naming another solution
  replaces the row, unless the recorded one is merged. The commits request is gone.
- The direct accept call: `POST /api/bounties/<id>/accepted` (`src/accepted-call.ts`), with no sign-in, records through
  the code the minute run uses and starts no payment. It reads GitHub at most three times; a longer list is left to the
  run, which takes that bounty first. The limits are counted in one `meta` row, `accept_calls`, holding the readings of
  the last minute (20 at most). `accept`, `apply` and `close` call it once, and their `--json` gains `recorded`.
  The read-only public calls (MCP, OpenAPI, the how-to text) do not include it.
- `scripts/sandbox-runs.mjs`: run 4 is an accept with no solver account: nothing is charged and the bounty stays owed.
- `migrations/pf77.sql`: run after the deploy, after `pf76.sql`.
- `SURFACE.txt`: the `unaccept` lines and the refusals only it raised are taken out by hand, since the writer of that
  file does not remove lines. `box-bounty/status@8` is unchanged.

## Changed expectations

- bt105.test.ts::a second solution is refused while the first stands; the refusal names unaccept — the command is removed; the refusal names the accepted solution and no next step
- bt105.test.ts::the decision the tool reads is the first valid accept after the latest unaccept, as the website reads it — the command is removed; the decision is asked of the shared module
- bt105.test.ts::the exact comment texts match the website's own forms, so the two readers cannot drift apart — there is one form for both readers; replaced by "the exact comment text is the form both readers take"
- bt105.test.ts::unaccept withdraws the acceptance through the board; the bounty is open again, and a later accept stands — the command is removed
- bt105.test.ts::unaccept refuses when the board cannot be read, and when nothing is accepted; nothing is sent — the command is removed
- bt105.test.ts::unaccept refuses once payment has started, and sends nothing — the command is removed
- bt105.test.ts::unaccept goes on in every charge state where nothing was paid, and refuses in every other; a recorded payment refuses — the command is removed
- bt105.test.ts::a stop halfway through unaccept (comment posted, issue still closed) is finished by the rerun, with no second comment — the command is removed
- bt105.test.ts::close refuses while a solution is accepted and names unaccept — the command is removed; close refuses and names no command
- bt105.test.ts::accept and unaccept print one JSON document each with --json, and a refusal is one document too — the command is removed; the accept and refusal documents are still checked
- bt107.test.ts::look ends with the line that says what merging means: both settle it with a reward owed; apply once one is accepted; unaccept first for another — the command is removed; the line says which solution is accepted
- bt116.test.ts::accept of another pull request is refused already-accepted naming the merged one; unaccept is refused, the solver is owed — the command is removed
- bt119-apply.test.ts::close removes the branch once; a second close says so; neither writes a comment — the command is removed, and with it the text the test looked for
- tests/box/bounty/bt61-text.snapshot.json — help: the accept line says it is final, and the `unaccept` line is gone because the command is removed
- bt62.test.ts::the static surface is not empty: the walkers found the table, the codes and the refusals — the command table has 11 commands, not 12: the command is removed
- github.test.ts::routes the built CLI post, status and PR commands through the adapter — the solver is not the poster, since the poster's own pull request is no solution
- github.test.ts::lists facts, collects the signed-in author, applies, closes and removes the branch — same reason; the solver is another account than the signed-in one
- accept.test.ts::unaccept before a charge: nothing is charged, and accepting B then pays B — the command is removed; the same case is run with a deleted accept
- accept.test.ts::unaccept found by the re-read before the charge: nothing is charged — the command is removed
- accept.test.ts::unaccept after a payment: the payment stands and nobody else is paid — the command is removed
- accept.test.ts::unaccept after it closed clears it: nothing is charged (the issue closed too: %s) — the command is removed
- accept.test.ts::accept A, unaccept, accept B, B closed unmerged: scanned again, B is still owed — the command is removed; the same case is run with a deleted accept
- accept.test.ts::the detail says accepted, names the solution, is not open, and the feed leaves it out until unaccepted — the command is removed; the test says it stays so with the comment deleted
- accept.test.ts::accept A, unaccept (handled), accept B, the same unaccept read again: B stays — the command is removed
- accept.test.ts::an unaccept during a payment in flight that then fails: the acceptance stands — the command is removed; the same case is run with a deleted accept and the record stands
- accept.test.ts::GitHub not answering the commit question: tried again later — the website does not ask for a pull request's commits; the named commit is kept and decides nothing
- accept.test.ts::an accept on a pull request already closed unmerged is refused — a pull request into the bounty branch is a solution whatever its state, so the accept stands
- accept.test.ts::a refused accept, its pull request reopened, scanned again: nothing is accepted — no refusal is kept; an accept read before its pull request was stands at a later turn

Also changed, with the same titles or the reason above:

- accept.test.ts::accept by %s: nothing is charged: no row for a commit that is not on the pull request, since the named
  commit decides nothing.
- pf28.test.ts: setup only, five reads a run instead of six, since no commits are asked for, and an issue is marked
  changed by an edit instead of an accept.
- s8-completed.test.ts: seed only, the poster's own pull request carries the poster's GitHub id, as GitHub gives it.
- bt117-merged.test.ts: a bounty branch starts at the posted commit, so a pull request whose head is already in it has
  no commits; the case kept names that head as its own merge.
- bt116.test.ts, bt118-stops.test.ts, bt119-apply.test.ts, bt40.test.ts, bt82.test.ts, pf5.test.ts: their `unaccept`
  steps and rows are gone because the command is removed. bt40's rule that a refusal names a next step leaves out the
  two final refusals, whose words the owner set without one.
- pf5.test.ts::no command that changes something or reads sends the website anything but reads — the tool tells the
  website about an accept, so the one call that is not a read is checked: its address and that it names only the comment.
- bt82.test.ts::lists every outward call exactly — one more outward call, the telling of an accept.
- bt65.test.ts::4. every command answers --help with usage, exit 0, and changes nothing — 11 commands or more, not 12:
  the command is removed.
- k84-quick-select.test.ts::the real bounty tests read the website files they name (charge-words through a .js import) — no
  bounty test reads that file now; the same scan is checked with `feed.ts`, which one does.
- pf27.test.ts: setup only, the solver is another account than the poster. pf6-listings: the generated skill draft is
  written again from the how-to text.
- bt61-boundary.test.ts: the two result fixtures carry `recorded`.
- The tool's three GitHub stand-ins give each comment an `id`, as GitHub does.
- bt10, bt11b, bt21, bt7b, bt26, bt37, bt117-solve2: setup only, the solver is another account than the poster.
- fx2-refunds and charge tests keep their expectations; where a refund is set up it is recorded as the website records
  one.

The GitHub stand-ins give each comment `updated_at`, as GitHub does; the website's stand-in gives comments ids that
stay, answers one comment by id, and filters pull requests by base.
