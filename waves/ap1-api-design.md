# AP1: the website's calls follow established API design

Base: `8e0d1813` (`origin/master`) · Branch: `wave/ap1-api-design`

## What changed

- Addresses, methods, status codes and the form of errors. Rules, database, payments, checks, limits and the words on the
  pages and in the tool are as before. The rules and the table of addresses are in `docs/box-v4/API.md`.
- The tool: `PUT /api/bounties/<id>` (was `…/posted`), `PUT …/acceptance` (was `…/accepted`), `POST …/refresh` (was
  `…/changed`).
- The pages: `/api/board` and `/api/b/<id>` are `/api/bounties[/<id>]`; the three ways to pay are one
  `POST …/payment` with `method`; a receipt is put and deleted; the account calls are on `/api/me/stripe`, `/paypal`,
  `/card` and `/payment-settings`. The old addresses are gone.
- Errors are RFC 9457 `application/problem+json`, from one helper and one table (`src/problems.ts`). `/mcp` and the two
  webhooks keep their own form. A known address with another method is 405 with `Allow` (`src/routes.ts`).
- No address that Stripe, PayPal, GitHub or a cookie brings people back to is among those removed: they are
  `/auth/*/callback`, `/setup/*`, `/me/`, `/b/<id>/` and the webhooks.

## Known limits

- The published tool (0.4.3) calls none of the removed addresses. It reads `error` from a refused `/bounties.json`, so
  there it now says `Omakase Box answered 400` instead of the sentence.
- `GET …/payment` still reads a provider's page when the viewer has one open, as before.
- `PUT …/receipt` on a receipt already given changes nothing; before, it wrote the row again.
- `PUT /api/bounties/<id>` of a listed bounty answers 200 whatever issue the call names, as before.
- New sentences exist only where there was none: a refused method, an unknown way to pay, empty settings, and the
  answers that used to be 202 or 409 without a sentence.

## Changed expectations
- bt105.test.ts::accept tells the website the bounty and the comment and nothing else, and succeeds only once its record holds this solution — the new address, method or body
- bt105.test.ts::the website is told before the issue is closed, by accept; close tells it of no accept; with no website `recorded` is null — the new address, method or body
- dk1.test.ts::asks once with the reward, project and fingerprint, tells once, lists no issues and writes nothing under .git — the new address, method or body
- dk1.test.ts::told to wait, it tells again every 5 seconds until listed — the new address, method or body
- dk1.test.ts::a listed bounty is not undone when the first answers were lost — the new address, method or body
- dk1.test.ts::not listed within a minute: the issue is closed, the website told, the branch removed — the new address, method or body
- pf26.test.ts::each payment state reads from the board's public answer as its own line, from the solver's side; no board session is used — the new address, method or body
- pf5.test.ts::no command sends the website anything but reads, except the telling of a post, of an accept and of a change — the new address, method or body
- pf5.test.ts::T1 and T4 hold: reads write no ref, and send only identifiers — the new address, method or body
- sr1.test.ts::close: the same whatever the website answers to being told; with no website there, it refuses — the new address, method or body
- sr1.test.ts::submit: the same whatever the website answers to the call — the new address, method or body
- wp1.test.ts::once, with the repository and the issue and nothing else; listed, it prints what it printed — the new address, method or body
- bt108-live.test.ts::the live functions answer through the stand-ins: the board, the tool, a refresh that lists a new bounty — the new address, method or body; the new status code
- accept.test.ts::accepted above the maximum, then the maximum raised: not charged by itself, and one click still pays — the new address, method or body; the new status code
- accept.test.ts::refunded, and the solver says they were paid: nothing is replaced until that is withdrawn — the new address, method or body; the new status code
- accept.test.ts::told of an accept: recorded before the call ends, the payment started, and the comment deleted right after changes nothing — the new status code
- accept.test.ts::hundreds of other comments on the issue: the list is not asked for, the one named is read — the new status code
- accept.test.ts::an accept naming %s: 409, nothing recorded — the new status code; the problem+json form of an error, same sentence
- accept.test.ts::the same call twice at the same moment: one record, one charge — the new status code
- accept.test.ts::another solution merged earlier: the accept stands, as by the module — the new status code
- accept.test.ts::a pull request the website had not seen is read by the call — the new status code
- accept.test.ts::one call: one acceptance, naming the comment it was told of — the new status code
- accept.test.ts::refunded: another accepted after the refund takes its place through the call — the new status code
- accept.test.ts::GitHub not answering: 202, nothing is left for a run to finish, and the same call records it later — retitled for the new status, method or address ("GitHub not answering: 503"); the same case is checked
- accept.test.ts::one reading of a bounty in 5 seconds, and 20 readings a minute for the whole site: over that 202 with no GitHub request — retitled for the new status, method or address ("over that 429 with no GitHub request"); the same case is checked
- account.test.ts::the save route refuses a bad list whole, naming which, and keeps what was saved — the problem+json form of an error, same sentence
- account.test.ts::CSRF: %s is refused on every write, and nothing changes — the new address, method or body; the new status code
- account.test.ts::a private repository: the payment answer is gone, and the payee's answer is kept but not shown — the new address, method or body; the new status code
- account.test.ts::bad answers are refused by name — the new address, method or body; the new status code; a receipt is PUT or DELETE with no body, so the line sending `says: maybe` has no request left to send (ap1-addresses.test.ts tries both methods)
- api.test.ts::refuses %s by name, with a next step — the problem+json form of an error, same sentence
- api.test.ts::every non-GET is refused: the board is read-only — the new address, method or body; the new status code
- api.test.ts::a mistyped address gets the page wording with a next step — the problem+json form of an error, same sentence
- bounties-data.test.ts::refuses an automatic value that is not 1 by name, with a next step — the problem+json form of an error, same sentence
- bt108-stripe-version.test.ts::the pay page the owner opens asks the same way and names the version — the new address, method or body
- bt108-stripe-version.test.ts::the new account is created with the card merchant category 7372, the solver's GitHub page and the description; no name or email is sent — the new address, method or body; the new status code
- bt60.test.ts::10. every surface omits the $0 one: the board, its page, the feed and MCP — the new address, method or body; the new status code
- bt60.test.ts::11. a row stored at 5 and read again at 0 stays listed at 5 — the new address, method or body; the new status code
- charge.test.ts::a maximum that is not a whole number of dollars is refused, and nothing changes — the problem+json form of an error, same sentence
- charge.test.ts::on another person's setup: turning it on charges only your own bounties — the new address, method or body; the new status code
- charge.test.ts::a card asking to authenticate is never tried off-session again, and only the owner gets the page — the new address, method or body; the new status code
- charge.test.ts::Stripe down while the owner authenticates is a named answer, not a crash — the problem+json form of an error, same sentence
- charge.test.ts::without a key: nothing is called, and the page says it is not set up — the problem+json form of an error, same sentence
- charge.test.ts::signed out, or from another site: refused — the new address, method or body; the new status code
- charge.test.ts::another customer's session does not save a card — the new address, method or body; the new status code
- charge.test.ts::two that landed and none accepted offer nothing — the problem+json form of an error, same sentence
- charge.test.ts::the machine stays away once the owner has clicked, and the click waits for a charge in flight — the problem+json form of an error, same sentence
- charge.test.ts::no key: says not set up, opens nothing, and a payment recorded by hand still counts — the problem+json form of an error, same sentence
- charge.test.ts::Stripe down on the click is a named answer — the problem+json form of an error, same sentence
- charge.test.ts::the link is forgotten and the page reads not connected; another solver's link stays; signed out, nothing changes — the new address, method or body; the new status code
- charge.test.ts::a card replaced while a charge runs: the owner's click is refused until it finishes — the problem+json form of an error, same sentence
- charge.test.ts::403 on the owner's click refuses with the disconnect words, and ends automatic payment for the bounty — the new address, method or body; the problem+json form of an error, same sentence
- charge.test.ts::while a charge is running the answer is refused, and nothing is recorded — the problem+json form of an error, same sentence
- charge.test.ts::the run is in flight between the solver's check and the record: the record is refused, nothing recorded — the problem+json form of an error, same sentence
- dk1.test.ts::another poster or project is not affected, and a closed bounty does not count — the new address, method or body; the new status code
- dk1.test.ts::an edited task is found under its new text and not under its old — the new address, method or body; the new status code
- dk1.test.ts::two open bounties can become equal, by an edit or a reopening, and both are saved — the new address, method or body; the new status code
- dk1.test.ts::a value of the wrong shape is 400 — the new status code; the problem+json form of an error, same sentence
- dk1.test.ts::two tellings at once end the same way once the one told to wait asks again — the new status code
- dk1.test.ts::the refused issue leaves no row of its own, and is refused again — the new status code
- dk1.test.ts::the same bounty told twice is listed once — the new status code
- dk1.test.ts::is not cached, and POST there is any other POST to a read-only address — retitled for the new status, method or address ("is not cached, and another method there is refused"); the same case is checked
- dk1.test.ts::above the limit of 10 readings a minute the answer is 202 — retitled for the new status, method or address ("above the limit of 10 readings a minute the answer is 429"); the same case is checked
- fx2-pages.test.ts::a capture that is started and refused while the order is being freed keeps the row — the new status code; the problem+json form of an error, same sentence
- fx2-pages.test.ts::an approved order PayPal will not capture holds the bounty — the new status code; the problem+json form of an error, same sentence
- fx2-pages.test.ts::%s does not answer: nothing changes — the new status code; the problem+json form of an error, same sentence
- fx2-pages.test.ts::a page that is still being made holds the bounty for as long as a claim does, then is free — the new status code; the problem+json form of an error, same sentence
- fx2-pages.test.ts::%s: the poster opens a new page, not the one that was closed — the new address, method or body; the new status code
- fx2-pages.test.ts::the stopped payment is cancelled and the record stands; the card is not charged again, also after the answer is taken back — the new address, method or body; the new status code
- fx2-pages.test.ts::a stopped payment that cannot be cancelled holds the bounty — the new status code; the problem+json form of an error, same sentence
- fx2-refunds.test.ts::another solution accepted after the refund replaces the row: its solver is owed and a person pays; the website does not — the new address, method or body; the new status code
- fx2-refunds.test.ts::the next click never says paid; the one after it makes exactly one new payment — the new status code; the problem+json form of an error, same sentence
- fx2-refunds.test.ts::after the minute run has given the claim back, the next click still never says paid — the new status code; the problem+json form of an error, same sentence
- fx2-refunds.test.ts::a disputed payment the search finds stops the attempt — the new address, method or body; the new status code; the problem+json form of an error, same sentence
- fx2-refunds.test.ts::every way to pay says so and charges nothing, and "I got paid" changes nothing — the new address, method or body; the new status code; the problem+json form of an error, same sentence
- il1.test.ts::keeps a held bounty whose whole text is replaced, %s — the new address, method or body
- lb1.test.ts::merged, never accepted and the issue closed: closed on both Your pages, and an accept then makes the solver owed — the new address, method or body
- machine.test.ts::a mistyped or malformed id is a 404 that names the next step — the problem+json form of an error, same sentence
- oa1.test.ts::%s: open on the website, nothing owed, no pay line, no charge after many runs — the new address, method or body
- oa1.test.ts::a provider's payment still shows as paid to its solver, and nothing is charged again — the new address, method or body
- oa1.test.ts::the Stripe pay page — the new address, method or body; the new status code
- oa1.test.ts::the PayPal pay page — the new address, method or body; the new status code
- oa1.test.ts::the saved-card click records the payment it finds and charges nothing — the new address, method or body
- pages-landing-and-your-page.test.ts::4d(i): the card's "I got paid" opens one window: "Yes, I got paid" records it and the row reads Paid; Escape only closes — the new address, method or body
- pages-landing-and-your-page.test.ts::4d(i): disconnecting Stripe asks first, names what stops, and Keep changes nothing — the new address, method or body
- pages-s12-pay-window.test.ts::Pay $5 is sent once; everything is disabled and the row says On its way; paid closes the window — the new address, method or body
- pay-saved.test.ts::with Stripe not set up the click is refused and charges nothing — the new status code; the problem+json form of an error, same sentence
- pay-saved.test.ts::Stripe says the solver cannot receive: refused, and nothing is charged — the new status code; the problem+json form of an error, same sentence
- pay-saved.test.ts::the claim finds the bounty changed to something else: refused, and the page says so — the new address, method or body; the new status code
- pay-saved.test.ts::Stripe refusing the payment is refused, not declined, and charges nothing — the new status code; the problem+json form of an error, same sentence
- paypal.test.ts::keeps only the account ID, asks for the fewest details, and disconnecting removes it — the new address, method or body
- paypal.test.ts::another user's connection is not yours: each is keyed by the signed-in GitHub id — the new address, method or body; the new status code
- paypal.test.ts::an account PayPal refuses is named by the board, with none of PayPal's words — the problem+json form of an error, same sentence
- paypal.test.ts::no key: the pages say not set up, and nothing is called — the problem+json form of an error, same sentence
- paypal.test.ts::PayPal down is a named answer with no credential in it — the problem+json form of an error, same sentence
- paypal.test.ts::a Stripe page that cannot be closed stops PayPal's from opening — the problem+json form of an error, same sentence
- paypal.test.ts::Stripe's page drops an open order, which can then never be captured; one already approved is finished instead — the new address, method or body
- paypal.test.ts::an approved order wins over a later Stripe click — the new address, method or body
- pc1.test.ts::the solver says they were paid by hand, then takes it back — the new address, method or body; the new status code
- pc1.test.ts::in every state of a bounty — the new address, method or body; the new status code
- pc1.test.ts::a paid bounty that returns reads Paid once its pull request is read again — the new address, method or body; the new status code
- pc1.test.ts::makes the picture right after listing — the new status code
- pc1.test.ts::answers the same when the storage fails, and the line stays — the new status code
- pc1.test.ts::nothing is made and no line is taken; everything else works — the new address, method or body; the new status code
- pf28.test.ts::what is gone is removed by the next run — the new address, method or body; the new status code
- pf52-pay-on-merge.test.ts::ignores a stale ready event after newer disabled evidence from %s — the new address, method or body; the new status code
- pf52-pay-on-merge.test.ts::tracks Stripe ready transitions without advancing a continuing ready time: %s — the new address, method or body; the new status code
- pf52-pay-on-merge.test.ts::does not let an account snapshot started before a disabled event overwrite that event — the new address, method or body; the new status code
- pf52-pay-on-merge.test.ts::%s: the words stay while they cannot be paid; then the payment is the poster's to make, and one click pays it once — the new address, method or body; the new status code
- pf59.test.ts::a maximum that is not whole dollars from 1 to 100000 saves nothing: %s — the new status code; the problem+json form of an error, same sentence
- pf59.test.ts::turned off, nothing is paid; turned on again, what merged meanwhile stays with the owner — the new address, method or body
- pf59.test.ts::a raised maximum covers later merges only; one already refused stays with the owner — the new address, method or body; the new status code
- pf59.test.ts::only the signed-in owner, from the board's own page, can set it — the new address, method or body; the new status code
- pf59.test.ts::a merge is never charged, and setting the maximum pays later merges only — the new address, method or body
- pf59.test.ts::replacing that method keeps automatic payment off, at the maximum in force, and turning off stays off — the new address, method or body
- pf59.test.ts::the first method keeps the owner's own maximum, and automatic payment stays off — the new address, method or body; the new status code
- pf59.test.ts::(a) automatic off, sent by hand, automatic on: no charge — the new address, method or body
- pf59.test.ts::a first card leaves it off with no date, a later merge is owed and not charged, and the switch covers later merges only — the new address, method or body
- pf59.test.ts::removed and saved again, it is off — the new address, method or body; the new status code
- pf61.test.ts::a login that changed hands: the payee's old name with another GitHub ID cannot answer received — the new address, method or body; the new status code
- pf63.test.ts::an unedited reward still pays on merge, once — the new address, method or body
- pf63.test.ts::an edit %s the merge changes nothing: the posted reward is charged on merge, once — the new address, method or body
- pf63.test.ts::a click on an edited bounty pays the posted reward, once, and refuses any other named amount — the problem+json form of an error, same sentence
- pf63.test.ts::a paid bounty taken off the board and put back is still paid — the new address, method or body
- pf66.test.ts::a page that was opening while the payment was recorded is closed, and nobody is sent to it — the problem+json form of an error, same sentence
- pf66.test.ts::a hand payment recorded meanwhile closes it, and it is not offered again — the new address, method or body
- pf68-off.test.ts::d: with automatic payment off, one click still opens the provider's page for the bounty — the new address, method or body; the new status code
- pf68-off.test.ts::e: checkedPaying answers owner for a pay comment refused while automatic payment is off, with a maximum or without one — the new address, method or body; the new status code
- pf68.test.ts::1. a reward above the maximum is not listed, and its address says why — the problem+json form of an error, same sentence
- pf74.test.ts::removing the card turns the switch off — the new address, method or body; the new status code
- pf74.test.ts::none: held for 15 minutes, then released, and the solver can say they were paid — the new address, method or body; the new status code
- pf74.test.ts::released, the owner can pay it with a card again — the new address, method or body
- pf74.test.ts::%s: kept without any text, and on the two people's pages only — the new address, method or body; the new status code
- pf74.test.ts::no public address shows its id or its people — the new address, method or body; the new status code
- pf74.test.ts::never charged automatically while gone, and the owner pays it from their page — the new address, method or body
- pf74.test.ts::the solver says they were paid: what is left of the row goes — the new address, method or body; the new status code
- pf74.test.ts::the Stripe page returns to Your page — the new address, method or body; the new status code
- pf74.test.ts::a stop between making the page and saving it: the next click gets the same page — the new address, method or body
- pf74.test.ts::a marked bounty is not paid automatically, and one click still pays it — the new address, method or body
- pf74.test.ts::once the gone one is paid it is not in the list; the other one still is, once — the new address, method or body
- pl1.test.ts::the saved-card click says Stripe could not be reached, also while automatic payment is on — the new status code; the problem+json form of an error, same sentence
- pl1.test.ts::Stripe's page made after the row was freed is closed and its address is not given out — the problem+json form of an error, same sentence
- pl1.test.ts::PayPal's order made after the row was freed is not recorded and its address is not given out — the problem+json form of an error, same sentence
- refresh.test.ts::never lists, renders or stores a private repository with a valid block — the new address, method or body; the new status code
- refresh.test.ts::treats a repository GitHub will not show (404) as not public — the new address, method or body
- refresh.test.ts::drops a repository that turns private, at the next refresh — the new address, method or body; the new status code
- refresh.test.ts::drops it at render, before any refresh, and that empties the list too — the new address, method or body; the new status code
- refresh.test.ts::does not list a malformed or missing block, and records the reason — the new address, method or body
- refresh.test.ts::shows two pull requests on the bounty branch, one merged, with their states and no solver title — the new address, method or body
- refresh.test.ts::removes a bounty whose issue GitHub no longer has — the new address, method or body; the new status code
- refresh.test.ts::a closed bounty: the page keeps it, the board does not — the new address, method or body
- refresh.test.ts::stops at the stated budget and resumes from where it stopped — the new address, method or body
- refresh.test.ts::a run with nothing changed asks GitHub one question, and writes no bounty — the new address, method or body
- refresh.test.ts::when GitHub says the limit is used up: says so, keeps what it read, waits for the reset, then resumes — the new address, method or body
- rw1.test.ts::one click through Stripe's page charges $45, once, and another named amount is refused — the new address, method or body; the new status code
- rw1.test.ts::one click with the saved card charges $45, once, and another named amount is refused — the new address, method or body; the new status code
- rw1.test.ts::PayPal charges $45, once, and another named amount is refused — the new address, method or body; the new status code
- rw1.test.ts::by hand, "I got paid" records $45, once, and nothing is charged — the new address, method or body; the new status code
- s12-pay-server.test.ts::a click that is declined reads declined — the new address, method or body
- s12-pay-server.test.ts::another person's session is refused, as on Your page — the new address, method or body; the new status code
- s8-completed.test.ts::refuses a filter, a sort the completed list does not have, and a bad page, by name with a next step — the problem+json form of an error, same sentence
- sr1.test.ts::after 10 readings in a minute answers 202 and blanks the mark, asking GitHub nothing — the new status code
- sr1.test.ts::an accepted and a paid bounty keep their deal — the new status code
- sr1.test.ts::a closed bounty with nothing owed stays listed when its issue is gone — the new status code
- sr1.test.ts::saves an edited title and task, a close, a reopening and a new pull request, and answers 200 {} — retitled for the new status, method or address ("and answers 204"); the same case is checked
- td1.test.ts::over every situation, against the conditions kept here — the new address, method or body; the new status code
- td1.test.ts::rule 2: the answer comes first, the payment follows in the same call with no minute run, once — the new status code
- td1.test.ts::rule 5: Stripe down at the accept: nothing is lost, and it is paid when Stripe is back — the new status code
- td1.test.ts::a bounty reopened after its 30 days is back when the changed call says so — the new status code
- td1.test.ts::paid: not asked about; a payment taken back, by the solver or by Stripe, brings it back — the new address, method or body; the new status code
- td1.test.ts::a paid bounty is not asked about; after the changed call, because %s, it ends as before — the new status code
- wp1.test.ts::a. the amount posted is the amount held, though the issue is edited right after — the new status code
- wp1.test.ts::b. a value of the wrong shape is refused before GitHub is read — the new address, method or body; the new status code
- wp1.test.ts::d. posts have limits of their own, and use up nothing of the accept call's — the new address, method or body; the new status code
- wp1.test.ts::agrees with the listing for the same amounts — the new status code
- wp1.test.ts::c. above the poster's maximum: the public answer's own 404 with not_listed, stored as the minute run stores it — retitled for the new status, method or address ("the public answer's own not_listed, as 409"); the same case is checked
- wp1.test.ts::e. GitHub silent: 202, no run lists it, and the next call does — retitled for the new status, method or address ("e. GitHub silent: 503"); the same case is checked
- pages-paycard.test.ts::saved card: Pay is off until a row is ticked, then sends one request per ticked row — the new body: `{ method: 'saved_card', reward }` where it was `{ amount }`, the same dollars

## Proof

- Each way of paying, on the stand-ins: Stripe's page (charge, payments, pf63), PayPal's page (paypal, pf22,
  paypal-in-flight), the saved card (pay-saved, s12-pay-server), authentication (charge, pf66), by hand with "I got paid"
  and taking it back (account, ap1-addresses, pages-got-paid-card), automatic payment (accept, pf52-pay-on-merge), refund
  (fx2-refunds, paypal, accept), dispute (charge, paypal, fx2-refunds), and `local-board-rehearsal.mjs` through
  local-rehearsal.test.ts.
- New: `tests/platform/ap1-addresses.test.ts` (every address, method and who asks; foreign and missing Origin; old
  addresses 404; every error answer in the source goes through the helper).
