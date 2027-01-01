# DK1: one check for a task already posted

Base: `f85b7c51` (`origin/master`) · Branch: `wave/dk1-same-task`

## What changed

- A post ends in one of two ways: posted and listed, or not posted. `post` asks the website, pushes the branch, creates
  the issue and tells the website until it lists the bounty (no answer or 202: every 5 seconds, 60 seconds in all).
- When a step fails, what the run made is taken away: the issue is closed, the website is told of that, the branch is
  removed (force-with-lease on the commit pushed). The command names what is left when that fails too. When the answer to
  creating the issue is lost, it says an issue may be open.
- A stopped post is not remembered. No file, no ref and no stage `posting`; `reconcile.ts`, `refs.ts` and the listing of
  issues in `post` are gone. The lock in `.git/omakase-box/` stays: `accept`, `edit` and `close` take it; `post` does not.
- `GET /api/posting-allowed?poster&reward&repository&task` answers `already-open` with the bounty, `above-maximum` or
  `{"allowed":true}`. It writes nothing.
- The website saves a new open bounty only when no other open bounty has the same project, poster and task
  (`bounties.task_key`, SHA-256 of `taskKeyText`). The condition is part of the one INSERT. A row already held, a bounty
  listed before and an issue closed when first read are always saved. A refused telling answers 409 with the other
  bounty, and the tool takes its post back. Readings for `posted` go from 5 to 10 a minute.
- An open bounty of a task is one whose issue is open, that is not gone and not settled (`OPEN_SAME_TASK`, conditions.ts),
  for the question and for the saving: a settled one left the circle, so a close by hand on GitHub would never be read.
- `migrations/dk1.sql` runs before the deploy; `cr1.sql` marks what the first reading then fills.
- `status@13` (no `corrupt`, no stage `posting`), `post@4` (no outcome `finished`), `refusal@4`.

## Known limits

- A killed run, or a lost answer to creating an issue, can leave a branch or an unlisted issue.
- A bounty whose listing answers were all lost is closed by the tool; the website is told, and reads it.
- A bounty the website no longer asks about (paid or disputed) keeps an empty `task_key`.
- With no website set there is no check for the same task.
- The website's answer can trail GitHub. It reads one bounty once in five seconds (and ten `changed` calls a minute), so a
  `close` told sooner is read at its next scheduled run, and until then posting the same task is answered as open.
  `scripts/sandbox-runs.mjs` therefore has the website read after it closes.

## Changed expectations
- bt11.test.ts::a record carrying a malformed reward reads as corrupt, not as an amount — a bounty has no file any more, so there is nothing to keep, read or finish
- bt117.test.ts::a stop between the branch push and the issue — a stopped post is not remembered; tests/box/bounty/dk1.test.ts covers each failed step and the next post
- bt117.test.ts::a stop between the issue and the record — a stopped post is not remembered; tests/box/bounty/dk1.test.ts covers each failed step and the next post
- bt118-file.test.ts::is written, read, listed and removed — a bounty has no file any more, so there is nothing to keep, read or finish
- bt118-file.test.ts::is for this user only — a bounty has no file any more, so there is nothing to keep, read or finish
- bt118-file.test.ts::is one file for every worktree of a clone — a bounty has no file any more, so there is nothing to keep, read or finish
- bt118-file.test.ts::that is %s is named and left as it is, and the others go on — a bounty has no file any more, so there is nothing to keep, read or finish
- bt118-file.test.ts::that cannot be written refuses by name — a bounty has no file any more, so there is nothing to keep, read or finish
- bt118-status.test.ts::shows the files with one line when GitHub cannot be read — a bounty has no file any more, so there is nothing to keep, read or finish
- bt118-status.test.ts::a folder that cannot be written refuses before anything leaves the computer — post writes nothing on this computer
- bt119.test.ts::stopped %s — a file an earlier version left is not read, so its post is not finished
- bt16.test.ts::several GitHub remotes and no origin: refused with the step to take, nothing changes — nothing is kept to look for, so the check is that post made no folder under .git
- bt18.test.ts::5. --json is an ordinary option on every command (BT61 retired json-not-supported); a run with no command takes none — the refusal document is version 4
- bt19.test.ts::reads the whole journey as one document that agrees with the text view — allowed, a pull request seen — the status document is version 13
- bt23-review.test.ts::a stage of expired fails to load as an unknown stage — nothing converts it — a bounty has no file any more, so there is nothing to keep, read or finish
- bt23.test.ts::a stage that never existed — `expired` or any other unknown word — fails to load as corrupt — a bounty has no file any more, so there is nothing to keep, read or finish
- bt50.test.ts::a rate limit at the issue create names the cause inside the incomplete post — retitled: the refusal is the rate limit itself and ends with nothing is open
- bt61-journey.test.ts::post: facts a program reads instead of sentences — the post document is version 4
- bt61-journey.test.ts::--help is a document of its lines, a typo is a refusal document, --remove is a document — the refusal document is version 4
- bt61.test.ts::2. one refusal per command: one document, standard error empty, the exit code unchanged — the refusal document is version 4
- bt61.test.ts::3. a usage error under --json is the same document, refused "usage", exit 2, with the usage lines — the refusal document is version 4
- bt99.test.ts::the values lines are derived, including the open stage list and the one closed source list — status version 13, and there is no stage posting
- github.test.ts::refuses %s without changing anything — nothing is kept to look for, so the check is that post made no folder under .git
- github.test.ts::does not finish an unfinished post towards another repository when origin changes — a stopped post is not remembered; tests/box/bounty/dk1.test.ts covers each failed step and the next post
- github.test.ts::recovers a branch-only post and an issue created with a lost response without duplicates — a stopped post is not remembered; tests/box/bounty/dk1.test.ts covers each failed step and the next post
- github.test.ts::close removes a branch after a failed issue post — the failed post removes its own branch (dk1.test.ts, an issue GitHub refuses to create)
- github.test.ts::close discovers and closes an issue after its successful creation response was lost — close no longer looks for an unfinished post; dk1.test.ts covers the lost answer
- p4-auth.test.ts::without gh, with or without a token: one refusal, nothing sent, nothing kept — nothing is kept to look for, so the check is that post made no folder under .git
- pf5.test.ts::not listed yet, then not reachable: each names its next step, and the status still prints — the line no longer says to run post again, which would be a new post
- tests/box/bounty/post.test.ts — posting again no longer finishes or looks through issues; what stays is in dk1.test.ts (one bounty, title, standard input, refused push) and tests/platform/dk1.test.ts (closed, edited, another poster)
- record.test.ts::`a post that stops keeps ${RECORDS_DIR_REL}/<id>.json at stage posting — no snapshot field` — a bounty has no file any more, so there is nothing to keep, read or finish
- wp1.test.ts::%s: status --json holds null for the deal and says the website did not answer — the status document is version 13
- wp1.test.ts::c. above the maximum, it says so — now not posted; dk1.test.ts, above the maximum
- wp1.test.ts::%s: posted, and not listed yet — now not posted; dk1.test.ts, not listed within a minute
- wp1.test.ts::e. a website that does not answer, or is not there: posted within the time limit — now not posted; dk1.test.ts, not listed within a minute
- wp1.test.ts::the website failing once: the second post of the same task tells it again, and it is listed — the same run tells again; dk1.test.ts, told to wait
- wp1.test.ts::a stopped post tells it when it is finished; with no website set nothing is called — a stopped post is not finished; dk1.test.ts, with no website set
- wp1.test.ts::a yes posts, asked once with the account's id and the reward; the same task open is shown without asking, website down or not — the website is asked first and answers whether the task is open; dk1.test.ts
- wp1.test.ts::a stopped post asks again while there is no issue, and keeps what it had on a no — a stopped post is not remembered; tests/box/bounty/dk1.test.ts covers each failed step and the next post
- wp1.test.ts::a stopped post whose issue is already there is finished without asking — a stopped post is not remembered; tests/box/bounty/dk1.test.ts covers each failed step and the next post
- wp1.test.ts::%s: posting the open task again shows it with no amount and refuses nothing — with no answer post now refuses before creating anything; wp1.test.ts, refused cases
- wp1.test.ts::d. posts have limits of their own, and use up nothing of the accept call's — readings for posted are 10 a minute
- wp1.test.ts::agrees with the listing for the same amounts — each bounty has its own task, as two open ones of one task are no longer saved
- wp1.test.ts::below, at and above the maximum; a poster not known has the default; the answer holds nothing else — the question now names project and task, and a no says its reason
- wp1.test.ts::a value of the wrong shape is 400, and nothing is read from GitHub or written — retitled; tests/platform/dk1.test.ts checks each value of the new question
- bt18.test.ts::3. post --task=TASK.md --reward=1 is the same as the spaced form — with no website set nothing says the task is open, so the second form posts again
- tests/box/bounty/bt23.test.ts — its one test read a planted record file, and a bounty has no file any more
- tests/box/bounty/bt23-review.test.ts — its last test read a planted record file, and a bounty has no file any more
- bt62.test.ts::the static surface is not empty: the walkers found the table, the codes and the refusals — the refusals of kept files and unfinished posts are removed: 76
- fx1.test.ts::refuses, saying how many solutions wait, and writes nothing to GitHub; the same reward shows the bounty — the website answers whether the task is open; tests/box/bounty/dk1.test.ts, found by the first question
- fx1.test.ts::with an accepted solution and the issue open, every reward is refused and nothing is offered — retitled to its solver part; the refusal is in tests/box/bounty/dk1.test.ts, found by the first question
- fx1.test.ts::a merged solution nobody accepted counts as one that waits, not as accepted — the website counts the solutions that wait; tests/platform/dk1.test.ts
- il1.test.ts::round-trips a task that ends in "---" from post and from edit — with no website set nothing says the task is open; the round trip of the text is still checked
- il1.test.ts::writes an issue with the headings in its own form — with no website set nothing says the task is open
- il1.test.ts::post after an edit: the same words show the open bounty, the old words are a new task — the website answers by the task it holds now; tests/platform/dk1.test.ts, an edited task
- il1.test.ts::status, look, post, edit's refusal and close still know the bounty — retitled without post: with no website set nothing says the task is open
- rw1.test.ts::every command states $45, as the website does — posting again is answered by the website, which holds the reward; tests/box/bounty/dk1.test.ts, shown for the same reward, refused for another

`SURFACE.txt` moves to `status@13`, `post@4` and `refusal@4`. The refusal names `bounty-ended`,
`github-account-changed`, `github-branch-changed`, `github-post-incomplete`, `nothing-owed`, `post-unfinished` and
`record-corrupt` had no code left that throws them; their lines were removed by hand, as `surface.mjs --write` refuses to.

Changed test setup, with the same expectations: the stand-in website lists a new issue and answers yes to
`/api/posting-allowed` unless a test says otherwise; tests that planted record files now add issues to the stand-in
GitHub, or read planted records past the index (`heldStatus`); a planted `posting` record and a planted unreadable record
are no longer planted; a few platform tests give each bounty its own task text.

## Tests

New: `tests/box/bounty/dk1.test.ts` (the tool) and `tests/platform/dk1.test.ts` (the website).

## Method

- Read no pstack skill file, so no principle is named as changing a decision.
