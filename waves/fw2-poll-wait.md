# FW2: one wait for every polled check in the platform tests

Base: `863867271a61d3ee15c312c200ccfc6f4844febc` (`origin/master`) · Branch: `wave/fw2-poll-wait`

## What changed

- `scripts/vitest.config.mjs` sets Vitest's own `expect.poll.timeout` to 30000 ms: `expect: { poll: { timeout: 30000 } }`.
  This is the configuration the platform suite runs with (`scripts/suite.mjs`). A check written as `expect.poll(...)` with
  no timeout of its own now waits up to 30 s instead of Vitest's default of 1 s. A check that names its own timeout keeps it.
  The poll interval (Vitest's default, 50 ms) is unchanged.
- The same file is the only configuration the box and kitchen suites use. Today only `tests/platform` calls `expect.poll`
  (211 calls in 10 files), so the new wait reaches only those tests.
- No test, expectation, retry, skip or product code changed. No existing test is edited, so there is no per-test reason to list.
- The configuration file is one of the limit files the test-edit gate reads, so it is listed under Changed expectations.

## Changed expectations

- scripts/vitest.config.mjs — sets the default wait of expect.poll to 30 s; no test expectation, retry or skip changed.

## Polls that expect something not to happen

- No `expect.poll` is wrapped in `expect(...).rejects`, `toThrow` or a `catch`. No test relies on a poll failing within a second.
- Absence polls (20 single-line `expect.poll(...).toBe(0)` calls on a count: dialogs, pay windows, the "couldn't load" box, the
  alert). They pass at once when the state holds, so a passing run is not slower. A run where the element never goes away now
  reports its failure after up to 30 s instead of 1 s. The expectation is the same.
- Two polls wait for a state to end with `.not`: `pages-s12-pay-window.test.ts` "back from Stripe with a card: sent once while
  the window is busy…" (`.not.toBeNull()` on the window's `open` attribute), and `pages-cant-load.test.ts` "the status: 500, then
  Try again is "Loading…" and disabled while a read runs" (`.not.toContain('Couldn’t load the status')`). Both are waits for a
  transition and pass as soon as it happens. The wait gets longer; the check does not.
- A poll expecting a disabled button to become enabled (`pages-s12-pay-window.test.ts`, `isDisabled()).toBe(false)`) is a positive wait.

## Limits

Per-test limits come from `scripts/test-timeout.mjs`: 30 s on Linux and macOS, 60 s on Windows. Hook limits are 10 s and 30 s.
No `expect.poll` runs inside a hook: the `beforeAll` and `beforeEach` blocks of the poll files hold no poll and no helper that
calls one (checked by reading them).

Tests with a poll and their own limit above 30 s (kept as written):

- pages-site-and-security.test.ts:326 — "the visual rules, measured on the real pages, both themes…" — 120000
- pages-site-and-security.test.ts:716 — "START: the steps play every three seconds, a click holds that pane…" — 60000
- stripe-row-page.test.ts:61 — "Checking goes to Connected in place, after the third answer…" — 120000
- stripe-row-page.test.ts:82 — "a form left half done: "Continue on Stripe" shows at once…" — 120000

Polls that name their own shorter or longer wait (kept as written):

- stripe-row-page.test.ts:70–71 — 60000; :89–90 — 30000
- pages-site-and-security.test.ts:639 — 10000; :681 — 3000; :721 — 5000

Tests with a poll on the default limit: 105. **These are not above 30 s on Linux and macOS** (limit = 30 s, the same as the new
poll wait), so a poll that waits its full time can reach the test's own time-out first and show that message instead of the poll's
message. On Windows (60 s) the poll's message is seen. Not changed: raising or lowering these limits is left to the owner.

Default-limit tests with a poll (file:line — title, cut at 58 characters):

- pages-board-and-pay.test.ts:155 — 'the board lists the seeded bounties with their card facts
- pages-board-and-pay.test.ts:171 — 'filters and paging work from the page, and the address ke
- pages-board-and-pay.test.ts:189 — 'PF41: with bounties seeded, the board shows no sample and
- pages-board-and-pay.test.ts:198 — 'PF41: filters that match nothing on a board with bounties
- pages-board-and-pay.test.ts:207 — 'no match names its next step, and the step works', async 
- pages-board-and-pay.test.ts:216 — 'renders the poster\'s HTML and script as text, never exec
- pages-board-and-pay.test.ts:245 — 'the owner\'s side card while the payment is on its way: $
- pages-board-and-pay.test.ts:257 — 'the side card, a stranger: Owed to the solver, and no act
- pages-board-and-pay.test.ts:266 — 'the side card, the owner: You owe the solver, with Pay', 
- pages-board-and-pay.test.ts:273 — 'the side card, the solver who cannot receive: You\'re owe
- pages-board-and-pay.test.ts:315 — it.each (table of cases)
- pages-board-and-pay.test.ts:343 — 'an owner with no listed or connected way to be paid gets 
- pages-board-and-pay.test.ts:369 — 'a solver signs in and lists a method in two steps, an own
- pages-board-and-pay.test.ts:437 — 'an owner\'s window shows the amount to send by hand and r
- pages-board-and-pay.test.ts:500 — 'the payment window opens from the card, Your page and #pa
- pages-board-and-pay.test.ts:536 — 'PF63, RW1: with an old reward_changed mark, everyone read
- pages-board-and-pay.test.ts:576 — 'a payment recorded to a solver stays on their page until 
- pages-board-and-pay.test.ts:658 — 'a merged solution that is not accepted: Your page names i
- pages-board-and-pay.test.ts:682 — 'a payment through Stripe asks the solver nothing: no Conf
- pages-board-and-pay.test.ts:707 — 'the front page says it in few words, shows the real produ
- pages-board-and-pay.test.ts:718 — 'PF52: an unready merge says why on the owner\'s card, in 
- pages-cant-load.test.ts:54 — 'the board: a server that never answers shows "Couldn’t lo
- pages-cant-load.test.ts:68 — 'the board: a 500 and a 404 both show the same box; the 40
- pages-cant-load.test.ts:79 — 'the board: a search that fails keeps the search above the
- pages-cant-load.test.ts:98 — 'the bounty page: a server that never answers, a 500, and 
- pages-cant-load.test.ts:123 — 'the bounty page: Try again that succeeds shows the bounty
- pages-cant-load.test.ts:136 — 'the status, not read yet: no sentence, no Try again, the 
- pages-cant-load.test.ts:151 — 'the status, failed: the sentence, Try again and View on G
- pages-cant-load.test.ts:171 — 'the status: 500, then Try again is "Loading…" and disable
- pages-cant-load.test.ts:195 — 'a read that fails after a good one keeps what was shown (
- pages-cant-load.test.ts:213 — 'your page: a server that never answers shows "Couldn’t lo
- pages-cant-load.test.ts:225 — 'your page: a 500 shows the same box, never the signed-out
- pages-cant-load.test.ts:239 — 'the "I got paid" window: a receipt that never answers is 
- pages-cant-load.test.ts:256 — 'the pay window: a saved-card payment that never answers s
- pages-cant-load.test.ts:274 — 'the pay window: a payment that is declined, then a read t
- pages-cant-load.test.ts:290 — 'your page, owner: an answer without a state shows the ser
- pages-cant-load.test.ts:313 — 'your page, owner: a payment that never answers stops its 
- pages-cant-load.test.ts:340 — 'your page, owner: a gone bounty is listed as one row with
- pages-got-paid-card.test.ts:53 — 'rows: by poster, the poster whose oldest payment is oldes
- pages-got-paid-card.test.ts:68 — 'one poster: "mara owes you" and the sum', async () => {
- pages-got-paid-card.test.ts:76 — 'automatic rows say Automatic and have no tick box; the ot
- pages-got-paid-card.test.ts:89 — 'none can be confirmed: no button and no foot; an empty li
- pages-got-paid-card.test.ts:101 — 'one that can be confirmed, the others automatic: no tick 
- pages-got-paid-card.test.ts:110 — 'ticking and the sum: "I got paid" is off with none ticked
- pages-got-paid-card.test.ts:123 — 'the window: one line per poster (the title, or "N bountie
- pages-got-paid-card.test.ts:149 — 'several confirmed, one refused: the paid rows leave the c
- pages-got-paid-card.test.ts:166 — 'the window: a click outside and Escape close it with noth
- pages-got-paid-card.test.ts:182 — 'a phone 390 wide: the window is whole on the screen with 
- pages-got-paid-card.test.ts:194 — 'the names a screen reader gets: the ticks, the dialog, an
- pages-landing-and-your-page.test.ts:186 — 'PF51: a failed account read still gives a reload instruct
- pages-landing-and-your-page.test.ts:246 — '4d(i): the card\'s "I got paid" opens one window: "Yes, I
- pages-landing-and-your-page.test.ts:279 — '4d(i): disconnecting Stripe asks first, names what stops,
- pages-landing-and-your-page.test.ts:326 — 'PF59: back from saving a card, the page says Saving… and 
- pages-landing-and-your-page.test.ts:354 — 'PF59: an owner changes the maximum, turns automatic payme
- pages-landing-and-your-page.test.ts:427 — 'PF59: a bounty above the maximum says why beside what is 
- pages-landing-and-your-page.test.ts:442 — 'removing the card asks first, names what stops, and Keep 
- pages-landing-and-your-page.test.ts:504 — 'the account menu holds sign-out; the add dialog opens and
- pages-paycard.test.ts:50 — 'one solver: the header says You owe that solver, with the
- pages-paycard.test.ts:58 — 'several solvers: the header counts solvers and payments',
- pages-paycard.test.ts:65 — 'saved card: Pay is off until a row is ticked, then sends 
- pages-paycard.test.ts:81 — 'while the card is declined, no row has a tick box and the
- pages-paycard.test.ts:90 — 'a declined row is like any other: Pay ↗, no Replace in th
- pages-paycard.test.ts:99 — 'a declined payment stands in every tab its solver takes',
- pages-paycard.test.ts:107 — 'nothing saved, two payments due: Add a card to pay all 2 
- pages-paycard.test.ts:114 — 'nothing saved, one payment due: Or add a card to pay the 
- pages-paycard.test.ts:121 — 'declined, two payments due: Replace it to pay all 2 at on
- pages-paycard.test.ts:128 — 'declined, one payment due: Replace it to pay the solver h
- pages-paycard.test.ts:135 — 'no payment in the tab is waiting to be paid: no sentence 
- pages-paycard.test.ts:143 — 'the PayPal tab has one line at its foot and its rows pay 
- pages-paycard.test.ts:152 — 'by hand: the second line is the address (no protocol, wal
- pages-paycard.test.ts:168 — 'the window names the saved card: Stripe •••• 1111', async
- pages-paycard.test.ts:178 — 'a payment on its way has no box and no button', async () 
- pages-paycard.test.ts:186 — 'a solver with no way to be paid is listed under Other', a
- pages-paycard.test.ts:194 — 'one solver who takes Wise and a wallet: each tab shows an
- pages-paycard.test.ts:212 — 'the last payment is paid: the card disappears, the rest o
- pages-s12-pay-window.test.ts:160 — 'a Pay ↗ that fails says so under the second line, until t
- pages-s12-pay-window.test.ts:179 — 'Stripe asks the owner to confirm: the Stripe tab alone, F
- pages-s12-pay-window.test.ts:191 — 'while it reads, and when it cannot', async () => {
- pages-s12-pay-window.test.ts:207 — 'Pay $5 is sent once; everything is disabled and the row s
- pages-s12-pay-window.test.ts:226 — 'coming closes the window; confirm goes on to authenticate
- pages-s12-pay-window.test.ts:240 — 'declined reads again and shows the declined card; refused
- pages-s12-pay-window.test.ts:260 — it.each (table of cases)
- pages-s12-pay-window.test.ts:288 — 'back from Stripe with a card: sent once while the window 
- pages-s12-pay-window.test.ts:316 — 'keyboard: arrows move between tabs, cross, Escape and a c
- pages-site-and-security.test.ts:103 — 'a poster\'s HTML in the list renders as text, never execu
- pages-site-and-security.test.ts:228 — 'the sign-in page says what it asks for, and an error code
- pages-site-and-security.test.ts:258 — 'a private repository: not listed, not rendered by direct 
- pages-site-and-security.test.ts:297 — 'clicks through two pages with nothing answering 404', asy
- pages-site-and-security.test.ts:399 — 'a repository that turns private after listing is gone fro
- pages-site-and-security.test.ts:415 — 'PF59: a merge the maximum did not cover does not blame th
- pages-site-and-security.test.ts:557 — 'each names its next step', async () => {
- pages-site-and-security.test.ts:608 — 'shows "None open right now" and one way in to /start/, in
- pages-site-and-security.test.ts:615 — 'the empty board shows no example bounty', async () => {
- pages-site-and-security.test.ts:636 — 'fits a 390-pixel phone, light and dark, and at 1440', asy
- pages-site-and-security.test.ts:673 — 'START: the command and both prompts copy exactly, and say
- pages-site-and-security.test.ts:695 — 'START: Post and Solve switch in place, /start/#solve open
- pages-your-page-wrap.test.ts:46 — 'the owner\'s payment card: the title wraps inside its row
- pages-your-page-wrap.test.ts:57 — 'the solver\'s list: the solution title wraps inside its r
- s8-board-page.test.ts:100 — 'B1: Open and Completed are two links with their totals, t
- s8-board-page.test.ts:117 — 'B1: the totals are absent until the answer comes', async 
- s8-board-page.test.ts:153 — 'B2: opened directly, the completed address shows the comp
- s8-board-page.test.ts:164 — 'B3: the completed controls are the search and two sorts; 
- s8-board-page.test.ts:180 — 'B3: Newest is by completion, the drawing order; Highest r
- s8-board-page.test.ts:241 — 'B8: a search with no match says so; a failed answer says 
- s8-board-page.test.ts:276 — 'the Open list keeps its own empty message and its clear b

## Proof

A temporary test (not committed, removed before the commit) checked a poll that turns true after three seconds:

- With the setting (`scripts/vitest.config.mjs`): 1 passed.
- Without it (the same file with the `expect` line removed): failed after about 1 s with "Matcher did not succeed in time".

## Local runs

- `node scripts/workspace.mjs check` and `tsc --noEmit -p tsconfig.json`: pass.
- `node scripts/workspace.mjs build`: pass.
- `node scripts/suite.mjs platform tests/platform/version.test.ts tests/platform/llms.test.ts tests/platform/build.test.ts`
  (the suite builds the platform first): 3 files, 15 tests passed. Run on Node 26.14 locally; `.node-version` pins 24.11.0.

## Done when

- A poll that turns true after three seconds passes with the setting and fails without it (see Proof).
- Every `expect.poll` with no timeout of its own waits up to 30 s (`scripts/vitest.config.mjs`).
- The push run and the full run on `wave/fw2-poll-wait` are green on every job (recorded in the pull request).
