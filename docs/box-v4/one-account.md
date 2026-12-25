# BT108: one GitHub account for the sandbox runs

Owner's instruction, 25 December 2026 (through the coordinator): the sandbox runs use one GitHub account, the owner's, which posts and submits on real GitHub with the real tool. No second account. The website's rule stays: a poster is never paid for their own solution. That rule is not switched off, and nothing in the sandbox changes it.

## What is real and what is pretend

- Real: GitHub (the sandbox repository `shouteck/box-bounty-sandbox`, its issues, branches and pull requests), Stripe test mode, PayPal sandbox, the tool, the website code.
- Pretend: the solver's GitHub name, `sandbox--solver` (id `1000000001`). GitHub does not allow a login with two hyphens in a row, so no real account can have that login. The id is fixed for this script only.

## How the pretend solver is made

`scripts/sandbox-relay.mjs` starts a read-only relay on 127.0.0.1. The board reads GitHub through the relay's address only (`boardOptions` refuses any other address).

- Only the sandbox repository is answered, and only GET. Another repository, another path, or any other method is refused and stops the run.
- A pull request is this run's when its head branch is one the run created at take (recorded in the journal before any pull request exists), or its number is one the run recorded. For those, the answer's author becomes the pretend solver and the relation to the repository becomes `NONE` (an outsider). Every other pull request, issue, comment, commit and merge passes through unchanged.
- Shapes rewritten: the pull list (`/repos/R/pulls`), a single pull (`/repos/R/pulls/N`), and search results (`/search/issues`, items in the sandbox). Any other answer that names one of this run's pull requests by number stops the run: it is refused, and the problem is recorded. The run checks the relay's problems after each tool call and each refresh.
- The board's GraphQL is not used (checked: no `graphql` in `packages/box-platform/src`). A POST is refused.
- Commit answers (`pulls/N/commits`, `compare`, check runs) name no pull request author in a way the board reads, so they pass through.

The solver's sign-in on the local board is a session the script creates for the pretend solver, as before. The solver's git uses the owner's sign-in. Take pushes straight to the sandbox repository, since the owner can push to it (the tool's own rule: a fork is made only when the account cannot push).

## What this does not prove

- A stranger's own fork on real GitHub: not tested. The solver here is not a second person and has no fork.
- That the real board refuses the poster's payment for their own solution: the sandbox does not test that path against real GitHub; the website's own tests cover the rule.
- Anything about the relay's shapes the board does not read today: a new shape is refused and stops the run, it is not guessed.

## Tests (stand-ins only)

- `tests/kitchen/bt108-one-account.test.ts` (12 tests): the pretend login is one GitHub does not allow; the pull list, a single pull and search results change exactly this run's pull requests; another pull request keeps its real author; an unknown shape naming a run pull request stops the run; a commit list passes through; the relay answers only the sandbox repository and only GET; a relay problem is recorded.
- `tests/kitchen/bt108-sandbox-run.test.ts`: the board refuses any GitHub address but the relay's; the pretend solver check replaces the distinct-accounts check.
- Part 2 (BT108): the owner's PayPal save is gone; run 2 is one click on the bounty page, with automatic payment off for its merge and put back after; `--run N` asks only for the steps that run needs.
- Removed tests: `forkExists` (the fork is not used any more) and `checkDistinctLogins` (there is no second account). Their behaviour is gone.

## For the owner: how to run it

Have ready: a Stripe test secret key (starts `sk_test_`); a PayPal sandbox app's client ID and secret, with the return address
`http://127.0.0.1:8790/auth/paypal/callback` in the app; one PayPal sandbox seller (business) account, and one buyer (personal) account for run 2.
Where: Stripe dashboard, test mode, Developers, API keys, "Reveal test key". PayPal developer site, Apps and Credentials, Sandbox, the app.
Accounts: PayPal developer site, Testing Tools, Sandbox, Accounts. Put the three keys in the data folder's keys.env (names are created empty).
Command, from `/Users/mac/orca/workspaces/omakase-box/bt105` (branch wave/BT108): `node scripts/sandbox-run.mjs`
Clicks, each once: owner window (the owner link), tab Owner, under "How you pay" and "Your card", "Add card" (test card 4242 4242 4242 4242);
then a private Google Chrome window (the solver link), tab Solver, "Connect" in the Stripe row, "Continue to Stripe", the test form;
"Connect" in the PayPal row (seller account), approve. Run 2 only needs the PayPal row: `--run 2` asks for that step alone.
Run 2 ("PayPal, one click") then waits for the owner: the script prints the bounty page's address; on that page press "Pay with PayPal"
and approve it with the sandbox Personal (buyer) account. The script waits up to 30 minutes for PayPal's payment.
Time: the clicks take a few minutes. The six runs were about 9 minutes on the stand-ins; the live run has not been timed.
Stop: Ctrl-C finishes the step in progress and stops. Run the same command again to go on from the same bounty.
A run that fails is cleaned up: its items close and the next start makes a new bounty. Items that do not close stay in opened.json.
