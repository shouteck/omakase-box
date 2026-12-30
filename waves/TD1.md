# TD1: the minute run reads a to-do list, and a payment starts right after the accept

Milestone: launch · Base: `78c6c1c0` (`origin/master`) · Branch: `wave/TD1`
Horizon: short

Who is paid, how much and under which conditions stays as it was, with one ordered difference below. What changes is how
the minute run finds its work, and that a payment due after an accept starts at once.

## What changed

- One table, `to_do` (bounty, `pay` / `read` / `refund`, time). A line says only "look at this bounty at this time":
  every check, the claim on the payment row, the question to Stripe and the idempotency key are as before, and a line too
  many is harmless. `to-do.ts` holds it.
- A `pay` line is written in the same transaction as the fact that makes a payment due. It goes when the payment is
  recorded, a person must act, or only another write can change the answer; otherwise it moves ahead. A run takes a line
  with one conditional write, and changes it afterwards only while it is as it was taken.
- After the accepted call records an acceptance it answers, then runs the minute run's payment code for that one bounty.
- `read` lines replace the search for due bounties: a minute while open with nothing accepted; an hour while accepted or
  merged and unpaid; a day for 30 days while closed with nothing; none once settled. A change on the issue puts the line
  first. After a full search that completed, each held bounty it did not return is read once.
- `refund` lines replace the random pick of a paid PayPal payment: once a day from a day after the payment, for 180 days,
  at most one a run.
- Once a day the run adds every missing line, under the same conditions, and removes none.
- Automatic payment applies when everything was in place as the solution was accepted or merged. A solution accepted
  above the maximum of that time is treated like a merged one: raising the maximum does not charge it, and it stays owed
  for the poster to pay.
- An accept made before its poster last raised their maximum is not paid by itself either, also when the website reads it
  only after the raise: it stays owed for the poster to pay with one click. A raise writes its time (meta
  `maximum_raised/<id of the owner>`), and recording an earlier accept marks the bounty in the same batch. Neither the
  amount nor the old maximum is compared, so an accept within the old maximum, in the minute of a raise, is left to one
  click too. Merges are handled by the next change.
- `migrations/pf78.sql` creates the table and the indexes the minute run's other questions use. It goes on before the
  deploy and older code is unaffected by it.

The full search's one statement for what it did not return reads the bounties table: it runs every 15 minutes, and an
index on `seen_at` would add a row written for every issue at every full search. The rule 7 test allows it by name.

The sandbox run script and the board rehearsal, which have the board read at once, bring the `read` lines forward.

Records: CONTRACTS.md restates BD3 and adds BD4 (an acceptance is never saved without its line) and BD5 (one charge),
each with a guard break. BOUNTY.md, the board's README and DEPLOY.md follow.

## Behaviour that differs

- A closed bounty with nothing accepted or merged is read daily, and not after 30 days.
- A refund made on a PayPal account that sends the board no event is read within a day.
- A full search completes, and finds what it no longer returns, while its pages fit the run's GitHub reads (six, of 100
  issues each).

## Changed expectations

- ac1.test.ts::is read hourly, paid or not; one with nothing accepted and nothing paid is read every minute — renamed to "is read hourly until it is paid; …": a paid bounty is settled and has no read line
- ac1.test.ts::a merged one nobody accepted is read every minute until it is paid, and again when the payment is taken back — paid reads no further line instead of hourly; the taken-back payment is made through the real refund write, which puts the line back
- accept.test.ts::told of an accept: recorded before the call ends, no payment started, and the comment deleted right after changes nothing — renamed to "…, the payment started, …": the accepted call now starts the payment, so one payment row exists when it answers
- fx2-refunds.test.ts::a disputed capture that reads refunded on the minute's look is a refund — renamed to "…the day's look…": a paid capture is read once a day

Changed test setup, with the same expectations:

- accept.test.ts: "accept on an issue already closed with nothing accepted…" and refresh.test.ts "leaves a closed bounty alone until its longer wait…" move the clock a day, the pace of such a bounty. "refunded, and the solver says they were paid…" withdraws through the route, not by SQL.
- charge.test.ts: the two "lost row" tests run the daily pass after removing rows by SQL; the tests that replace a card save it through the route.
- pf52-pay-on-merge.test.ts: two tests run the daily pass after writing rows by hand.
- paypal.test.ts: "a refund made on the solver's own account…" moves a day between looks.
- s10-merge.test.ts: "pushed by hand, then accepted…" dates the comment at the test clock, so the issue's updated_at moves with it; the old-columns test applies pf78 first.
- pf52-migration.test.ts: its setup applies pf78. pf75-backup.test.ts: a table taken out of the schema takes its indexes with it.
- stripe-standin.ts: the saved session's card can be set. standin.ts: an issue can be without the label.

Added: accept.test.ts, five tests for the maximum; td1.test.ts.

## Done when

- a. Type check, lint and build pass.
- b. `td1.test.ts` and the changed test files pass.
- c. `node scripts/test-edit-gate.mjs --wave TD1 --base origin/master` exits 0.
- d. The push run is green, and one full run (`run=full`) on the final commit is green on every job.

## Method

pstack feature playbook.
