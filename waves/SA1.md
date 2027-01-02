# SA1: take and submit also work once a solution is accepted

Base: `fea87539` (`origin/master`) · Branch: `shouteck/solve-after-accept`

## What changed

- `take` and `submit` no longer refuse a bounty with an accepted solution while its issue is open. They do what they did
  before and print one more line, `#<n> is already accepted.` GitHub lets anyone open such a pull request, and whether to
  go on is the solver's decision (owner, 2 January 2027).
- A closed issue still refuses `bounty-not-open`. The website names a bounty accepted whether its issue is open or not, and
  stops following the issue of a paid one. So on an accepted bounty `take` also asks GitHub; `submit` already did.
- `look <id>` prints the same line instead of `No longer open.`
- `--json`: `accepted` is new in `take@2`, `submit@1` and `look@5`, the pull request's number or `null`.
- `discover`, who is owed, accepting, paying and the website's code are as before.

## Known limits

- Without a usable `gh` sign-in, `take` goes by the website alone. On a paid bounty closed later it can then still give a
  folder, and `submit` refuses.
- The website saves a solution handed in with `submit` after the payment. One opened by hand on GitHub then is not seen, as
  before.

## Changed expectations
- bt115-submit.test.ts::a bounty the website says is accepted, its issue still open: submit pushes nothing and opens nothing, and status says accepted — the rule is the opposite now; three tests take its place, for the issue open, accepted meanwhile and closed
- json-agreement.test.ts::shows the task as the poster's words, names take only while it can be taken, and writes nothing — `accepted` is a new field of `look@5`
