# PC1: the picture with the reward and state, kept in file storage

Base: `5d0739b6` (`origin/master`) · Branch: `wave/pc1-reward-picture`

Each listed bounty has a picture, `https://pictures.omakasebox.dev/<id>.svg`: the reward and one of Open, Accepted, Paid,
Closed. It is a file in Cloudflare R2 that the website makes again when the state changes. Showing it runs none of our code.

## What changed

- `picture.ts`: the drawing, the state and the run. The state comes from the functions the bounty page uses (`stateOf`,
  `paymentOf`, `sideState`). The page's "Paid by hand" is Paid; an accepted or owed bounty that is not paid, a disputed
  one among them, is Accepted. A bounty off the website has its file deleted.
- A `picture` line on the to-do list is written in the same batch as every change that can change the picture, by one
  helper in `to-do.ts`, which lists the places. Removing a bounty keeps its picture line.
- The minute run takes at most 10 due lines, longest due first, last of all. A taken line is held for 2 minutes; a change
  meanwhile moves it by one, so no second run takes it and the holder leaves it due. A failed save leaves it due.
- The posted call makes the picture before it answers, and answers the same when saving fails.
- Without the `PICTURES` binding nothing is made and no line is taken; lines wait. The local board has a stand-in bucket.
- A picture is written whenever its line is taken: a refused conditional save counts as a save, so none is compared.
- `migrations/pf81.sql` lets `to_do` hold the new lines. It runs before the deploy; the code now running works with it.
- `conditions.ts`: the three SQL conditions `store.ts` and `to-do.ts` share, so neither has to load the other first.
- A bounty listed earlier gets a file at its next state change; its issue shows none.

## Cost of a run

Idle: 1 database call. With lines due: the take, the rows, up to 7 reads of the payment facts and the batch that ends the
lines, so at most 10 database calls, and at most 10 bucket calls.

## Before the deploy (owner)

Run `pf81.sql`, create the bucket `omakase-box-pictures`, connect `pictures.omakasebox.dev` to it, and set the zone's
Browser Cache TTL to Respect Existing Headers.

## Changed expectations

- td1.test.ts::a removed bounty leaves no line but the look for a refund — a removed bounty also leaves the picture line that deletes its file, so the test is retitled and names both lines

Changed test setup, with the same expectations: the database wrapper in `charge.test.ts` (S5 rule 2) acts before the batch
that writes the solver's record; the tests on older databases (`s10-merge`, `oa1`, `pf52-migration`) also apply `pf81.sql`,
which runs before a deploy. The guard audit's `acceptance-saved-without-its-line` entry finds the batch as it is now.

## Tests

`tests/platform/pc1.test.ts`. Each place on the list in `to-do.ts` has a test that finds its line; with any one of those
calls taken out, the file goes red.
