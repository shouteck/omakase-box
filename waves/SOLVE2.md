# SOLVE2 wave: what the solver walkthrough found, fixed

Station: box-bounty (`take.ts`, `attempt.ts`, the `--into` help line in `args.ts`), with the tests that read them. Brief: the
coordinator's SOLVE2 message and its follow-up (base master; the take folder). Branch `wave/SOLVE2`, from
`origin/wave/BT117` (404ed1b6) and merged with `origin/master` (f7b237bc, after PR 107 and 108); the pull request is
against master.

## What changed

1. **Title from the board's own field.** `bountyFacts` reads `bounty.poster_says.title`, never a top-level `title`. A missing
   or blank title refuses `board-unread`, like the other fields. The pull request is `Solution: <title>`.
2. **A folder gone with nothing submitted is given up.** `loadTaken` answers null for a record at stage `taken` whose
   folder is missing: `takenOverview`, `status <id>` and `submit <id>` then answer as for a bounty never taken. Reading
   deletes nothing; a take writes over the record.
3. **`status` of a taken bounty with nothing submitted** asks the website first, then the issue on GitHub:
   open → `<id> in progress in <folder>; next: omakase-box submit <id>`; another solution accepted →
   `<id> closed, #<n> was accepted`; closed with nothing accepted → `<id> closed, nothing accepted`; neither readable →
   `<id> in progress in <folder>; GitHub could not be read`. A closed issue on GitHub while the website is unreadable says
   so: `<id> closed on GitHub; the website could not be read, so acceptance is not stated`. That line is not in the brief;
   it is the honest answer where the brief names none.
4. **GitHub before the website.** `submit` reads the bounty's issue (the number the record kept at take, or the board's
   for an older record) before anything is pushed. A closed issue refuses `bounty-not-open`:
   `<id> is closed on GitHub; nothing changed; next: omakase-box status <id>`. A failed read refuses with GitHub's own
   reason. The same check runs on every submit, including a repeat after new commits.
   `status` of a pull request that is neither merged nor accepted by the website, on a closed issue, reads the acceptance
   with `acceptanceOf` from the taken folder: its own → the accepted line; another → `<id> not accepted, #<n> was`; none
   → `<id> closed, nothing accepted`. `acceptanceOf` works from a solver's folder: it needs the poster and the bounty's
   base commit, both in the record, and the base commit is in the clone.
   A taken bounty with nothing submitted (BT117 status, correction 3) asks GitHub the same way, whether or not the website
   can be read: a closed issue gives `<id> closed, #<n> was accepted` (by the owner's comment, or the sole merged solution)
   or `<id> closed, nothing accepted`. A GitHub refusal from that read is let through as GitHub's own reason. The line
   `<id> in progress in <folder>; GitHub could not be read` is used only when the issue itself cannot be read.
5. **Payment line** for `nothing-owed` and `merged-not-on-default`: `<id> accepted; the website has not read it yet`.
6. **The already-taken refusal** ends `next: work there, or delete the folder to give up`.
7. **Where the checkout goes.** A take makes `<home folder>/omakase-box/<id>` (`os.homedir()`), the clone itself, with
   no `work/` inside. `--into <folder>` puts the clone in `<folder>` itself, with no `work/` inside either; a relative
   `--into` is recorded as its full path. `omakase-box` (or the parent of `--into`) is made when missing. The checkout
   folder is made with a plain `mkdir` (not recursive), so an existing folder, including one that appears between the
   board read and that `mkdir`, refuses `workspace-exists`, naming it, removes nothing, and leaves its contents. A take
   that fails halfway removes only the folder it made (the checkout, and the parent if this run made that too), and nothing else. A `bounty-branch-moved` refusal no
   longer leaves the clone behind: the brief's rule is that a failed take removes what it made, so the next take is not
   refused by a folder the refusal left. A bounty taken earlier in a temporary folder keeps working from there.
   The `take-preview@1` document keeps its `workspace` field as it was (null without `--into`), so its contract is unchanged; the text lines show the folder the take would use. A changed type there would need its own decision in the surface record.
   Texts that named the temporary folder: `args.ts` (the `--into` help). The README, the skill text, `BOUNTY.md` and
   `CONTRACTS.md` do not name it; they say "a folder", so they are unchanged. `box-platform` does not name it either.
8. **Fixtures.** Hand-written board answers carry `poster_says.title` in place of a top-level `title`. The posted issue in
   the stand-in is number 1, and fixtures that name an issue use 1 (a read of a missing issue fails). The test helpers
   `scratch-home.ts` (a made-up home per test) and `website-answer.ts` (an answer made by the website's `bountyDetail` from
   made-up rows) are new.

## Changed expectations

- `bt115-submit.test.ts::status before submit says the attempt is in progress in its folder, and reads GitHub for nothing` — renamed and changed: `status` now reads the bounty's issue on GitHub (a read), and the test checks that nothing is written.
- `bt115-take.test.ts::preview names the repository, branch, commit, folder and reward, says nothing is written to GitHub, and writes nothing` — the folder line is now the home folder (`<home>/omakase-box/<id>`), not "a new folder under the system temporary folder".
- `pf26.test.ts::follows the attempt to merged: the bounty branch reaching the attempt's head is a merge` — the line for a merge the website has not read is `accepted; the website has not read it yet` (was `accepted; nothing owed yet`).
- `pf26.test.ts::each payment state reads from the board's public answer as its own line, from the solver's side; no board session is used` — the two `nothing-owed` and `merged-not-on-default` lines change to `accepted; the website has not read it yet`.


## Tests

- New: `tests/box/bounty/bt117-solve2.test.ts`, 22 tests, each built on a website answer from `bountyDetail` over made-up rows.
  Run on this branch: 22 pass. The last five added: a folder that appears during the board read is refused and its file kept
  (the stand-in's `makes` route); `--into` a relative folder; and the three closed-issue status lines (accepted by an owner
  comment, merged with no comment, none), each with the website not yet knowing. Run on `origin/wave/BT117` (the base, 404ed1b6): 13 fail (the title, the empty title, the
  default folder, the failed take, the existing folder, the given-up folder, the four status lines, the two submit
  refusals, and merged-not-on-default). The other 4 (owed, paid through Stripe, paid by hand and confirmed, passed over)
  pass on the base too, because their lines were already right on the base; they guard those endings against regression.
- Existing files changed to the new shape and run locally on this branch, all passing: `bt105`, `bt108-submit-lag`,
  `bt115-submit`, `bt115-take`, `bt19`, `bt40`, `bt61`, `bt61-solver`, `cli`, `pf25`, `pf26`, `pf32`.
- Every test that takes a bounty points HOME and USERPROFILE at a scratch folder (`scratch-home.ts`), so no test writes
  into the real home folder. `bt105`'s single take test does this inside itself, not for the whole file: a file-wide home
  made its unrelated tests run past the time limit.

## Not checked here

- The full suite, `node scripts/verify.mjs`, was not run locally. The one full run is `gh workflow run verify.yml --ref wave/SOLVE2 -f run=full`.
- The walkthrough rerun: see the report that goes with this wave.
