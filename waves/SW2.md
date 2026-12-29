# SW2: the approved final wording, and outdated documents go

Milestone: launch · Station: packaging, website, documents · Base: `afb107f2` · Branch: `wave/SW2`
Owner decisions: the final words were approved by the product owner and are used letter for letter (brief SW2);
where the brief could not work as written, the text was not changed and this wave says so under "Departures".
Horizon: short

## Outcome

Every public text says what the tool and the website do now: the approved words on the website, the Get started
command lists, the README, the tool's own texts and the documents that still describe current behaviour. Nothing else
changes. Outdated documents that carry no rule still in force are gone.

## Scope

- Write: `packages/box-platform` (pages, components, CSS, server texts), `packages/box-bounty` (how-to, setup, issue,
  render, args, the wording of refusals and status lines), `packages/box-cli` (usage lines, `pack.mjs`), `README.md`,
  `docs/box-v4` (deletions, `BOUNTY.md`, the skill-repo copy), `PLAN.md` and `STATUS.md` (links only), `scripts/suite.mjs`
  (a comment), `.github/workflows/verify.yml` (one path in the list of doc-shaped files), `kitchen/stations/evidence.md`
  (one citation), `waves/SW2.md`, tests named under "Changed expectations".
- Do not touch: behaviour, payment rules, reason codes, JSON field names, web addresses, file and variable names.

## Done when

- Home's first card, the two Get started command lists, the four changed Good to know answers (the section has six; all
  six were opened), Terms, Privacy and the not-found page are checked in a browser at 1280, 390 and 320 px.
- `node scripts/workspace.mjs build`, `tsc --noEmit`, `eslint packages/box-platform` and the Next build pass locally.
- The push run and one full run (`gh workflow run verify.yml --ref wave/SW2 -f run=full`) are green on the final commit.

## Lenses

- [x] **Security:** the words added or changed say nothing secret. The new Good to know answer says nothing checks what is
  committed for secrets, which the report found true (`bb/gh.ts` masks only tokens in printed text).
- [x] **User experience:** the command lists read the same at every width (words under the command at 390 and 320 px,
  on its line at 1280 px), and no page scrolls sideways at 390 or 320 px (measured).

## What changed

- Website: home's first card (words, chip without the lock icon, the moving beam removed with its CSS and the unused
  imports); Get started: the two command lists (approved commands and words, one new CSS block for the phone layout,
  `cmdrows`), the maximum line, the solving intro, the three Good to know answers; Board, side state, bounty not-found
  text, Your page's PayPal row, Terms, Privacy (the `.env` line; and the last item of "Bounties and payments", "When the tool asks us to look at a bounty…", removed: `migrations/pf76.sql` drops the `hints` table it describes); page
  titles and their social titles.
- Server texts: the two payment-charge endings (`charge-words.ts`), the not-found text (`feed.ts`), the OpenAPI
  not-found description, the wording of the one "board" text in server code (`github.ts`, `paypal.ts`, `local.ts`),
  The PayPal `whose_word` value (`payments.ts`) is not changed: another program compares it, so the three values stay as on
  the base. The tool's `paypalCharge` (`board.ts`) reads `charge.provider === 'paypal'` instead of that sentence.
  Printed charge words, by state and provider (`paypal`, `stripe`, none): 46 identical; 5 differ, all in the two approved
  endings (`solver-not-ready` for all three providers, `solver-disconnected` for Stripe and none; the PayPal ending of
  `solver-disconnected` is its own text and is unchanged).
- Tool: the how-to (llms and MCP copies follow it), the skill copy, the setup maximum line, the issue text (`Or let the
  tool do it`; with no website, the payment line is absent), the help line for `unaccept`, the `apply` usage in the tool
  and the CLI, every hint that names `apply <id> <n>` now also names the commit (`look.ts`, `bounty.ts`), `collect`
  (`collect: ` removed, `report — solution N`), refusals and status lines (`Omakase Box`, `Omakase Box:`). The tool no
  longer compares its own failure sentence: `readBountyDetail` returns `notListed: true` for a 404.
- README and skill-repo README: the post and solve lines, the prompt names $1, two highlights in place of "Safe by
  default"; `packages/box-cli/pack.mjs` description.
- Documents: deleted `LAUNCH.md`, `PLATFORM.md`, `PLATFORM-MONEY-SG.md`, `PAY-ON-MERGE.md`, `GTM.md`, `SOLVER-CLI.md`,
  `SOLVER-SIDE.md`, `SOLVER-DISTRIBUTION.md`, `K50-measurements.md`, and on the owner's decision `PUBLISH.md`, `MEMORY-SPEC.md`,
  `LESSONS-W002.md`, `PLATFORM-UX.md` (their rules in force moved: the Mac run rule into `KITCHEN.md`, the visual rules are
  `site.css` and `docs/box-v4/design/`; `MEMORY-SPEC`'s row and sentences are out of `register.json`, `WALKTHROUGH.md`,
  `CONTRACTS.md`, `evidence.md`). Links to the deleted files are removed (PLAN and STATUS
  keep the plain names of their history rows). `BOUNTY.md`: the zero-dollar line, the accept and unaccept rows of the
  JSON table, the discover and status open-field lists without the fields the code no longer has, the apply usage.
- `pf6.test.ts` reads `docs/box-v4/launch/LISTING.md` (it has the commands and the MCP address); `verify.yml`'s list
  and `k76-ci-select.test.ts` name that file in place of `LAUNCH.md`; `scripts/suite.mjs` comment says the same. That file
  keeps its base line endings: its diff against `afb107f2` is the one comment line.
- New test: `bt114.test.ts` "an issue written with the old words still reads" (the task and the data block of an issue
  with the previous lines are read as before).
- Test support, not an expectation: the fixture's gh stand-in (`tests/box/bounty/github-fixture.ts`, STANDIN) and its in-process
  runner (`gh-inprocess.ts`). Cause of the flaky "two posts at the same time make one bounty": every stand-in call read the
  state file at its start and wrote it in place, so a call that ran while another wrote it read an empty or half file, failed
  `JSON.parse` and exited 1. The tool then reported the failure as a missing, unsigned-in or unreadable gh. The stand-in now
  holds a lock folder beside the state file from its read until its process ends (10 s stale rule, 10 s give-up with a message);
  the in-process runner runs the exit listeners when a call ends. Proof on this computer: `post.test.ts` alone, 20 runs with
  `--maxWorkers=1`: before, 16 passed and 4 failed (runs 4, 7, 11, 13); after, 20 passed. Parallel fault test (20 processes on
  one state file, 20 rounds, 400 calls): before, 8 failed, all `SyntaxError` from `JSON.parse`; after, 0 failed.
  `k19-github-standin.test.ts`, which extracts this stand-in, passes (4 tests).

## Changed expectations

Each line: test file, exact test title, and why the expectation changed. All follow the approved words or the deletion of a document; no test was weakened. The bt61 snapshot is re-recorded.

- `tests/box/bounty/bt114.test.ts::the first line states the reward and links the bounty; the sections keep their names` — the approved issue line; with no website the payment sentence is absent (brief 3, issue text).
- `tests/box/bounty/bt114.test.ts::with no website: no link anywhere, and the way to be paid is named in the pull request` — the approved issue line; with no website the payment sentence is absent (brief 3, issue text).
- `tests/box/bounty/bt11b.test.ts::the posted issue asks how to be paid only when the bounty states a reward` — the approved issue text; with no website the payment sentence is absent (brief 3).
- `tests/box/bounty/bt12-package.test.ts::carries a new version, describes both halves, and keeps the line about watchers out of the bundle` — the package description is the approved sentence, asserted whole (brief 2, pack.mjs).
- `tests/box/bounty/bt53.test.ts::5. the solving half is in the README: find a bounty, and connect Stripe to be paid; no permission step` — the approved README solving line (brief 2).
- `tests/box/bounty/json-agreement.test.ts::shows the task as the poster's words, names take only while it can be taken, and writes nothing` — the refusal names Omakase Box, not the board (brief 3).
- `tests/box/bounty/pf15.test.ts::a new issue says: sign in at the board and set up how you get paid; its block has no pay-to` — the approved issue sentence (brief 3, issue text).
- `tests/box/bounty/pf16.test.ts::prints the five lines, the maximum and the next step, and no agent list` — the setup maximum line reads "Default maximum per bounty" (brief 3).
- `tests/box/bounty/pf5.test.ts::a listed bounty: one line, the address built by the tool, nothing of the poster's; a second status reads nothing` — status lines read "Omakase Box:" (brief 3, status lines).
- `tests/box/bounty/pf5.test.ts::an answer about another bounty is not believed` — status lines read "Omakase Box:" (brief 3, status lines).
- `tests/box/bounty/pf5.test.ts::not listed yet, then not reachable: each names its next step, and the status still prints` — status lines read "Omakase Box:" (brief 3, status lines).
- `tests/box/bounty/pf5.test.ts::asks at most five reads per command and speaks of a stated number of merged bounties` — status lines read "Omakase Box:" (brief 3, status lines).
- `tests/box/bounty/pf6.test.ts::the skill is a trusted front door to local execution and read-only discovery` — the approved Solving sentence (brief 3); the MCP address is read from launch/LISTING.md, which replaces the deleted LAUNCH.md (brief 4).
- `tests/box/bounty/pf6.test.ts::the launch plan points to the branded MCP endpoint` — the MCP address is read from launch/LISTING.md, which replaces the deleted LAUNCH.md, and the listing states it without angle brackets (brief 4).
- `tests/box/bounty/report.test.ts::states who sent it and when, the change, the merge read, flags, the nothing-was-run sentence, and the next command` — the collect line reads "report — solution N" (brief 3, collect).
- `tests/platform/account.test.ts::the how-to text tells a solver where to connect a way to be paid, on the address asked` — the approved Posting and Solving lines in the how-to (brief 3).
- `tests/platform/pages-board-and-pay.test.ts::PF40: browser titles use the product name` — browser titles are "Omakase Box" with " · " (brief 11).
- `tests/platform/pages-site-and-security.test.ts::a private repository: not listed, not rendered by direct URL, no bytes in any answer` — the not-found text and the maximum wording changed (brief 7 and 4).
- `tests/platform/pf52-pay-on-merge.test.ts::never auto-retries a %s-unready merge after connection, retains explicit fallback facts, and accepts an outside record` — status lines read "Omakase Box:" (brief 3, status lines).
- `tests/platform/s10-merge.test.ts::pushed by hand: nothing is charged or owed, and the answer, the list, the page and the feed say so` — the side-state words are "For the solution that is accepted." (brief 6).
- `tests/platform/s8-board-page.test.ts::B1: Open and Completed are two links with their totals, the current one marked; a hidden heading says Bounties` — the Open subtitle and the Completed title are the approved words (brief 5 and 11).
- `tests/platform/s8-board-page.test.ts::B2: Completed is /board/?show=completed, its own page title, and the back button works` — the Open subtitle and the Completed title are the approved words (brief 5 and 11).
- `tests/box/bounty/bt61-text.snapshot.json` (re-recorded with `BT61_RECORD=1`) — two lines differ: the `unaccept` help line (brief 3) and the `collect` hint that names the commit (brief 3).

## Departures

- **Documents, decided by the owner:** the four kept documents are deleted (see "Documents" above). Their rules in force
  moved to `KITCHEN.md`, `site.css` and `docs/box-v4/design/`; nothing else they held was in force.
- **Good to know:** the brief speaks of four answers; the section has six. All six were opened and the three changed
  answers are in the screenshots.
- **Not-found texts** that the brief asked to keep: `api.ts` ("This bounty is not on Omakase Box. The address may be
  mistyped, on a private repository (those are never listed), or posted in the last few minutes. Next: search Omakase
  Box."), `account.ts` ("This bounty is not on Omakase Box. Next: search Omakase Box.") and `feed.ts` ("This bounty is not
  on Omakase Box. It may be mistyped, on a private repository (never listed), or not yet read from GitHub. Next: search
  the list (find_bounties, or /bounties.json).") none says a closed bounty is not shown. Only the word "the board" was
  changed in `feed.ts`.
- **A value, not a sentence:** the `source` value `board` (stored with a payment and in the schema's text) is a value name
  and is kept; so is the internal comment "the board" everywhere.
- **Apply hint of the sample in `BOUNTY.md`:** the example `look` output now names the commit too.
- **Breakpoint:** the command lists change layout at 639 px (the brief's phone size). The existing tile breakpoint is 680 px;
  between 640 and 680 px the list is one column and the words stay on the command line where they fit.
- **Records kept as they are:** `DECISIONS.md`, `PLAN.md` history rows, `waves/`, `kitchen/` and `BACKLOG.md` still name
  deleted documents in plain text; they are records, not links.

## Still untrue (seen, not changed: not in the approved words)

From the SW1 report, still in the code or texts after this wave:

- A14: `terms` "Merge a solution and its reward is owed.": true of acceptance and of `apply`, not of a change merged by hand. The approved Get started answer ("You owe the reward, whoever on your team merges it.") is unchanged in meaning.
- A13: home "Paid on acceptance" (`page.jsx`), and "Pay your way" repeating the three tiles above it (D).
- A5: the "record an outside payment" and "pay from the bounty page" endings are gone from the two charge states the brief named; the other charge states' words were not in the brief and are unchanged.
- A4: the Terms sentence on automatic payment conditions (solver connected when the merge or acceptance happens; reward within the maximum and unchanged) is not in the brief and is unchanged.
- `wording.ts` skill description and `SKILL.md` description are unchanged (not in the brief).

## Result

- Carried by: area bot, Claude Haiku 5.5 (`claude-haiku-5-5`), in one worktree, no subagents (the task forbids them).
- Method: text and deletion wave; the feature playbook was not loaded because no behaviour changed. Principles that
  changed a decision: **prove-it-works** (the site was rebuilt after a stale build served the old apostrophe; the
  command-list layout was measured in a browser, not read from CSS); **subtract-before-you-add** (the beam, its CSS and
  its imports were removed first; the command rows reuse the existing row and words classes, with four CSS rules added
  for the phone layout instead of a new component).
- Verify: the push run and the one full run are quoted on the pull request. Nothing is pushed after the full run.
- Resources removed: the local stand-in server and its build output are ignored by Git and were stopped at the end.
