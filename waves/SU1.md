# SU1: the setup's last line says what to run, and the readability test waits for the drawn page

Base: `946041ca4e0f6b34e644c695351b2c83e1bf9241` (origin/master) · Branch: `wave/SU1` · Also pushed as `shouteck/su1`

## Outcome

- `runSetup()` in `packages/box-bounty/setup.ts` ends with `Remove the skill: omakase-box setup --remove`, where it previously ended `Undo: omakase-box setup --remove`. Nothing else in setup changes.
- The line `setup` prints for the payment settings is `Set up how you pay or get paid: omakasebox.dev/me` (constant `PAYMENT_LINE` in `setup.ts`, printed in the same place as before). It replaces the earlier line that stated the default maximum per bounty. The Get started page (`packages/box-platform/components/StartGuide.jsx`, the line under the install command) prints the same text; nothing else on that page changes.
- The readability test in `tests/platform/pages-site-and-security.test.ts` (`every piece of text is readable on what is actually behind it, in both themes`) waits, after `visit`, for an element that only the drawn page has: on `/board/`, a bounty row (`main a.bty`); on a bounty page `/b/…`, the task card's `Copy prompt` button (`main button:has-text("Copy prompt")`). Every other path and every expectation stays as it was, including `toBeGreaterThan(5)`.

## What the board shows before the list is drawn

Measured in the browser with the board's `/api/board` answer held for 2.5 s:

- At load, `/board/` shows the header only: the heading `Bounties` (screen-reader only), the tabs `Open` and `Completed` without their counts, and the subtitle `Solve one on GitHub. If yours is accepted, you earn the reward.` That is three pieces of text with a coloured background, which is the `3` the test reported.
- `Loading…` appears after 300 ms while the answer is still pending. `visit` waits only until that text is absent, so it returns at load, before the list.
- When the answer arrives the counts, the sample note, the filters and the cards are drawn together.

A bounty page shows nothing in `main` until its answer arrives (the same 300 ms rule shows `Loading…`), so the test on that page had zero pieces of text to measure before its wait.

## Changed expectations

- tests/box/bounty/pf16.test.ts::prints the five lines, the payment line and the next step, and no agent list — renamed from "the maximum", because the line it checks is now the payment line; the expected last line of `setup` output changed from `'Undo: omakase-box setup --remove'` to `'Remove the skill: omakase-box setup --remove'`, and the expected payment line changed to `Set up how you pay or get paid: omakasebox.dev/me`, which this test quotes word for word.
- tests/box/bounty/pf16.test.ts::prints the five lines, the maximum and the next step, and no agent list — the old title of the same test, listed so the gate can match the base; the test was renamed in this wave.
- tests/platform/pages-site-and-security.test.ts::START: without scripts the page shows Post, step one and all its words — the quoted payment line changed from the old maximum sentence to `Set up how you pay or get paid: omakasebox.dev/me`, which is the text the Get started page now prints; the other quoted words are unchanged.
- tests/platform/pages-site-and-security.test.ts::every piece of text is readable on what is actually behind it, in both themes — two waits were added after `visit` (see Outcome). No expectation, timeout or retry changed. Reason: the test measured the page before its text was drawn, so the count it compared against `toBeGreaterThan(5)` was taken too early.

## Done when

- `node scripts/workspace.mjs check` exits 0 (no check suites; typecheck runs).
- `node scripts/workspace.mjs build` exits 0.
- `tests/box/bounty/pf16.test.ts` and the readability test pass locally.
- The readability test passes with `/api/board` and the bounty answer held for 2.5 s (a temporary delay, removed before commit), and fails with `expected 3 to be greater than 5` on `/board/` when the two waits are removed under the same delay.
- The hosted push run is green, then one full run on the branch is green in every job.

## Review lenses

- [ ] **Measurement fairness:** the waits only make the test see the page the visitor sees. No expectation is weaker, and the wait has no timeout or retry of its own (Playwright's default wait applies).
- [ ] **Words:** the setup line tells the owner what to run, in the same words as the usage text.

## Result

Local checks green. The hosted run is on the pull request.
