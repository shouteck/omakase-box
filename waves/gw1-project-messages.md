# GW1: a poster's project tells the website about pull requests

Branch `wave/gw1-project-messages`, from `38f8aabf667978f8875c84a541f36b7cf55e504b`.

## What changed

### Website
- `POST /api/github/webhook` (`src/github-message.ts`). A message is a reason to look: it makes one bounty's reading due, and the minute run does the reading. No GitHub call, no secret, no signature.
- `to-do.ts` `readLineOnMessage`: only a bounty the run watches, of the repository the message names. No line, or one due later: due now. One already due: one millisecond later, so a run that holds it leaves it due, and it keeps its place.
- A `ping` or `pull_request` for a repository the website holds writes `github_messages/<repository>` once. Its live bounties are then read every ten minutes, and when a message arrives. `purgeRepository` removes the row.

### Tool
- `post` adds the project's webhook (`webhook.ts`) after telling the website, when the website's address is https. `--json` field `webhook`: true when the project has it, false when it is not known to have one.
- `close` removes the hook with that address when no other issue labelled `box-bounty` is open.
- `gh.ts` `api` takes the empty answer of a delete.

### Texts
- The skill says `post` adds the webhook (`how-to.ts`, and the generated launch skill).
- The read-a-bounty description says a new solution shows "usually within a minute".
- `docs/box-v4/BOUNTY.md` describes the webhook and the field.
- `docs/box-v4/register.json` places the two new files.

## How it behaves
- The row stays while the website holds the repository. Where the project's hook is removed or switched off, its live bounties are read every ten minutes.
- The first `ping` for a repository the website does not hold yet writes nothing; the first pull request message after listing does.
- A list of more than 100 pull requests on one bounty is read over several runs; a change on a page already read shows at the next reading.
- Unchanged: `accept`, payments, the search every minute. `LIVE_STALE_MS` stays a minute (it only marks a reading as not finished). `scripts/watch.mjs` goes by the run's `read_at`, not by one bounty's.
- `SURFACE.txt` is derived from documents printed with no https website, so it does not list `webhook`.

## Tests added
- `tests/platform/gw1.test.ts`: the address, the line's place, the pace, the row.
- `tests/platform/gw1-journey.test.ts`: post, ping, solution, message, one run, the website shows it.
- `tests/box/bounty/gw1.test.ts`: adding and removing the hook.
- `tests/box/bounty/github-fixture.ts`: the stand-in `gh` answers the hooks endpoints. The other existing tests expect what they did, but for one list.

## Changed expectations
- bt82.test.ts::lists every outward call exactly — two calls are added to the exact list: `post` adds the webhook and `close` removes it

## Result
- Carried by: area bot, Claude Code / claude-sonnet-5-6
- Lenses: Security: hostile messages tried (other repository, unknown bounty, other branch, long branch name, other event, not JSON, over 1 MB, a made-up "merged"); none changes a solution, an accept or a payment.
- Method: feature playbook, no subagents (task rule). Laziness protocol: the message uses the existing read line and run, with no new table or queue. Idempotent operations: a second `post` or `close` finds what is there and converges. Boundary discipline: the message is read at the handler and only an id and a repository name go on.
- Level: test-verified; no real GitHub webhook was created or received.
