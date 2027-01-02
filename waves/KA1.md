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
