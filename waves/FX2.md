# FX2 wave: an unfinished pay page, and refunds and disputes

Station: platform (with the payment line of the tool, `packages/box-bounty`). Branch
`shouteck/fx2-unfinished-pay-refunds` from master d8f34532. architect skipped: the brief fixes the design.

## Part 1. A pay page holds a bounty only while it can still be paid

- `freePage(env, id, now)` (`src/free-page.ts`) answers `paid`, `free` or `held`, and is the one place that frees a row.
  Freeing is one statement that matches the row's `state`, `at` and `payment_intent` as read.
- The solver's "I got paid" asks it first. The minute run asks it for at most one Stripe page and one PayPal order a run,
  the one waiting longest, only `owner-paying`. `meta page_looked/<id>` moves a row looked at to the back.
- A freed row is `looked`, or `declined` when it carries a card that was refused; `claimPage` keeps that card.
- After a free, or once a Stripe page is closed, the next page or order is asked for under a key of its own
  (`meta page_freed/<id>`).

Readers of `payment_method` on an `owner-paying` row: `decide` answers before comparing it; `decisionOf`,
`reconcileCharge` and `claimCharge` compare it only on a `charging` row; `needOf` answers `confirm` before the declined
check; `replacementPays` is asked only of a declined need; the saved-card click does not read it; the run's due list
leaves `owner-paying` out; `loadPayments` does not select it.

## Part 2. A full refund undoes the payment; a dispute holds it

- `paymentStands(env, intent, account)` reads a Stripe payment with its latest charge, and its disputes when the charge
  says disputed. The searches (`lookFirst`, `paymentsSince`, `namedPayment`) and the webhook go by it.
- `recordRefund` is one batch for both providers: the row goes to `refunded` with its payment, account and card cleared,
  `meta merge_payment_off/<id>` becomes `refunded/<payment id>/<ISO time>`, and the old receipt is deleted.
- A search that passes over a refunded payment the row never held sets the same marker (not over one already recorded).
- A `checkout.session.completed` or `payment_intent.succeeded` message is followed by the same read, so a refund told
  first still counts. Stripe not answering: the webhook answers 503 and Stripe sends the message again.
- Every key that makes a new payment or page ends with the refunded payment's id from the marker; without one the keys
  are unchanged.
- A refunded bounty keeps its acceptance and is owed to the same solver, unless another solution is accepted, which
  replaces the row (FX3).
- A refunded bounty reads as `owed` with `refunded: true`; `disputed` is a payment state of its own.
- PayPal: a refund as before; `CUSTOMER.DISPUTE.CREATED` moves a `paid` row; `CUSTOMER.DISPUTE.RESOLVED` reads the
  capture and the outcome and moves a `disputed` row: refunded or reversed is a refund; `NONE` (a newer dispute on the
  same payment) leaves it disputed; the buyer's favour is a refund unless the capture reads `PARTIALLY_REFUNDED`; any
  other outcome is paid.
- After the saved card or the run records a payment, the same read follows, so a payment returned before its answer
  arrived is recorded as refunded.
- The tool: `PAYMENT_STATES` has `disputed`; `says-not-received`, which nothing writes, is gone from the status read,
  so `status` is `box-bounty/status@8`.
- DEPLOY.md lists the two new events (`charge.dispute.closed`, `CUSTOMER.DISPUTE.RESOLVED`) and, for a restricted key,
  Read on Charges and Disputes.

Readers of the marker's value: `loadPayments` (`refunded/%`), `afterRefund` (the key ending, and no automatic charge),
`passedRefund` (never over a refund). `DUE_CONDITIONS` and `payingIds` read only that it exists. `checks/pf76.sql`
prints it. Nothing deletes it: every writer is `INSERT OR IGNORE` except the two above, and no statement removes a
`merge_payment_off/` key.

`accept.ts` of either side is left as it is (FX3). `docs/box-v4/register.json` lists the new file, `free-page.ts`.

## Names checked in the providers' documentation

- Stripe: [charge](https://docs.stripe.com/api/charges/object) `amount`, `amount_refunded`, `disputed`;
  [payment intent](https://docs.stripe.com/api/payment_intents/object) `latest_charge`;
  [dispute](https://docs.stripe.com/api/disputes/object) `status`, `amount`;
  [dispute list](https://docs.stripe.com/api/disputes/list) `payment_intent`;
  [events](https://docs.stripe.com/api/events/types) `charge.refunded`, `charge.dispute.created`,
  `charge.dispute.closed`; [permissions](https://docs.stripe.com/keys/permissions-reference) `dispute_read`,
  `charge_read`.
- PayPal: [events](https://developer.paypal.com/api/rest/webhooks/event-names/);
  [outcome codes](https://developer.paypal.com/api/customer-disputes/v1/definitions/dispute_outcome_code)
  (`RESOLVED_BUYER_FAVOUR`, and its deprecated spelling `ACCEPTED`);
  [disputed transactions](https://developer.paypal.com/api/customer-disputes/v1/definitions/transaction_info)
  `seller_transaction_id`; [capture status](https://developer.paypal.com/api/payments/v2/definitions/capture_status).

## Changed expectations

- bt19.test.ts::reads the whole journey as one document that agrees with the text view — allowed, a pull request seen — the status document is version 8, because a value left one closed field and one joined it.
- bt99.test.ts::the values lines are derived, including the open stage list and the one closed source list — the derived lines name status version 8.

Other edits to existing tests, none of which removes a check:

- `tests/box/bounty/SURFACE.txt` and `surface.ts`: the record of the tool's output, at `status@8`.
- `bt105.test.ts`: one more row, a payment in dispute refuses.
- `pf26.test.ts`: the `says-not-received` row (no longer a state the tool reads) gives way to a disputed one.
- `pf5.test.ts`: the `says-not-received` row is replaced by "refunded, so owed again", and a new test reads the disputed line.
- `pf64.test.ts`: a refunded charge now reads as owed, or as paid once recorded by hand, and a disputed one prints its
  own line, where both used to print "See"; the `says-not-received` row is gone.
- `s8-completed.test.ts`: the chip of a disputed bounty is the grey "Disputed".
- `charge.test.ts`: the stand-in is told to refund or dispute before the message is sent, since the board now reads it.
- `stripe-standin.ts`: refunds, disputes and the latest charge; an expire refuses a completed page and a cancel refuses a
  succeeded payment, as Stripe does.

New: `tests/platform/fx2-pages.test.ts` and `fx2-refunds.test.ts`.

## Result

Local: typecheck, lint of the platform, both builds and the surface check green. The platform's test files were run three
at a time, and the tool's tests that touch status, payment lines and the surface. The full runs are on the pull request.

Screenshots at 1280 and 390, light, were taken from the built site on stand-ins and are not in the repository.
