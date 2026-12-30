# WP1: the website holds the deal

Base: `6f4eeae7` (`origin/master`) · Branch: `wave/wp1-website-deal`

GitHub decides about the work: the task, the branch, the solutions, open or closed. The website decides about the deal:
the reward, who is accepted, what is owed and paid.

## What changed

- `POST /api/bounties/<id>/posted` with `{"repository", "issue"}` (`posted-call.ts`). No sign-in. The website reads the
  issue from GitHub and lists it by the minute run's code (`listNamedIssue` then `storeIssue`, `refresh.ts`): the label,
  the format, the id, the repository named, public and not unlisted, the poster, the minimum and the poster's maximum.
  A listed bounty is answered without a read, so it keeps its amount. At most 3 GitHub reads a call; one call for an
  issue in 5 seconds and 5 a minute for the site, in their own row (`post_calls`). 200 with the bounty, 404 (with
  `not_listed` above the maximum), 400 for a value of another shape, 202 when it cannot finish. A 202 is finished by the
  next minute run, whose search is its first step. The call notes no unconfirmed member branch; the run does.
- `post` calls it once after the issue exists, also when it finishes a stopped post, waits at most 10 seconds and never
  fails because of it. Listed: nothing more is printed. Above the maximum, or not listed yet: the line `status` prints.
- With the website set and no usable answer (no connection, a timeout, a server error or another status but 404, an
  answer that does not read), nothing of the deal is worked out from GitHub: `status`, a solver's `status <id>`, `post`
  of an open task and `look <id> <n>`. A 404 is an answer, and there the issue's amount and the accept comment are shown
  as before. `accept` and `close` are the same.
- `status --json` is `box-bounty/status@10`: `reward`, `accepted`, `payment`, `owed_now` and `notAccepted` are null
  without an answer, and `board.answered` says whether the website answered.
- Every bounty a `status` asks about keeps that one answer for its lines.
- The website line is `Omakase Box: listed (<repository>) · <page>`; the count of solutions is on the bounty's own line.
  `--json` still carries `board.solutions`.
- `GET /api/posting-allowed?poster=<GitHub id>&reward=<dollars>` answers `{"allowed": true|false}` by the listing's
  maximum and its comparison (`mayPost`, `refresh.ts`); it writes nothing and reads nothing of GitHub.
- `post` asks it after the local refusals and the check for the same task open, and creates nothing without a clear yes
  within 10 seconds (`above-maximum`, or `board-unread`). A stopped post asks again while its issue does not exist; a
  refusal leaves what the stopped post had made, and `close <id>` removes it. With no website set nothing is asked.
- The skill's line on the maximum says it is the highest reward one can post.
- The GitHub stand-in names the `box-bounty` label on an issue, as GitHub does; the stand-in website answers a route
  named with `*` for any bounty id.

## Changed expectations

- pf5.test.ts::no command sends the website anything but reads, except the telling of an accept: the bounty and the comment — post now tells the website too, so the test is retitled and names both calls
- account.test.ts::the how-to text tells a solver where to connect a way to be paid, on the address asked — the skill's line on the maximum now says it is the highest reward one can post
- rw1.test.ts::a website that accepts connections and never answers: one call, and every reward is the issue's — with the website set and not answering no reward is stated, so the test is retitled
- bt102.test.ts::merged on another copy: the website's answer, or not known whether paid — with the website set and not answering, status states no payment
- bt82.test.ts::lists every outward call exactly — post tells the website, one call more
- bt19.test.ts::reads the whole journey as one document that agrees with the text view — allowed, a pull request seen — the status document is version 10
- bt99.test.ts::the values lines are derived, including the open stage list and the one closed source list — the status document is version 10
- pf5.test.ts::says what it said before for another issue with the same id, and when the website is not reachable — without an answer the line is "Omakase Box could not be reached."
- pf5.test.ts::a listed bounty: one line, the address built by the tool, nothing of the poster's; a second status reads nothing — the website line no longer counts the solutions
- pf5.test.ts::an answer about another bounty is not believed — without a believable answer the line is "Omakase Box could not be reached."
- pf5.test.ts::not listed yet, then not reachable: each names its next step, and the status still prints — without an answer the line is "Omakase Box could not be reached."
- pf5.test.ts::--json carries the same facts, on stdout alone — the document's board also says whether the website answered
- pf5.test.ts::reads the payment facts of at most five bounties per command and speaks of a stated number of merged bounties — every bounty asked keeps its facts, so the test is retitled and the sixth has its line

`SURFACE.txt` records the move to `status@10`, `board.answered` and the refusal name `above-maximum`.

Changed test setup, with the same expectations: the stand-in GitHubs name the account's id; the generated skill file follows the skill's words; the stand-in website answers yes to
`/api/posting-allowed` unless a test says otherwise.

## Tests

`tests/platform/wp1.test.ts` (the website) and `tests/box/bounty/wp1.test.ts` (the tool).
