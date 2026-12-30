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
  whole table. An issue that names none any more is read directly once a full search has passed it by.
- What still takes a bounty off: its issue deleted, its repository private or unlisted, the test board's minimum. A direct
  read answered by another issue (a transfer) is judged by that issue's own block, as before.
- The tool finds the poster's bounty by the hidden mark, else by the title `[box bounty <id>]` on an issue of the signed-in
  account. With no readable block, `accept` goes on when the website lists this id at this repository and issue number.
- The licence lookup and the unused prepare marker are gone. The skill, the help, README and BOUNTY.md say the new command.

## Changed expectations

