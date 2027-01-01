# LB1: one set of bounty labels everywhere, and no "merged"

Base: `a216ce3e` (`origin/master`) · Branch: `wave/LB1`

## What changed

Labels

- A bounty's labels are Open, Payment due, Paid, Disputed and Closed. `chipFor` in `components/side-state.js` decides
  them for the bounty page, the board's cards and the picture on the GitHub issue; `src/picture.ts` takes its text and
  tone and has no rule of its own.
- A payment recorded without a provider is the solver's record, so it reads Paid. "By hand" and "Paid by hand" still
  say how it was paid.

A solution is open, closed or accepted

- The website saves a pull request as open, closed or draft. One merged on GitHub is saved as open, or as closed when
  its author is the bounty's poster. The circle's digest keeps `mergedAt`, to notice the change.
- The bounty page labels a solution Accepted, Open (while it and the bounty are) or Closed. On "Your page" an open,
  unaccepted solution is in progress, and in the stage closed with `The bounty was closed.` once the issue is closed.
- A bounty kept hidden for what is owed keeps the accepted pull request and any a payment record points to.
- The read-only calls give a solution's `state` as `open` or `closed`.
- The tool's `status` lists every waiting solution alike. The solver's `status` reads a merged pull request like an
  open one. `submit` has one text for a merged or closed pull request. `box-bounty/status` is version 12 and has no
  `notAccepted`.
- `close` and what it does with Git are as before.
- `migrations/lb1.sql` runs right after the deploy and `migrations/lb1-after.sql` about a day later (DEPLOY.md). Until
  `lb1.sql` has run, a stored `merged` reads as open (`IS_OPEN` and `SHOWN_STATE` in `src/store.ts`).
- A bounty's page and "Your page" count a bounty as closed for a solution's label when its state is `closed-none`.
- With no website address, the solver's `status` also reads the accept from GitHub for an open pull request, as for a
  merged one.

## Tests

New, by rule:

- Labels, the picture and the page say the same in every state: `tests/platform/pc1.test.ts` "in every state of a
  bounty"; `tests/platform/side-state.test.ts` "a bounty's label" and "paid without a provider".
- Saved states, two merged waiting as two, the poster's own, merged and accepted later on the website, a stored
  `merged`, the hidden bounty, no answer saying merged: `tests/platform/lb1.test.ts`.
- The migrations, before, after and between the older files: `tests/platform/lb1.test.ts` "lb1.sql and lb1-after.sql";
  the order `migrate.mjs` prints: `tests/platform/pf37.test.ts`.
- Solution labels on the bounty page: `tests/platform/pages-board-and-pay.test.ts` "the labels of the solutions".
- Tool: `tests/box/bounty/bt115-submit.test.ts` (closed pull request: `submit` and `accept`; merged, closed bounty);
  `bt117-merged.test.ts` (status, JSON, accept of a merged one); `wp1.test.ts` (the website unreachable).

Each new website test in `lb1.test.ts` that guards saved states, the hidden bounty or the stored `merged` was seen
failing with that code broken on purpose.

## Changed expectations

- bt112-merged.test.ts::accepted and merged: status says merged with no "wait for one"; after close it names the solver owed — the accepted line no longer says merged on GitHub; retitled
- bt115-submit.test.ts::a pull request already merged or closed: a new commit is refused by name before anything is pushed — merged and closed share one refusal text
- bt116.test.ts::two merged, none accepted: status names both with their commits, and accept of one settles it for that one only — waiting solutions are printed alike, without ", merged"
- bt116.test.ts::the bounty branch merged into main after the solution landed: the solution is still named, to accept — the waiting line has no ", merged"
- bt116.test.ts::a solution pushed by hand onto the bounty branch is merged like any other: status names it, accept chooses it, and close ends it accepted, never Rejected — the waiting line has no ", merged"
- bt116.test.ts::a head pushed by hand is still named after the default branch has it — the waiting line has no ", merged"
- bt116.test.ts::one solution merged as a %s, nothing accepted: status says merged with its commit, writes nothing, and look explains the branch tip — the waiting line has no ", merged"; retitled, and it now asserts the word is absent
- bt117-merged.test.ts::merged by %s and not accepted: status names it with its commit, and accept takes it — no ", merged" on either line, and notAccepted left the JSON; the solution is in github.pullRequests
- bt117-merged.test.ts::merged by %s and not accepted: close ends the bounty with nobody accepted — a closed bounty with nothing accepted names no merged solution
- bt117-solve2.test.ts::merged into the bounty branch and not accepted: "merged, not accepted yet" once the website says nothing-owed — a merged pull request reads like an open one; retitled
- bt19.test.ts::reads the whole journey as one document that agrees with the text view — allowed, a pull request seen — box-bounty/status is version 12
- bt43.test.ts::enumerates the renderer's callers — the look block and the account names — the renderer has one caller of the account names fewer: the merged, not accepted line is gone
- bt99.test.ts::the values lines are derived, including the open stage list and the one closed source list — box-bounty/status is version 12 and has no notAccepted values
- github.test.ts::a solution with no file names is listed without a colon, merged or not — a waiting solution is listed without ", merged"
- pf26.test.ts::follows the attempt to merged: the bounty branch reaching the attempt's head is a merge — a merged pull request reads like an open one
- wp1.test.ts::%s: status --json holds null for the deal and says the website did not answer — box-bounty/status is version 12 and has no notAccepted field
- wp1.test.ts::a solver reads one line of how the pull request stands, naming nobody — the website-unreachable texts for a closed and a merged pull request
- accept.test.ts::after the pull request and issue are closed, the pages still say accepted and the solver is due — the field holding the solver's name is solver
- account.test.ts::every bounty GitHub says I opened, each in the stage its facts put it; a repository gone private leaves with its bounties — the field is solver, merged_unaccepted is gone, and a closed bounty with nothing accepted is in the stage closed
- account.test.ts::how a payment went decides the stage: a declined card is due, in red; pay on merge and one click are paid, each by name — the field is solver
- cr1.test.ts::writes no acceptance, reward or payment — a merged pull request is saved as open
- fx2-refunds.test.ts::is due on Your page like any other, is Payment due in Completed, and no automatic payment is promised — the field is solver
- fx2-refunds.test.ts::is owed nowhere, sits in the Paid group of both lists, and is in the Completed list and never open — the field is solver
- oa1.test.ts::%s: open on the website, nothing owed, no pay line, no charge after many runs — merged_unaccepted and the "Waiting for ... to accept it." note are gone
- pages-board-and-pay.test.ts::a payment recorded to a solver stays on their page until they confirm it; one answer only; Stripe says on merge or one click — a payment recorded without a provider is the solver's word, so it reads Paid to them
- pages-board-and-pay.test.ts::a merged solution that is not accepted: Your page names it to the poster, and nothing is owed — the "merged, not accepted" line is gone: the closed bounty is in the stage closed; retitled
- pages-site-and-security.test.ts::your bounties: the stages choose the list, every row has the same shape, and only the owner's own bounties are there — the closed sample bounty with merged solutions is in the stage closed, not in Solutions in
- payments.test.ts::BT67: an outsider's pull request on owner work pushed to the bounty branch owes nothing, and neither provider is handed a payee — a merged pull request is saved as open
- pc1.test.ts::$%i %s is this, character for character — the picture takes the bounty page's label: Payment due and Disputed replace Accepted
- pc1.test.ts::is saved as <id>.svg with its content type and no-cache — pictureOf takes the label's text and tone
- pc1.test.ts::a payment declined or on its way stays Accepted — the word is Payment due, as on the page; retitled
- pf37.test.ts::a board with no record yet: the same two groups — lb1.sql follows the deploy and lb1-after.sql is a third group, a day later
- pf74.test.ts::both are listed, each once, as due; the due sum is the sum of what is owed — the field is solver
- refresh.test.ts::shows two pull requests on the bounty branch, one merged, with their states and no solver title — a merged pull request is saved as open
- s10-merge.test.ts::pushed by hand, then accepted on a %s issue: owed, and paid once — a merged pull request is saved as open
- sr1.test.ts::a pull request merged during an outage of %s minutes is found by the first run back — a merge alone shows only on the poster's own pull request, saved as closed, so the test uses one

### Test changes the check does not flag

- `sr1.test.ts` "opened, updated, closed, reopened and merged": a closed step precedes the merged one, which is then
  saved as open. `api.test.ts` "a bounty state from its facts": the merged rows became open, closed and draft rows.
  `s8-completed.test.ts`: the chip of a payment without a provider is Paid.
- Rows inserted by hand no longer name `merged_at`, and merged ones are saved as open: `s8-board-page`, `s8-completed`,
  `s10-merge`, `td1`, `pf52-pay-on-merge`, and `website-answer.ts`, whose `pullRow` takes only
  open or closed.
- Tests of an older database add the `merged_at` column it had (`s10-merge`) or run `lb1.sql` and `lb1-after.sql`
  (`cr1-migration`). `pf28` uses the poster's own pull requests, whose merge is the change that is saved. `pf61` names
  its pull request by number. `pages-landing-and-your-page` and `pages-cant-load` answer with `solver`.
- `ac1` no longer reads `notAccepted`. `surface.ts` no longer derives its values, and `SURFACE.txt` is rewritten for
  `box-bounty/status@12`.

## Method

- Read `poteto-mode`'s SKILL.md. No principle skill was read, so none is named as changing a decision.
