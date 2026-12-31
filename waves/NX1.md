# NX1: the tool's lines name no next command

Branch `shouteck/nx1-state-facts-no`, from origin/master `616741e19fd396f00cfcaf9e0496fc1b1b2bde29`, then merged with origin/master `0183c03171fdc0f734e8b054b822f0385240018c` (FT1) with no rebase.

Owner decision: the tool never suggests a next command. Every `next:` line and every clause that suggests a command or action is removed from the tool's text and from `--json`. Facts stay.

## What changed

### Text
- Success lines: no `next:` line on post, take, submit, close, accept, look, status, discover, report, record or unfinished posts. `nextStep` in render.ts is gone; `none open; wait for one or close the bounty` is now `none open`.
- Refusals and failures: the `; next: ...` clause is deleted. Where the deleted clause named an address, it moves to brackets after the fact: `pull request #N (url)`, `issue #N (url)`, `the mark below the task is gone from the issue (url)`, and `not set up to get paid: omakasebox.dev/me/#get-paid`.
- Rewritten by instruction: accept's `that is not a pull request number`, `that is not a commit: seven or more characters are needed; nothing was sent`; `Not posted: above your maximum per bounty (omakasebox.dev/me)`; `This task has an unfinished post for $<amount> (<id>); nothing was posted`; `...; nothing was posted; the reward of an open bounty cannot change`; `GitHub could not be read: gh is not signed in` for sign-in only.
- look: the merge line is `#N is accepted` when accepted; `If you accept #N at <short>, @solver earns $N.` when nothing is accepted and a reward is set; `#N is at <short>.` otherwise, after the UNREACHABLE line when the website is down. A too-large change prints `the full change: <own git command>`; the JSON field is `tooLarge.fullChange`, holding only that command.
- Owner texts: the webhook line is removed from the skill; `Accepting is final: the solver has then earned the reward. Merging does not accept.`; CLOSE_WORDS says `if you accepted nothing, no reward is paid`; the TASK.md line reads `Write TASK.md in Markdown: a short title on the first line (at most 80 characters), then the task.`. The `Webhook added/removed` lines stay. Other `owe` and `owed` wording the tool prints is unchanged.
- setup: `omakase-box: not updated; npm install -g <spec> failed (<npm reason>)`.
- node-check: the Node download address moves into brackets after the found version: `(https://nodejs.org)`.

### --json
- `next` is removed from every document. `splitNext` is removed. `message` is the whole message of a refusal.
- Schema versions, each raised by one: `box-bounty/status@11`, `box-bounty/post@3`, `box-bounty/refusal@3`, `box-bounty/discover@5`. Merged from origin/master: `box-bounty/look@5` for a task document (`taskTruncated` and `next` gone) and `box-bounty/look@4` for a solution document (`next` gone). take, close, accept stay at @2.
- args.ts `--json` help names the versions that are true now (status@11, post@3, look@4 solution / look@5 task, discover@5).
- docs/box-v4/BOUNTY.md is updated to match.

### Status keeps the waiting solution
- Each waiting solution is listed as `#N by <author>[, merged][: files]; commit <full sha>`. The commit was only in the deleted accept clause; it stays here so that status still shows each solution's number and commit.

### Guard
- `tests/box/bounty/nx1.test.ts` reads the source of packages/box-bounty and packages/box-cli/src and fails on any line containing `next:`. It also asserts at least 40 source files are read.

## Changed expectations (existing tests)

Each changed test expected the removed text, or a removed field, or a version that moved. The reason is in brackets.

- `ac1.test.ts`: accepted status expects no `next:`; close lines are `[Closed, ...accept lines]`; byId has no `next`. [next removed; status shows accepted only]
- `answer.test.ts`: report expects no command; status expects `#1 by ...; commit <sha>` instead of accept/look offers. [offer commands removed]
- `ap1-accept.test.ts`: accept lines are `[Accepted]` without a reward; the payment is the last line. [next removed]
- `bt105.test.ts`: accept lines have no `next`; mergeMeaningLine is `#1 is accepted`; JSON lines have no `next`. A title no longer says "no next step". [next removed]
- `bt107.test.ts`: look last line is `If you accept #1 at <short>, @solver earns $5.` or `#1 is at <short>.`; accepted looks end with `#1 is accepted`; JSON has no accept offer. [owner text; offer removed]
- `bt108-submit-lag.test.ts`: github-behind message is checked by its text, not the word `submit`. [message changed]
- `bt112-merged.test.ts`: status says merged with no `next:`. [next removed]
- `bt115-submit.test.ts`: Submitted, Updated and Already submitted texts are exactly `<word>: #N <url>`. Uncommitted changes are checked by `has uncommitted changes`. [next removed; message rewritten]
- `bt115-take.test.ts`: take prints three lines: Taken, Folder, the protective sentence. [next line removed]
- `bt116.test.ts`, `bt117-merged.test.ts`: status names a merged solution by `; commit <full sha>`; no accept command; the entry has no `next`. Titles say "with its commit". [offer removed]
- `bt119.test.ts`: status shows `; commit <sha>` for waiting solutions; JSON has no `next` key. [offer and next removed]
- `bt12-package.test.ts`: the refusal has no `next: `; the URL check is kept. [next removed]
- `bt14.test.ts`: status has no `next:`; the stale-issue line is `issue #N (url) — not read from GitHub (github-issue-mismatch)`. [next removed; rebuild.ts bracket rule]
- `bt17.test.ts`: `posted` has no `next:`; the comment about the output budget no longer names a next line. [next removed]
- `bt19.test.ts`: status has no `next:`; a finished bounty's JSON entry has no `next` property. [next removed]
- `bt37.test.ts`: a submitted status lists `#1 by ...; commit <sha>`. [offer removed]
- `bt38.test.ts`: PL3 expects refusals to name a state and no next step. The title and the checks flip from `toMatch(/next: /)` to `not.toMatch`. [owner decision]
- `bt40.test.ts`: guard that no site message contains `next:`; CLI runs expect no `next:`. [rewritten; the old test checked that `next:` named a command]
- `bt43.test.ts`: the reading-boundary look block has no `next:` line, and its last line is `#1 is at <short>.` or `If you accept #1 at <short>, ...`. The span floor for the source walk is 700, not 800: the source lost template spans with the removed clauses (755 now). [next removed; span floor is a sanity check on the walk]
- `bt49.test.ts`: the issue-too-large message has no `next: split the task...`; a too-large look prints `the full change: git diff ...` and no accept offer. [next removed; fullChange]
- `bt50.test.ts`: classifier messages have no `next: `. [next removed]
- `bt61.test.ts`: refusal@3 schema; the message is the whole message; no `next` property. [version bump; next removed]
- `bt61-boundary.test.ts`: `next` is no longer a tool field in the hostile-text key list. [next removed]
- `bt61-journey.test.ts`: post@3 document without `next`. [next removed]
- `bt61-text.snapshot.json`: recorded with BT61_RECORD=1. Every change is a removed `next:` line or clause, the owner's text changes, the webhook line and the new status/look lines. [snapshot]
- `bt7.test.ts`, `bt7-cli.test.ts`, `bt7-correction.test.ts`, `bt7-git-channels.test.ts`: look expects `the full change: git diff`, or the merge line, not an accept offer; the next-count helper expects 0; the questions line is the merge line. [offers removed]
- `bt99.test.ts`: values for status@11 and look. [version bump]
- `fx1.test.ts`: status documents have no `next`; sign-in text is `GitHub could not be read: gh is not signed in`; the take refusal for an unknown id is `could not be read from Omakase Box: Omakase Box does not list it; nothing was taken`; take lines are 4 and 3; the refused post document has no `next`; closed-unmerged look says nothing about accepting. [next removed; messages]
- `github.test.ts`: a listed solution is `#1 by solver; commit <sha>` (and `, merged`); the status has no command. [offers removed]
- `github-history.test.ts`: the commit is read from the look result, not from a command in the report. [offer removed]
- `il1.test.ts`: the mark message names the issue's address in brackets. [rewritten]
- `json-agreement.test.ts`: LABELS have no `next`; the task document expectation is look@5 without `taskTruncated` and `next`. [version and next removed]
- `p3.test.ts`: takenOverview has no `next` line. [next removed]
- `pc1.test.ts`: the accept's last line is `Accepted: #1 by @solver.`. [next removed]
- `pf16.test.ts`: setup's not-updated line. [rewritten]
- `pf24.test.ts`: discover output has no `next` line, and its document has no `next`. [next removed]
- `pf26.test.ts`: payment lines end with `; not set up to get paid: omakasebox.dev/me/#get-paid`. [address moved into the line]
- `pf27.test.ts`, `pf64.test.ts`: accept lines have no `next`; status entries have no `next`. [next removed]
- `post.test.ts`: already-open is one line; the unfinished-post message includes the id in brackets; status has no `next:`. [rewritten]
- `push-refused.test.ts`: the GitHub reason has no `next: fix what GitHub names...` line. [next removed]
- `record.test.ts`: empty-status and run output have no `omakase-box post` offer. [offer removed]
- `report.test.ts`: report has no `next:`. [next removed]
- `rw1.test.ts`: the merge line is `If you accept #1 at <short>, @solver1 earns $45.`. [owner text]
- `wp1.test.ts`: posted, not-listed and above-maximum lines have no `next`; the above-maximum refusal is `Not posted: above your maximum per bounty (omakasebox.dev/me)`; the unreachable attempt status is `<id> no pull request, issue open. Omakase Box could not be reached.`; look ends with the UNREACHABLE line then `#N is at <short>.`. [rewritten]
- `SURFACE.txt`: regenerated with `node scripts/surface.mjs --write`. The record lists the new versions and the removed `next` fields.
- `surface.ts`: OWNERS and rows follow the new versions (status@11, look@4, look@5, refusal@3).
- `nx1.test.ts`: new (see Guard).
- `ft1-whole-task.test.ts` (from master, FT1): the task document is `box-bounty/look@5`, as the handoff says (task @4 → @5 with `next` removed). [version bump]
- `p4-auth.test.ts`: the missing-gh refusal is checked by its text; `gh auth login` was in the deleted `next:` clause. [next removed]
- `bt7.test.ts`: a large change prints its file list and no full-change line; the full diff still comes from `--full`. [the offer line was a next line]
- `fx1.test.ts`: the already-open refusal for another reward carries `; the reward of an open bounty cannot change`. [message change]

Also changed outside the tool and its tests:
- `packages/box-platform/local-board-rehearsal.mjs` (run by `tests/platform/local-rehearsal.test.ts`): it asserted the tool's `next: omakase-box close` line after status; it now asserts there is no `next:` line. [rule 5; the rehearsal reads tool output]
- `packages/box-bounty/notice.ts`: the parameter of `setMergeNoticeListener` is named `listener`, so the source guard does not match its type annotation. [name only]
- `packages/box-bounty/solving.ts` `renderDiscover`: the blank line goes between bounties, not after the last one, because the `next:` line that followed it is gone. [output shape]
- `tests/box/bounty/surface.ts`: the foreign-field values rows use the current versions (close@2, discover@5, look@4, look@5, status@11, submit@1, take@2); they were still at status@10, look@3, discover@4. The record was regenerated after this. [version bump]
- `tests/box/bounty/bt43.test.ts` span floor: 700 (see above). The span-walk floor is a sanity check that the walk ran; the count fell by the removed clauses.

Merge with master (FT1): `waves/NX1.md` and every conflict were resolved by hand: look task @5 and solution @4 without `taskTruncated`/`next`; the `look` help in args.ts names look@4 and look@5; `SURFACE.txt` regenerated.

The webhook line is removed from the skill text only; no box-platform test required it.

## Departures and leftovers
- The status commit (`; commit <sha>`) is a kept fact, not a command. It was only in the deleted accept clause. Tell the owner if this is not wanted.
- Sign-in is the only GitHub-cause text in status: `github-cli-*` causes now print no cause text.
- unavailableLines lost the `retry omakase-box status` and `rerunning ... close` lines; the outside-state line stays.
- `Work only in this folder, with no credentials in reach.` (take) and `waiting for @poster` (status) are kept as facts. See the survey below.
- Not changed: how-to.ts, skill text, and the help screen except the owner additions and args.ts `--json` versions.
- Not changed: packages/box-platform (no test needed a change there).
- `walkthrough.mjs` does not read tool output; its own `next:` output is left.
- Pre-existing unused imports in rebuild.ts (api, atCommandStart) and github-bounty.ts (api) are left alone.
- Owner-owe wording in attempt.ts (`you then owe` and `owes you`) and `pay.ts` is left as the owner asked.

## Survey: text that may still suggest an action (not changed)
The rules cover `next:` lines and clauses. These read as suggestions and are listed for the owner to decide:
- `packages/box-bounty/render.ts:167`: `all N: omakase-box status --full` at the end of the ended line. Proposal: `all N: --full shows them`.
- `packages/box-bounty/issue.ts:26` and `:30`: text posted on the GitHub issue: `or run omakase-box edit <id> --task TASK.md` and `Or use the tool: omakase-box take <id>, then omakase-box submit <id>`. Proposal: state the command shapes as facts without "or run" / "Or use the tool".
- `packages/box-bounty/take.ts:172`: `Work only in this folder, with no credentials in reach.` Proposal: keep (it states what the folder is for).
- `packages/box-cli/src/bounty.ts` usage errors: `... — run omakase-box help` (post, edit). Proposal: `usage: omakase-box post --task <file|-> ...` with no "run".
- `packages/box-bounty/setup.ts:117`: `Remove the skill: omakase-box setup --remove`; `:126`: `just run npm install -g omakase-box for the CLI when needed`. Proposal: state the two facts without "run" or "just".
- `packages/box-bounty/attempt.ts:389`, `:400`, `packages/box-bounty/render.ts:94`: `waiting for <who>` and `N solution(s) waiting`. Facts; keep.
- `packages/box-bounty/attempt.ts:303-304` and `pay.ts`: `you owe`, `owes you`, `owed`. Owner said leave.
- `packages/box-bounty/args.ts` blurb: `accept a solution; this is final, and you then owe the reward` (help screen). Owner asked to leave other owe wording.
- `packages/box-bounty/how-to.ts:48`, `:69` and args.ts help lines (`run omakase-box help`, `"# commit your work in that copy, then send it"`): out of scope; proposal to reword as facts.

## Checks run here
- `node_modules/.bin/tsc --noEmit -p tsconfig.json`: passes after the merge.
- `node scripts/pnpm.mjs build`: passes.
- `BT61_RECORD=1` on `tests/box/bounty/bt61-text.test.ts`: passes and wrote the snapshot.
- `node scripts/launch-skill.mjs --check`: generated bytes match SKILL_TEXT (before the merge).
- The full verify run is on GitHub, not here: each test file in the list above runs in CI.

## Follow-up: accept and reward wording
- Accept help and blurb now say the solver has earned the reward; the owner's pay line reads `Payment: $N to <to>. Pay: <page>`.
- Solver status reads `<id> accepted, you earned <amount> from <who>` (another solver: `<to> earned`); no reward reads `<id> accepted; no reward`.
- The PR text reads `If this is accepted, @<login> earns the reward.` Nothing matches on that sentence: only the text is produced; submit finds the PR by branch and number.
- status prints the first 7 characters of a waiting solution's commit; `--json` keeps the full commit (already in the status document).
- Also touched: docs/box-v4/BOUNTY.md (payment line), bt61 snapshot, the affected tests, and packages/box-platform/local-board-rehearsal.mjs (asserts the solver line).

### Follow-up: the status commit is 7 characters
- `answer.test.ts`, `bt37.test.ts`, `bt116.test.ts`, `bt117-merged.test.ts`, `bt119.test.ts`, `github.test.ts`: status text expects `; commit <7 chars>` instead of the full 40-character commit. [collect.ts prints the first 7 characters; `--json` keeps the full commit]
- `pf26.test.ts`, `bt57.test.ts`, `il1.test.ts`, `bt115-submit.test.ts`, `pf5.test.ts`, `pf64.test.ts`, `rw1.test.ts`, `bt102.test.ts`, `bt112-merged.test.ts`, `bt117-solve2.test.ts`: accept, reward and payment wording per the follow-up. [the owner-side and solver-side texts changed]
