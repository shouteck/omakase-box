# AL1: only the `accept` command accepts

Base: `8e3e9fdd` (`origin/master`) · Branch: `wave/AL1`

## What changed

- Website: `POST /api/bounties/<id>/accepted` is the one way an acceptance is recorded. It reads the one comment it is
  told of, by its id, and the bounty's pull requests. The accept told first counts; after a full refund, an accept made
  after the refund that names another solution takes its place. It answers 200 with the recorded bounty, 409 for a
  comment that is no accept or names no solution, and 202 when it cannot finish, leaving nothing for a run.
- Website: no run reads an issue's comments. `payment-comment.ts`, its saved place and the edited-comment note with its
  page line are removed. `migrations/al1.sql` deletes their rows and is run after the deploy.
- Tool, with a website set: the website's record alone says what is accepted. `accept` refuses with nothing written when
  the website cannot be reached (`board-unread`) or does not list the bounty (`not-listed`), posts or finds its comment,
  tells the website, and succeeds only when the record holds that solution (`accept-not-recorded`, `already-accepted`).
- `close` goes by the record, tells the website of no accept and posts nothing; without a usable answer from the website
  it refuses `board-unread`.
- Tool, with no website: the comment rule is as before.

## Tests

- New: `tests/box/bounty/al1-accept.test.ts`; in `tests/platform/accept.test.ts` the block "the one comment the website
  is told of, and its record".
- In the platform tests, `support.ts` `tellAccepts` makes the accept call for a comment a test posts as the command does
  (`byCommand`), and starts no payment in it, so each test's own payment steps run as before. A comment written by hand
  is not told.

## Changed expectations

- bt105.test.ts::accept tells the website once, the bounty and the comment and nothing else, and says what it holds — the command now succeeds only once the website's record holds the solution; each other answer is a refusal
- bt105.test.ts::after a full refund, an answer still showing the refunded solution is one not recorded yet; a recorded one prints the normal lines — an answer still showing the refunded solution now fails the command
- bt105.test.ts::the website is told before the issue is closed, by accept and close too; with no website `recorded` is null — `close` tells the website of no accept
- bt105.test.ts::a record of another issue, or a website that does not answer: the comments decide — with a website set the comments decide nothing, and `accept` refuses
- bt107.test.ts::a second computer that never made the bounty reads the accept from GitHub: the standing accept names the pull request and commit — `standingAccept` is removed with its one use; the same facts are read by `acceptanceFor`
- accept.test.ts::an accept recorded and then %s: still accepted and owed, and no comment is asked for again — the page's answer no longer has the edited-comment field
- accept.test.ts::an edited comment is said on the page's answer, and only then — the page line is removed; the 409 case covers an edited comment
- accept.test.ts::reading the same comments twice changes nothing — retitled: later turns of the board change nothing
- accept.test.ts::accept A, delete it, accept B, B closed unmerged: scanned again, B is still owed — retitled: there is no scan; A is deleted before the website is told
- accept.test.ts::the accepted commit is gone from its pull request: scanned again, it is still owed — retitled: there is no scan
- accept.test.ts::an accept read before its pull request was stands at a later turn — retitled: it is recorded when told again, not by a run
- accept.test.ts::the run a minute after an accept comment records it, and it is charged once — retitled: the accept call records it and the run charges
- accept.test.ts::more than 100 comments, over several runs: only the poster's accepts are held, and the record is written at the end — no comment list is read
- accept.test.ts::a stranger posting hundreds of comments never grows what is held — nothing is held; replaced by the test that only the named comment is read
- accept.test.ts::a list that fails halfway records nothing until it is read to its end — no comment list is read
- accept.test.ts::a list not read to its end before a charge for a merged solution: nothing is charged — no comment list is read; the merged solution with no accept keeps its own test
- accept.test.ts::an accept read while the charge is %s and nothing is recorded: nothing is written — retitled: told, not read
- accept.test.ts::GitHub not answering: 202, and the next run records it, the issue closed or not — a 202 leaves nothing for a run; the same call records it later
- accept.test.ts::a comment list longer than a page: 202, and the runs finish it — no comment list is read
- accept.test.ts::an earlier accept of another solution, not read yet: the earlier one is recorded — the accept told first counts; covered by the two-calls test
- accept.test.ts::another solution merged earlier, not read yet: the accept stands, as by the module — retitled: there is nothing left to read
- accept.test.ts::the call and the run at the same moment: one record — retitled: the call beside a run
- accept.test.ts::refunded, and the list does not show the new comment: the call records the new solution — no comment list is read; the refund-through-the-call test covers it
- accept.test.ts::the list does not show a first accept: the call records it — no comment list is read
- accept.test.ts::the list does not show the comment and an earlier accept stands in it: the earlier one is recorded — no comment list is read; the accept told first counts
- accept.test.ts::another solution already recorded and not refunded stays, whatever the list shows — retitled: there is no list
- accept.test.ts::a list not read to its end: the comment read by its id records nothing — the comment read by its id is all that is needed
- accept.test.ts::the comment in the list too: one acceptance — retitled: one call, one acceptance
- pf28.test.ts::search failing for several runs holds up no held bounty, and claims nothing it did not finish — a new solution stands for the accept as the thing to be seen; a bounty takes fewer reads, so the run is given 4 to still run out
- pf28.test.ts::an accept comment, a close and a reopen are each seen by the next run — a new solution stands for the accept comment
- pf28.test.ts::on a closed bounty, an accept comment is seen by the next run, not after its hour — a new solution stands for the accept comment
- pf28.test.ts::runs left %i read(s) lose nothing: a closed bounty's accept is recorded by the next full run — a new solution stands for the accept comment
- sr1.test.ts::with 6 reads a run and 30 open bounties: the runs until each is read, and the reads of a run with nothing changed — no comment read a bounty: 8 runs instead of 15
- sr1.test.ts::saves an edited title and task, a close, a reopening and a new pull request, and answers 200 {} — the listing reads no comment list: 0 reads instead of 1
- sr1.test.ts::is recorded by the first run, %s minutes later, the regular read not due — no run records an accept; the test now says so
- td1.test.ts::an acceptance is never saved without its line — the accept call writes the acceptance, so it is the call that fails
- pf37.test.ts — `al1.sql` sorts before the `pf` files: it is listed with the files run after the deploy, and the older rows are picked by their `pf` name
- pf74.test.ts — the kept pages of a finished list are dropped at the bounty's next turn, so the clock moves to it
- pf5.test.ts::reads the bounty once and nothing of the solver; the line names the page — the stand-in website records the accept, which succeeds only on that record; the expected line and the one read are the same
- pf5.test.ts::%s reads as not read — with no usable answer from the website, `accept` refuses and posts nothing
- pf5.test.ts::a redirect is not followed, even to an address that would answer — the same refusal; the redirect is still not followed
- pf5.test.ts::board unreachable: the payment line names only the page, and the close still happens — retitled "board unreachable: accept is refused and nothing is posted"
- pf64.test.ts::the owner: the close reads the bounty's answer, keeps it, and status says the same line until it is paid — the accept's answer holds the record, so the payment line is read from it
- sr1.test.ts::close: the same whatever the website answers — retitled: with no website at the address, `close` cannot know what is accepted and refuses
- wp1.test.ts::404 is an answer: the issue's amount and the accept comment are still shown — retitled: an accept comment alone is not an acceptance with a website set
- bt117-solve2.test.ts::closed on GitHub, accepted by an owner comment, the website not yet knowing: "#<n> was accepted" — retitled: with a website set, a comment with no record is no acceptance

### Test changes the check does not flag

- pf64.test.ts, the table of payment lines: the three answers that hold no record of the accept now read "See <page>",
  as `accept` no longer prints a line for an acceptance the website has not recorded.
- rw1.test.ts: the stand-in website records the accept; where it does not list the bounty, `accept` is refused and the
  issue's reward is still the one shown.
- bt102, bt112-merged, fx1, il1, pc1, pf15: the stand-in website lists the bounty and holds the record
  (`tests/box/bounty/website-record.ts`), in place of the comment alone.
- p3.test.ts: the stand-in website records the journey's accept.
- SURFACE.txt: the two new refusals, `accept-not-recorded` and `not-listed`.
- refresh.test.ts: 60 issues in place of 40, so that a run still has more to read than its budget.
- support.ts and the three page tests: the stand-in's own seeded accept comments are told to the board too.

## Stand-ins

`standin/replay.ts` answers one comment by its id; the seeded accept comments carry ids; `local.mjs` tells the sample
board of them.
