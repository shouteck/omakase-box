# CR1: the circle, one way to read GitHub

Base: `09aff20a` (`origin/master`) · Branch: `wave/CR1`

## What changed

- The website learns of GitHub from the tool's `posted`, `changed` and `accepted` calls and from the circle
  (`src/circle.ts`). Each run asks one GraphQL question about the next 100 bounties of the circle by name, and about
  projects read over an hour ago. It saves what changed on an issue, its pull requests or its project, and lists,
  accepts, rewards and pays nothing.
- `bounties.mark`: NULL is not in the circle; `''` is read once, whatever else; otherwise a digest of what is saved.
  Listing writes `''`. A bounty with a saved mark that no longer belongs gets NULL; a finished bounty with `''` gets
  NULL once one read of it is saved, and in that read an issue that is gone removes nothing.
- The searches, the full list, the 15-minute project check, the read lines of the to-do list, `seen_at`,
  `details_read_at` and the kept notes for a member's branch are removed.
- `migrations/cr1.sql` goes before the deploy and `migrations/cr1-after.sql` after it (DEPLOY.md). `GITHUB_TOKEN` is
  required; DEPLOY.md step 7 says how to check that it answers a GraphQL question.
- `posted` answers a 202 with `Not listed yet. Run post again.` The tool's `post` prints
  `Omakase Box: not listed yet; run post again`, and tells the website again for a task that is already open.
- A part of the sandbox scripts follows: the relay passes the question and rewrites its answer, and the runs mark a
  bounty to be read.

- `circle.ts` is in `docs/box-v4/register.json`, and the find text of the guard audit's break
  `posted-reward-follows-issue` follows the statement it breaks.

- A question that fails halves the next one, down to one bounty. A question of one that fails is passed by: the next
  one starts after it, and the round in progress does not count as a read of the projects. A question of 25 bounties or
  fewer asks about no project outside them. A rate limit or a refused sign-in moves nothing.
- A project outside the question's bounties that gets no clear answer waits another hour.
- A round is completed when the end of the order is passed.
- A deleted account: GraphQL answers no author and such a pull request is passed over, so what is saved of it stays.
  GitHub's REST API names the user `ghost` for one, and the reads that use REST save it under that name.

## Tests

- New: `tests/platform/cr1.test.ts`, `tests/platform/cr1-migration.test.ts`, and in `tests/box/bounty/wp1.test.ts`
  the website failing once.
- `tests/platform/support.ts` `tellPosted` makes the `posted` call for the stand-in's issues, as `tellAccepts` does
  for accepts.
- The stand-in GitHub answers the question from the same facts as its REST answers, and has no search.

## Changed expectations

- pf5.test.ts::not listed yet, then not reachable: each names its next step, and the status still prints — the line now names running post again
- bt108-one-account.test.ts::search results: only the sandbox's pull requests of this run change; an issue or another repository is unchanged — the board sends no search; the same rule is tested on the answer to its question
- ac1.test.ts::is read hourly until it is paid; one with nothing accepted and nothing paid is read every ten minutes — there are no paces; the test says who the question asks about
- ac1.test.ts::a merged one nobody accepted is read every ten minutes until it is paid, and again when the payment is taken back — there are no paces; the same payment steps say who the question asks about
- ac1.test.ts::a change on its issue is read by the next run, as on a closed one — the change is seen in what is saved, there being no read time
- bounties-data.test.ts::a refused languages read still lists the bounty, with the main language as its list — languages come with the question; a bounty it has not answered for yet shows the main language
- bt60.test.ts::9. without it only the bounty with a reward is kept — the issues are read by their number, not from a search
- il1.test.ts::takes at most three ids from an issue: the run has the same statements, and the page's other bounties are read — the issue with many ids reaches the website by the posted call, so the call is what is counted
- pf28.test.ts::a new bounty is listed by the next run — a run lists nothing; the posted call lists it
- pf28.test.ts::an issue read since it changed is skipped while the search still returns it: no write, no read — retitled: a change already saved costs no write and one request a run
- pf28.test.ts::only the full search, every 15 minutes, removes what is gone — what is gone is removed by the next run
- pf28.test.ts::runs left %i read(s) lose nothing: a closed bounty's new solution is read by the next full run — retitled: there is no full run; the question saves it
- pf28.test.ts::search failing for several runs holds up no held bounty, and claims nothing it did not finish — the question is the one reading: while it fails nothing is claimed, and all is saved after
- pf28.test.ts::a bounty posted during a short failure of search is listed by the next run after it — listing does not depend on a search; the question failing and recovering is tested above it
- pf28.test.ts::search answering with a %s ends the run at once — retitled: the question answering
- pf37.test.ts::a board with no record yet: the same two groups — the cr1 files join the lists, cr1.sql last before the deploy
- pf54.test.ts::PF54 local CLI replay represents its repository owner, not strangers, as OWNER — the replay is asked for the two issues by number; it lists none
- pf54.test.ts::waits for a budgeted branch proof instead of listing MEMBER on the two-read budget — only the posted call admits a poster, on reads of its own; an unanswered branch is covered by the 404, 403 and 500 cases
- pf54.test.ts::PF54 search persists MEMBER proofs across a page that exceeds the two-read budget — there is no search page
- pf54.test.ts::PF54 search keeps an OWNER after a missing MEMBER when a later MEMBER exhausts two reads — there is no search page
- pf54.test.ts::PF54 search remembers a branch miss for an hour, then admits a later push — the kept note is removed: each post asks again, as the retry test shows
- pf68.test.ts::the search reads maximums in one statement per page, not one per issue — there is no search page
- refresh.test.ts::keeps the first issue to claim an id; a copy elsewhere cannot overwrite it — a posted call for a listed id answers without reading, so the copy is not seen to be logged
- refresh.test.ts::stops at the stated budget and resumes from where it stopped — the question takes one read and the changed bounties the rest; 40 bounties so that a run has more than it can read
- refresh.test.ts::a search over 25 stored bounties stays few, whatever the page holds — retitled: a run, with every bounty changed
- refresh.test.ts::a run with nothing due asks GitHub only what changed, and writes no bounty — retitled: one question
- refresh.test.ts::leaves a closed bounty alone until its longer wait, and an open one does not wait — there are no waits: closed bounties are asked about with the open ones for 30 days
- sr1.test.ts::a pull request opened, updated, closed, reopened and merged is on the bounty after the next run, its regular read not due — retitled: there is no regular read
- sr1.test.ts::an item naming a bounty of another repository, an unknown id, no link or a hostile body writes nothing and reads nothing — there is no pull request search; pull requests are asked for by the branch of each bounty
- sr1.test.ts::several items of one bounty read it once, and one already read since its change is not read again — there are no search items
- sr1.test.ts::the letter case of the repository does not matter — there are no search items
- sr1.test.ts::when it answers %s the rest of the run is done — there is no second request that the rest of a run could outlive; cr1.test.ts covers a 502
- sr1.test.ts::runs only while an open bounty is held — there is no search
- sr1.test.ts::is skipped when the full issue search leaves one read: a due bounty is read, and the next run finds what changed meanwhile — there is no full search
- sr1.test.ts::a live bounty is read every ten minutes, so a pull request the search does not name shows then — every active bounty is asked about each round
- sr1.test.ts::with 6 reads a run and 30 open bounties: the runs until each is read, and the reads of a run with nothing changed — retitled: one request asks about all 30
- sr1.test.ts::a pull request search that fails for 12 minutes while the rest works finds the change when it answers again — the outage cases of 12 and 40 minutes cover it, the question being the one reading
- sr1.test.ts::after 10 readings in a minute answers 202 and makes the read due, asking GitHub nothing — retitled: the mark is blank
- sr1.test.ts::GitHub not answering (%s): 202, and the read is due — retitled: the mark is blank
- sr1.test.ts::a list of pull requests longer than the call reads: 202, and the read is due — retitled: the mark is blank
- td1.test.ts::with 2,000 finished bounties and their payments — no statement reads a whole table, so no exception is left to name
- td1.test.ts::open: ten minutes; accepted: an hour; closed with nothing: a day, for 30 days — there are no paces; the test says who is asked about
- td1.test.ts::reopening an issue puts it back at a read every ten minutes — after its 30 days a bounty is brought back by the changed call
- td1.test.ts::paid: no line; a payment taken back, by the solver or by Stripe, brings it back — there is no read line; the circle is what it is back in
- td1.test.ts::a paid bounty that the search no longer returns, because %s, ends as before — a paid bounty is not asked about: it stays until the changed call, which removes it as before
- wp1.test.ts::e. GitHub silent: 202, and the next minute run lists it — a run lists nothing; the next call does

### Test changes the check does not flag

- Tests that listed their bounties through the search make the `posted` call (`refreshUntilDone`, `tellPosted`).
- Rows inserted by hand leave out `seen_at`; the tests of an older database apply `cr1.sql`.
- pf63, pf74, payment-history, pf22, accept: a read is asked for by a blank mark or the `changed` call, where the test
  set `details_read_at` or a read line. pf63 waits an hour for a finished project.
- pf68: a project with no bounty on the board is asked about after an hour.
- bt108 sandbox harness: the limit of five `posted` calls a minute is given back before each `post`, its runs being
  in one minute.
- pages-site-and-security: the board that cannot read GitHub holds one bounty, so that it has a question.
- bt108-one-account: a new test of what the relay passes on as a question.
