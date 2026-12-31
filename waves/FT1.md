# FT1: reading one bounty gives the whole task

Branch `shouteck/ft1-whole-task`, from `616741e19fd396f00cfcaf9e0496fc1b1b2bde29` (origin/master).

## What changed

### The website's answer for one bounty
- `bountyDetail` (`packages/box-platform/src/feed.ts`) puts the whole stored task under `bounty.poster_says.task`. The stored task is at most 65,536 units (`refresh.ts` `TASK_MAX`, unchanged).
- `capTask`, `TASK_CHARS_MAX`, `TASK_JSON_BYTES_MAX`, `DETAIL_BYTES_MAX` and the second pass that shortened the task to fit are removed.
- `task_truncated` is removed from the answer, from `DETAIL_SCHEMA` in `calls.ts`, and so from `/bounties/<id>.json`, the `get_bounty` MCP call and `/openapi.json`, which all read `calls.ts`.
- The list (`/bounties.json`, `find_bounties`), its limits and `PAGE_BYTES_MAX` are unchanged.

### The tool's limit for one answer
- `packages/box-bounty/board.ts`: `BOUNTY_ANSWER_BYTES_MAX = 6 × 65,536 + 32 × 1024 = 425,984` bytes. Derivation in the comment above it: the website writes the task as JSON, where the longest escape is six bytes (`\uXXXX`) per unit, so the task takes at most 393,216 bytes; the rest of the answer is under 32 KiB (a title of at most 300 units escapes to 1,800 bytes; each of at most 50 solutions is about 400 bytes, 20,000 in all; links, payment and fixed fields make up the rest).
- The limit applies to the reads of one bounty's answer: `readBountyDetail` (look, take, submit, status and the others) and `readDetails` (several bounties in one command).
- `ANSWER_BYTES_MAX` (64 KiB) is unchanged for the other answers the tool reads (posting, acceptance, and so on). `FEED_PAGE_BYTES_MAX` (100 KB, the list) is unchanged.

### `look <id>` in the tool
- `packages/box-bounty/solving.ts`: `readTask` no longer reads `task_truncated`; `BountyTask` loses `taskTruncated`; `renderTask` loses the line `The rest is on the issue: <address>`. Nothing else in the text output changed. The issue address is still in the JSON as `issue`. It was shown in the text view only by that line, so the text view no longer shows it.
- `packages/box-bounty/json.ts`: the task document is `box-bounty/look@4`. It loses `taskTruncated` and keeps every other key. The solution document stays `box-bounty/look@3`, because it is a different document under the same command (`look <id> <n> --json`).
- Terminal control characters are cleaned as before; the poster's words are still marked as the poster's.

### Docs
- `docs/box-v4/BOUNTY.md`: the open-field list gives `look@4: kind` and `look@3` without it; the task document is `look@4` without `taskTruncated`; the sentence about a cut task is replaced by "The task is never cut."

### Record
- `tests/box/bounty/SURFACE.txt`, written by `node scripts/surface.mjs --write`: the task fields move from `box-bounty/look@3` to `box-bounty/look@4`. The `look@3` lines for the solution document now show required fields as observed in the run that owns them. `tests/box/bounty/surface.ts` gives `box-bounty/look@4` the owner `json-agreement` and the `kind` values line.

## Measurement (before the build)
Local stand-ins only (`/tmp`, outside the repository): the JSON answer (stringify and the SHA-256 tag) and the MCP answer (the two stringifies and the envelope), Node 26.14.0, 50 runs after 5 warm-ups, times in milliseconds, median and slowest.

| Form (65,536 units) | JSON bytes | JSON median / slowest | MCP bytes | MCP median / slowest |
|---|---|---|---|---|
| plain letters | 75,616 | 0.167 / 0.629 | 152,428 | 0.260 / 0.362 |
| three and four byte characters | 162,998 | 0.382 / 0.469 | 327,192 | 0.363 / 0.554 |
| control characters (longest escape) | 403,296 | 1.078 / 2.725 | 873,324 | 2.583 / 2.767 |

First run of each path in a fresh process: JSON 5.6 ms for letters (includes the first SHA-256 call), 5.0 to 6.0 ms for the three forms; MCP 0.4 ms (letters), 1.2 ms (mixed), 2.2 ms (control characters). No median was over 3 ms, so the build went on. The control-character MCP median (2.58 ms) is the closest to the limit; it is one local machine's number.

## Tests added
- `tests/platform/ft1-whole-task.test.ts`:
  - "the JSON answer holds the whole task: <form>" (four cases: plain letters, three and four byte characters, control characters, 4,001 characters). Checks `poster_says` is exactly `{title, task}` and equals the stored text, and the answer is within `6 × 65,536 + 32 KiB`.
  - "the MCP answer holds the whole task: <form>" (the same four), in `structuredContent` and in the text content.
- `tests/box/bounty/ft1-whole-task.test.ts`: "prints and documents the whole task: <form>" (the same four). Reads `look <id> --json` (`schema` is `look@4`, `task` is the whole text, no `taskTruncated`) and `look <id>` (no "The rest is on the issue" line; the last poster line ends with the task's last words, `FT1-LAST-WORDS.`, or with `!` for the 4,001-character task; the block closes with `[poster text ends]`).
- Break check, done on the working files, then restored and rebuilt: cutting the task to 4,000 characters in `feed.ts` fails all eight platform cases; cutting it in `solving.ts` fails all four box cases.

## Changed expectations
- tests/platform/machine.test.ts::a detail is the entry, the task, the payment and the solutions, and nothing about how the board works — the poster_says of a short task is now `{ title, task }`; `task_truncated` is no longer in the answer, because nothing in the answer is cut.
- tests/platform/machine.test.ts::no page or detail exceeds its stated size — the expectation that the hostile 70,000-unit task is cut (`task_truncated` true) is replaced by the expectation that the whole stored task of 65,536 units is in the answer; the size bound is now `6 × 65,536 + 32 KiB` (it was `DETAIL_BYTES_MAX` = 40,000 bytes, the old cut's bound, which no longer exists).
- tests/box/bounty/json-agreement.test.ts::look <id>: a bounty's task, from the website alone shows the task as the poster's words, names take only while it can be taken, and writes nothing — the task document is `look@4` and has no `taskTruncated`; the accepted case no longer expects "The rest is on the issue: <address>" for a cut task, and it asserts that line is absent, because the task is never cut.

## Checks run locally
- `node scripts/pnpm.mjs run check` (type check): passes.
- `node scripts/pnpm.mjs run build`: passes; the tool was rebuilt after each source change.
- `node scripts/pnpm.mjs run lint` (packages/box-platform): passes.
- `node scripts/proof-map.mjs --check`: passes.
- `node scripts/surface.mjs`: matches the record after `--write`.
- `node node_modules/vitest/vitest.mjs run tests/platform/ft1-whole-task.test.ts tests/platform/machine.test.ts --maxWorkers=2`: 47 passed.
- `node node_modules/vitest/vitest.mjs run tests/box/bounty/ft1-whole-task.test.ts tests/box/bounty/json-agreement.test.ts --maxWorkers=2`: 9 passed.
- The full run on GitHub is the acceptance (see the pull request).

## Principles that changed a decision
- Subtract Before You Add (`.devin/plugins/box-pstack/skills/principle-subtract-before-you-add/SKILL.md`): the cut, its second pass and their constants are deleted, not kept behind a flag; the limit added is the one the worst case needs.
- Prove It Works (`.devin/plugins/box-pstack/skills/principle-prove-it-works/SKILL.md`): the tests run against the built tool and the built stand-in board; the new tests were shown to fail when the cut is put back.
- Minimize Reader Load (`.devin/plugins/box-pstack/skills/principle-minimize-reader-load/SKILL.md`): the task is read in one place (`bountyDetail`), with no re-cut after it.

## Left over and departures
- `packages/box-bounty/args.ts` still says `--json` prints `box-bounty/look@3`; that is the solution document's schema, and the help does not mention the task document. Not changed here.
- `automatic_payment_to` in the detail answer lists one author per pull request and has no cap (`charge.ts` `automaticTo`). The 32 KiB allowance covers the capped parts only; a bounty with very many pull requests paying automatically would exceed `BOUNTY_ANSWER_BYTES_MAX`, and the tool would then report the answer as too large. Not changed here.
- The surface record gives `look@4` the `kind` values `solution|task`, because `LookKind` is one type for both documents. The task document only ever prints `task`.
- Website page: `/api/b/<id>` (`packages/box-platform/src/api.ts`) returns `row.task` with no cut, and `BountyView.jsx` renders the whole text with `Markdown`. The page was not run in a browser here; it is read from the code, not seen.
- Local Node is 26.14.0; the repository pins 24.11.0 (`.node-version`). Local runs used 26; the GitHub run uses the pinned version.
- Order of work: the pstack skills were read after the code was written, not before (the playbook says before). Recorded here as it happened.
