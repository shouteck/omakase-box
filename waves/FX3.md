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
  resumed from it reads each held decision again by its id before it is used. A closed bounty that is accepted and not
  paid is read as an open one is. The commits request is gone.
- `migrations/pf77.sql`: run after the deploy, after `pf76.sql`.

## Changed expectations

