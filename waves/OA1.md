# OA1: only `accept` makes a solver owed

Milestone: launch · Base: `cafe3592` (`origin/master`) · Branch: `shouteck/oa1-accept-only-owes`
Horizon: short

The deal comes only from explicit acts: post, accept, pay, "I got paid". Merging, on GitHub or with Git, is the poster's
own work with the code and says nothing about the deal. Owed means an accept is recorded, in the tool, the website, the
payments and the texts.

## What changed

- One rule (`box-bounty/decisions.ts`): the answer is `accepted` or `none`. An accept names a pull request into the
  bounty's branch that is not the poster's own, and the first that stands, stands. After a full refund a later accept
  naming another solution replaces it.
- Tool: accept works on an open solution and on a merged one. `status` lists a merged, unaccepted solution like any
  other that waits, says it is merged, and offers accept. `close` with nothing accepted treats it like an open one. A
  solver reads "merged, not accepted yet". `status` is `box-bounty/status@9` and a refusal `box-bounty/refusal@2`.
- Website: owed, completed, taken, the open list, the payment pages, the public calls and the to-do list go by the
  recorded acceptance. There is no choice between merged solutions.
- Payments: the time compared with the switch, the solver's Stripe connection and the maximum is `accepted_at`. The
  claim statement requires that the recorded acceptance still names the pull request being paid. The provider is still
  asked for an earlier payment before every new charge or pay page. A recorded payment or "I got paid" still names its
  solver with no acceptance recorded.
- Database: `pull_requests.pushed` is not written or read. `migrations/pf79.sql` drops it and runs after the deploy.
- Texts say only an accept makes a solver owed. The website is deployed before the tool is published.

`tests/box/bounty/SURFACE.txt`: the line `refusal merged-unchosen` carries no document version, so it was taken out by
hand before `node scripts/surface.mjs --write` recorded the move to `status@9` and `refusal@2`. `surface.ts` names the
new versions.

## Changed expectations

- bt105.test.ts::a payment in dispute: nothing is accepted — a payment in dispute with no recorded acceptance does not refuse an accept; the recorded case is still refused
- bt105.test.ts::a refunded record: another solution may be accepted, unless the recorded one is merged — replaced by "…, also when the recorded one is merged": merging does not protect a refunded acceptance
- bt114.test.ts::the first line states the reward and links the bounty; the sections keep their names — the issue text says a solver is owed once a solution is accepted
- bt116.test.ts::a head pushed by hand is still named after the default branch has it — a merged solution waits for the accept, so the expected state is "merged, not accepted"; status lists it as "#1 by solver, merged"
- bt116.test.ts::one solution merged as a %s, nothing accepted: status says accepted, writes nothing, and look explains the branch tip — replaced by "…status says merged and offers accept": a merged solution waits for the accept, so the expected state is "merged, not accepted"
- bt116.test.ts::accept of another pull request is refused already-accepted naming the merged one, the solver is owed — replaced by "another pull request can be accepted over a merged one"
- bt116.test.ts::two merged, none accepted: status names both with the accept command, close refuses, and accept of one settles it for that one only — replaced by "two merged, none accepted: status names both…": close no longer refuses, which bt119 and bt117-merged cover
- bt116.test.ts::close after a merge on GitHub ends the bounty as accepted: one accept comment, the issue closed, never Rejected — replaced by "close after a merge on GitHub accepts nothing…"
- bt116.test.ts::the bounty branch merged into main after the solution landed: the solution is still owed — replaced by "…the solution is still named, to accept"
- bt116.test.ts::GitHub fails at close and answers at the retry: close refuses with nothing written, then a merged solution ends accepted with no Rejected comment — replaced by "…then ends with nothing accepted and no Rejected comment"
- bt116.test.ts::a solution pushed by hand onto the bounty branch may be merged: status names it, accept chooses it, and close ends it accepted, never Rejected — replaced by "…is merged like any other": a push by hand is merged like any other way; there is no separate state, note or column for it
- bt117-solve2.test.ts::closed on GitHub, merged into the bounty branch with no comment, the website not yet knowing: "#<n> was accepted" — replaced by "…closed, nothing accepted": a merge accepts nothing
- bt117-solve2.test.ts::merged into the bounty branch with nothing read as paid: "accepted; the website has not read it yet" once the website says nothing-owed — replaced by "…merged into the bounty branch and not accepted": the solver reads "merged, not accepted yet"
- bt119.test.ts::merged on GitHub as a %s counts with no accept comment, and close settles it — replaced by "…counts only once accepted, and close then settles it"
- bt119.test.ts::a hand push does not count and does not block close; it can be accepted after closing — renamed to "a hand push is not accepted by itself…"; the expectations are the same
- bt119.test.ts::one pushed by hand cannot be accepted over a real merge — replaced by "one pushed by hand can be accepted although another was merged on GitHub"
- bt119.test.ts::two merged solutions and none accepted: close refuses — replaced by "…close ends the bounty with nothing accepted": the merged-unchosen refusal does not exist
- bt18.test.ts::5. --json is an ordinary option on every command (BT61 retired json-not-supported); a run with no command takes none — the refusal document is box-bounty/refusal@2: a refusal name went
- bt19.test.ts::reads the whole journey as one document that agrees with the text view — allowed, a pull request seen — the status document is box-bounty/status@9: a value of notAccepted state and of board payment went
- bt40.test.ts::guard: every BountyRefused/invalid message argument contains literal `next: ` — the merge refusals of accept and close went, so the walker counts 144 sites
- bt43.test.ts::enumerates the renderer's callers — the look block and the account names — status prints the account of a merged, not accepted line through solverAccount, one more renderer caller
- bt57.test.ts::7. a hostile board address leaves the link out: no link line, none of its characters — the pull request body says "If this is accepted, @x is owed the $N."
- bt61-journey.test.ts::--help is a document of its lines, a typo is a refusal document, --remove is a document — the refusal document is box-bounty/refusal@2: a refusal name went
- bt61.test.ts::2. one refusal per command: one document, standard error empty, the exit code unchanged — the refusal document is box-bounty/refusal@2: a refusal name went
- bt61.test.ts::3. a usage error under --json is the same document, refused "usage", exit 2, with the usage lines — the refusal document is box-bounty/refusal@2: a refusal name went
- bt62.test.ts::the static surface is not empty: the walkers found the table, the codes and the refusals — the merged-unchosen refusal of close went: 79 refusal names
- bt99.test.ts::the values lines are derived, including the open stage list and the one closed source list — status@9, and notAccepted state is only "merged"
- fx1.test.ts::a merged solution nobody accepted counts as one — renamed to "…counts as one that waits, not as accepted": post again is refused as for any waiting solution
- pf26.test.ts::follows the attempt to merged: the bounty branch reaching the attempt's head is a merge — a merged solution waits for the accept, so the expected state is "merged, not accepted" on the solver side
- accept.test.ts::merge A then accept B pays A only — replaced by a case where the accepted B alone is paid: a merge of A plays no part
- accept.test.ts::a merged solution and no record: the comments are read again right before the charge — replaced by "a merged solution with no accept is not charged"
- accept.test.ts::another solution merged earlier, not read yet: the accept is ignored, as by the module — replaced by a case where the accept stands although another solution merged earlier
- accept.test.ts::one merge and no acceptance stays merged — replaced by "one merge and no acceptance is not accepted"
- accept.test.ts::a merged A with an open B: only A — renamed: a merged, unaccepted solution is listed beside the open ones
- accept.test.ts::two merged, none accepted, and an open C: the two — renamed: a merged, unaccepted solution is listed beside the open ones
- account.test.ts::every bounty GitHub says I opened, each in the stage its facts put it; a repository gone private leaves with its bounties — a merge gives no due stage; the label of an automatic payment is "Stripe, automatic" or "PayPal, automatic"
- account.test.ts::how a payment went decides the stage: a declined card is due, in red; pay on merge and one click are paid, each by name — a merge gives no due stage; the label of an automatic payment is "Stripe, automatic" or "PayPal, automatic"
- account.test.ts::nobody merged names nobody — renamed to "no solver names nobody"
- account.test.ts::more than one merged: public methods only, for each author, even to the owner, with the next step for one with none — replaced by "two merged, none accepted: no solver is named and no method is shown"
- charge.test.ts::each answer has its own opposite: charging is coming, a declined card is declined, a declined card replaced is not — nothing is owed without a recorded acceptance, so the case records one or expects nothing owed; the "choose" state does not exist
- charge.test.ts::when two solutions landed: the owner decides — replaced by "two landed and none accepted": nothing is owed and no choice is offered
- charge.test.ts::two that landed offer nothing: the owner chooses by hand — replaced by "two landed and none accepted": nothing is owed and no choice is offered
- charge.test.ts::a stranger, and a solver when two are owed, cannot record it — renamed to "…when nothing is owed…": two merged solutions make nobody owed
- decisions.test.ts::%s — the rule table covers accepted and none only, and adds every combination of merged, own and accepted pull requests through the module, the tool and the website
- fx2-refunds.test.ts::a charge that stops halfway after a refund is reconciled to the new payment, never the old one — the claim is made for an accepted pull request, read by accepted_at
- llms.test.ts::names the no-CLI path; the payment rules are tested where they are made — llms.txt says an accepted solution earns the reward
- pages-board-and-pay.test.ts::the payment window opens from the card, Your page and #pay; closing records nothing; whom first when two merged — renamed without "whom first when two merged": there is no choice between merged solutions, so the window, row or words it showed do not exist
- pages-board-and-pay.test.ts::a solution pushed by hand: the list says so, the poster and that solver read why, and Your page names the one to accept — replaced by "a merged solution that is not accepted: Your page names it to the poster, and nothing is owed": a push by hand is merged like any other way; there is no separate state, note or column for it
- pages-paycard.test.ts::no solver chosen: the first line is the title and the second Choose who to pay, never a row named Choose — there is no choice between merged solutions, so the window, row or words it showed do not exist
- pages-s12-pay-window.test.ts::accept first: on a by-hand tab, and with no tab at all — there is no "accept it first" row in the pay window
- pages-s12-pay-window.test.ts::choosing: Who gets the $5?, one row each, and Back after choosing — there is no choice between merged solutions, so the window, row or words it showed do not exist
- pages-site-and-security.test.ts::your bounties: the stages choose the list, every row has the same shape, and only the owner's own bounties are there — two merged, none accepted, is under Solutions in and not under Payment due
- payments.test.ts::a merged rewarded bounty, nothing recorded: owed, since the merge — the owed cases are by accept; a merged solution waits for the accept, so the expected state is "merged, not accepted", and the pushed-by-hand notes and owner-decides answers do not exist
- payments.test.ts::marked merged but %s: nothing is owed — the owed cases are by accept; a merged solution waits for the accept, so the expected state is "merged, not accepted", and the pushed-by-hand notes and owner-decides answers do not exist
- payments.test.ts::pushed by hand: the answer names the lowest number and says what would make it owed — the owed cases are by accept; a merged solution waits for the accept, so the expected state is "merged, not accepted", and the pushed-by-hand notes and owner-decides answers do not exist
- payments.test.ts::the poster's own pull request pushed by hand is not named — the owed cases are by accept; a merged solution waits for the accept, so the expected state is "merged, not accepted", and the pushed-by-hand notes and owner-decides answers do not exist
- payments.test.ts::pushed by hand, then accepted: owed to that solver — the owed cases are by accept; a merged solution waits for the accept, so the expected state is "merged, not accepted", and the pushed-by-hand notes and owner-decides answers do not exist
- payments.test.ts::a paid bounty whose pull request was pushed by hand still reads as paid to that solver — renamed or restated: a recorded payment reads as paid however its pull request was merged
- payments.test.ts::two merged: the owner decides; owed to nobody by name — the owed cases are by accept; a merged solution waits for the accept, so the expected state is "merged, not accepted", and the pushed-by-hand notes and owner-decides answers do not exist
- payments.test.ts::two merged: a click naming one settles it for them; one naming anyone else changes nothing — the owed cases are by accept; a merged solution waits for the accept, so the expected state is "merged, not accepted", and the pushed-by-hand notes and owner-decides answers do not exist
- payments.test.ts::no merge: nothing owed, even with a paid record — the owed cases are by accept; a merged solution waits for the accept, so the expected state is "merged, not accepted", and the pushed-by-hand notes and owner-decides answers do not exist
- payments.test.ts::%s: a merge commit that is not the head is owed, from the list alone — the owed cases are by accept; a merged solution waits for the accept, so the expected state is "merged, not accepted", and the pushed-by-hand notes and owner-decides answers do not exist
- payments.test.ts::%s: not owed — the owed cases are by accept; a merged solution waits for the accept, so the expected state is "merged, not accepted", and the pushed-by-hand notes and owner-decides answers do not exist
- payments.test.ts::open, then merged: nothing is stated while open — the owed cases are by accept; a merged solution waits for the accept, so the expected state is "merged, not accepted", and the pushed-by-hand notes and owner-decides answers do not exist
- payments.test.ts::seen open, then pushed by hand: nothing owed; merged on GitHub: owed — the owed cases are by accept; a merged solution waits for the accept, so the expected state is "merged, not accepted", and the pushed-by-hand notes and owner-decides answers do not exist
- payments.test.ts::two merged: nobody named until a payment record names one; then only that solver can answer — the owed cases are by accept; a merged solution waits for the accept, so the expected state is "merged, not accepted", and the pushed-by-hand notes and owner-decides answers do not exist
- pf52-migration.test.ts::$name — pull_requests.pushed is not written
- pf52-pay-on-merge.test.ts::does not charge: %s — nothing is owed without a recorded acceptance, so the case records one or expects nothing owed; two merged solutions leave no charge row
- pf52-pay-on-merge.test.ts::refuses the renamed poster by numeric id across payment paths — nothing is owed without a recorded acceptance, so the case records one or expects nothing owed; two merged solutions leave no charge row
- pf52-pf61.test.ts::keeps numeric ownership in the empty-payment fallback, with no name-based fallback — the payment facts name solvers from acceptances, not from merges
- pf66.test.ts::GitHub not answering is not a yes: the charge waits, and goes once GitHub answers — replaced by "a recorded accept is the owner's word…": no comment is read for a recorded accept
- pf66.test.ts::choosing another merged author closes the first one's page — there is no choosing between merged authors; paypal.test.ts still covers a page that could not be closed
- pf66.test.ts::an old page that cannot be closed stops the new one — there is no choosing between merged authors; paypal.test.ts still covers a page that could not be closed
- refresh.test.ts::shows two pull requests on the bounty branch, one merged, with their states and no solver title — a merged, unaccepted solution leaves the bounty solutions-waiting
- s10-merge.test.ts::the function and its SQL twin read the same rows the same way — the SQL form of the merge count does not exist
- s10-merge.test.ts::for one and two merged pull requests, the page, the charge and the query agree — rewritten for the accept: the page, the charge and the query agree on the recorded acceptance, and times are compared with accepted_at
- s10-merge.test.ts::a merge dated before the poster turned automatic payment on is never charged — rewritten for the accept: the page, the charge and the query agree on the recorded acceptance, and times are compared with accepted_at
- s10-merge.test.ts::a merge into the bounty branch is paid once, from the list alone — rewritten for the accept: the page, the charge and the query agree on the recorded acceptance, and times are compared with accepted_at
- s10-merge.test.ts::a second real merge after the payment changes nothing about it — rewritten for the accept: the page, the charge and the query agree on the recorded acceptance, and times are compared with accepted_at
- s10-merge.test.ts::pushed by hand: nothing is charged or owed, and the answer, the list, the page and the feed say so — covered by oa1.test.ts "OA1 a" for a push by hand: a push by hand is merged like any other way; there is no separate state, note or column for it
- s10-merge.test.ts::with %s, a solver is not offered "I got paid" — rewritten: a solver of a merged, unaccepted solution is not owed; after an accept the debt is normal
- s10-merge.test.ts::by hand, several merged: accept first, then a normal debt the solver can confirm — rewritten: a solver of a merged, unaccepted solution is not owed; after an accept the debt is normal
- s8-completed.test.ts::lists exactly the completed bounties, and the open list is only the open one — a merged, unaccepted bounty is open and not completed, so counts, order and ages follow the acceptances
- s8-completed.test.ts::sorts by reward on request, newest first within a reward — a merged, unaccepted bounty is open and not completed, so counts, order and ages follow the acceptances
- s8-completed.test.ts::says when each completed bounty completed, and the age in days — a merged, unaccepted bounty is open and not completed, so counts, order and ages follow the acceptances
- s8-completed.test.ts::the chip on the list is the chip the bounty page gives the same bounty, for every completed bounty — a merged, unaccepted bounty is open and not completed, so counts, order and ages follow the acceptances
- s8-completed.test.ts::answers the search over titles, tasks and repositories, and counts the matches — a merged, unaccepted bounty is open and not completed, so counts, order and ages follow the acceptances
- s8-completed.test.ts::sorts newest by completion: the acceptance time, else the first merge that counts — replaced by a case sorting by the acceptance time
- s8-completed.test.ts::names the solver the payment facts name; none while the owner chooses between several — replaced by a case naming the accepted solver
- s8-completed.test.ts::a closed bounty is in neither list; a merge that does not count leaves it open; a withdrawn record is open — restated: a merge leaves a bounty open
- td1.test.ts::over every situation, against the conditions kept here — the to-do list goes by the acceptance only; the case that pays accepts first
- td1.test.ts::paid: no line; a payment taken back, by the solver or by Stripe, brings it back — the to-do list goes by the acceptance only; the case that pays accepts first

Changed test setup, with the same expectations: `accepting()` in tests/platform/support.ts adds the poster's accept
comment where a case pays a merged solution (bt108-stripe-version, charge, fx2-pages, fx2-refunds, pf74, s12-pay-server,
paypal, pay-saved, payment-history, pf52-pay-on-merge, pf59, pf66, pf63, pf68-off, first-seen-merged, pf52-migration);
rows written directly carry an acceptance and no `pushed` column. The sample data of the GitHub stand-in has accept
comments on its owed and paid bounties.

## Done when

- `node scripts/test-edit-gate.mjs --wave OA1 --base origin/master` exits 0.
- One full run on the branch (`gh workflow run verify.yml --ref <branch> -f run=full`), all jobs passing. The workflow
  gives this branch name no push run: it runs on a push only to `master`, `wave/**` and `devin/**`.

## Method

Feature playbook: the rule first, then the tool, the website and payments, the texts and the tests. Removal over
adaptation.
