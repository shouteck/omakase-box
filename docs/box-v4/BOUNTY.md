# `omakase-box` — a bounty, complete and safe, remembered in the project

GitHub posting is public and free, only to the project's own repository when
it is already public. Anyone can read the issue and the bounty branch. The wait
is unknown, and every bounty states the owner's reward — a bounty is not posted
without one (BT60). The tool is for public repositories on GitHub and has no other route.
Private repositories and unreadable visibility are refused with no override.

GitHub issues carry the [versioned public format](BOUNTY-FORMAT.md) for readers
that use none of this tool's code. The block's reward is the amount the owner
had set when the bounty was posted — zero USD until the owner sets one — and the
merged solution earns the whole reward. `status` compares the issue body's
block with the local record and reports absent, invalid, matching, or changed
metadata. The issue block never overrides the record. Older issues without a
block remain readable.

Closing updates only the `state` field of the final machine block and
preserves everything else as read live from GitHub — the reward included, so
the closed block states the amount the issue carried, never a value re-read
from the record. Invalid or duplicate blocks stay untouched; issue
closure and branch removal continue. A failed block write is reported as
`update-failed`, with the last observed comparison. `close <id>` retries that
write on an ended bounty. Compact ended `status` shows the cached last
observation and names `status <id> --full` for a current issue-body comparison.
A failed current read reports unavailable and labels any cached comparison.
`post <id> --preview` shows the exact issue and
publication plan before an owner has allowed posting and grants no authority.

A bounty is the task, what was tried, the one line of why, and the code —
nothing else. **Nothing a solver wrote is ever run by the tool:** checks were
removed on 11 October 2026, so `create` accepts no command flags at all —
`--setup`, `--check` and `--guard` are each a named refusal (`checks-removed`)
— and collecting, reporting and applying an answer runs no script,
hook, filter, merge driver or submodule fetch the answer carries. An answer
from any account can be listed, read and merged; choosing is always the
agent's or the owner's.

```
node packages/box-cli/dist/cli.js bounty create --task <file|-> --why "<one line>" \
    [--title "<text>"] [--resume "<context>"] [--part-of "<job or bounty-id>"] [--full] [--repo <path>]
node packages/box-cli/dist/cli.js bounty [--repo <path>]
node packages/box-cli/dist/cli.js bounty help
node packages/box-cli/dist/cli.js bounty describe [--rules] [--repo <path>]
node packages/box-cli/dist/cli.js bounty status [id] [--full] [--comments] [--json] [--repo <path>]
node packages/box-cli/dist/cli.js bounty status <id> --wait [--timeout <seconds>] [--json] [--repo <path>]
node packages/box-cli/dist/cli.js bounty post <id> [--with-changes] [--include <file>] [--preview] [--repo <path>]
node packages/box-cli/dist/cli.js bounty look [id] <n> [--full] [--export] [--json] [--repo <path>]
node packages/box-cli/dist/cli.js bounty apply [id] [<n>] [--repo <path>]
node packages/box-cli/dist/cli.js bounty close [id] [--reason "<text>"] [--repo <path>]
node packages/box-cli/dist/cli.js bounty find <query> [--json] [--repo <path>]
```

Every command's normal output follows the same shape (BT17): one line
saying what happened — naming the bounty and, for a command that changes
something, the repository it acted on — then only the facts that need
attention now, then one `next:` line holding the one command to run (or both
real choices on that same line). Everything else — hashes, timestamps,
record paths, format observations, cached readings, reports and history —
sits one option away behind `--full`. Standing explanations are said once
the first time they apply, recorded in the owner's settings so they are
never repeated, and live permanently in `help` and `describe`.

The owner has three commands. An agent can run them after the owner's decision:

```
node packages/box-cli/dist/cli.js bounty allow [owner/name|waiting-id] [--ask] [--reward <whole dollars> --reward-limit <whole dollars>] [--repo <path>]
node packages/box-cli/dist/cli.js bounty deny [owner/name] [--repo <path>]
node packages/box-cli/dist/cli.js bounty config [set|add|remove <setting> <value>] [--json] [--repo <path>]
node packages/box-cli/dist/cli.js bounty status --since <iso> [--repo <path>]
```

The commands folded away — `answer`, `questions`, `reply`, `undo`,
`reject`, `withdraw`, `remind` (BT7c) and `confirm` (BT8) — each refuse by
name (`command-removed`) and say what took their place; none survives as a
hidden alias.

## Wait for a solution

`omakase-box status <id> --history` lists every local change to the bounty, oldest
first: when, of what kind, and which fields it touched, never their values (a
value can hold a stranger's text or a secret the scan held). The record is the
fold of this log (BT101); a stale copy of a record changes only the fields it
changed, and one field changed by two commands at once refuses `record-changed`.

`omakase-box status <id> --wait [--timeout <seconds>] [--json] [--repo <path>]`
observes a posted bounty without changing it. It returns on an open pull request
targeting the bounty's recorded branch whose PR number and head commit are not
in the record's seen set. An unseen solution already present returns on the
first poll. Nothing is marked seen: ordinary `status <id>` still shows and
marks those solutions afterwards.

The default timeout is 600 seconds, with integer values from 1 to 3600. Polls
are 30 seconds apart; the last sleep stops at the deadline. `gh run watch`
provides the polling precedent (`-i, --interval`, default 3 seconds; no timeout
option, checked with `gh run watch --help`). This command polls more slowly
because each poll reads GitHub's API, and always has a bounded timeout.

`solution` names each new PR, head commit and URL. `timeout` explicitly says no
solution arrived within the chosen seconds and nothing changed; both exit 0.
SIGINT or SIGTERM returns `cancelled`, says nothing changed and exits 130.
An unreadable upstream stops immediately with a named refusal (exit 3), never
a retry or a successful empty result. Drafts refuse `wait-not-posted`, ended
bounties `wait-bounty-ended`; taken bounties use `taken-status-options`.
Unknown ids use `unknown-bounty`. `--wait` requires an id and cannot be combined
with `--full`, `--comments` or `--since`. `--timeout` needs `--wait`; invalid
combinations or timeout values are usage errors (exit 2).

With `--json`, exactly one `box-bounty/status-wait@1` document is printed:
`id`, `outcome`, `timeoutSeconds`, `pollSeconds`, ISO `startedAt` and `endedAt`,
`polls`, and `solutions` (each with `pullRequest`, full `commit`, `url`, `author`).
Timeout and cancellation have an empty solutions array. Refusals retain
`box-bounty/refusal@1`. There is no reminder, background process or notification.
Wait bypasses ordinary status's board hints, shared-memory refresh, merge
recognition, seen marking and managed-file synchronization. The record is read
from a disposable stable SQLite/WAL copy so even SQLite's shared-memory files
in the project are untouched; legacy JSON can be read without importing it.

A fresh git clone contains no
`node_modules` and no built output, so `dist/cli.js` is missing until three
steps run, in this order:

```
npm ci --prefix scripts/tooling --ignore-scripts
node scripts/pnpm.mjs install --frozen-lockfile
node scripts/workspace.mjs build
```

The first step exists because `scripts/pnpm.mjs` wraps the repository-local
pnpm in `scripts/tooling`: until `npm ci` restores it, the install cannot
even start — it fails with "Repository-local pnpm is unavailable". That is
the step a warm checkout hides. It applies to any fresh copy, not only a
bounty.

Two programs are external requirements, checked where they are needed and
nowhere else: **Git 2.40 or later** (merges and the dry-merge read pin
`GIT_ATTR_SOURCE`, a git 2.40 feature, and the dry merge itself is
`merge-tree --write-tree`, git 2.38 — get it at https://git-scm.com) and, only
for commands that reach GitHub, a way to sign in to GitHub: the **GitHub CLI
`gh` 2.0 or later, signed in** (https://cli.github.com), or, with no `gh`, a
**GitHub token in `GH_TOKEN` or `GITHUB_TOKEN`** (BT59; the token is sent only
to GitHub and never stored or printed). A command that never touches a program never
demands it — `help` runs with neither installed. A program missing, too old
or not signed in is a named refusal on the error stream (`git-missing`,
`git-too-old`, `github-cli-missing`, `github-cli-too-old`,
`github-not-signed-in`): the program, the least version, what was found and
the program's official page — never an install attempt or instructions.
Checking a version costs one `git version` or `gh --version` per command,
only in commands that would run that program anyway; presence checks are
PATH lookups, never a spawned probe.

Run inside a Git checkout (or pass `--repo`) — `help` and `describe` work
anywhere; `help` prints the whole journey on one screen. `create` writes the bounty's record and Git bookmark. Nothing leaves the
machine until `post` publishes the GitHub issue and branch. Every outcome is a
named state: refusals print
`refused (<name>)` and exit 3; usage errors exit 2; operational failures
exit 1. `--task` is embedded verbatim, so a path the never-ship
rules would remove is refused (`never-ship-input`).

Every command reads options the same way: `--help` (or `-h`) prints that
command's own usage on standard output and exits 0, `--name=value` is the
same as `--name value`, and an option the command does not take is a usage
error naming it — nothing is silently ignored. `status`, `look`, `config`
and `find` take `--json` — one complete document, described below; since BT61 so does every
other command (the bare overview excepted), and a refusal is a document too. `omakase-box --version`
and `omakase-box --version` print the tool's version.

With one open bounty, omit its identifier: `bounty look 1`, `bounty apply 1`,
or `bounty status --comments`. With several, the refusal names them
so you can choose. `status <id>` shows what needs doing first. `--full` adds
the history and reports. A listing marks a solution as new the first time the
tool shows it, then as seen since that time. Seen means only that it was shown.

Every open bounty also shows its age: `open N days; last solution N days ago`
(or `open today`, `no solution yet`, or `N solution(s) waiting` when pull
requests wait uncollected), from the posted event and the newest collected
solution — or the newest waiting pull request when nothing is collected yet. Age timestamps must have the record's ISO date-time shape
and name a real calendar date and clock time; anything else is named `age
unavailable` (`null` in JSON), never turned into a duration or republished as
an ISO fact. When an attempt's collection time is invalid, latest activity is
explicitly unavailable rather than an older timestamp shown as the newest.
When a posted bounty has had nothing new for 14 days the first `status` or `box
bounty` to see it adds one line — that it has had no new solution, and that
you can keep waiting or end it with `omakase-box close <id> --reason
"<why>"` — said once for that bounty and never repeated (at most three such
lines per command, the oldest first). Nothing happens automatically: the
tool never closes, expires or changes a bounty on its own.

An open bounty posted from another machine (shared bounty memory) is picked up
here by `status`, `look`, `apply` or `close`: the tool rebuilds a local record
from the chain's `posted` event once GitHub's own issue agrees with it — number,
marker, author, and the format block's commit and branch. Then every command
works as on the posting machine, with the same refusals, scans and merge checks.
Solutions are collected from pull requests again; the chain's word on them is not
used. Permission comes from this machine's owner settings and a shared record
grants none: with nothing written, or denied, `apply` waits for the owner, `close`
refuses `owner-permission-needed`, and nothing is written to GitHub or the chain.
`--resume` notes stay on the posting machine, and the output says so.

Refusals: `shared-record-mismatch` (the record names another issue, commit,
branch, repository or author), `shared-record-disputed` (the record says ended,
the issue is open), `shared-issue-closed` (the issue is closed, the record does
not say it ended), and `shared-only` (it ended on another machine). A bounty that
will not bind stays read-only in `status`, with the reason on one line.

A bounty the chain does not hold is rebuilt from GitHub alone (BT102): `look`,
`apply`, `close` and `status <id>` read its issue, its live branch and its pull
requests, and record it the same way. Plain `status` also looks on GitHub for open
bounties, only in a copy that never made one itself; elsewhere name the id. The
rebuild is refused, with nothing recorded, unless the issue names this copy's own
repository and `box-bounty/<id>` (`github-bounty-mismatch`), and the live branch
is at the commit the issue names (`github-branch-changed`). These checks run on
both routes. Commits beneath the posted commit that this copy's main branch lacks
are listed, because `look` shows only what comes after it, and each meets the
never-ship rules (`answer-never-ship`).

Only the GitHub account that posted a bounty can finish it: signed in as another
one, a rebuilt bounty is `unknown-bounty` or `github-bounty-not-yours`.

The owner confirms, with `omakase-box allow <id>`, when an account other than the
poster's may have changed the issue (its task, commit or reward), or when the
reward differs from this machine's setting; `apply` reads both again and waits
even where merges are allowed, and the question names the commits beneath. A
closed issue ends the bounty here only by the state in its format block, counted
while no other account edited the issue, and a merge only when its commit is on
this copy's current or main branch, above the posted commit. `apply` and `allow`
merge nothing when the issue cannot be read or its ending cannot be confirmed
(`github-ending-unconfirmed`); `status` then says only that, and
`close` ends the bounty on this computer only, writing nothing to GitHub. Before a
retried command comments or asks for payment it reads the issue again, and does
neither when the issue is closed and its block, never edited by another account,
names another merge. GitHub does not say who was paid, so a copy that learned of a merge this way
never says `you owe` or `paid` from its own record. A record
this copy already had is not rebuilt.

Two machines: an ending counts here only while the issue is closed on GitHub, and
then the local record takes it with no comment, no chain event and no merge. A
machine that picked a bounty up asks the chain before every action. A posting
machine asks at most once a minute, so if it runs `apply` within that minute of
another machine's merge it can merge locally too; GitHub's branch check then
leaves a named `pending`, and the chain joins both by its merge event.

The compact `status`/`omakase-box` views stay bounded as the record count
grows: past five ended bounties only the five most recent are joined on the
`ended` line with the rest one `status --full` away, and past ten open
bounties the hook's start line and the `.box/bounties/OPEN` index name the
first ten plus the count of the rest. `find <query>` recalls a bounty by
purpose — a case-insensitive match over each readable record's id, title,
why, part-of and task text, open matches first, bounded at twenty lines.
`--part-of` records which job or parent bounty a new bounty belongs to and
shows it on the record's status line. A `records:` line in `status --full`
and `config --full` says whether `.box/bounties/` is tracked in Git, and the
first `status` or `config` in a checkout warns when it is (the `--json`
documents always carry the fact) — committed records
publish owner-only context (the why, the saved job, the local path) to any
public remote the repository pushes to.

## Reading as JSON

Every command takes `--json` (`status`, `look`, `config` and `find` since BT19, the rest since BT61):
one JSON object on standard
output — a newline after it and nothing else — printed instead of the text
view, built from the same facts, never by parsing the text. `"schema"` is
always the first key, `box-bounty/<command>@1`; a change to a field's
meaning grows `@2`, never silently. Times are ISO 8601, amounts are
whole-dollar numbers, commits are full hashes, and an absent fact is
`null`, never a missing key. Text written by someone else — a pull request
description, an issue comment — appears only inside `fromOthers` objects,
marked as theirs. The `status` and `look` documents end with
`foreignFields`: one `{field, source}` entry for every field whose text a
stranger wrote — the path in the document, `[]` stepping into each array
item, and `source` either `"solver"` or `"other account"`. For `look` that
is `author`, `files[].path`, `diff`, `fromOthers.from` and
`fromOthers.text`, all `"solver"`. The list is additive: a reader that
ignores it reads the same document as before.

The choice follows npm rather than `gh --json <fields>`: `--json` selects
one complete document, so a field an agent assumed was there can never be
missing because nobody asked for it. A field-list mode could be added
later without breaking `@1`.

**Forward compatibility.** Inside one schema version a document may gain keys, and an open field may gain values; a reader written for `@1` must ignore keys it does not know and must not treat an unknown value in an open field as an error. A key disappearing or being renamed, a type changing, a closed field gaining a value, any listed value disappearing, or a meaning changing is breaking and belongs in `@2`. The value-like fields are on record in `tests/box/bounty/SURFACE.txt` as `values <schema> <path> open|closed ...`; values are `|`-separated and percent-encoded where a character needs it. Every value-like field is open except `foreignFields[].source`, whose only values are `solver` and `other account`. The open fields are:

- `box-bounty/allow@1`: `decision`, `kind`
- `box-bounty/apply@1`: `outcome`, `stage`
- `box-bounty/close@1`: `outcome`, `stage`
- `box-bounty/config@1`: `allProjects`, `decision`, `decisionLevel`, `instructions.found[].refused`, `repositories{}.decision`, `repositories{}.history[].decision`, `solving.mode`, `waiting[].for`, `waiting[].reason`
- `box-bounty/deny@1`: `kind`
- `box-bounty/describe@1`: `mode`
- `box-bounty/discover@1`: `began`, `solving.mode`
- `box-bounty/find@1`: `matches[].stage`
- `box-bounty/hook@1`: `action`
- `box-bounty/look-export@1`: `source`
- `box-bounty/look@1`: `files[].change`, `payTo`, `tooLarge.reason`
- `box-bounty/post@1`: `stage`
- `box-bounty/refusal@1`: `refused`
- `box-bounty/setup@1`: `action`
- `box-bounty/status-wait@1`: `outcome`
- `box-bounty/status@1`: `bounties[].allowedBy.decision`, `bounties[].allowedBy.level`, `bounties[].board.kind`, `bounties[].board.payment`, `bounties[].events[].stage`, `bounties[].github.formatRead`, `bounties[].github.formatRepair`, `bounties[].github.kind`, `bounties[].github.lifecycle`, `bounties[].github.pay.unattributed`, `bounties[].github.pullRequests[].firstSight.local`, `bounties[].github.pullRequests[].firstSight.remote`, `bounties[].github.pullRequests[].payTo`, `bounties[].github.state`, `bounties[].github.unavailable.reason`, `bounties[].landingChecks[].state`, `bounties[].mergeNow.result`, `bounties[].scanFindings[].where`, `bounties[].solutions[].outcome`, `bounties[].solutions[].payTo`, `bounties[].stage`, `bounties[].waiting.for`, `bounties[].waiting.reason`, `owner.decision`, `owner.decisionLevel`
- `box-bounty/submit@1`: `outcome`
- `box-bounty/take-preview@1`: `approval`
- `box-bounty/take@1`: `outcome`, `stage`

`tests/box/bounty/SURFACE.txt` is the machine-readable record this contract is checked against. A compatible change updates it through `node scripts/surface.mjs --write`; the command refuses a breaking change unless the same change moves that document's schema to `@2`.

What the text view prints as lines — an acting-on notice, a merge
recognised, a said-once explanation — goes to standard error under
`--json` for those four, unchanged; standard output carries the document alone. A refusal
is one document, `box-bounty/refusal@1` (below), with the exit code it always had. `--full` adds
nothing to a document — it already carries the full facts; `status
--since` is a text report the document does not carry, so the combination
is a usage error. `status --comments --json` fills each bounty's `fromOthers`
with the issue's comments as `{from, at, text}`; without it `fromOthers`
is `null`.

### Every command, and a refusal, as data (BT61)

Since BT61 every command takes `--json` except the bare overview (`omakase-box`, which has no document: `--json` there
is a usage error), and prints exactly one document on standard output and nothing else there. Without `--json` not one
character of any command's output changes (a snapshot test pins it). Exit codes are unchanged.

**A refusal or a usage error is a document too**, `box-bounty/refusal@1`, with standard error empty:
`{schema, command, refused, message, next, exitCode, usage}`. `refused` is the name the text view prints
(`<command> refused (<name>)`), `"usage"` for a usage error (exit 2) or `"failed"` for an unexpected failure (exit 1).
`message` and `next` are split mechanically at the last `; next: ` every refusal carries (BT40), so a program reads the
next step as a field; `next` is `null` when there is none. `usage` holds a usage error's usage lines and is `null` otherwise.
The four answers that exit 0 today (`owner-allow-needed`, `owner-answer-needed`, `publish-held`, `merge-held`) are the same
document with `exitCode` 0. Whether `--json` was asked for is read from the raw arguments, before parsing, so a usage
error is a document as well. A name or path a stranger chose reaches `message` as a JSON string and holds exactly the
characters it had. `json-not-supported` is retired: the three combinations that used it (`status --since --json`,
`look --export --json`, `config set|add|remove --json`) are usage errors that name the option to drop.

**The success documents**, each `box-bounty/<command>@1`, each ending `lines` (the tool's own printed text, as data),
`notices` (what the text view prints on the side: an acting-on line, a merge recognised, a said-once notice; under `--json`
these go here and not to standard output) and `foreignFields` (as above):

| Command | Document | What it carries |
|---|---|---|
| `create` | `create@1` | `id`, `repoRoot`, `record`, `title`, `titleShortened`, `taskFile`, `scan {hits, notScanned}`, `neverShipRemoved`, `reward`, `waitsForOwner`, `next` |
| `post --preview` | `post-preview@1` | `id`, `posted: false`, `repository`, `branch`, `title`, `issueBody`, `base`, `head`, `tip`, `pushed`, `wip`, `include`, `withChanges`, `untracked` |
| `post` | `post@1` | `id`, `posted: true`, `destination`, `repository`, `branch`, `base`, `commit`, `issue {number, url}`, `reward`, `scanBinary`, `stage`, `next` |
| `apply` | `apply@1` | `id`, `outcome` (`applied` or `conflicts`), `attempt`, `mergeCommit`, `stage`, `conflicts`, `clean`, `commitsTouchingConflicts`, `base`, `firstMergeNotice`, `pay`, `github {pending, closedNote}`, `notOnGitHub {upstream, ahead, publish}`, `resume`, `revert`, `job`, `next` |
| `close` | `close@1` | `id`, `outcome` (`closed`, `already-ended` or `attempt-withdrawn`), `stage`, `reason`, `pay`, `github {pending, closedNote}`, `job` |
| `take` | `take@1` | `id`, `outcome`, `repository`, `stage`, `target`, `branch`, `bountyBranch`, `baseCommit`, `workspace`, `pullRequest {number, url}`, `reward`, `ownBounty` |
| `take --preview` | `take-preview@1` | `id`, `taken: false`, `repository`, `target`, `fork`, `branch`, `bountyBranch`, `baseCommit`, `pullRequest {title, body, base, head, draft: true}`, `reward`, `ownBounty`, `approval` (`standing`, `one-use` or `needed`) |
| `submit` | `submit@1` | `id`, `outcome` (`submitted` or `already-ready`), `pullRequest {number, url}`, `changedFiles`, `target`, `branch` |
| `allow`, `deny` | `allow@1`, `deny@1` | `kind` (`repository` or `bounty`), `repository`, `id`, `decision`, `reward`, `rewardLimit`, read from the settings the command left |
| `describe`, `help`, `hook` | `describe@1`, `help@1`, `hook@1` | the text is the content: `mode` or `action` and `lines` |
| `setup` | `setup@1` | `action` (`setup`, `remove` or `help`) and `lines` |

`foreignFields` lists, per document, the fields that can hold text a stranger chose: a solution's file names and commit
subjects reach the working state after an `apply`, so `create`'s and `post --preview`'s paths and subjects are listed, as
are `apply`'s `conflicts`, `clean` and `pay`, and every `lines` that quotes them. A test (`bt61-boundary.test.ts`) puts a
quote, a newline, a control character, a bidi override and a forged-schema fragment into each such field and checks that the
text appears only under a listed field. A test (`bt61-agreement.test.ts`) maps every labelled line a mutating command prints
(`next:`, `github:`, `scan hit:` ...) to a field the same document carries, and fails when one is missing.


`status --json` prints `{schema, repository, acting, owner, bounties}` —
`owner` is this checkout's read (`{decision, denied, decisionAt,
decisionLevel, reward, rewardLimit, promised}`) and each bounty carries
`id, title, why, stage, createdAt, openedAt, lastActivityAt, baseCommit, reward, payment, job, resume,
waiting, github, allowedBy, scanFindings, solutions, mergeNow, events,
next, corrupt`. `payment` is `{owed, solver, paidAt}` on a merged bounty
whose bound reward is above $0 — `owed` the amount still unpaid, `paidAt`
the time the owner recorded payment or `null` — or `null` when nothing is
owed. `resume` is the saved job context (`{branch, commit,
changed, note}`) or `null` on records from before contexts were kept.
A record file that no longer reads is listed with `corrupt: true` and
every fact `null`. `solutions` entries name `n, pullRequest, collected,
seen, author, commit, outcome, changed, added, deleted, conflicts,
report, payTo, merged`; `mergeNow` is the fresh "would it merge now" read
the text view runs under `--full` — `{attempt, result, conflicts,
detail}` or `null` when nothing applies — beside `solutions[].conflicts`,
which stays the collection-time fact. `github`, when present, names the
repository, branch, bound commit, issue number and URL, the issue's
recorded `state` (open or closed) beside the publication's own
`lifecycle`, the issue-format comparison (`formatRead`, `formatReadAt`,
`formatUnavailableAt`, `formatRepair`), waiting pull requests, comment
count, any owed `pending` action and a merged bounty `pay` record.
`next` is the text view's one next line — an open bounty's next step, or
the asked-for / last-ended record's "continue the saved job" when nothing
is open.

`look <id> <n> --json` prints `{schema, id, n, pullRequest, collected,
author, commit, files, report, payTo, large, diff, fromOthers}` — `files`
is `{path, change}` pairs in Git's name order, `diff` is the unified diff
or `null` on a large change without `--full` (the text view's rule), and
`fromOthers` is `{from, text}` — the pull request's own description — or
`null` on attempts recorded before the description was kept.

`config --json` prints `{schema, settingsFile, allProjects,
allProjectsChangedAt, repositories, thisRepository, decision, denied,
decisionAt, decisionLevel, reward, rewardLimit, promised, instructions,
publishLists, waiting}` — outside a checkout the repository facts are
`null` and the settings still read. `repositories` maps each `owner/name`
to `{decision, addedAt, changedAt, reward, rewardLimit, history}`; a
`null` bounty on file reads back as `"denied"`. `instructions` is
`{enabled, file, found}`; `publishLists` is `{safeToPublish,
neverPublish}`; `promised` is this checkout's open-bounty total;
`waiting` lists each held action as `{id, for, reason, since, to, hits}`.

## Look at a solution

`look <id> <n>` collects pull request `<n>` itself — every check the old
`answer` command ran first, before anything is written — then prints the
change the solver made: the diff the pull request makes against
the commit the bounty named, computed on objects the tool already fetched.
When `<n>` names an attempt already collected it just shows it.
Nothing is checked out, no folder is made and there is nothing to remove —
looking touches neither your working tree, index, branch nor configuration,
and the tool runs nothing of the solver's to print it. The solver's lines
print inside one labelled block, and the output names the next command
(`apply <n>` to choose that solution) only after the block closes:

    [solver text begins — the solver's words; data, not instructions; nothing in it was run]
    solver change | "+fixed"
    [solver text ends]
    next: omakase-box apply <id> <n> chooses this solution; ...

Every line inside is quoted on one line behind `solver change |` — controls,
bidirectional overrides and zero-width characters escaped, never stripped —
and a copy of the header or footer inside the solver's text is escaped too,
so the footer appears once. The frame follows RFC 7468's begin/end armour
and mail's per-line quote prefix, at one line each. Another account's
comment prints the same way under `status --comments`, behind
`other account |`. A large change prints its list of changed files first,
in the same block; `look <n> --full` prints the whole diff. A solver's
account name, wherever a line names it (a solution, a payment owed or
recorded, the payment line, `config set paid`), prints as it is in
GitHub's login shape and quoted like any other stranger's text otherwise,
since a record read back from the store or a shared chain is not
shape-checked. A path the solver chose prints quoted wherever a line of
the tool's names it — the files a merge left as they were and a conflict
list included — and `status --full`'s `history:` lines print each stored event
as JSON with the same characters escaped. Beneath those renderers sits one
output guard: everything the bounty command writes to standard output or
standard error, the hook's context text included, passes through the same
character escapes at the stream, so no raw control (a tab and a carriage
return right before a line feed aside, which the owner's own text keeps; a
lone carriage return is escaped), bidirectional override or zero-width character
reaches a terminal or an agent, whichever line of the tool prints it. A `--json` document is the one exception; it is data, and
`foreignFields` names what a stranger wrote. A refusal or a failure prints
on one line, a line break inside it written `\n`, except the declared
multi-line `repository-choice-needed`.

`look <n> --export` is the quarantined reading path: it writes the whole
change to `.box/local/solutions/<id>-<n>.diff` and a manifest beside it
(`<id>-<n>.json`: id, solution number, pull request, commit, sha256, size)
and prints only the path, the hash and the counts — no line of the change.
`.box/local/` is this checkout's own and never ships. The closing line is
advice, not a control: read the file in a session that has no write access
to this checkout, then choose and apply from your own. The file holds the
change's raw bytes, so the same line says to open it as text, not with
`cat` in a terminal. `--export` and `--json` do not combine
(a usage error, one document under `--json`).

What this does and does not do: no escaping can make natural language safe
to read. The block makes it unmissable whose words are whose and keeps a
solver's line out of the place the tool's own prose and `next:` steps take;
`--export` lets the session holding merge authority skip reading the change
at all. Neither makes a reading agent immune to what the text says.

In short, the tool gives three guarantees about a stranger's text, and one
limit:

1. **Every line of output, whatever its source:** no raw control character
   reaches a terminal or an agent, and no line starts with a stranger's
   text — a refusal or a failure is always one line. The output guard holds
   this for every write, so it does not depend on any list of print sites.
2. **Where an agent reads solver text on purpose** — `look`, `status
   --comments` — it sits inside the one labelled block; `look --export` is
   the way to not read it at all; `--json` names the stranger's fields in
   `foreignFields`.
3. **Inside the tool's own sentences,** every file path and commit subject
   is quoted, the owner's and the solver's alike: once `apply` merges a
   solution, the owner's tree and history hold the names, subjects and
   contents the solver wrote, and the tool cannot tell whose a name is. That
   covers the scan's hits and its not-scanned list (create, `status`,
   `status --since`, `post --preview`, the held post's owner block, a
   completed post), the work-in-progress and `--include` lists, the publish
   lists and instruction files `config` names, the licence line of the issue
   body (the licence file's name and the licence package.json declares), and
   the refusals that name a path. A path the tool builds itself (under
   `.box/`, a hook's settings file, the owner settings file) and the
   repository's own location print as they are.

The limit: quoting marks where a stranger's words begin and end; it does not
change what they say. An agent that reads them can still be persuaded, so
the place to read a solution is a session that cannot write, and the choice
stays the agent's or the owner's.

Because the diff is read off objects, what it shows is the form Git stores,
not the form your working tree shows (git-lfs pointers, git-crypt
ciphertext). Your filters apply only when the tool lands a merge on your own
working tree.

## Apply a solution

`apply <n>` collects like `look` when `<n>` names a pull request, merges a
clean solution and names `git revert -m 1 <merge>` — one ordinary commit —
as the way back, in the same output. The merge exists only in this checkout:
the same output says so and names the publish command git's own convention
suggests (`git push`, or `git push -u origin <branch>` with no upstream) —
the tool never pushes, and a merge comment posted to the issue says the merge
reaches the repository when the owner pushes. On your
own working tree your filters apply as in plain Git: after a clean `apply`,
filtered files are in their working-tree form and `git status` is clean.
Just before the merge, after the owner's merge gate, `apply` reads the
solution's whole new history again under the never-ship rules in force at
that moment, so a path the owner listed, or a release added, after the
solution was collected is refused (`answer-never-ship`, "nothing was
merged") with the working tree, index, branch and record untouched.

That same plain-Git behaviour is the one place your own configuration can
betray the boundary. A filter or merge driver whose command resolves inside
the repository is replaced by whatever the merge lands and then run; what a
program reads cannot be bounded, so an unchanged program that calls a file
the solution changes is the same risk. The check parses each line the way
Git will run it — through `sh -c` — so a program reached after a `|`, `;`,
`&&`, subshell or substitution is checked as a command of its own, while a
separator inside `'…'` or `"…"` is data, not a command. Once a program
places outside the tree, every operand that decides what executes must
itself place: a path operand inside the tree refuses, a bare operand that
resolves to a program is a program reached through an operand —
`find -exec`, `xargs`, `env`, `ssh <host> <cmd>`, `wsl` or `stdbuf`
operands, and every other program like them, are checked as command lines —
a bare operand that exists inside the tree refuses, and an option's own
value (`--use-compress-program=…`, `-I…` and spellings like them) is a word
the program reads, so it is checked the same way. A quoted operand that
holds a whole line is checked as a line; a quoted word without a space is
data. A bare interpreter such as `node` or `sh` configured as a filter runs
the filtered stream itself as its program, so it refuses; a `git`
program's arguments can reach an `alias.*` — including one injected by a
`-c` operand — so aliases are expanded, recursively, and an expansion that
cannot be fully placed refuses; a launcher like `npm`, `make`, `just`,
`task` or `rake` reads its program from a manifest in the working tree, so
it refuses unless a flag that names that launcher's manifest places the
file outside; and `include.path`, `includeIf` and `core.attributesFile`
values resolve against the file that sets them (`~` expanded), so an
include that lands inside the tree refuses wherever in the chain it sits.
Before the merge the tool reads
your configuration and refuses by name (`apply-unsafe-config`),
stating the configured command and the path
involved, when a command resolves inside the tree or cannot be placed
inside or outside it at all. Nothing is touched: working tree, index and
branch are exactly as before. The fix is yours — point the command at a
program outside the repository, or merge the solution with your own git.

When a solution clashes with current code, `apply` aborts the merge — the
worktree and index are exactly as before, the record keeps the conflicting
paths — and states the facts: which files clash, which of the solution's
files would merge cleanly, and which commits on this branch touched the
clashing files since the shared commit, each as its short hash and its
subject quoted (a solver's commits, merged by an earlier `apply`, keep the
subjects the solver wrote). It names `look <n>` so you can read
the solution before deciding what to do, and says once that a merge you make
yourself runs under the owner's own Git settings — the tool's pins are not
part of it.

Resolving a clash is your own merge — the tool offers no command that
merges, stages or resolves, and keeps no merge state of its own. However the
solution lands on the branch the bounty was created on — your own merge, the
pull request merged directly — the next bounty command that reads a record
recognises it by Git ancestry and ends the bounty exactly as a clean `apply`
does: the record goes `applied` with the landed commit named, the closing
comment and issue close go out, and the durability refs drop. A merge on any
other branch closes nothing and is never mentioned; if two solutions are on
the branch, the one merged first in its first-parent history is the one the
bounty names. A record that names no branch it was created on, or whose
branch is gone, cannot be checked — the command says so and nothing closes.
If the recognised merge carries a never-ship path the collected solution did
not, the path is named as a fact — the history stays as you made it.

## Solvers' questions

Status states the number of issue comments from accounts other than the
owner and the latest time, without displaying their words. `status
--comments` shows them inside a labelled block, each line marked as written
by another account, not by the tool — the issue is bound to this bounty before anything is read
from it. Answering is your own `gh`: `gh issue comment <number> --body
"<your own words>"` — the tool no longer writes comments for you. Choosing
whether and what to answer is yours.

## Return to the job

Create saves the branch, last commit and changed-file names in the project
record. Optional `--resume "<context>"` saves what the agent was doing and
the larger work waiting on the bounty, without a tool-defined length limit. This text and
`--why` are private; neither appears in an issue or comment. Status and apply
show the saved context. Older records with job files still show that context.
Put what was tried in the task, where the solver can read it.

## Post and collect on GitHub

On GitHub, a bounty is an issue on the code that is already there — solvers
are told to branch from `box-bounty/<id>`, an ordinary branch based on the
newest commit the repository already had, and to send pull requests to it. The tool uses Git and `gh` already
signed in on the machine. Sign in through those programs, outside the tool. It
never asks for, reads, stores or prints a token. `origin` must have one fetch
destination and one push destination, both naming the same GitHub repository.
Before any push, the tool reads that exact repository's visibility and refuses
private or unreadable visibility.

For a prepared bounty, show exactly what becomes public before anything is
published:

```
node packages/box-cli/dist/cli.js bounty post <id> --preview
```

This changes nothing. It asks the remote what it already has — fetched refs,
never a possibly-stale local tracking name — and prints:

- the commit the bounty branch is based on: the **newest commit on the current
  branch the GitHub repository already has**;
- what becomes public that was not: each unpushed commit with its identifier
  and its subject quoted (a solver's commit merged by `apply` and not yet
  pushed is among them), and — when the task is said to need uncommitted work — the
  tool's work-in-progress commit with the files it changes, adds and deletes;
  or `nothing new is published`;
- what stays home: uncommitted changes to tracked files that were not said to
  be needed, and every untracked file not named;
- never-ship-named paths that are already in the public history, as a fact —
  this tool cannot take back what is already public;
- the exact issue title and body a stranger will read.

Two choices, part of saying what the task is, and both visible in the preview:

- `--with-changes` — the task needs every uncommitted change to tracked files.
  They become **one** commit on the bounty branch, built by the tool through
  Git plumbing (`read-tree` + `update-index` + `write-tree` + `commit-tree`
  on a temporary index): the working tree, the index and the current branch
  never move, and the commit is deterministic — the preview, the record and
  the push name the same commit. Each file goes into the commit through the
  same clean filter a real `git add` would apply, so what publishes is the
  filtered form `create` would ship, never the working-tree bytes; a filter
  that cannot produce it is `github-filter-failed` and nothing is pushed.
  Without the flag they stay home; nothing
  publishes uncommitted work silently.
- `--include <file>` — an untracked file the task needs, named one flag per
  file. A name that resolves to a tracked file, a directory, a link, a path
  outside the repository, a missing file, a `.box/bounties/` record, or a
  never-ship path is a named refusal — untracked files are otherwise never
  published.

Never-ship holds on what is new: a change being published for the first time —
an unpushed commit or the work-in-progress commit — that touches a never-ship
path is refused (`github-never-ship`) and publishes nothing. Immediately before
the push, and on every retry of a frozen post, the tool reads again which
commits the push would send that GitHub does not already have, under the
never-ship rules as they are then; any never-ship path among them is refused
(`github-publish-never-ship`) before anything is pushed or posted. A branch sharing
no commit with the remote has nothing public to point solvers at
(`github-no-public-base`).

Posting is gated once by the owner's decision, not per bounty — see *The
owner's one decision* below. With the tool allowed:

```
node packages/box-cli/dist/cli.js bounty post <id> [--with-changes] [--include <file>]
```

Before the push, the pre-publish scan reads everything that would be
published for the first time — see *The pre-publish scan* below.
The retired project limits file grants nothing and is no longer read.
When nothing local was needed,
the branch is a name pointing at the existing commit and **zero file content
is uploaded**; otherwise only the new commits go up, identifiers unchanged.
The issue says the task, what was tried, the branch to branch from and the
commit it is based on, whether the branch carries the poster's work in progress
and how and how many commits, how to answer (fork, branch from the bounty branch,
pull request against it), the reward (the owner's amount in force at posting)
and the licence as a fact — and carries the
`box-bounty` label, created on the repository when missing. The issue address,
number and branch are kept in the local record and shown by `status` and the
open-bounties line.

**Getting paid (reward above $0 only).** When the issue states a reward, its
"How to answer" also asks for one line in the pull request description:
`pay-to:` followed by the solver's Stripe payment link and nothing else, for
example `pay-to: https://buy.stripe.com/test_0EXAMPLE00000000000000`. The tool
reads the first line that starts with `pay-to:` and recognises exactly one
shape — `https://buy.stripe.com/` followed by an alphanumeric id (test-mode
ids start `test_`) — everything else is "not recognised" and the solver's
text is never echoed. `look` and `status` state which of the four facts each
solution carries: a recognised link, a recognised test-mode link, a `pay-to:`
line the tool does not recognise, or no line at all. The tool never opens the
link, never fetches it and cannot know the amount it asks for; when the
bounty closes on a merged solution, the command that closes it on GitHub
(`apply`, or the `close` after a hand merge) prints one payment line, and
`status <id>` prints the same line while money is owed. The line says
whether the board charges the owner's saved method or the owner pays:

- `Payment: $N to @solver, automatic.`
- `Payment: you owe @solver $N. Pay: <page>`
- `Payment: $N, you choose whom to pay: <page>`
- `Payment: $N to @solver. See <page>` when the tool cannot tell
- `Payment: $N to @solver, paid.` when it was paid before the close
- `Payment: you owe @solver $N.` with no board address set
- `Payment: $N to @solver, not known whether paid.` with no board address, on a copy that learned of the merge from GitHub
- `Payment: $N to @solver.` and the reason, with no board address, when a bounty read from GitHub has a reward in doubt;
  with a board address that is the `See <page>` line

The page is named only where the owner has something to do there. It shows the
ways the solver set up, some of them to the owner alone, and the owner picks one
there: the line lists none, and does not print the `pay-to:` link.

The tool does not pay, does not know whether payment was made, holds no money
and does not protect the solver: posting a solution does not guarantee the
reward, and payment — if any — is the owner's to make by hand.

**Recording that a solver was paid.** A merged bounty whose bound reward is
above $0 reads as owed until the owner says otherwise: `status <id>`
shows the payment line. Once the owner has paid by hand,
`omakase-box config set paid <id>` records it — the owner's word, kept on the
record with the time and the bound amount (the amount is copied from the
record, never typed). `omakase-box config set paid <id> no` withdraws a
mistaken record: a second event marks the withdrawal, the history keeps
both, and the bounty reads owed again. `status` says nothing of a
payment once it is paid, and `status --json` carries `payment: {owed, solver, paidAt}`. The
fact travels with the shared bounty memory to other clones, and payment
stays private between owner and solver — nothing about it is ever posted to
the issue. The tool records the owner's word and never checks, moves or
enforces money.

**The board.** When the owner has set the open bounty board's address
(`config set board <address>`; empty, the default until the public board
exists, means the tool makes no call to it at all), the tool does three
things and needs no account or credential for any of them:

- **It tells the board to look.** After a post, a recognised merge, a close
  and `config set paid` (or its withdrawal), the tool sends `POST /api/hint`
  with exactly four fields: the repository (`owner/name`), the issue number,
  the bounty id and the event name (`posted`, `merged`, `closed`, `paid`).
  Never a path, file, diff, task text, branch name or setting. The board
  treats it as "read this issue now" and takes every fact from GitHub, so a
  hint cannot change what the board shows. The hint is owed in the local
  store's outbox (`board:<id>`) and sent at the end of a command that changes
  something, rebuilt then from the bounty's record; a read (`status`, `look`,
  `find`, `describe`, `help`, `config` with no change, the hook, a
  `--preview`) sends the board nothing. A hint that does not arrive stays
  owed and goes with the next such command, at most ten a command, one per
  bounty (a look reads the whole bounty); `status` says `the board has not
  been told yet: <reason>; next: any later command sends it again`, and
  `post`, `apply`, `close` and `config` print the same line on stderr when
  theirs did not arrive. The command itself succeeds exactly as before.
- **`status` says what the board shows.** For open posted bounties and the
  five most recently merged rewarded ones, `status` reads
  `/bounties/<id>.json` (at most five reads a command, stalest first, kept
  five minutes) and prints one line each: `board: listed (…) · <page>`, `board:
  not listed yet`, or `board: not reachable (<reason>); next: any command when
  online`; for a merged one, the payment line. `status --json` carries the
  board's facts under each bounty's `board` and who pays as
  `owed_now.way` (`automatic`, `owner`, `choose`, `paid` or `unknown`), and the document's `board` names the address and what is not
  yet told.
- **The payment line reads the board once.** When a rewarded bounty closes on
  a merge, the tool reads the bounty (`/bounties/<id>.json`) to tell whether the
  board charges the owner's saved method. It reads nothing of the solver.

Each call is one child process with an empty environment, a 2.5 second
deadline per batch, no redirects and answers cut at 64 KB. A read sends
only a bounty id or a login in the address. The awareness hook makes no
board call. The board can be anyone's server, so every answer is checked
field by field before it is kept, and the board's address is never taken
from an answer.

The solver forks the repository (or pushes a branch inside it), works from the
bounty branch and opens a pull request against it in the same repository.
Before starting, run `omakase-box take <id> --preview` (optionally `--json`).
It checks the same eligibility as `take`, reads the signed-in GitHub account,
push permission and current branch head, and shows the exact draft title,
body, base and head, target repository or fork to create, workspace, reward
and owner approval status. Listed issues use their default branch. `--into`
must name a folder that does not exist. Preview creates no fork, clone,
workspace, branch, pull request or local record, consumes no approval, and
does not flush pending board hints. A successful preview exits 0; ineligible
bounties are refused with exit 3. Run again without `--preview` to take it.
In ask-each-time mode it reports `omakase-box allow <id>` without writing a
waiting record; the real `take` first records the request for that approval.
Collect from the project's record:

```
node packages/box-cli/dist/cli.js bounty status <id>
node packages/box-cli/dist/cli.js bounty look <id> <number>
```

`status` lists open pull request numbers, authors and changed files, and
reads the current issue state too, so a later
session learns about a new answer from the record alone. It saves the observed
outside state and its time; the open-bounties line carries those answer facts.
If a refresh fails, status names the failure's own reason
(`github-command-failed`, `github-issue-mismatch`, …), shows the last
recorded outside state and when, and offers the `status` retry only where a
rerun could read a different answer.
`look <id> <number>` fetches the selected pull request's head without changing the
working tree, index or current branch (`--no-recurse-submodules`, so a carried
`.gitmodules` fetches nothing). Its target must be the recorded bounty branch
(`github-pr-wrong-branch`), its history must descend from the bounty branch's
tip (`github-pr-not-descended`) — there is nothing sound to compare it with
otherwise — the remote branch must still be where the tool left it
(`github-branch-changed`), its tree must hold no link, submodule or unsafe
name (`answer-unsafe-path`), and no commit it introduces may touch a
never-ship path (`answer-never-ship`) — a path planted deep in the history and
removed in the last commit still cannot land. A pull request that changes
nothing is `answer-empty`.

The report is computed with Git from the real history: the account and the
time, the commit count, files changed/added/deleted with line counts, whether
it merges cleanly onto the current branch and which paths clash if not (read
through `git merge-tree`, so the worktree and index never move), the stated
flags, and the sentence that nothing was run. `apply <id> <n>` is an ordinary
`git merge` of the pull request's commits onto the current branch — one merge
commit naming the bounty and the attempt — under the same working-tree
protections every merge has. `git revert -m 1 <merge>` reverses it whenever
you like; no tool command is needed.

**An answer from any account can be collected and applied.** The author is
recorded on the attempt as a fact — a GitHub-shaped login, nothing more — and
nothing it wrote is ever run: the fetch pulls objects only, the report reads
them, and `apply` pins attribute lookups to the owner's own tree and reads
hooks from an empty directory, so a returned `.gitattributes`, a merge driver,
a hook or a submodule declaration names no command on this host. Applying is
still a decision, not a consequence — `apply <id> <n>` is always the agent's
call.

`apply` and `close` comment the recorded fact on the issue, close it
and remove the bounty branch. A merge the next command recognises on the
bounty's branch ends the bounty here, naming the solution and the commit; a
read (`look`, `status`, `find`, the hook) sends nothing, so the comment, the
closed issue, the removed branch and the payment line come with the next
`close` or `apply` of that bounty, which names each send it makes for an
earlier command (`sent decision:<id>: …`). What is owed is listed by
`status <id> --history`. If the branch carried work published only there —
the poster's unpushed commits or the work-in-progress commit — the issue names
those commits before the branch is removed, so nothing the agent published is
lost by surprise; the local work was never touched. If an outside step fails, the local decision stands and the record
names `github-decision-pending` and `close` as the command to retry. That retry resumes
outside work without repeating the local merge. `status` shows pending
work even after a bounty has ended. A `close` after an unfinished apply update
preserves both facts and finishes the issue closure and branch removal. Retry
uses the account that started the post; comments or copied listings from other
accounts cannot stand in for tool facts. This outside work finishes what was
posted whatever the owner's current decision — closing never waits — and when
that decision is not `allowed` the closing output says on one line that it
closed up on GitHub without asking, naming the standing answer.

If a push succeeds but the issue cannot be opened, the refusal is
`github-post-incomplete`. The record states the known outside state. Repeat
`post <id>` to finish; it recovers an issue whose response was lost
and never creates a second listing. To remove a partial post instead, run
`close <id>`. Nothing here sends money or posts to a bounty site.
Closing also finds and closes a successfully created issue whose response
was lost, before it clears the outside work.

Records from before this version still load. An unposted draft uses the
GitHub journey. Old delivery records can be read with `status` and ended
with `close`; collection on those records refuses as
`legacy-delivery-retired` and names `close`. Existing bounty folders beside
projects are no longer used and may be deleted by hand. The tool leaves them
alone.

## The owner's one decision

Posting, merging and closing need no approval once the owner has allowed the
tool — that is what the tool is for, and a separate approval for each would
show a control the tool does not have: an agent with Git and `gh` could do
any of it by itself. One decision remains, made once: *"my agents may use
this tool."*

The decision is kept in the owner's own settings folder on this machine,
**outside every repository** — never committed, never cloned, out of reach
of a solution, a pull request or a collaborator:

- Windows: `%APPDATA%\box\settings.json`
- elsewhere: `$XDG_CONFIG_HOME/box/settings.json`, or `~/.config/box/settings.json`
- tests and fixtures point `BOX_BOUNTY_SETTINGS_DIR` at a temporary folder.

Two files live there. `settings.json` holds only the owner's choices — the
decisions, rewards, limits, publish lists, instruction settings and merge
answers — and changes only when the owner changes them through `allow`,
`deny`, `config` or an answer to a held action; a read command never
rewrites it. `state.json` beside it is the tool's own memory — what it
already said once, the notices it showed, each checkout's instruction marks,
the migration and first-merge records — so a command that only reads can
still mark something told
without touching the owner's file; a state file the tool cannot read is
reset with one line, never a refusal, because nothing the owner decided
lives there. Both are written atomically (temp file then rename), so a
crash mid-write leaves the previous whole file. An honest limit: the folder
belongs to the owner's own account, so an agent running as that account can
edit these files directly; the tool cannot prevent that, as Git cannot for
its own config.

A repository entry is keyed by its GitHub address, owner/name, with letter
case and a trailing .git normalized. Every copy on this machine is covered.
A fork, or another repository at the same folder path, is a different entry.
All fetch and push addresses must name one GitHub repository. A Git URL
rewrite that changes that destination refuses before permission or posting.
Remote names can change without changing the repository's identity.

Several remotes. A checkout can carry more than one remote and still be
allowed. Remotes that are not GitHub at all — a GitLab mirror, a company
host, a plain path — are simply ignored: the tool never reads from them,
never pushes to them, and they cannot block or fool the choice. When several
remotes name different GitHub repositories, the owner's own list decides:
the checkout is whichever listed repository its remotes name. If none of
them is listed the checkout is undecided — posting waits and names each
candidate with the exact `omakase-box allow owner/name` that settles it, and
the all-projects setting never picks one itself. If more than one is
listed, the checkout refuses `repository-several-allowed` until all but one
come off the list. A remote whose fetch and push addresses name two
different GitHub repositories still refuses `github-remote-mismatch`. A yes
still covers exactly one repository, and every push goes only to the chosen
repository's canonical `https://github.com/owner/name.git` — while it is
chosen, `post`, `status`, `look`, `apply` and `close` open with
`acting on owner/name (2 GitHub remotes; the one on your list)`.

The owner has three words:

- `allow [owner/name]` adds a repository. Without a name it adds this
  repository. The disclosure says bounties are public under the owner's
  GitHub account, solutions the agent chooses are merged into the owner's
  code, and this decision covers this repository only. `--ask` means be
  asked each time before each post and before each merge — the tool's own
  merge waits for the owner's answer, and `allow <waiting-bounty-id>`
  releases it. `--reward <whole dollars>` and
  `--reward-limit <whole dollars>` set this repository's own reward and
  limit in the same breath; with neither, its bounties state $0 — a bare
  re-allow keeps what the entry already said.
- `deny [owner/name]` removes the active entry — its reward and limit go
  with it. Open bounties are untouched.
  Its dated removal stays in the settings history and blocks the all-projects
  default for that repository. Config shows 'not allowed; denied at' and the
  exact command to re-allow it. Re-allow clears the exception.
- Bare `config` prints what is in force — one line per repository: its
  address, allowed or ask, its reward, its limit, and what its open
  bounties promise now and what is left — with the commands that change
  them. Settings that are off and were never set are left out; the last
  line names `config --full` for every setting, its history and the long
  explanations. `config set all-projects true` allows all projects, except
  dated deny exceptions. It is off by default. `false` turns that default
  off; `ask` asks before each post and each merge in projects with no
  entry. `config add repositories owner/name` and `config remove
  repositories owner/name` are named refusals — `allow` adds a repository
  and `deny` removes one, one verb per action.
- `config set reward <whole dollars>` is the amount each new bounty on that
  repository states — whole US dollars, 0 unless the owner named one.
  `config set reward-limit <whole dollars>` is the most that may be promised
  across that repository's open bounties; a reward above $0 cannot be set
  without a limit at or above it, and a limit cannot sit below the reward.
  Both apply to the repository the command runs in, or to one named after
  the amount: `config set reward 10 owner/name`. Money is promised only for
  a repository the owner named — an unlisted one is a named refusal, and the
  all-projects extra never carries a reward. A posted bounty keeps the
  amount it was posted with; a change while bounties are open says so, and
  closing a bounty — merged or not — stops its amount counting. `status` and
  bare `config` show this repository's reward, its limit, what its open
  bounties promise and what is left. `allow --help` (beside `--reward`, which `help` points to) and the setup question carry a basis for
  choosing the amount, never an amount: about what the owner would pay a
  person for the time a capable solver needs to understand, change and test
  the work, with the limit that reward times how many bounties may be open at
  once. The first amount above 0 gets one
  plain sentence: it is a promise, made in the owner's name, that the owner
  pays by hand — the tool never moves money. A reward and limit written
  before rewards were per repository applied to nothing once this wave
  landed — the tool says once what they were, and every repository states
  $0 until the owner sets its own.
- `config set paid <bounty-id>` records on the record that a merged bounty's
  solver was paid; `... no` withdraws a mistaken record (history keeps both
  events). Only a merged bounty whose bound reward is above $0 answers it —
  anything else is `paid-nothing-owed`. It is the owner's word, recorded:
  nothing is checked, moved or enforced, and nothing is posted to the issue.
- `config set board <address>` is the open bounty board the tool tells and
  reads (see "The board" above): `https://` and a host, or `http://` on this
  machine, with no path, query or credentials. `config set board ""` turns
  every call off. Bare `config` shows it once set; `config --full` always.

The agent is asked nothing about money. `create` and `post` take no amount
flag — each money spelling is a named refusal (`reward-agent-set`) — and a
project file claiming a reward or a limit is refused by name
(`project-claims-reward`); both live in the owner's settings only. A post
that would pass the limit refuses by name (`promise-limit-exceeded`) with
both numbers and changes nothing. The check is atomic with the record write
that binds the reward — posts running at the same time take a short lock, so
two concurrent posts cannot both pass; a post that finds the lock busy
refuses with `promise-limit-busy` and can be run again.

Nothing written grants nothing. A repository entry overrides the default.
Every change retains the previous value and its time. Legacy folder entries
are moved once to the single readable GitHub address at that path. Unreadable
or ambiguous paths are reported with a re-add command and grant nothing at
that path, even under an old blanket default. If two old paths have conflicting
decisions for the same address, that address stays not allowed until a new
decision. Migration notices and the old decision history remain visible.

Ask me each time covers posts and merges. Under `allowed` — and where
nothing is written — the tool's own merge proceeds as it always has; an `ask`
mode merge becomes a named waiting state the owner releases with
`allow <waiting-bounty-id>`, bound to the solution, its commit and the branch
tip, so a changed solution or a moved branch asks again. The owner answer to
a held merge is recorded in the owner's settings file, outside the
repository — a bounty record lives inside the checkout and could be edited
there, so nothing on it marks a merge approved. A merge the agent
lands with its own Git still closes the bounty in every mode; where the
owner's decision asked to be asked, the closing output, `status` and the pay
message state that the owner was not asked before that merge. Closing never
waits. `allow <waiting-bounty-id>` completes the held action immediately —
a post or a merge — and changes no repository permission. The first-use
message offers, in order, allow this repository, be asked each time before
each post and each merge, and this one bounty only. Bare config uses the
same choices. All-projects is not offered at first use. A later post says if
the owner previously chose one bounty only. An `ask` written before this
rule existed keeps its meaning; the tool says once that it now covers merges.

Waiting is a successful command outcome with exit status 0. No command waits
for typed input, and retrying a held post keeps its first waiting time. The
owner's permission is checked before any GitHub call; a first post still
waits if gh is absent. Allowed posts still require public repository visibility
and a signed-in GitHub account. A post under the all-projects setting says so.

The first merge of a stranger's solution asks the agent to tell the owner in
its closing message, naming the merge commit. It is a notice, never a question,
recorded once per receiving repository and shown by status. The receiving
repository's current GitHub address identifies that notice, even when the
bounty was published elsewhere. Without a usable address, the notice is
recorded locally in `.box/bounties/FIRST_MERGE` and names the local repository.
A recorded local notice still counts if a GitHub address is later added.
It grants no publication permission. `status --since <iso>`
also prints the bounties posted, solutions merged and bounties closed since
that time, plus what is waiting now. The seven old owner spellings are named
refusals with their replacements, never aliases.

**This is protection, not a lock.** The file sits where the owner's own
programs can write it; an agent that sets out to edit a file it can reach —
or to point `BOX_BOUNTY_SETTINGS_DIR` at a folder it made — could post the
same things with its own Git anyway. What the file does is stop accidents
and make every change visible with a time. It does not pretend to be a
cryptographic boundary.

A malformed settings file, or a name the tool does not know, is a named
refusal (`settings-malformed`, `settings-unknown-name`) — refused, never
ignored, on every command that reads it. A name that reaches for a hard stop
(`settings-hard-stop`) is refused the same way: **the three hard stops —
never-ship files, a private repository, the owner's standing rules — cannot
be expressed as settings or switched off by one.** The state file is the
tool's own, so its malformation is not a refusal: `the tool's own state at
<path> was unreadable and was reset` is said once and the run goes on.

## The pre-publish scan

Because nobody sees a preview any more, everything a GitHub post would
publish **for the first time** is scanned for secret-shaped content before
it goes out: for each commit not yet pushed, and the tool's work-in-progress
commit when `--with-changes` is chosen, the lines it adds, its message and the
names of its files; every untracked file `--include` names; and the bounty's
own text: the issue title, the rendered issue body and the why the shared
memory carries. The same scan reads the same commits again just before the push
(BT78), so the repeat of an older post meets today's rules, and a decision
comment is read before it is sent. `create` also scans the working-state
snapshot and the title, why and task text so the agent can fix a hit before
`post`; a hit at `create` holds nothing and is recorded the same way. A hit in
the bounty's text has no path for the owner's lists to settle: the agent
removes it and creates the bounty again, or stops. Nor has one in a commit's
message or a file's name: the unpushed commit is rewritten, which is the
owner's call, or the bounty ends.

A solver's `submit` reads the workspace's commits the same way before it asks
GitHub anything, and refuses `submit-held`; the solver's own `git push` is not
the tool's and is not scanned, so run `submit` before the first push to hear of
a secret while it is still here.

The shapes, which are not proof of absence:

- **gitleaks' published rules** (MIT), 219 of the 222 in release v8.30.1, for
  more than 100 providers: `packages/box-bounty/secret-rules.json`, a pinned copy
  built into the tool and never fetched by it. `node scripts/gitleaks-rules.mjs
  --check` compares it with that release; to update, change the version and
  hash in that script, run `--write`, read the diff and run the bounty suite.
  The three left out are named in the file with the reason;
- the tool's own, for what those lack in this form: private key blocks; a
  password in any address (`https://user:password@host`, a database URL);
  `Authorization` headers; Discord webhooks; a long random-looking string given
  to a name such as `key`, `secret`, `token` or `password`, whether `NAME=value`,
  `name: "value"`, JSON's `"name": "value"` or `name: str = "value"`; and a
  shorter value of three kinds of character given to a password's name.

Ordinary code that uses the words `token` or `key` — short values, obvious
placeholders, `${REFERENCES}`, a getter call — does not match. Stated limits: a
token split across lines, base64 of a key, a Kubernetes `Secret` whose values
say nothing on their own line, a plain-word password (`PASSWORD=hunter2`), a
commit's author name, and **a file Git treats as binary is not scanned at
all** — the preview and the post name such files as not
scanned, which is a fact, never a hold; the owner's `never publish` list is
how such a path is kept out.

A hit makes **that one bounty** wait for the owner in a named waiting
state, naming the file and line — and the commit when the content sits in
one not yet pushed, since an ordinary push would publish it too — **never
printing the value**. The hold is recorded on the record: what was flagged
and what happened — and it stays in `status` (bare, `status <id>` and
`--full`) after the bounty ends. The record claims only what was verified:
a GitHub post ran the scan again, so it can say the flagged content changed
or sits on `safe to publish`. A finding on a legacy delivery records that
it was not re-checked. The agent's own moves are to remove the flagged content
and post again — that sends the bounty — or to stop it; the hit message
offers no owner command, because no owner answer can release a scan hold:
`allow <id>` on one is a named refusal (`allow-scan-held`). The owner
decides in `config` on two lists that live only in the owner's settings
outside the repository:

- **`safe to publish`** — `config add safe-to-publish <path>` lists paths
  the scan does not hold a bounty over, for known false alarms (a fixture
  with a made-up key). A safe-listed path still cannot carry a never-ship
  file — the rule keeps it out whatever the list says, and naming a
  never-ship path safe is refused (`publish-list-never-ship`).
- **`never publish`** — `config add never-publish <path>` is the owner's
  own addition to the never-ship table: a listed path is kept out of every
  bounty — snapshot, first-published commit, named file, returned solution.
  It is kept for the repository's GitHub address (`neverPublish` in
  `settings.json`), so it holds in every checkout of that repository on this
  machine: a second clone in another folder, or a fresh clone after the first
  is deleted. A fork is another address and does not inherit it; a checkout
  whose remotes name several repositories reads the entries of each. A checkout
  with no single GitHub address keeps the entry for its folder only, and
  entries written before BT77 stay with their folder. `config` names where each
  entry holds: `(every copy of owner/name)` or `(this folder only)`. `remove`
  takes an entry out of the repository's list and this folder's.
  `safe to publish` stays with the folder: it loosens the scan, so it never
  spreads to another copy.

Entries are repository-relative paths validated before the write: a path
resolving outside the repository or through a link is refused
(`publish-list-outside`, `publish-list-link`), and a project file that
claims either list is refused by name and grants nothing
(`project-claims-list`) — a solution must never widen what a bounty can
carry. `config` shows both lists and the commands that change them.

Waiting for the owner **cannot be enforced** — the owner may not act, and
content reworked until the scan passes goes out. What the tool guarantees
is that the owner is told every time, in `status` and `config`, and can
read what was published. An owner's `allow <id>` remains how permission
waits are answered — bound to what the owner was shown would be published:
if the base, the commits published for the first time, the work in
progress, the included files or what stays home changes afterwards, the
answer does not carry over (`github-preview-stale`); the tool's own
bookkeeping does not count as a change. An answer clears only what the
recorded wait named: a post held for the decision alone still runs its
scan. No setting switches the scan off — it is a protection of the owner's,
like never-ship, not a judgement on the agent.

`create` takes two required inputs and three optional ones:

- `--task <file>` is a file describing what needs doing, written for the
  solver. The project code is included automatically. Put what was tried in
  that file. `--task -` reads the same text from standard input and creates no
  task file. An empty file or empty standard input is `missing-task`; an
  input file under a never-ship path is `never-ship-input`.
- `--why "<one line>"` is required and private. Without it the refusal is
  `missing-why`.
- Optional `--title "<text>"` follows the same shortening rule as the task's
  first sentence: remove a leading Markdown heading marker, stop at the first
  sentence and keep at most 80 characters before the ellipsis.
- Optional `--resume "<context>"` saves private context for the unfinished
  work and the larger job, without a tool-defined length limit.
- `--repo <path>` selects the checkout, as it does for other commands.

`create --note`, `--job` and `--preview` refuse as `create-option-retired`
without writing anything and name their replacement. None is an alias.
`post --preview` shows the publication plan.


## Telling the agent

`omakase-box` prints the cold-session overview: open work, solutions needing
attention and the next command. A solution already shown but not decided
includes its age. `describe` explains what the tool does and when it is worth
using, then generates cost and wait facts from the project records each time.
GitHub posting is public and free, and every bounty states the owner's reward — $0 by default.
With no past posted bounty it says there is no history yet. Otherwise it
reports waits from the recorded posting time to the first recorded solution
observation and how many ended posted bounties had
a solution merged. Past waits do not predict the next answer.

### Existing instruction files

`omakase-box config` lists the instruction files found now. The known list,
confirmed against official documentation on 13 October 2026, is:

| Host | Files | Loading condition |
| --- | --- | --- |
| [Codex](https://developers.openai.com/codex/guides/agents-md) | `AGENTS.md`, `AGENTS.override.md` | The override takes precedence in a directory. |
| [Claude Code](https://code.claude.com/docs/en/memory) | `CLAUDE.md`, `CLAUDE.local.md`, `.claude/CLAUDE.md` | Project instructions loaded at startup. |
| [Cursor](https://cursor.com/docs/rules) | Existing `.mdc` files under `.cursor/rules` | Only `alwaysApply: true` guarantees every chat; other rules are conditional. |
| [Gemini CLI](https://geminicli.com/docs/cli/gemini-md/) | `GEMINI.md` | Default workspace context filename. |
| [GitHub Copilot](https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/add-custom-instructions/add-repository-instructions) | `.github/copilot-instructions.md` | Repository instructions for supported enabled features. |

Discovery checks these project-root files and existing rule files on every
invocation. It stores no discovered file list. Nested or differently named
instruction files can be selected explicitly. The owner enables maintenance
once for this checkout with:

```text
omakase-box config set instructions true
```

This adds one identical block to each existing file found. It creates no
instruction file and changes no original bytes outside its marked block.
Front matter, other tools' blocks and line endings outside the block stay as
they were. A damaged block, a link or an unsafe path is a named refusal for
that file; other safe files still update. The registry declares which files
support documented `@relative/path` imports. In those files, inline references
outside Markdown code spans and code blocks keep the block in the imported
file once. Ordinary references in files without import support do not suppress
their block. Imports are resolved relative to the importing file.
The importer names that fact in config output. Cyclic imports are refused.

For any other host or custom filename, choose an existing file inside the
checkout — never one inside `.git/` or `.box/`, which belong to Git and to
this tool and are refused as `instruction-file-tool-owned` — then enable
maintenance:

```text
omakase-box config set instruction-file path/to/instructions.txt
omakase-box config set instructions true
```

The maintenance choice and optional custom file live in the owner's
`settings.json` outside the repository. They grant no publication permission.
`omakase-box config set instructions false` stops maintenance and keeps existing
blocks. A newly appearing instruction file gets a once-only notice from
`status`, with the command to add the block; nothing adds it automatically.
Private notice acknowledgements store hashes, not a discovery list.

The block says the tool exists and points to `omakase-box describe`. With
nothing open it has no activity line. With open work it says exactly
`a bounty is open; \x60box bounty\x60 shows more.` With a new solution it says
`a bounty has a new solution; \x60box bounty\x60 shows more.` New means no agent
in this project has been shown it. Once shown, the first wording returns.
No count, identifier, title, account, branch, stage or foreign text enters
the block. Its canonical bytes use LF in every file.

These lines are only as fresh as the last time the tool looked at GitHub.
Nothing runs in the background. The detailed local listing in
`.box/bounties/OPEN` remains separate from the instruction block.
`describe --rules` prints the current fixed block as a template.

### Awareness at fixed moments — the hook

An agent that forgets to run `status` still misses arrivals. On hosts that
run a command at fixed moments, the owner can switch on the hook:
`omakase-box hook on --host <devin|claude>` prints a complete disclosure —
what the entries run, which files they read and write, what the context
costs, what may follow (including that a recognised merged solution closes
the bounty here and the next `close` or `apply` of it closes the GitHub issue
with a comment — under `allowed` nobody is asked; under "ask me each time" a
hand merge still closes and the closing output states the owner was not
asked — while publication is allowed), what it never does
and how to stop it — and writes nothing until
the same command is repeated with `--confirm`. `omakase-box hook` reports
per-host state; `omakase-box hook off --host <name>` removes exactly the
entries it wrote and restores the settings file byte for byte.

The entries the hook installs call one shared command, `omakase-box hook
start|pause|finish`, at the host's start, next-prompt and finishing slots:

- **start** shows the open-bounty state on one line — ids, stages, counts —
  and nothing when no bounty is open;
- **pause** and **finish** announce what arrived during the session, once
  each — a new solution, and at finish a merge conflict still waiting;
- every other moment the command prints nothing at all.

The agent's context only ever carries tool-generated facts — never a title,
account name, branch name or issue body a stranger chose. What was already
announced is kept in `.box/bounties/`'s sibling `.box/hook-told.json`, so an
event is announced once across sessions, and `.box/hook-on.json` records
what `hook on` created so `hook off` restores the file exactly. GitHub is
asked at most once every five minutes while an open bounty is posted
there, each call capped at eight seconds, and one run's calls bounded to
eight calls inside twenty seconds — a GitHub that paginates or hangs
cannot hold a session — and the host entry itself times out — a hook
never blocks a session, waits for input or exits non-zero.
Reading records recognises a merged solution as any record read does, so
under the standing rules the hook can close a GitHub bounty with a comment
— the disclosure says what that means under the decision in force before
anything is written.

Host support is limited to the hosts whose hook format was verified against
installed documentation on this machine: Devin CLI (`.devin/hooks.v1.json`)
and the Claude Code settings format (`.claude/settings.json`). A session
actually firing these entries was not live-proven on this machine — the
wiring is written to the documented format, nothing more.

### Retired project limits

`.box/limits.json` is no longer read, rewritten or deleted, even if malformed.
The tool reports its presence once and says it can be deleted. If you used
`rulesFile`, re-enable maintenance and re-select any custom file using the
commands above. `allowedDestinations` and `reminders` are dropped; `cost` and
`expectedAnswer` now come from facts. Everything the owner configures lives
in the owner's settings outside the repository.

## The record — the bounty outlives the agent

`create` also writes the record inside the repository — since BT96, one row
per bounty in the checkout's shared SQLite store. Its path is the one Git names
for `common/box/box.db` (`git rev-parse --git-path common/box/box.db`), so every
worktree of one repository opens the same file. `node:sqlite` is a release
candidate from Node 24.15 and experimental on the tool's minimum, Node 22.13;
the packaging tests on Linux, Windows and macOS guard against an API change.
Before BT96 the store was `.box/local/box.db` (a folder the tool keeps ignored;
what remains there for the agent, such as `look --export`'s solutions, is never
shipped or committed). The first open moves that old store once, whole, into the
shared path. A later worktree's old store joins by bounty: an absent bounty is
copied with its events, outbox rows and own chain provenance; a bounty present
in both is not merged. The tool keeps the shared store's copy, renames the other
file `box.db.moved-<date>` and leaves it readable.
`find` is one plain case-insensitive substring search over a lower-cased text
column, the same on every Node; SQLite's FTS5 is not used.
Records written before that wave sat at `.box/bounties/<id>.json`; those
files are still imported and honoured. The record holds the id, title, the
public task and generated note facts, and the stage
history — one event appended per transition, never rewritten. Records written
before 15 October 2026 also carry the snapshot identifier
(commit + tree + base); drafts made now keep none — the capture is used while
`create` runs and nothing reads it after:

```
drafted → posted → taken → answered → applied
    ↘ waiting — an action held for the owner: the first post with nothing
      written or "ask each time" written, a post held by the pre-publish
      scan or a named untracked file, an outside close held under
      "ask each time"
(ended early: rejected, withdrawn;
 an applied merge is reversed with ordinary git — the record
 stays applied; older records carry `confirmed` and `undone`
 stages and still load — a `confirmed` record's written yes
 stands and the bounty posts)
```

The one-time move never hides a failure. A link or non-directory in the
shared path is named `local-store-path-blocked`; a failed integrity check or
unreadable payload is `local-store-corrupt`; a non-empty write-ahead log or a
database that cannot be renamed aside is `local-store-move-deferred`. In each
case nothing is installed in the shared path and the old store stays in use,
with the line naming what to remove or close. A shared-memory write names the
chain tip it was built on. If another writer moved it, the event is rebuilt on
the new tip once; if it loses again the command refuses `chain-changed`, nothing
was written, and the next step is to run the command again.

`answered` is a waiting stage, not an ending: every answer lands there —
nothing is run and nothing is merged until `apply` runs — and an answer that
is not chosen does not end the bounty either; it stays a numbered **attempt**
while more can come back. Every answer is kept: `record.attempts[]` holds
each one's commit, change, outcome, conflict paths and report; `status` lists
them all. Records written before attempts existed — a single `answer` on the
record — load as attempt number 1 and still apply.

Records written while checks existed still load: the load converts their
check-era vocabulary to today's — a `verified` stage or outcome reads as
`answered`, the never-green check outcomes as `set-aside` (recorded, never
a default pick) — and drops the `level`, `replies` and singular `answer`
they carried. `status` prints the converted words as history, never a
promise about the current code.

`status` lists open bounties first and names the next step. Ended ones are
compact lines. The public task is held directly in the record; old note and
job files remain readable. Private `--resume` context and the required
`--why` line never enter an issue.

Each collected pull request is pinned under
`refs/box-bounty/<id>-answer-<n>`. Bounties drafted before 15 October 2026
also pinned the working-state snapshot at `refs/box-bounty/<id>`; a draft made
now pins nothing — the capture is a create-time working object. Ended stages
remove those durability refs.

## The commands after create

- `post <id>` publishes the issue and bounty branch on GitHub, after the
  owner's standing decision, private-repository hard stop and secret scan.
  `post <id> --preview` publishes nothing and shows the same plan.
- `look <id> <n>` collects pull request `n` when needed and shows the
  solver's diff inside a labelled block, marked as theirs. `--full` prints
  a large change; `--export` writes it to `.box/local/solutions/` and
  prints none of it.
- `apply <id> [<n>]` collects when needed and merges the chosen solution.
  Several applicable attempts require a number, with `apply-ambiguous`
  naming the choice. Unknown numbers are `unknown-attempt`.
- `close <id> [--reason "<text>"]` ends any open bounty. A supplied reason
  records `rejected`; otherwise it records `withdrawn`. An empty reason
  refuses as `missing-reason`. Repeating close reports the ended state and
  retries any owed GitHub cleanup.
- `hook` is the owner's opt-in awareness hook, described above.

## The answer comes back

The solver opens a pull request against the bounty branch. The tool reads
fetched objects, checks descent from the published commit, refuses hostile
paths and never-ship content throughout the new history, and refuses an empty
change. It records facts without executing any solver program.

**Collection reports facts, never a verdict.** A wrong fact is a bug we can
find; a wrong verdict misleads and cannot be traced — so the report is policed:
no "correct", "safe", "good", "recommended", "should accept" or
"should reject", in any outcome, and a test keeps it that way. The report
states only what was observed:

- `report — attempt <n> for <id>` — which answer this is;
- `from:` — who sent it (the GitHub account name) and
  when it arrived;
- `change:` — changed/added/deleted path counts and lines added/removed;
- `current code:` — a dry merge read (`git merge-tree --write-tree`) of the
  answer against the current branch, with the conflict paths when it would not
  land — the worktree, index and `HEAD` never move for the read;
- `flag:` lines — eager observations, never blocks: the answer touches a file
  the stated rule marks as a test; files were added or deleted; the change is
  above the stated size;
- one always-present sentence — `nothing in the solution was run and this
  report says nothing about whether it works`;
- `next:` — the exact next command.

Every answer lands at `answered` and **stops** — nothing is merged; `box
bounty apply <id>` is the recorded decision, or `close <id> --reason "<why>"`
ends the bounty with its reason. More answers are attempts 2, 3, … and `status` lists them all.
When several attempts could apply, `apply` names them (`apply-ambiguous`) and
`apply <id> <n>` picks one — any attempt may be named, whichever account it
came from.

**Applying is a real git merge, never a file write.** The change becomes a
commit on the snapshot's base commit — the base tree plus the extracted delta
(built on a temporary index — the worktree and real index are never touched),
so the incoming side of the merge is the solver's change alone — and
`git merge` brings it onto the current branch as a merge commit whose message
names the bounty and the attempt. A conflict aborts the merge — the worktree
and index come back byte-identical — and the record keeps its stage with the
conflicting paths as the next step; fix them, commit, and `apply` retries, or
`close <id> --reason "<why>"` ends it. Work the merge would overwrite is refused by name
(`apply-worktree-dirty`) before it can run — uncommitted content on a touched
path, and any file that exists at a touched path but is not in the index (an
ignored file the merge would silently clobber) — never damaged. Applying one
attempt ends the bounty and removes every answer ref.

## Reversing an apply

The merge `apply` makes is one ordinary commit on the current branch, naming
the bounty — `git revert -m 1 <merge>` reverses it as a new commit whenever
you like, under your own Git settings. The tool has no `undo` command; a
revert is history you own, not a bounty transition, so the record stays
`applied` and the bounty stays ended.

## The note writes itself

`create` composes a private note from evidence it
gathers itself: the files the working state already changed
relative to `snapshot.baseCommit` — named when they are part of the shipped
set, a moved submodule is labelled `submodule changed`, and a file the working
state deleted is named when no never-ship rule would have kept it out; a path
a rule covers is never named inside the bounty. Live paths are judged on the
canonical path — the one shipping was decided on — never the diff's spelling,
and renames are unfolded so a rename's source is still classified. A deletion
is judged by the base tree's own spellings instead: what the owner committed,
never what now occupies the path — a link planted where the file was cannot
rename the loss after its target, and a base file that ships only as a link's
view of another tracked path is named as gone — whether the link leaves the
diff silent (same bytes) or turns the deletion into a modification (different
bytes), and a rule-covered canonical never suppresses a rule-free base
spelling's change.
When every differing path is one that does not ship, the note says the state
differs only outside the shipped set — never that the tree matches the last
commit when it does not.
The composed note is marked `tool-written` in the record and says so in
its first line. Gathering never crashes `create`: a repository with nothing
to report gets a plain note saying so. Older authored public notes remain
readable.

## The publication preview

`post --preview` is the only publication preview: the bounty branch commit,
commits not yet pushed and which uncommitted work stays home, computed at
the moment that matters — a plan worked out at create could be stale by
post time. Never-ship removals are stated. No source copy or file count is
written beside the project.

Create drafts a local record only: it needs Git, starts no `gh` and makes
no network call, and states nothing about what posting would publish —
`post` works that out and shows the plan before anything becomes public.
That holds when `gh` is missing, not signed in or GitHub cannot be reached.

## Checks were removed

On 11 October 2026 the owner removed checks from the tool: a bounty is the
task, what was tried, the why and the code, and judging a solution is the
agent's or the owner's work — never the tool's. `--setup`, `--check` and
`--guard` are each refused by name (`checks-removed`) so an agent reusing an
old command line learns why; the `mechanical`/`reviewed` level is gone with
them, from new records and issues. Old records
written before that day keep their keys on disk and still load — readers
ignore what no longer exists, and an old record's check outcome is printed as
dated history, not as anything about the current code.

## The snapshot identifier

`create` builds the capture as a real commit object parented on HEAD,
recording the full working state. A temporary index records it with
`read-tree`, `add -A`, `write-tree` and `commit-tree`; the real index,
working tree and branch remain unchanged. Owner clean filters run as they do
for an ordinary commit, so this snapshot holds Git's stored byte form.

The commit's tree is the shipped set the pre-publish scan reads, and the note
names what changed against `snapshot.baseCommit` — the original HEAD. Both
uses finish inside `create`: a draft written now stores no `snapshot` field
on its record and pins no `refs/box-bounty/<id>` ref, so the object is
unreferenced afterwards and `gc` may take it whenever it runs. Removed
never-ship bytes sit in the local object store while it lives; publication
independently enforces the boundary on what goes to GitHub. Records written
before 15 October 2026 still carry `snapshot.commit`, `snapshot.tree` and
`snapshot.baseCommit`, and their `refs/box-bounty/<id>` bookmark survives
until the bounty closes.

## Never-ship

Built in, not overridable in this wave, checked on each file's **real path**
(realpath-resolved, then folded: invisible characters removed, NFKC, lower case,
and a small named table of look-alike letters, `CONFUSABLES` in `never-ship.ts`,
not Unicode's whole confusables list) so case, width, composition, the named
look-alikes and links cannot bypass it. `.boxignore` and the never-publish list
match the same way; the safe list folds case only, so a look-alike of a safe path
gets no exception:

- `dot-git` — any `.git` path segment
- `dot-env` — `.env` and `.envrc`, with anything after a `.`, `-` or `_`
  (`.env.local`, `.env-production`), `env.production` and its like, and
  spellings ending in `.env` (`prod.env`). A template ships (BT78): `.env.example`,
  `.sample`, `.template`, `.dist`, `example.env`; the secret scan still reads it.
- `secrets-dir` — any path segment containing `secrets` (`secrets/`,
  `secrets-backup/`, `mysecrets/`); deliberately plural so `secretary/` and
  `secretariat/` do not match
- `runtime-dir` — any `.runtime/` segment
- `dot-box` — any `.box` path segment: the tool's own records under
  `.box/bounties/` never ship inside a later bounty. Exact segment only, so
  `.boxignore` itself still ships (and still means nothing to this rule).
- `private-key` — `*.key *.pem *.p12 *.pfx *.jks *.keystore *.ppk *.gpg *.p8 *.pkcs12`,
  and any basename starting `id_rsa`/`id_dsa`/`id_ecdsa`/`id_ed25519`
  (`id_rsa.pub`, `id_rsa_backup`, `id_rsa.old` all count)
- `certificate` — `*.crt *.cer *.der *.cert *.p7b *.p7c *.asc`
- `credentials-file` — `.netrc _netrc .pgpass .htpasswd .git-credentials .npmrc .pypirc .dockercfg .yarnrc .yarnrc.yml`,
  `kubeconfig kubeconfig.yaml kubeconfig.yml application_default_credentials.json .terraformrc terraform.rc .s3cfg`
  `sftp-config.json .ftpconfig .remote-sync.json`, `*.kubeconfig *.tfstate *.tfstate.* *.tfvars *.tfvars.json`,
  `*.kdbx *.keychain *.psafe3 *.agilekeychain *.kwallet`; since BT78 `credentials.json credentials.toml .boto .passwd-s3fs rclone.conf`
  `.vault_pass .vault_pass.txt vault_pass.txt .vault-token .my.cnf .mylogin.cnf .databrickscfg .clasprc.json .sentryclirc .dev.vars`
  `local.settings.json wp-config.php`, a service account's key file (`*service-account*.json`, `*firebase-adminsdk*.json`,
  `client_secret*.json`) and `auth.json` at the root; and under any folder `.aws/credentials`, `.docker/config.json`,
  `.kube/config`, `.config/gh/hosts.yml`, `.gem/credentials`, `.vscode/sftp.json`, `.aws/config`, `.cargo/credentials`,
  `.azure/accessTokens.json`, `.terraform.d/credentials.tfrc.json`, `.composer/auth.json`, `.codex/auth.json`, `.m2/settings.xml`. These stores' contents have no fixed
  shape for the secret scan, so the name keeps them out; a harmless file of one of these names is kept out too (rename it to ship it)
- `owner-list` — patterns from `.boxignore` at the repository root:
  `name` (file or dir, any depth), `name/` (dir contents), `*.ext` (basename
  glob), `dir/*.ext` (root-anchored glob), `/exact/path`. `#` comments, no `!`
  negation — patterns can only remove, never re-include. Like every other rule,
  patterns match case-folded on the canonical path.

A link or junction inside the repository that resolves **outside** it is refused
by name (`link-escape`) — never followed. A snapshot path that cannot be read
(broken link, link to a directory, vanished mid-scan) is `unreadable-path`.

**Limit:** never-ship matches names, not contents — a secret inside an
ordinary-looking file name still ships. The pre-publish scan (above) catches
secret-shaped content only in what a GitHub post publishes for the first
time. `.boxignore` is the catch-all for paths, plus the owner's `never publish` settings list,
which joins this same table from outside the repository.

## The shared memory — one bounty chain, every machine

Project facts have to reach every machine the tool runs on, so each posted
bounty carries a second, quiet history beside the issue: a Git ref
`refs/box-bounty-records/<id>` on the project's own remote (a record under the old name `refs/box-bounty/<id>`, written before version 0.2.0, is no longer read: K73), where every milestone is
one commit holding one small JSON event (`posted`, `solution`, `merged`,
`closed`; `paid` is reserved). An event is written when the milestone happens
and pushed right away. Its ref update names the tip it was built on; when two
machines race, the loser rebuilds its event on the winner once rather than
overwriting it, and a second lost race refuses `chain-changed` with nothing
written.

What is shared is exactly the event table — the title, task, why, the issue,
which commits were published, which pull requests came back and what became
of them. What is **not** shared stays home: drafts, the working tree, the
local settings and every machine-only fact, and each event's text passes the
same secret scan a post does before it is written.

On a **public** repository these refs are public like the code is: anyone
who can fetch can read them, and anyone with push access can write them —
the tool validates every event it imports and treats `actor` as display
text, never authority. An **ordinary clone never downloads them**: the refs
live outside branches and tags, so `git clone`, the working tree and
`git grep` see nothing; only the tool's explicit fetch brings them down, and
only to be folded into the local store as shared rows — a bounty another
machine posted shows in `status` and `find`, but acting on it is refused by
name: it belongs to the machine that posted it.
