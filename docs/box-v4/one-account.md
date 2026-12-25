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
- Removed tests: `forkExists` (the fork is not used any more) and `checkDistinctLogins` (there is no second account). Their behaviour is gone.

## Owner's pre-start list (the only things the owner prepares)

1. Stripe test secret key (`sk_test_`), from Stripe's test mode.
2. PayPal sandbox client ID and secret, from the sandbox app kept from PF13.
3. The PayPal return address in that app: `http://127.0.0.1:8790/auth/paypal/callback`.
4. One PayPal sandbox buyer (personal) and one seller (business) account, kept from PF13.
