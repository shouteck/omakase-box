# IL1: the issue holds the task first, and `edit` changes it

Base: `5d0739b6` (`origin/master`) · Branch: `wave/il1-issue-layout`

## What changed

- The issue: the picture line, the task, `---`, one hidden mark `<!-- The task ends here. -->`, our short part, the hidden
  id mark and block. The picture's host is `pictures.` before the website's. With no website there is no picture line and no
  payment link. No amount stands as text. In a task only `<!--` is written `&lt;!--`; the title is written as it is.
- The task is what stands above the mark, without our picture line when it is the first line that is not blank, and without
  a `---` line that is the last one. An issue with the `## What is wanted` headings reads as before; one with neither reads
  as its visible text. The reading is one file both the tool and the website import (`task-text.ts`).
- The pull request text names the bounty's issue and says the reward is owed on acceptance, with no amount.
- `omakase-box edit <id> --task <file|->`: title and task, one write, nothing else. Open or closed. `--json` is `edit@1`.
- The website: an issue a bounty is held from stays that bounty whatever its text says. Its id, reward, branch, start commit
  and creation time stay as held, and an edit of the text changes nothing that is owed or how it is paid. A held row is found
  by an id the issue names (title, mark or block) and then matched on repository and issue number, so no read covers the
  whole table. At most three ids are taken from one issue: the title's, the last mark's and the block's. An issue that names none any more is read directly once a full search has passed it by.
- What still takes a bounty off: its issue deleted, its repository private or unlisted, the test board's minimum. A direct
  read answered by another issue (a transfer) is judged by that issue's own block, as before.
- The tool finds the poster's bounty by the hidden mark, else by the title `[box bounty <id>]` on an issue of the signed-in
  account. With no readable block, `accept` goes on when the website lists this id at this repository and issue number.
- The licence lookup and the unused prepare marker are gone. The skill, the help, README and BOUNTY.md say the new command.

## Changed expectations

- bt11.test.ts::open bounties keep the amount they were posted with — the amount is no longer text in the issue; it is read from the block
- bt11.test.ts::the amount in the listing and the v2 block is the one post named — the same: the block states it, and the visible text states no amount
- bt11.test.ts::post → the record's reward rewritten → close keeps the bound amount in the listing and the block — the issue has no headline amount; the block and the absence of the rewritten figure are still checked
- bt114.test.ts::the first line states the reward and links the bounty; the sections keep their names — the headline and the sections are gone; il1.test.ts pins the whole body
- bt114.test.ts::with no reward: the first line says so and the Reward section says nothing is stated — there is no reward line or section
- bt114.test.ts::with no website: no link anywhere, and no sentence about payment — the body without a website is pinned whole in il1.test.ts
- bt114.test.ts::an issue written with the old words still reads: its task and its data block — retitled for the headings form, read by the shared reader
- bt41.test.ts::the public issue with no note has no tried section, and its format block is byte-identical to master's shape — there is no reward line
- bt43.test.ts::a completed post's issue body prints the licence names quoted — the issue has no licence line; the test now checks that none of those names reaches it
- bt57.test.ts::7. a hostile board address leaves the link out: no link line, none of its characters — the pull request text states no amount
- tests/box/bounty/bt61-text.snapshot.json — the help screen has the `edit` line
- github.test.ts::points the branch at the newest commit the repository already has — no file content is uploaded — the issue's words changed
- bt15.test.ts::a task on standard input is posted as it was given, creates no task file and leaves an existing sibling untouched — `<` in a task stays as written; only `<!--` is changed
- pf15.test.ts::a new issue says: sign in at the board and set up how you get paid; its block has no pay-to — the picture line replaces the headline, and the words changed
- pf74.test.ts::%s: the page stays with the locked reward, and nothing is charged by itself — an edit of the text changes nothing that is owed or how it is paid, so the reward is now charged
- post.test.ts::not an issue holding the same text that is %s: a new bounty is posted — one case removes our title too, since an issue of the poster's with our title is that bounty
- bt14.test.ts::an issue that is not this bounty's names github-issue-mismatch and no retry — the test's issue also loses our title, for the same reason
- bt115-submit.test.ts — the expected pull request text states no amount
- bt82.test.ts::lists every outward call exactly — `edit` writes the issue
- bt43.test.ts::fails when a known solver-derived field reaches a template raw — task-text.ts is listed: it puts an issue's own words back and prints nothing
- payment-history.test.ts::a bounty taken off by its own issue and put back is still paid — the issue is deleted and put back; removing its block no longer takes a bounty off
- pages-board-and-pay.test.ts::PF41: with bounties seeded, the board shows no sample and no empty message — the wait for the cards is 30 seconds

## Tests

`tests/box/bounty/il1.test.ts` (the issue text, `edit`, the tool on replaced text) and `tests/platform/il1.test.ts` (the website).
