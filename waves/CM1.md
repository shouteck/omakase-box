# CM1: close says what happened to the branch

Base: `084f1bb4` (`origin/master`) · Branch: `shouteck/close-says-what`

## What changed

- When `close` removes the bounty branch it prints `Branch removed: <branch>`. Before, it spoke of the branch only when it
  stayed (owner, 2 January 2027).
- GitHub closes the open pull requests into a removed branch. `close` counts them just before and prints
  `<n> open pull requests were closed with it.`, and nothing when there are none.
- When the branch is removed and when it stays, and everything in `--json` but `lines`, is as before.
- `BOUNTY.md` no longer says that an accepted bounty takes no further solution. SA1 changed that and missed the sentence.

## Known limits

- `close` reads the list of pull requests once more when it removes the branch. If that read fails it still removes the
  branch and prints `GitHub closes any open pull request into it.`
- The count is from just before the removal. One opened or closed in that moment is not in it.

## Changed expectations
- ac1.test.ts::close after an accept closes the issue and removes the branch, and says so first — two lines follow: the removed branch, and the one open pull request closed with it
- bt119.test.ts::merged on GitHub as a %s counts only once accepted, and close then settles it — the second close removes the branch, and one line says so
- bt119.test.ts::close removes the branch once; a second close says so; neither writes a comment — the first close names the removed branch
- bt43.test.ts::a subject merged by hand, accepted and published by a later post is printed by neither the post nor the close — one line follows, the removed branch
- ap1-accept.test.ts::merged by hand, then accept and close: owed, the pull request marked merged, the branch gone, one comment — also checks that a pull request marked merged is not counted as closed
- tests/box/bounty/bt61-text.snapshot.json — recorded again: `close` prints the line that names the removed branch
- bt118-stops.test.ts::makes exactly the calls the table names, and keeps nothing when done — `close` reads the list of open pull requests once more just before it removes the branch
