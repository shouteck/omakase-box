# FX3: one rule for what is accepted, used by the tool and the website

Milestone: launch · Station: packaging · Base: `d8f34532` · Branch: `wave/FX3`
Owner decisions: the rule as written in the brief
Horizon: short

## Outcome

The tool and the website decide what is accepted with one module, `packages/box-bounty/decisions.ts`, and give the same
answer for the same comments and pull requests.

## Scope

- Write: `packages/box-bounty`, `packages/box-platform` (its sources, stand-in, migration and two texts), the three
  product texts that state the rule, tests.
- Do not touch: anything live.

## Done when

- One table of cases gives one answer through the module, the tool's reading and the website's reading, and the query
  form of "counts as merged" picks the same rows as the shared function (`decisions.test.ts`).
- The website-only cases hold: long lists over several runs, a list that fails halfway, a deleted accept before a
  charge, during one and after it (`accept.test.ts`).
- The push run and one full run are green on the final commit.

## Lenses

- [x] **Security:** only the poster's own unedited comment is a decision; another account's comments are never held, so
  they grow nothing (tested with 600). The write that changes the choice carries the payment condition in one statement.
- [x] **User experience:** the tool's printed lines, refusals, exit codes and `--json` are unchanged outside the cases
  the rule answers differently.

## What changed

- `decisions.ts`: what a decision comment is, what a solution is, what counts as merged, which one stands.
- Tool: `accept`, `apply`, `unaccept`, `close`, `status`, `look` and the rebuild read through it. The poster's GitHub id
  is taken from the issue where a command reads it. `accept` and `apply` refuse the poster's own pull request
  (`pull-request-not-on-bounty`). `unaccept` goes on when the website does not list this issue for being above the
  owner's maximum.
- Website: each turn derives the choice from all the poster's decisions once the list is read to its end, and inserts,
  replaces or deletes the `acceptances` row. A longer list keeps the decisions in `decision_scan/<id>`; a reading that
  resumed from it reads each held decision again by its id before it is used, over as many runs as that takes; the look
  before a charge reads every one itself and charges nothing if it cannot. A closed bounty that is accepted and not
  paid is read as an open one is. The commits request is gone.
- `migrations/pf77.sql`: run after the deploy, after `pf76.sql`.

## Changed expectations

- bt105.test.ts::the decision the tool reads is the first valid accept after the latest unaccept, as the website reads it — the same three cases, asked of the shared module; `standingOf` is replaced by `answerOf`
- bt105.test.ts::the exact comment texts match the website's own forms, so the two readers cannot drift apart — there is one form for both readers now; replaced by "the exact comment texts are the forms both readers take"
- bt117-merged.test.ts::a head the posted commit contains is no solution, merged either way — a bounty branch starts at the posted commit, so a pull request whose head is already in it has no commits, and GitHub does not open or merge that; the half with a separate merge commit is gone and the test is now "a head the posted commit contains, named as its own merge, is no solution"
- accept.test.ts::accept by %s: nothing is charged — the row "a commit not on the pull request" is gone: the commit an accept names decides nothing
- accept.test.ts::GitHub not answering the commit question: tried again later — the website no longer asks for a pull request's commits; replaced by "the commit an accept names is kept and decides nothing"
- accept.test.ts::an accept on a pull request already closed unmerged is refused — a pull request into the bounty branch is a solution whatever its state; replaced by "an accept on a pull request already closed unmerged stands"
- accept.test.ts::a refused accept, its pull request reopened, scanned again: nothing is accepted — no refusal is kept; replaced by "an accept read before its pull request was stands at a later turn"
- accept.test.ts::an unaccept during a payment in flight that then fails: the acceptance stands — the choice is derived again when a payment ends without paying, so the unaccept takes effect; same setup, new title
- accept.test.ts::accept A, unaccept (handled), accept B, the same unaccept read again: B stays — comments are no longer handled one at a time, and the function it called is gone
- pf28.test.ts::an issue read since it changed is skipped while the search still returns it: no write, no read — setup only: the issue is touched instead of accepted, since a closed accepted bounty that is not paid is now read at every run
- pf28.test.ts::search failing for several runs holds up no held bounty, and claims nothing it did not finish — setup only: five reads a run instead of six, since no commits are asked for and six no longer run out
- s8-completed.test.ts::lists exactly the completed bounties, and the open list is only the open one — seed only, shared by the file's tests: the poster's own pull request now carries the poster's GitHub id, as GitHub gives it; with both ids known the id decides

The tool's GitHub stand-in now gives each comment `updated_at`, as GitHub does; the website's stand-in gives comments
ids that stay, answers one comment by id, and filters pull requests by base.
