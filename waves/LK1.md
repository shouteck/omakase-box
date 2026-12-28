# LK1: three public calls from one source, ready to list anywhere

Milestone: launch · Station: packaging · Base: `160f6e83` · Branch: `wave/LK1`
Owner decisions: none
Horizon: long

## Outcome

The website offers three read-only calls (find bounties, read one, how to use the tool), each as a web address and an
MCP tool made from one definition, with an OpenAPI description from the same source. Answers are smaller and each text
exists once.

## Scope

- Write: `packages/box-platform`, `packages/box-bounty`, `docs/box-v4/launch`, LAUNCH.md, BOUNTY.md, the launch skill
  and sandbox scripts, tests.
- Do not touch: history documents, page looks and words, anything live.

## Done when

- MCP and web give the same answer for find and get; how_to_use equals /llms.txt; tools/list and /openapi.json name
  the same three calls with the same descriptions and inputs; every field of real answers is in the schema, with its
  type (`tests/platform/lk1-calls.test.ts`).
- The SDK client test passes with three tools (`tests/platform/machine.test.ts`).
- SKILL_TEXT's bytes are unchanged (`node scripts/launch-skill.mjs --check`).
- The push run and one full run are green on the final commit.

## Lenses

- [x] **Security:** the addresses any origin may call read no cookie and no credential header is sent; /api/b, /api/me
  and pages get no such header (tested). No poster text reaches a tool or API description (tested).
- [x] **User experience:** the pages keep their words and look; the tool's printed payment lines are unchanged.

## What changed

- `calls.ts` defines the three calls; `mcp.ts` and `openapi.ts` are built from it. `how-to.ts` holds the how-to text
  once, for the skill and /llms.txt.
- Feed, detail and the pages' own answer carry only what is read. Code left unused is deleted.
- Descriptions, /llms.txt and the README say "the task", since a long one is cut. `payment-setup.ts` is gone,
  `pay-ways.ts` is now `stripe-countries.ts`, and `feed.ts` no longer re-exports the page limits.
- The tool reads `automatic_payment` and `automatic_payment_to`; `discover --json` is `@3`.
- The listing page `docs/box-v4/launch/LISTING.md` replaces the per-channel drafts.

## Differences from the brief

- `automatic_payment_to` asks the settle rule about each solution author, so a reward already paid or recorded names
  nobody, and neither does a method that was already refused. Once a solution is owed (accepted or counted as merged),
  only the owed authors are asked (coordinator's correction, `tests/platform/accept.test.ts`).
- The `limit` input also states its default.
- `scripts/launch-skill.mjs` resolves the new import of the how-to module.
- The tool's board read sends `cache-control: no-cache`.
- OpenAPI is checked by structure and by validating each schema with the dev dependency already present (ajv); no new
  dependency.
- `scripts/sandbox-runs.mjs` reads `state` where it read the removed `open_to_answers`.

## Changed expectations

- pf24.test.ts::an entry needs its id, repository, title and reward; with fewer or more other fields it is still listed — discover moves to @3: openAllByPoster has no source any more, and the stand-in answer has the new entry shape
- pf24.test.ts::a poster's title stays on one quoted line behind its prefix; an entry not in the board's shape is left out and counted — discover moves to @3: openAllByPoster has no source any more, and the stand-in answer has the new entry shape
- pf6-listings.test.ts::every channel has fit, intent, paste copy and numbered owner steps — LISTINGS.md is deleted and LISTING.md replaces the per-channel copy (brief §6); skill, plugin, marketplace, README and guard checks stay
- pf6-listings.test.ts::paste block %s uses known commands and the approved hierarchy without promises — LISTINGS.md is deleted and LISTING.md replaces the per-channel copy (brief §6); skill, plugin, marketplace, README and guard checks stay
- accept.test.ts::the detail says accepted, names the solution, is not open, and the feed leaves it out until unaccepted — open_to_answers, history, owed_now and author_takes_* are gone; state, accepted, payment and automatic_payment_to are asserted instead
- accept.test.ts::an accepted, unmerged solution is owed now, and the author is shown as able to take it — open_to_answers, history, owed_now and author_takes_* are gone; state, accepted, payment and automatic_payment_to are asserted instead
- account.test.ts::the feed tells a solver how to be paid — the feed's legend is gone; how to be paid is now asserted in the how-to text, "the how-to text tells a solver where to connect a way to be paid, on the address asked"
- api.test.ts::history falls back to GitHub where the memory is silent, and stays bounded — history is no longer in any public answer and its code is deleted (brief §4)
- charge.test.ts::a hostile title stays the poster's words, and moves no fact — agents_welcome is gone and pays_on_merge is automatic_payment
- charge.test.ts::every bounty says agents are welcome, and pays_on_merge only with the poster's setup on, a card, and a reward within the maximum — agents_welcome is gone and pays_on_merge is automatic_payment; replaced by "automatic_payment only with the poster's setup on, a card, and a reward within the maximum"
- llms.test.ts::is plain text in the llms.txt shape: a title, a summary, then sections of links — /llms.txt is rebuilt around the one how-to text, with the headings the brief gives
- llms.test.ts::names the no-CLI path; the payment rules are tested where they are made — the no-tool paragraph has the brief's words; pull_request_base is gone
- machine.test.ts::states facts matching the seed, computed from the seed — the public answer has the new, smaller shape (brief §4); the same fact is asserted on the field that now carries it
- machine.test.ts::answers a repeat request with its tag with an empty 304, and a changed page with a new tag — the feed and detail may be kept a minute: cache-control is public, max-age=60 (brief §5)
- machine.test.ts::no page or detail exceeds its stated size — the public answer has the new, smaller shape (brief §4); the same fact is asserted on the field that now carries it
- machine.test.ts::connects, and says what the board is and is not — the server is named omakase-box (brief §2)
- machine.test.ts::find_bounties answers exactly what the feed answers — the public answer has the new, smaller shape (brief §4); the same fact is asserted on the field that now carries it
- machine.test.ts::get_bounty answers exactly what the detail file answers — the public answer has the new, smaller shape (brief §4); the same fact is asserted on the field that now carries it
- machine.test.ts::holds the transport rules — the MCP Origin refusal is removed (brief §5); CORS is tested in lk1-calls.test.ts
- machine.test.ts::gives each entry its fields in the designed order — renamed to "gives a page and each entry their fields in the designed order": page and entry fields changed
- machine.test.ts::a detail says how to answer and how payment works, naming no money route of the board — how_to_answer and how_to_get_paid are gone; replaced by "a detail is the entry, the task, the payment and the solutions, and nothing about how the board works"
- machine.test.ts::a bounty with no reward promises no payment and asks for no payment details — the how-to-get-paid and pay-on-merge words it read are gone from the answer
- machine.test.ts::lists the two read-only bounty tools — there are three tools now: "lists the three read-only tools"
- paypal.test.ts::says whether the author can be paid through PayPal, with no account detail — author_takes_paypal is gone; renamed to "no account detail of PayPal is in the public answers", which keeps the secrecy checks
- paypal.test.ts::false when not connected, null with nobody merged, and a hostile title moves no fact — author_takes_paypal is gone from the public answer
- paypal.test.ts::false for a merged author who has not connected — author_takes_paypal is gone from the public answer
- tests/platform/pf15.test.ts — all of it tested the pay-ways legend, how_to_get_paid and author_takes_*, which are deleted with their code
- pf22.test.ts::a draft is not a solution yet and is not shown; made ready, it is one — history is gone; that a draft is not a solution is still asserted by solutions and solution_list
- pf22.test.ts::the poster answering its own bounty is said; another author makes it false — solutions.open_all_by_poster is gone (brief §4)
- pf22.test.ts::pays_on_merge says the reward must be at or below the poster's one maximum — it read the feed's legend, which is gone; the maximum rule is tested in charge.test.ts and pf59.test.ts
- pf52-migration.test.ts::$name — mergePaymentFact is deleted; the same migration rows are asserted through automaticTo
- pf52-pay-on-merge.test.ts::never auto-retries a %s-unready merge after connection, retains explicit fallback facts, and accepts an outside record — pay_on_merge and owed_now are gone; the same facts are asserted as automatic_payment, automatic_payment_to and payment
- pf52-pay-on-merge.test.ts::charges once without a switch or board session — pay_on_merge and owed_now are gone; the same facts are asserted as automatic_payment, automatic_payment_to and payment
- pf52-pay-on-merge.test.ts::does not charge: %s — pay_on_merge and owed_now are gone; the same facts are asserted as automatic_payment, automatic_payment_to and payment
- pf52-pay-on-merge.test.ts::refuses the renamed poster by numeric id across payment paths — pay_on_merge and owed_now are gone; the same facts are asserted as automatic_payment, automatic_payment_to and payment
- pf52-pay-on-merge.test.ts::caps a posted %s bounty at the one maximum of %s — pay_on_merge and owed_now are gone; the same facts are asserted as automatic_payment, automatic_payment_to and payment
- pf52-pay-on-merge.test.ts::API and MCP expose owed amount and no payment address; a recorded payment closes the owed amount — pay_on_merge and owed_now are gone; the same facts are asserted as automatic_payment, automatic_payment_to and payment
- pf52-pay-on-merge.test.ts::no saved method reports both human setup URLs and solver payout setup for an open or merged PR — setup URLs are gone from the answer; replaced by "with no saved method nobody is listed to be paid automatically, for an open solution"
- pf52.test.ts::exposes the PR target and take/submit instructions in the detail forms and MCP, a draft shown only once ready — answer.pull_request_base and how_to_answer are gone; replaced by "names the branch to answer on in the detail and MCP, a draft shown only once ready"
- pf59.test.ts::above the maximum the bounty stays owed in full, says why, and one click pays all of it — pays_on_merge and pay_on_merge (with its reasons) are gone; the same outcome is asserted as automatic_payment and by what is charged
- pf59.test.ts::the feed says which open bounties are paid automatically, and the maximum decides it — pays_on_merge and pay_on_merge (with its reasons) are gone; the same outcome is asserted as automatic_payment and by what is charged
- pf59.test.ts::turned off, nothing is paid; turned on again, what merged meanwhile stays with the owner — pays_on_merge and pay_on_merge (with its reasons) are gone; the same outcome is asserted as automatic_payment and by what is charged
- pf59.test.ts::a raised maximum covers later merges only; one already refused stays with the owner — pays_on_merge and pay_on_merge (with its reasons) are gone; the same outcome is asserted as automatic_payment and by what is charged
- pf59.test.ts::a merge is never charged, and setting the maximum pays later merges only — pays_on_merge and pay_on_merge (with its reasons) are gone; the same outcome is asserted as automatic_payment and by what is charged
- pf6-registry.test.ts::validates the remote-only document against the vendored schema — server.json has the new title and description the brief gives, which no longer says a human approves
- pf63.test.ts::an edit away from the approved amount stops the automatic charge, says so, and an edit back lets it run, once — pay_on_merge, its reasons and reward.paid are gone; both amounts are asserted on reward.amount and reward.issue_amount
- pf63.test.ts::the feed and the detail state both amounts while they differ, and only then — pay_on_merge, its reasons and reward.paid are gone; both amounts are asserted on reward.amount and reward.issue_amount
- pf74.test.ts::a marked bounty says why while it is owed, and no longer once it is paid — the reason words were only in the removed pay_on_merge reasons; renamed, and asserts that it is not paid automatically and one click pays it
- pf74.test.ts::the poster is not named as the solver before the merge has been read — it checked the text of reasons that the answer no longer has
- pf74.test.ts::a row not counted under the former rule is shown as owed with the reason — the reason words are gone; renamed, and asserts that it is owed and nobody is paid automatically
- refresh.test.ts::a closed bounty: the page keeps it, the board does not — history is no longer in the answer; the state is still asserted

## Result

- Sizes in bytes, before and after (stand-in seed of 120, Stripe and PayPal configured): 10-entry page 12135 → 6675,
  one entry 833 → 648, one detail 3848 → 1033, tools/list 2640 → 9763 (it now carries the output schemas),
  llms.txt 1952 → 2589 (it now carries the whole how-to text).
- Carried by: area bot, Claude Code / claude-sonnet-5-6
- Checks: MCP against web, answers against schemas, CORS and cache headers, listing addresses · Level: test-verified
- Lenses: security: headers tested on public and on other addresses, poster text searched for in both descriptions;
  user experience: page components unchanged but the one field name, printed payment lines pinned by existing tests.
- Method: feature playbook.
- Verify: the push run and the one full run are quoted on the pull request, so nothing is pushed after them.
- Findings and limits: `json-agreement.test.ts` "the collected and applied views" takes over 5 s on this Mac and
  passes with a longer limit. Nothing was run against a live service.
- Resources removed: yes
