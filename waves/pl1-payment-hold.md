# PL1: a payment holds a bounty only while money may be moving

Base: `46268331` (`origin/master`) · Branch: `wave/pl1-payment-hold`

## What changed

- The claim on a bounty (`charging`) stays: one run or click works on one bounty at a time. `charges.unsent` holds the
  claim's own time while Stripe has been asked for no payment. It is cleared right before `POST /v1/payment_intents`, by
  the claim as it is, and nowhere else. Any other value, or none, counts as asked for.
- No usable answer from Stripe before that: the claim ends as `not-sent` ("Stripe could not be reached. Nothing was
  charged."). The reward is owed, every way to pay is open, and the run tries again after five minutes.
- A 401, a 403 that is not `account_invalid`, or a 429 that is not `lock_timeout` on the payment request itself turns it
  away before Stripe runs it, so it ends the claim the same way, unless an earlier attempt of the claim asked.
- Once asked, the bounty stays held until Stripe's records say what happened. A click or the run's pay line that takes
  such a claim over keeps it held when the card is refused at the copy; the look that reads the payment list may end it.
- A claim left before the request by a run that stopped is ended by the next run once it is stale.
- What a claim finds, other than a payment, is saved only while the row is still that claim.
- A page or order that comes back is recorded, and its address given out, only on the row it was asked for.
- The minute run frees a row with no page or order after two minutes, for Stripe and PayPal alike.

`migrations/pf80.sql` adds the column and runs before the deploy. It updates no row: an empty value counts as asked for,
so claims held at that moment, or made by code without the column, stay held until Stripe's records settle them.

## Changed expectations

- charge.test.ts::`${trouble}: says nothing about the card, and the next look pays once` — in the rate limit case the request is turned away before Stripe runs it, so the claim ends as not-sent; the 409 case still holds it
- charge.test.ts::%s does not blame the solver, and is tried again once the key is right — a refused key turns every call away, so the claim ends as not-sent and the run tries again after five minutes

Changed test setup, with the same expectations:

- fx2-refunds.test.ts "a charge that stops halfway after a refund…": the test takes the claim by hand and then adds the
  payment, so it also clears `unsent`, as is done right before the payment is asked for.
- fx2-refunds.test.ts "also when the refund is first seen by the search…": the unfinished claim is made with a 409, which
  holds it, in place of a 429, which now ends it.
- pf52-migration.test.ts, s10-merge.test.ts (the board before pf76.sql) and oa1.test.ts (the board before pf79.sql): the
  older database is given `pf80.sql`, which runs before a deploy.
- The Stripe and PayPal stand-ins take a `fault` hook that answers or drops a call, or waits.

## Tests

`tests/platform/pl1.test.ts`: groups a to f, g (in "a claim left behind…"), h and i, and the pages.

## Done when

- One full run on the branch (`gh workflow run verify.yml --ref wave/pl1-payment-hold -f run=full`), all jobs passing.
