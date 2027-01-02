# KA1: once a solution is accepted the bounty stays on the website

Base: `70204b2e` (`shouteck/gone-bounties`, GN1) · Branch: `shouteck/kept-after-accept`

## What changed

- **The rule (owner, 2 January 2027).** Before a solution is accepted, a bounty whose issue is deleted or whose project
  goes private leaves the website, as before. Once one is accepted, or a payment was made or is being made (`KEPT` in
  `store.ts`), it never leaves: owed, being paid, paid and disputed stay in their state. Before, one that was owed was
  kept on the two people's pages only, and one that was paid was removed.
- **Its page** then shows the reward, the poster, the solver, the accepted pull request's number and the payment. Its
  title, task and project are emptied in the store, as they already were for one that was owed, so none of them can be
  shown. It has no link to GitHub and is in no list. `/bounties/<id>.json`, `get_bounty` and `/api/bounties/<id>` answer
  with `gone: true`, and `PUT …/acceptance` answers what stands.
- **Automatic payment goes on** for such a bounty, with the same checks and the same single charge. Before, it stopped.
  The Stripe and PayPal pages return to the bounty's page again.
- **Your page** lists a paid or disputed one too, for the poster and the solver.
- **A solver's `status`** says the payment first, then why: `<id> accepted, you earned $5 from @<poster>. Its project is
  private or was deleted`. Without the work folder it says the same to the solver who is paid. `take` refuses
  `bounty-not-open` and says why; `submit` already did.
- **The poster's `status`** says what is owed or paid, and `Omakase Box: its page shows only the payment, because the
  project is private · <page>`. In `--json` the `board` has `gone: true`, and `projectPrivate: true` when it is.
- **The Privacy page and BD1** say what is kept.

## Known limits

- One that is owed today and was hidden before this change gets its page back, and the daily pass puts it back in line
  for automatic payment, when its poster has that on and it is otherwise due.
- A paid bounty is no longer asked about on GitHub one by one. One whose issue alone is deleted keeps its texts until the
  tool tells of a change. A project gone private is noticed for all its bounties within about an hour, as before.
- A paid bounty removed before this change is not brought back. Its payment records are still there.
- The Completed list leaves such a bounty out: a row there is a title and a project.

## Changed expectations
- account.test.ts::a private repository: the payment answer is gone, and the payee's answer is kept but not shown — the payment answer stays once a solution is accepted; the test now checks that it names no method and nothing of the repository
- payments.test.ts::a private repository: nothing of it is shown, and the record is kept for its return — the page of a paid bounty stays; the test now checks that it shows the payment and nothing of the repository
- pc1.test.ts::a paid bounty that returns reads Paid once its pull request is read again — its row and pull request are kept, so its picture reads Paid at once
- pf63.test.ts::a paid bounty taken off the board and put back is still paid — a paid bounty keeps its row, without its texts, instead of leaving
- pf63.test.ts::a repository gone private leaves nothing of its rewards, keeps its payment record and shows neither: %s — a paid bounty keeps its page with the reward and the payment; the test now checks that nothing of the repository is in it
- pf74.test.ts::%s: kept without any text, and on the two people's pages only — its own page is public too now; what the test checks is unchanged
- pf74.test.ts::no public address shows its id or its people — its own page shows the people and the payment; every list and every word of the project stay out
- pf74.test.ts::never charged automatically while gone, and the owner pays it from their page — automatic payment goes on (owner, 2 January 2027); the test checks one charge
- pf74.test.ts::a claim the owner asked for is not sent again for a bounty that is gone — the owner's payment is finished, once
- pf74.test.ts::the solver says they were paid: what is left of the row goes — a paid bounty stays, as paid
- pf74.test.ts::the Stripe page returns to Your page — the bounty has a page again, so it returns there
- pf74.test.ts::once the gone one is paid it is not in the list; the other one still is, once — it is in the list as paid
- td1.test.ts::a paid bounty is not asked about; after the changed call, because %s, it ends as before — with its issue deleted it stays, as paid
