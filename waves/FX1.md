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
