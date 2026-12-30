# FW1: page tests wait for what they measure

Milestone: none (test maintenance) · Base: `462683312` (`origin/master`) · Branch: `wave/fw1-page-tests-wait`
Horizon: short

## Outcome

Every platform page test that reads the DOM with `page.evaluate`, `evaluateAll` or `$$eval` first waits for the element that
the read measures. The Bounties page's picture test waits up to 30 seconds for the board's content before it takes a
picture. No expectation, skip or retry is changed.

## What changed

Read sites: 69 DOM reads under `tests/platform`. A read is left alone when its own locator already waits (`locator.evaluate`,
`locator.innerText`, a `boundingBox` on a located element) or when a wait for the same content ran earlier in the test.

- `pages-landing-and-your-page.test.ts`, "Your page with the longest GitHub login fits %s px": waits for the switch
  (`.om .sw`) after the second visit to Your page, and for its buttons, before measuring them. Reason: the second visit
  returns before the account has drawn the switch.
- `pages-landing-and-your-page.test.ts`, "PF51: / without scripts links to /start/ and /board/": waits for `main a` before
  reading its links. Reason: the links are read from the page as served, with no script.
- `pages-landing-and-your-page.test.ts`, "the front page does not move at all when motion is reduced" and the moving-page
  check after it: wait for `main` before reading the running animations.
- `pages-board-and-pay.test.ts`, "PF40: front and board fit a 390 pixel phone": waits for `main` before the width read.
- `pages-s12-pay-window.test.ts`, helper `names`: waits for the payment window's tabs before reading them.
- `pages-site-and-security.test.ts`, the front page's sections: waits for `.rv` (attached, since the sections start
  hidden) before the opacity read.
- `pages-site-and-security.test.ts`, the Bounties rows helper `shown`: waits for `[data-bounty]` before reading the rows.
- `pages-site-and-security.test.ts`, keyboard test: waits for the skip link (`a[href="#main"]`, attached, since it is
  visually hidden until focused) before the focus read.
- `pages-site-and-security.test.ts`, colour contrast test: waits for `.hero .sub` on `/` and `.guide` on `/start/` before
  the colour pairs are read (the `/board/` and bounty waits were already there).
- `pages-site-and-security.test.ts`, HOME hit test: waits for `.hero .sub` and `.home a` before the points are read.
- `s8-privacy-terms.test.ts`: `openStates` waits for the sections (`main .doc details`, attached) before reading them;
  the print test waits for the lists (`main .doc details ul`, attached) before measuring them; the last-child test waits
  for `main .doc` before reading it.

Not changed, with the reason: `s8-board-page.test.ts` reads after `visit`, whose wait is for the board content; the
`startVisit` helper waits for the React handlers of the switch before any `/start/` read; the `page.evaluate` calls that
only write a window value or read a clipboard do not read the DOM.

`s8-board-page.test.ts`, helper `visit`: the wait for the board's content is 30000 ms instead of 10000 ms. It is the wait
the B10 test uses, and the helper is used by every test in the file (15). The test limit of B10 is 300000 ms, above it.

## Changed expectations

- s8-board-page.test.ts::B10: the pictures of the built page, at 1200, 760 and 390 pixels, light and dark — the
  board-content wait in `visit` is 30 seconds instead of 10 seconds, with the same four selectors; no expectation changed,
  and the test limit stays at 5 minutes. The board's content is drawn from the local board's own data, so the slower
  wait is a longer allowance for that drawing on a slow machine.

## Proof on this checkout

- `node node_modules/typescript/bin/tsc --noEmit`: exit 0.
- `node scripts/workspace.mjs build`: exit 0.
- `node scripts/test-edit-gate.mjs --wave FW1 --base 462683312cc1b970119d98dd3c3ece284f8f494d`: no existing test removed,
  skipped or loosened.
- Vitest, one file per run, `--maxWorkers=2`: `pages-landing-and-your-page` 38 of 38; `s8-board-page` 15 of 15;
  `pages-site-and-security` 37 of 37; `pages-board-and-pay` 38 of 38; `pages-s12-pay-window` 17 of 17;
  `s8-privacy-terms` 10 of 10. Each run builds the platform first (`next build`). Runs of several of these files at
  once share one `.next` directory, so their builds collide; they are run one file at a time.

The hosted runs are on the pull request.
