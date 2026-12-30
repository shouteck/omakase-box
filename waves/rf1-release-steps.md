# RF1: release steps and four small texts

Branch `wave/rf1-release-steps`, from `80bb745074e36de80aafa1bd13f4efa02ecc7f03`.

## What changed

### Release steps
- `migrate.mjs` prints two groups, before the deploy and after it, each in file order with the full command per line. `pf75`, `pf76`, `pf77` and `pf79` run after the deploy. `pf74` is in both groups.
- The read-only checks run with `--remote --json --command`, which prints the rows; no rows is `"results": []`. Read in the installed wrangler 4.152.0: `--file` against a remote database prints a summary of the run, `--command` returns the rows and `--json` prints them. Tried with `--local` in a temporary folder.
- `checks/pf76.sql`, its DEPLOY.md paragraph and the one sentence about it in `migrations/pf76.sql`: only an accept makes a solver owed; each row is looked at; it is run once. The SELECT is unchanged.
- DEPLOY.md, "Bounty pictures": the R2 plan, the bucket, the domain and the Browser Cache TTL, all before the deploy. The `r2` commands and options are from the installed wrangler's help. The two dashboard steps are from Cloudflare's documentation and were not tried.

### Texts
- A solution with no file names is listed without the colon.
- The call that tells the website of an accept counts the comment it has just read by id, with the list's accepts, once the list is read to its end. The same rules decide: poster, unedited, order of time.
- The tool shows a refunded solution still on record as "not recorded yet" when another was just accepted.
- The payment's note about a solver with no ready account, and the tool's `next:` line that follows from it, are shown only while the accepted solver cannot be paid (Stripe ready or PayPal connected). The stored row is unchanged, so no run charges it.
- Your page and the bounty page offer the poster the payment for such a row.

## Tests added
- Release steps: `tests/platform/pf37.test.ts`, "RF1: migrate.mjs says which files run before the deploy and which after".
- List text: `tests/box/bounty/github.test.ts`, "a solution with no file names is listed without a colon, merged or not".
- Accept: `tests/platform/accept.test.ts` (six cases about the list and the named comment), `tests/box/bounty/bt105.test.ts` ("after a full refund…").
- Ready after the accept: `tests/platform/pf52-pay-on-merge.test.ts`, "RF1: a solver who can be paid after the accept"; the tool's line in `tests/box/bounty/pf26.test.ts` (three rows added to the table).
- A paid page with no event: `tests/platform/fx2-pages.test.ts`, "a page paid with no event sent is recorded by one scheduled run…". The behaviour was already there; only the test is new.

## Changed expectations
- pf52-pay-on-merge.test.ts::never auto-retries a %s-unready merge after connection, retains explicit fallback facts, and accepts an outside record — the note's words were expected after the solver connected; the note is now shown only while the solver cannot be paid, so the words are expected before the connection and `charge: null` after it, with everything about charging expected as before
- packages/box-platform/local-board-rehearsal.mjs, run by local-rehearsal.test.ts — it expected `#<n> by solver, merged:` for a merged solution that has no file names there; the line now reads `merged;`, with no colon and no list
