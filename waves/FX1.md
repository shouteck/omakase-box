# FX1: what the commands say and do

Milestone: launch · Base: `0bc0c3a8` (`origin/master`) · Branch: `wave/FX1`
Horizon: short

`origin/master` at `95daea65` (AC1) is merged into the branch; where the two touch, AC1's behaviour stands.

## What changed

- `setup` compares its version with the installed `omakase-box`: a copy in npx's cache or a `node_modules/.bin` on PATH
  does not count. It reads that copy's version by its full path. The published command is
  `npx -y omakase-box@latest setup`.
- `look <id> <n>` names the conflicting files (quoted, at most five) directly above the last `next:` line.
- `status` on a bounty above the poster's maximum names `omakasebox.dev/me` and says nothing about waiting; `--json`
  `next` is null. A line for a pull request stays.
- `take` with an open pull request of the signed-in account starts the folder at its head, so `submit` updates it.
- A lost connection is `github-unreachable`, for `gh`'s words and for Git's clone, fetch, push and ls-remote. A website
  that does not answer or answers 5xx is `board-unread` with "try again later". A solver's `status` that cannot read
  GitHub states no stage.
- `post` of an open task with another reward refuses `already-open` and says what stands on the bounty.
- A solver's `status` on an accepted bounty, with nothing submitted, is `<id>: #<n> was accepted`, with the issue open
  or closed.
- A poster's `status` says the payment line once the reward is paid too, for open and closed bounties.
- `post` of an open task with an accepted or merged solution refuses `already-open` whatever the reward, and names
  `close` as the next step.
- `accept --reward` with another figure than the reward says both figures; "another account edited" only when one did.
- `look` offers no `accept` when the issue is closed, nothing is accepted and the pull request is closed unmerged.

## npm, as read in its source (libnpmexec, npm 11.21.3) and run against a stand-in registry

With `omakase-box` 0.4.3 installed globally and 0.4.4 the registry's latest: `npx -y omakase-box` runs the global 0.4.3
(a bare name that has a global bin is run from there); `npx -y omakase-box@latest` runs 0.4.4 from npx's cache (a tag is
resolved against the registry first).

## Not changed

`accept.ts`, `close.ts`, the `close` texts are as AC1 has them. `nextStep` in `render.ts` takes one more argument.

## Changed expectations

- bt114.test.ts::the first line states the reward and links the bounty; the sections keep their names — the published setup command names `@latest`
- bt115-take.test.ts::a repository the solver can push to: one folder on box-solve/<id> at the bounty commit; no request reaches GitHub — `take` now reads the account's pull requests; the test asserts that nothing is written
- bt115-take.test.ts::a repository the solver cannot push to: still no fork, and no request for one — `take` now reads the account's pull requests; the test asserts that nothing is written
- bt117-solve2.test.ts::neither the website nor GitHub can be read: "in progress in <folder>; GitHub could not be read" — `status` states no stage when GitHub cannot be read
- p3.test.ts::a pull request on the second page of the list is found; a list that cannot be read pushes nothing and status says so — `status` states no stage when GitHub cannot be read
- pf15.test.ts::a new issue says: sign in at the board and set up how you get paid; its block has no pay-to — the published setup command names `@latest`
- pf26.test.ts::with GitHub unreadable, a solution the website says is accepted is said, as the website names it — `status` states no stage when GitHub cannot be read
- pf6.test.ts::the skill is a trusted front door to local execution and read-only discovery — the published setup command names `@latest`, and the test's command scanner reads that form
- post.test.ts::makes one issue and one branch: the second says already open, whatever the reward or the line endings — another reward now refuses `already-open`; the same reward shows the bounty as before
- pages-site-and-security.test.ts::the install line names what the release attaches, and the source lines give a real box — the published setup command names `@latest`
- pages-site-and-security.test.ts::START: the command and both prompts copy exactly, and say Copied for a moment — the published setup command names `@latest`
- bt115-submit.test.ts::a bounty the website says is accepted, its issue still open: submit pushes nothing and opens nothing, and status says accepted — a solver with nothing submitted reads `<id>: #<n> was accepted`
- bt117-solve2.test.ts::the website names an accepted solution: "closed, #<n> was accepted" — a solver with nothing submitted reads `<id>: #<n> was accepted`
- bt117-solve2.test.ts::closed on GitHub, accepted by an owner comment, the website not yet knowing: "closed, #<n> was accepted" — a solver with nothing submitted reads `<id>: #<n> was accepted`
- bt117-solve2.test.ts::closed on GitHub, merged into the bounty branch with no comment, the website not yet knowing: "closed, #<n> was accepted" — a solver with nothing submitted reads `<id>: #<n> was accepted`
- pages-board-and-pay.test.ts::the front page says it in few words, shows the real product, and leads to the detail — the published setup command names `@latest`
- pf25.test.ts::runs nothing from the repository: a filter the bounty branch asks for never runs on the clone, and only git and gh are started — `take` now reads the account's pull requests; the waiting one is another account's, with the same expectations
- ac1.test.ts::posting the same task again shows the accepted bounty while it is not closed — an accepted bounty that is not closed now refuses `already-open` and names `close`
- pf15.test.ts::status says nothing once PayPal took the payment — `status` says the paid line
- pf64.test.ts::the owner: the close reads the bounty's answer, keeps it, and status says the same line until it is paid — `status` says the paid line
- bt102.test.ts::merged on another copy: the website's answer, or not known whether paid — `status` says the paid line
- pf5.test.ts::a merged bounty that reads %s — `status` says the paid line

Test setup, with the same expectations: the waiting pull request in `bt115-take.test.ts` is another account's, and the
second-page case in `post.test.ts` posts with a $5 reward. `llms.test.ts` names the new command in its list of steps.

## Done when

- a. Type check and build pass.
- b. `fx1.test.ts` and the changed test files pass.
- c. `node scripts/test-edit-gate.mjs --wave FX1 --base origin/master` exits 0.
- d. The push run is green, and one full run (`run=full`) on the final commit is green on every job.

---

The record of an earlier wave with the same ID follows, unchanged.

# FX1: what the fresh-agent test found, in the tool and its texts

Milestone: launch · Station: packaging · Base: `2921827f` · Branch: `wave/FX1`
Owner decisions: wording approved in the brief
Horizon: short

## Outcome

An agent can read a bounty's task from the tool, the tool reads nothing about payment from a pull request, and the
lines printed after `accept` say only what one read of the website supports.

## Scope

- Write: `packages/box-bounty`, `packages/box-cli/src/bounty.ts`, `packages/box-platform/src/calls.ts`, the four
  product documents, the launch skill copy, tests.
- Do not touch: website pages, README prose, anything live.

## Done when

- `look <id>` shows the task in a labelled block with no repository or `gh`, writes nothing, and `--json` is
  `look@3` (`json-agreement.test.ts`).
- Each case of the payment line after `accept` prints what the brief says, `status` of an accepted bounty names no
  `apply`, and a wrong commit is refused with both commits (`pf64.test.ts`).
- The push run and one full run are green on the final commit.

## Lenses

- [x] **Security:** the poster's task leaves through the one renderer, with a copied footer and controls escaped; the
  issue address printed is only a github.com issue address of the bounty's repository; the id is checked before it is
  put in a web address (tested).
- [x] **User experience:** the payment line's words are unchanged; it never says automatic or that the owner should
  pay when the read does not support it (tested case by case).

## What changed

- `look <id> [<n>]`: without a number, the task from the website. `discover` ends with `next: omakase-box look <id>`.
  Refusals that pointed at `look <id>` point at `status <id>`.
- `pay-to` is removed: parser, line, fields. `status --json` is `@7`; nothing in the repository reads old documents,
  so there is no `@6` reader.
- `accept`, `apply` and `close` of an accepted bounty always print one payment line when the reward is above $0.
- `status` of an accepted bounty no longer names `apply`.
- A wrong commit names the pull request's commit and the one given.
- The brief's words in the how-to, help, command blurbs, skill description and the `get_bounty` description.

## Changed expectations

- bt105.test.ts::with a reward and no website, accept prints the first line only: no payment line is guessed — accept always prints one payment line now; with no website it says it is not known whether paid
- bt11b-pass.test.ts::rejects every off-list shape a solver could try — tested only the removed pay-to parser
- bt11b-pass.test.ts::the prefix is literal — variants count as no line, and never echo — tested only the removed pay-to parser
- bt11b.test.ts::reads exactly one recognised address on its own line — tested only the removed pay-to parser
- bt11b.test.ts::the first line that starts with pay-to: wins; later lines are never seen — tested only the removed pay-to parser
- bt11b.test.ts::a pull request without the line has none — tested only the removed pay-to parser
- bt11b.test.ts::rejects every shape outside the allow-list — tested only the removed pay-to parser
- bt11b.test.ts::a pay-to line in a commit message or file is never the description — tested only the removed pay-to parser
- bt11b.test.ts::the four facts are the tool's words; an unrecognised line is never echoed — tested only the removed payToLine words
- bt11b.test.ts::list and look state the pay fact next to each solution when a reward is stated — the pay fact is removed; replaced by "a pay-to line in a pull request is the solver's text and nothing more: no fact beside the solution"
- bt11b.test.ts::at $0 the pay fact is never shown — there is no pay fact at any reward
- bt11b.test.ts::records from before the wave load and carry no pay fields — tested only the removed pay field
- bt19.test.ts::reads the whole journey as one document that agrees with the text view — allowed, a pull request seen — status --json is @7 (payTo removed)
- bt19.test.ts::reads the whole journey as one document that agrees with the text view — look reads — look --json is @3 (payTo removed, kind added)
- bt19.test.ts::follows the text view's large-change rule and keeps the description under fromOthers — look --json is @3
- bt43.test.ts::enumerates the renderer's callers — the look block and the account names — `look <id>` is a new caller of the one block renderer
- bt43.test.ts::look --json carries the same hostile lines byte for byte and names every solver field with source "solver" — look --json is @3 and has no payTo
- tests/box/bounty/bt61-text.snapshot.json — help gains the two approved lines; status and look lose the pay-to words; apply and close gain the payment line
- bt99.test.ts::the values lines are derived, including the open stage list and the one closed source list — status --json is @7
- pf24.test.ts::prints three open bounties in the layout: the count, each bounty, one next command — discover's next line is now `look <id>`
- pf24.test.ts::prints one bounty with its own sentence, and none with only "No open bounties." — discover's next line is now `look <id>`
- pf24.test.ts::a poster's title stays on one quoted line behind its prefix; an entry not in the board's shape is left out and counted — discover's next line is now `look <id>`
- pf5.test.ts::%s reads as not read — an unread website now gives the payment line that names only the page
- pf5.test.ts::a redirect is not followed, even to an address that would answer — an unread website now gives the payment line that names only the page
- pf5.test.ts::board unreachable: the acceptance is printed with no payment line, and the close still happens — renamed and asserts the payment line that names only the page
- pf64.test.ts::the owner: the close reads the bounty's answer, keeps it, and status says the same line until it is paid — apply now prints a payment line where the website says nothing of the acceptance
- bt7-correction.test.ts::asking which bounty lists each title, usage lists the commands of this wave, and hidden characters are escaped — `look <id>` now reads the task; the usage error it needs is asked for with --full
- pf27.test.ts::apply of the commit look showed merges nothing; look shows the new commit; apply then takes it — the refusal names the pull request's commit and the one given
- bt14.test.ts::a paid apply with no website says the acceptance and no payment line — renamed; apply now prints the payment line that says it is not known whether paid
- account.test.ts::the how-to text tells a solver where to connect a way to be paid, on the address asked — the approved Posting line has a second sentence

## Differences from the brief

- `look <n>` with one open bounty still works, though the usage line now shows the id as required.
- `apply` with a stale commit is refused by the check it shares with `accept`, so it says `nothing was sent`;
  `nothing was merged` is the refusal when the head moves during `apply`.

## Result

- Carried by: area bot, Claude Code / claude-sonnet-5-6
- Method: feature playbook, carried by one agent without subagents (the task forbids them). Principle that changed a
  decision: subtract-before-you-add — `look <id>` reuses `discover`'s entry lines, the one block renderer and
  `take`'s issue-address check rather than new ones.
- Verify: the push run and the one full run are quoted on the pull request, so nothing is pushed after them.
- Resources removed: yes
