# CL1: a bounty contains exactly what is committed

Milestone: D2 · Station: packaging · Base: `78bd22e8` · Branch: `wave/CL1`
Owner decisions: the coordinator's P1 message for this wave (scanner, file lists and publish choices removed; removals inside `@1`/`@2` documents approved)
Horizon: long: one removal across the package, its tests and its documents; playbook: refactoring

## Outcome

`post` publishes `HEAD` itself. Git and GitHub decide what can be published: the tool has no secret scanner, no list of forbidden files, no publish choices and no way to add uncommitted work. Uncommitted and untracked files are counted in one line. A refused push shows the remote's own reason (`github-push-refused`).

## Scope

- Write: `packages/box-bounty`, `packages/box-cli`, `tests/box/bounty`, `scripts`, `docs/box-v4`, `kitchen`, `AGENTS.md`
- Do not touch: `README.md`, `packages/box-platform`

## Done when

- The push run and one full run on the final commit are green.
- `post` and `submit` refused by a bare remote that answers with GitHub's push protection text show its lines and do nothing after the push (`push-refused.test.ts`).
- `post` and its preview print `Not included: <n> uncommitted file(s).` (`github-history.test.ts`, `bt15.test.ts`).
- The private-repository refusal and its tests are unchanged.

## Surface removals (approved breaking changes, schema versions not moved)

- Options: `post --include`, `post --with-changes`.
- Fields: `apply@2 resume.changed`; `create@1 neverShipRemoved`, `scan`, `scan.hits`, `scan.notScanned`; `post-preview@1 include`, `untracked`, `wip`, `withChanges`; `post@1 scanBinary`; `status@2 bounties[].resume.changed`, `bounties[].scanFindings` and its `where` values.
- Type: `apply@2 github.closedNote` is recorded as a string where the samples had only null.
- Held answer: `publish-held`.
- Refusal names, and the same values of `refusal@1 refused` and `status@2 bounties[].github.unavailable.reason`: `answer-never-ship`, `github-filter-failed`, `github-include-invalid`, `github-include-missing`, `github-include-never-ship`, `github-never-ship`, `github-non-plain-path`, `github-preview-stale`, `github-publish-never-ship`, `github-unmerged-paths`, `invalid-boxignore`, `legacy-delivery-retired`, `link-escape`, `never-ship-input`, `project-claims-list`, `project-claims-reward`, `publish-held`, `submit-held`, `unreadable-path`.
- Added: `post@1 notIncluded`, `post-preview@1 notIncluded`; `github-push-refused`; `nothing-owed` and `bounty-ended` are now counted as refusal names.

## Judgment calls

- `.git` as a path segment joined the unsafe-path check of a solution (`answer-unsafe-path`): the removed list was what refused it.
- A refused first push drops the unfinished publication, so running `post` again publishes the new `HEAD`.
- A post read from GitHub cannot know whether its branch carried unpushed commits, so `close` names the removed branch in its output every time; the issue comment is written only for a block with `withChanges` true.
- The licence line is kept: `post` still reads the branch's `package.json` for the declared licence.
- `create` keeps the branch and commit of its context and no list of changed files.
- The pushes `close` makes (advance and delete) keep the name `github-git-failed`.
- A task file outside the repository is matched by the name the draft stores, so an untracked file of that name at the root would not be counted.
- An unreadable settings file is still refused (`settings-malformed`) by `create`, `post`, `look` and `apply`: the removed lists were what read it there, and without the call it would be ignored in silence.
- `PLAN.md` and `STATUS.md` still describe the removed behaviour; they are not this wave's text. `README.md` and the website are left to their author.

## Changed expectations

- answer.test.ts::a solver-added path the owner's .boxignore names is refused by name — the return enforces the same table create did — the list of forbidden files (never-ship and .boxignore) is removed
- bt10.test.ts::pins the public v2 fields, exact work commit and fixed terms — and still reads v1 — post has no way to add uncommitted work (--with-changes and --include are removed) and builds no commit; the test now commits the work, so withChanges is false
- bt102.test.ts::a pull request that carries a never-ship file is still refused on a rebuilt record — the list of forbidden files (never-ship and .boxignore) is removed
- bt102.test.ts::a never-ship file under the bounty is refused, not asked about — the list of forbidden files (never-ship and .boxignore) is removed
- bt102.test.ts::a copy behind GitHub's main is told to pull, not that the solution is at fault — the message was part of the never-ship refusal; with the list removed nothing refuses that copy
- bt104.test.ts::a secret in a named untracked file still stops the post — the secret scanner is removed
- bt11.test.ts::a project file claiming a reward is refused by name and grants nothing — checkProjectClaims and its refusals are removed
- tests/box/bounty/bt110-boxignore.test.ts — the list of forbidden files (never-ship and .boxignore) is removed
- tests/box/bounty/bt111-secret.test.ts — the secret scanner is removed
- bt115-submit.test.ts::a commit with a secret is refused by the scan before any fork, push or pull request — the secret scanner is removed
- bt117.test.ts::a secret-shaped field holds the post before anything reaches GitHub — the secret scanner is removed
- bt12-package.test.ts::passes the bounty content scan on every file — the secret scanner is removed
- tests/box/bounty/bt13.test.ts — both tests were about the scan hold and the safe-to-publish list: the secret scanner is removed
- bt14.test.ts::a hit inside an unpushed commit says a new commit does not help and history is the owner's call — the secret scanner is removed
- bt15-guarantees.test.ts::the GitHub publication refuses newly committed never-ship content without changing owner bytes — the list of forbidden files (never-ship and .boxignore) is removed
- bt15-guarantees.test.ts::a solver-added never-ship path is refused before recording or writing owner files — the list of forbidden files (never-ship and .boxignore) is removed
- bt15.test.ts::new scan settlements name GitHub publication while old folder settlement text still loads — the secret scanner is removed
- bt15.test.ts::create shows no publication plan; post --preview describes it and keeps uncommitted work home — the preview line about work staying home is replaced by the Not included line; retitled
- bt16.test.ts::case 6: one remote naming two different GitHub addresses still refuses github-remote-mismatch — the never-publish list writer the dropped line called is removed; the other refusals are asserted as before
- bt18.test.ts::7. a non-repeatable option twice errors; --include repeats fine — --include is now an unknown option; retitled and asserts both removed options are unknown
- bt38.test.ts::C5: the snapshot object create makes resolves and rebuilds the captured state (post-BT24: unpinned) — create takes no snapshot of files
- bt39.test.ts::ships worktree bytes even where the index was staged differently — create takes no snapshot of files
- bt39.test.ts::ships worktree bytes for files flagged assume-unchanged or skip-worktree — create takes no snapshot of files
- bt39.test.ts::a junction whose target leaves the repository is still refused, not followed — create takes no snapshot of files
- bt39.test.ts::a tracked file whose disk case differs still ships once — under the tree spelling output always carried — create takes no snapshot of files
- bt39.test.ts::a case-divergent binary still names the tree spelling in files and the scan note — create takes no snapshot of files
- bt43.test.ts::look --export writes the change and its manifest under .box/local/solutions/ and prints no line of it — the list of forbidden files (never-ship and .boxignore) is removed, so the two assertions that the export path is never-ship go; the other assertions are unchanged
- bt43.test.ts::a never-ship path a pull request carries prints quoted on one line in the refusal: history only (look and apply) and in the head tree — the list of forbidden files (never-ship and .boxignore) is removed
- bt43.test.ts::a subject merged by apply and published by a later post prints quoted in the preview's commit list, the issue body, close's note and its removal comment — the issue body no longer lists the unpushed commits, and close names the branch without them; the test is retitled and checks the preview list and the close
- bt43.test.ts::owner text with CRLF line ends previews as it did before the guard: no literal \r — the secret scanner is removed; the test is retitled and keeps the quoting checks on the preview, the licence line and the issue body
- bt43.test.ts::a lone CR in owner text is still escaped: it would return the cursor over the line — the secret scanner is removed; the test is retitled and keeps the quoting checks on the preview, the licence line and the issue body
- bt43.test.ts::create, status, post --preview, the held post's owner block, config and a completed post print each name quoted — the secret scanner is removed; the test is retitled and keeps the quoting checks on the preview, the licence line and the issue body
- tests/box/bounty/bt45.test.ts — the secret scanner is removed
- tests/box/bounty/bt46.test.ts — create takes no snapshot of files
- tests/box/bounty/bt48.test.ts — the list of forbidden files (never-ship and .boxignore) is removed
- bt49.test.ts::an owner set to be asked each time is not asked about a post that cannot go — the record no longer has a waiting field
- bt51.test.ts::a hand-merged head never collected, carrying a never-ship path in its history, is not pushed — the list of forbidden files (never-ship and .boxignore) is removed
- tests/box/bounty/bt54.test.ts — the secret scanner is removed
- bt55.test.ts::A. the listing parser returns every name exactly, with its type and size, on every system — create takes no snapshot of files; the tree-listing parser went with it
- bt55.test.ts::A2. a gitlink and a size column wider than the blobs are read as they are — create takes no snapshot of files; the tree-listing parser went with it
- bt55.test.ts::1. create succeeds once a file named a"b.txt is committed (on master it refuses unreadable-path) — create takes no snapshot of files; the tree-listing parser went with it
- bt55.test.ts::2. create with a working-tree change still succeeds with that file committed (snapshot.ts reads the same listing) — create takes no snapshot of files; the tree-listing parser went with it
- bt61.test.ts::a held post that exits 0 today (the secret scan holds it) is the same document with exitCode 0 — the secret scanner is removed
- bt64.test.ts::written through the short spelling, it holds a create through the long one — the list of forbidden files (never-ship and .boxignore) is removed and create takes no snapshot of files
- bt64.test.ts::written through the long spelling, it holds a create through the short one — the list of forbidden files (never-ship and .boxignore) is removed and create takes no snapshot of files
- bt64.test.ts::a list stored before BT64 under the short spelling still holds, and the next write leaves one key for the folder — the list of forbidden files (never-ship and .boxignore) is removed and create takes no snapshot of files
- bt64.test.ts::written through a lower-case or a trailing-separator spelling, it holds a create through the plain one — the list of forbidden files (never-ship and .boxignore) is removed and create takes no snapshot of files
- bt64.test.ts::a junction whose target is spelled short ships under its canonical path, not as an escape — the list of forbidden files (never-ship and .boxignore) is removed and create takes no snapshot of files
- tests/box/bounty/bt69.test.ts — the list of forbidden files (never-ship and .boxignore) is removed
- bt6b.test.ts::pushes the stored form of a clean-filtered file, never the working-tree bytes — post has no way to add uncommitted work (--with-changes and --include are removed) and builds no commit
- bt6b.test.ts::refuses the post by name when the filtered form cannot be produced — nothing is pushed — post has no way to add uncommitted work (--with-changes and --include are removed) and builds no commit
- bt7-filters.test.ts::create ships the bytes the owner's clean filter stores — for a committed file and for an uncommitted edit — and leaves the working tree as it was — create takes no snapshot of files
- bt7.test.ts::records a waiting PR as new then seen before collection and keeps resume context entirely local — create takes no snapshot of files, so the record keeps no changed-file list
- tests/box/bounty/bt77.test.ts — the list of forbidden files (never-ship and .boxignore) is removed
- tests/box/bounty/bt78-send.test.ts — the secret scanner is removed
- tests/box/bounty/bt78.test.ts — the secret scanner is removed
- bt8.test.ts::scanText flags %s — the secret scanner is removed
- bt8.test.ts::ordinary code using the words token and key is not flagged — the secret scanner is removed
- bt8.test.ts::an unpushed commit carrying a secret holds the post — file and line named, never the value — the secret scanner is removed
- bt8.test.ts::a scan hold stands until the owner settles it in config — an allow cannot release it — the secret scanner is removed
- bt8.test.ts::uncommitted secret bytes the agent chose to include hold the post the same way — the secret scanner is removed
- bt8.test.ts::ordinary code mentioning tokens and keys posts without asking — the secret scanner is removed
- tests/box/bounty/bt80.test.ts — the list of forbidden files (never-ship and .boxignore) is removed
- tests/box/bounty/bt8b.test.ts — its one test ran the scanner over the diff: the secret scanner is removed
- tests/box/bounty/bt8c.test.ts — the secret scanner is removed
- create.test.ts::refuses a negation line in .boxignore instead of silently ignoring it — the list of forbidden files (never-ship and .boxignore) is removed
- github-history.test.ts::publishes unpushed commits unchanged — count, identifiers and order preserved — the issue body no longer lists the unpushed commits, and close names the branch without them
- github-history.test.ts::uncommitted changes stay home unless the task is said to need them — post now says how many files are not included; replaced by a test that also counts untracked files
- github-history.test.ts::--with-changes lands every tracked change as one named tool commit, built without touching worktree, index or HEAD — post has no way to add uncommitted work (--with-changes and --include are removed) and builds no commit
- github-history.test.ts::--include publishes only the untracked files named, and refuses the rest of the family — post has no way to add uncommitted work (--with-changes and --include are removed) and builds no commit
- github-history.test.ts::refuses work the task needs when it touches a never-ship path — worktree or staged, it publishes nothing — the list of forbidden files (never-ship and .boxignore) is removed
- github-history.test.ts::refuses an unpushed commit that touches a never-ship path — the list of forbidden files (never-ship and .boxignore) is removed
- github-history.test.ts::refuses a pushed range that hides a never-ship path inside a root commit — the list of forbidden files (never-ship and .boxignore) is removed
- github-history.test.ts::refuses to post when the recorded approval carries only some plan fields — the old approval path in post is removed
- github-history.test.ts::refuses a link at a tracked path — file contents are published, never links — post has no way to add uncommitted work (--with-changes and --include are removed) and builds no commit
- github-history.test.ts::refuses a post that would disagree with the approved preview when %s — the old approval path in post is removed
- github-history.test.ts::refuses when the remote gained the approved tip between preview and post — the old approval path in post is removed
- github-history.test.ts::refuses a pull request that hides a never-ship path deep in its history but not in its final tree — the list of forbidden files (never-ship and .boxignore) is removed
- github-history.test.ts::refuses a pull request that drops a never-ship path planted inside a root commit it merges — the list of forbidden files (never-ship and .boxignore) is removed
- github-history.test.ts::closing a branch that carried work in progress names the commits before removing it — the issue body no longer lists the unpushed commits, and close names the branch without them; replaced by two close tests
- github.test.ts::points the branch at the newest commit the repository already has — no file content is uploaded — the list of forbidden files (never-ship and .boxignore) is removed: the preview has no already-public line; the never-ship row of the refusal table goes with it
- tests/box/bounty/never-ship-globs.test.ts — the list of forbidden files (never-ship and .boxignore) is removed
- tests/box/bounty/never-ship-layers.test.ts — the list of forbidden files (never-ship and .boxignore) is removed; its BT72 tool-label test moved to create.test.ts
- tests/box/bounty/never-ship.test.ts — the list of forbidden files (never-ship and .boxignore) is removed
- record.test.ts::never ships .box records inside a later bounty — the list of forbidden files (never-ship and .boxignore) is removed
- tests/box/bounty/scan.test.ts — the secret scanner is removed
- tests/box/bounty/secret-literals.test.ts — ran the scanner over tracked files: the secret scanner is removed
- tests/box/bounty/snapshot.test.ts — create takes no snapshot of files

---
- bt19.test.ts::reads the whole journey as one document that agrees with the text view — drafted — create takes no snapshot of files, so a draft has no list of changed files to show
- bt40.test.ts::guard: every BountyRefused/invalid message argument contains literal `next: ` — the floor counts refusal sites and the removed code held some of them (233 remain)
- tests/box/bounty/bt61-text.snapshot.json — the help sentence at post, no changed files in status, no scan, list or uncommitted-work lines in the preview, and the removed branch named after apply
- k64-proof-map.test.ts::10. this repository: every hard-stop guarantee has at least one test, every id is real, the untagged list is exact — the never-ship and scan guarantees are removed; 6 hard stops remain
- k66-guard-audit.test.ts::7. this repository: every hard-stop guarantee has a break, every break is current (find present once, test files exist and carry a tag for it) — the never-ship and scan guarantees are removed; 6 hard stops remain

## Result

- Carried by: area bot, Claude Code, configured model=claude-sonnet-5-6
- Commit checked: `a57be2b7`. Push run 52242314617 green; full run 52243151565 green (Ubuntu and Windows). Draft pull request #114.
- Done when: all four ticked. Both runs are green; `push-refused.test.ts` covers `post`, `submit` and the line limit against a bare remote; `github-history.test.ts` and `bt15.test.ts` cover the `Not included` line; the private-repository refusal and its tests were not edited.
- Size against the base: 718 lines added, 7179 removed; in `packages`, 228 added and 2716 removed.
- On this computer: `github.test.ts` "lists facts, collects ... records undo" fails the same way on the base (`* main` against `main`), and two slow tests reach the 30 second limit under load; all pass in both runs.
- Method: `poteto-mode`, refactoring playbook. No principle file was read.
