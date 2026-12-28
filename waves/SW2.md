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
  text, Your page's PayPal row, Terms, Privacy (the `.env` line, the last line of "Bounties and payments"); page
  titles and their social titles.
- Server texts: the two payment-charge endings (`charge-words.ts`), the not-found text (`feed.ts`), the OpenAPI
  not-found description, the wording of the one "board" text in server code (`github.ts`, `paypal.ts`, `local.ts`),
  and the PayPal `whose_word` value (`payments.ts`) which the tool compares by its exact text.
- Tool: the how-to (llms and MCP copies follow it), the skill copy, the setup maximum line, the issue text (`Or let the
  tool do it`; with no website, the payment line is absent), the help line for `unaccept`, the `apply` usage in the tool
  and the CLI, every hint that names `apply <id> <n>` now also names the commit (`look.ts`, `bounty.ts`), `collect`
  (`collect: ` removed, `report — solution N`), refusals and status lines (`Omakase Box`, `Omakase Box:`). The tool no
  longer compares its own failure sentence: `readBountyDetail` returns `notListed: true` for a 404.
- README and skill-repo README: the post and solve lines, the prompt names $1, two highlights in place of "Safe by
  default"; `packages/box-cli/pack.mjs` description.
- Documents: deleted `LAUNCH.md`, `PLATFORM.md`, `PLATFORM-MONEY-SG.md`, `PAY-ON-MERGE.md`, `GTM.md`, `SOLVER-CLI.md`,
  `SOLVER-SIDE.md`, `SOLVER-DISTRIBUTION.md`, `K50-measurements.md`. Kept, see "Departures": `PUBLISH.md`,
  `MEMORY-SPEC.md`, `LESSONS-W002.md`, `PLATFORM-UX.md`. Links to the deleted files are removed (PLAN and STATUS
  keep the plain names of their history rows). `BOUNTY.md`: the zero-dollar line, the accept and unaccept rows of the
  JSON table, the discover and status open-field lists without the fields the code no longer has, the apply usage.
- `pf6.test.ts` reads `docs/box-v4/launch/LISTING.md` (it has the commands and the MCP address); `verify.yml`'s list
  and `k76-ci-select.test.ts` name that file in place of `LAUNCH.md`; `scripts/suite.mjs` comment says the same.
- New test: `bt114.test.ts` "an issue written with the old words still reads" (the task and the data block of an issue
  with the previous lines are read as before).

## Changed expectations

Each line: file, test name (or part of it), and why the expectation changed. All changes follow the approved words or
the deletion of a document; no test was weakened.

- `tests/platform/side-state.test.ts::open, no answer yet` — "Paid when a solution is accepted." is now "For the solution that is accepted." (brief 6).
- `tests/platform/s10-merge.test.ts::one merged … sub text` — the same side-state words (brief 6).
- `tests/platform/pages-board-and-pay.test.ts` (the card words of the open and waiting bounties, lines 316–317) — the same side-state words (brief 6).
- `tests/platform/pages-board-and-pay.test.ts` (home phrases, line 741) — "Files like .env stay out." is now "Only your task and what you commit go public." (brief 1.1).
- `tests/platform/pages-board-and-pay.test.ts` (page title, two assertions) — titles are "Omakase Box" and "… · Omakase Box" (brief 11).
- `tests/platform/s8-board-page.test.ts` (open bounties' subtitle and title) — brief 5 and 11.
- `tests/platform/pages-site-and-security.test.ts` (not-found text, and the Get started maximum line) — brief 7 and 4.
- `tests/platform/pf52-pay-on-merge.test.ts` (charge words, solver not ready) — the ending is now "pay with one click or by hand" (brief, charge-words).
- `tests/platform/account.test.ts` (how-to text in /llms.txt) — the approved Posting and Solving lines (brief 3).
- `tests/platform/pf28.test.ts` (sign-in refusal text) — "GitHub refused Omakase Box's own sign-in (401)" (the board wording, server texts).
- `tests/box/bounty/pf5.test.ts` (four status lines) — "board:" is "Omakase Box:" (brief 3, status lines).
- `tests/box/bounty/json-agreement.test.ts` (refusal of `look` for a bounty not listed) — "could not be read from Omakase Box: Omakase Box does not list it" (brief 3).
- `tests/box/bounty/pf29.test.ts` (discover's unread message after HTTP 404) — "Omakase Box answered 404" (brief 3).
- `tests/box/bounty/pf15.test.ts` (the posted issue's task line) — the approved "Or let the tool do it … then … submit" sentence (brief 3).
- `tests/box/bounty/bt11b.test.ts` ("the posted issue names no way to be paid when the bounty has no website…") — with no website the sentence "To be paid, say how in your pull request." is absent (brief 3: "that line is simply absent"); the title now says so.
- `tests/box/bounty/bt114.test.ts` (the issue's task line; "with no website: no link anywhere, and no sentence about payment") — the same two reasons as above.
- `tests/box/bounty/pf16.test.ts` (setup prints its maximum line) — "Default maximum per bounty: $1" (brief 3, setup).
- `tests/box/bounty/pf6.test.ts` (skill sentence about Stripe) — the approved Solving line (brief 3); "the listing points to the branded MCP endpoint" reads `docs/box-v4/launch/LISTING.md` for `https://omakasebox.dev/mcp`, because `LAUNCH.md` is deleted (brief 4).
- `tests/kitchen/k76-ci-select.test.ts` (row 14) — `docs/box-v4/launch/LISTING.md` replaces the deleted `docs/box-v4/LAUNCH.md` as the doc-shaped path; the row's expectation (full run owed) is unchanged.
- `tests/box/bounty/bt61-text.snapshot.json` (re-recorded with `BT61_RECORD=1`) — two lines differ: the `unaccept` help line (brief 3) and the `collect` hint that names the commit (brief 3, `collect`). The text view is otherwise byte-identical.
- `tests/box/bounty/bt12-package.test.ts::BT53: the manifest of the next release` — the package description is now the approved sentence, asserted whole (brief 2, `pack.mjs`); the old checks for "solver" and "takes work" named the removed text.
- `tests/box/bounty/bt53.test.ts::the solving half is in the README` — "**To solve:** Connect Stripe before your solution is accepted." (brief 2).
- `tests/box/bounty/pf5.test.ts::status, a listed bounty` — the status line is "Omakase Box: listed (…)" (brief 3, status lines).
- `tests/box/bounty/report.test.ts::the fact report` — "report — solution 1 for …" replaces "report — attempt 1 for …" (brief 3, `collect`).
- `tests/box/bounty/pf16.test.ts::the skill` — the Solving sentence of the skill (brief 3, how-to); the setup line above is listed as well.
- `tests/platform/s8-board-page.test.ts::the Bounties page: Open and Completed` (the Completed title, two assertions) — "Completed bounties · Omakase Box" (brief 11).
- `.github/workflows/verify.yml` (doc-shaped list) and `scripts/suite.mjs` (a comment) — the name of the file that now holds the listing facts (brief 4).

## Departures

- **Not changed, with the words as asked:** `MEMORY-SPEC.md`, `PUBLISH.md`, `LESSONS-W002.md` and `PLATFORM-UX.md` are not deleted.
  `MEMORY-SPEC.md` is cited as the contract for the memory facts (`CONTRACTS.md`, `register.json`); `PUBLISH.md` is the
  owner's publish procedure, named by `release.yml`; `LESSONS-W002.md` is linked from `KITCHEN.md`; `PLATFORM-UX.md`
  holds the site's visual rules (section 7.2), which nothing else states. Each may still hold a rule in force, so the owner
  decides (the brief says to tell first).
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
