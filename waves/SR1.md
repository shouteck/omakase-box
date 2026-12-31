# SR1: changes on GitHub are found by search and by the tool's own commands

Branch `shouteck/sr1-search-discovery-drop`, from `616741e19fd396f00cfcaf9e0496fc1b1b2bde29`.

## What changed

### Website
- The project webhook of GW1 is gone: its route, its handler and the pace that went with it.
- `POST /api/bounties/<id>/changed`, no body (`src/changed-call.ts`). For a listed bounty it reads the issue and the pull
  requests by the minute run's code, saves them, makes a due picture and answers 200 `{}`. At most 10 readings a minute for
  the site and 3 GitHub reads a call; past that, or with no answer from GitHub, the read is made due and the answer is 202
  `{}`. It reads no comment. A closed bounty with nothing owed is not removed by it, as the run does not read one.
- A second search each run, while an open bounty is held: the pull requests with the link `submit` writes. Of an item it
  takes the repository, the bounty id in the link and `updated_at`; a held bounty of that repository not read since is read
  in this run. The link text is one constant, `BOUNTY_LINK_TEXT` in `box-bounty/format.ts`.
- Both searches look back to the earlier of ten minutes ago and two minutes before that search's last answered run started
  (`issue_search_at`, `pull_search_at`). A search that fails leaves its time. `read_at` is not used for this: it is written
  only when a whole run has an answer.
- The pull request search runs only when it leaves at least one of the run's reads for the bounties. Skipped, it keeps its
  time.
- A live bounty is read every ten minutes. The accepted, closed and daily paces are as before.

### Tool
- `edit` (when it changed something), `close` and `submit` call `/changed` last, with `post`'s deadline. Nothing of the
  answer is printed or changes the result.
- `post` adds no webhook, `close` removes none, and `post --json` has no `webhook` field.

## Numbers
With 6 reads a run and 30 open bounties all due, every one is read after 15 runs (`tests/platform/sr1.test.ts`): the two
searches take 2 reads and each bounty 2. A run with no bounty and no repository due makes 2 reads.

## Limits
A search reads one page: 100 issues, 30 pull requests. After a long stretch with no answer, what is older than that page is
read at the bounty's ten minute turn.

## Changed expectations

- `tests/box/bounty/gw1.test.ts` — removed: every test in it is about the project webhook, which is gone.
- `tests/platform/gw1.test.ts` — removed: every test in it is about the webhook's route and the pace of a project that sends messages.
- `tests/platform/gw1-journey.test.ts` — removed: its one journey is post, webhook message, run.
- `tests/box/bounty/bt82.test.ts::lists every outward call exactly` — the two webhook writes are gone.
- `tests/box/bounty/pf5.test.ts::no command sends the website anything but reads, except the telling of a post and of an accept` — `close` also tells the website of the change, so the test is retitled and names the third call, which has no body.
- `tests/box/bounty/pf5.test.ts::T1 and T4 hold: reads write no ref, and send only identifiers` — its last step is `close`, which now sends that one call and nothing else.
- `tests/platform/ac1.test.ts::is read hourly until it is paid; one with nothing accepted and nothing paid is read every minute` — a live bounty is read every ten minutes, so the test is retitled.
- `tests/platform/ac1.test.ts::a merged one nobody accepted is read every minute until it is paid, and again when the payment is taken back` — the same.
- `tests/platform/td1.test.ts::open: a minute; accepted: an hour; closed with nothing: a day, for 30 days` — the same.
- `tests/platform/td1.test.ts::reopening an issue puts it back at a read a minute` — the same.
- `tests/platform/td1.test.ts::the migration and one run give the right list, and a second time changes nothing` — the open bounty's line is due ten minutes after its read.

- `tests/box/bounty/pf26.test.ts::each payment state reads from the board's public answer as its own line, from the solver's side; no board session is used` — `submit`, which the test runs first, now tells the website of the change: that one POST is allowed, by its exact path, and every other request is still the public read.
- `tests/box/bounty/bt105.test.ts::the website is told before the issue is closed, by accept and close too; with no website `recorded` is null` — `close` also tells the change, so the three calls are named in order.

Two changes of setup, with every expectation as it was: `pf28.test.ts::search failing for several runs holds up no held
bounty, and claims nothing it did not finish` makes both bounties and the repository due at its first turn, so that run
still runs out of reads at the ten minute pace; `local-board-rehearsal.mjs`, which `local-rehearsal.test.ts` runs, allows
30 runs to read the board, up from 20, as each run now spends a read on the second search.

Test support: `board-standin.cjs` can close a connection with no answer; the GitHub stand-in of the website answers the
search for pull requests; the tool's `gh` stand-in no longer has webhooks.
