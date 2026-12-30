# FW2: one wait for every polled check in the platform tests

Base: `863867271a61d3ee15c312c200ccfc6f4844febc` (`origin/master`) · Branch: `wave/fw2-poll-wait`

## What changed

- `scripts/vitest.config.mjs` sets Vitest's `expect.poll.timeout` to 20000 ms: `expect: { poll: { timeout: 20000 } }`. A
  check written as `expect.poll(...)` with no timeout of its own now waits up to 20 s instead of 1 s. A check that names its
  own timeout keeps it. The poll interval (50 ms) is unchanged.
- No test, expectation, retry, skip or product code changed.

## Why

- The platform suite's page checks use `expect.poll` for text and state that settle after a page load. Some of them need
  more than one second on slower hosts.
- The per-test limit is 30 s on Linux and macOS and 60 s on Windows. At 20 s the poll's own message is reached before the
  test's limit, on every system, so no test limit had to change.

## Counts

- `expect.poll` calls in `tests/platform`: 211, in 10 files. No other test directory uses it, so the setting reaches only
  the platform tests today.
- Polls that expect something not to happen: 20 single-line `toBe(0)` absence polls (they pass at once when the state holds)
  and 2 `.not` waits for a state to end. No poll is wrapped in `rejects`, `toThrow` or a `catch`, so no test relies on a
  poll failing within a second. A run where an absence poll never passes now reports after up to 20 s.
- Tests with a poll: 109. Of these, 105 use the default limit (30 s Linux and macOS, 60 s Windows); 4 name a larger limit
  (120 s or 60 s) and are unchanged.
- Polls with their own timeout are unchanged: 60 s and 30 s in `stripe-row-page`; 10 s, 3 s and 5 s in
  `pages-site-and-security`.
- No poll runs inside a `beforeAll` or `beforeEach`.

## Changed expectations

- scripts/vitest.config.mjs — sets the default wait of expect.poll to 20 s; no test expectation, retry or skip changed.

## Proof

A temporary test (not committed, removed before the commit) checked a poll that turns true after three seconds:

- With the setting (`scripts/vitest.config.mjs`): 1 passed.
- Without it (the same file with the `expect` line removed): failed after about 1 s with "Matcher did not succeed in time".

## Done when

- A poll that turns true after three seconds passes with the setting and fails without it (see Proof).
- Every `expect.poll` with no timeout of its own waits up to 20 s (`scripts/vitest.config.mjs`).
- The push run and one full run on `wave/fw2-poll-wait` are green on every job (recorded in the pull request).
