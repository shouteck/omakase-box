# FX1: what the commands say and do

Milestone: launch · Base: `0bc0c3a8` (`origin/master`) · Branch: `shouteck/fx1-command-fixes`
Horizon: short

## What changed

- `setup` compares its version with the installed `omakase-box`: a copy in npx's cache or a `node_modules/.bin` on PATH
  does not count. It reads that copy's version by its full path. The published command is
  `npx -y omakase-box@latest setup`.
- `look <id> <n>` names the conflicting files (quoted, at most five) directly above the last `next:` line.
- `status` on a bounty above the poster's maximum names `omakasebox.dev/me` and says nothing about waiting; `--json`
  `next` is null. A line for a pull request stays.
- `take` with an open pull request of the signed-in account starts the folder at its head, so `submit` updates it.
- A lost connection is `github-unreachable`, for `gh`'s words and for Git's clone, fetch, push and ls-remote. A website
  that does not answer or answers 5xx is `board-unread` with "try again later". A solver's `status` that cannot read
  GitHub states no stage.
- `post` of an open task with another reward refuses `already-open` and says what stands on the bounty.

## npm, as read in its source (libnpmexec, npm 11.21.3) and run against a stand-in registry

With `omakase-box` 0.4.3 installed globally and 0.4.4 the registry's latest: `npx -y omakase-box` runs the global 0.4.3
(a bare name that has a global bin is run from there); `npx -y omakase-box@latest` runs 0.4.4 from npx's cache (a tag is
resolved against the registry first).

## Not changed

`accept.ts`, `close.ts`, the `close` texts. `nextStep` in `render.ts` takes one more argument.

## Changed expectations

- bt114.test.ts::the first line states the reward and links the bounty; the sections keep their names — the published setup command names `@latest`
- bt115-take.test.ts::a repository the solver can push to: one folder on box-solve/<id> at the bounty commit; no request reaches GitHub — `take` now reads the account's pull requests; the test asserts that nothing is written
- bt115-take.test.ts::a repository the solver cannot push to: still no fork, and no request for one — `take` now reads the account's pull requests; the test asserts that nothing is written
- bt117-solve2.test.ts::neither the website nor GitHub can be read: "in progress in <folder>; GitHub could not be read" — `status` states no stage when GitHub cannot be read
- p3.test.ts::a pull request on the second page of the list is found; a list that cannot be read pushes nothing and status says so — `status` states no stage when GitHub cannot be read
- pf15.test.ts::a new issue says: sign in at the board and set up how you get paid; its block has no pay-to — the published setup command names `@latest`
- pf26.test.ts::with GitHub unreadable, a solution the website says is accepted is said, as the website names it — `status` states no stage when GitHub cannot be read
- pf6.test.ts::the skill is a trusted front door to local execution and read-only discovery — the published setup command names `@latest`, and the test's command scanner reads that form
- post.test.ts::makes one issue and one branch: the second says already open, whatever the reward or the line endings — another reward now refuses `already-open`; the same reward shows the bounty as before
- pages-site-and-security.test.ts::the install line names what the release attaches, and the source lines give a real box — the published setup command names `@latest`
- pages-site-and-security.test.ts::START: the command and both prompts copy exactly, and say Copied for a moment — the published setup command names `@latest`

Test setup, with the same expectations: the waiting pull request in `bt115-take.test.ts` is another account's, and the
second-page case in `post.test.ts` posts with a $5 reward. `llms.test.ts` names the new command in its list of steps.

## Done when

- a. Type check and build pass.
- b. `fx1.test.ts` and the changed test files pass.
- c. `node scripts/test-edit-gate.mjs --wave FX1 --base origin/master` exits 0.
- d. The push run is green, and one full run (`run=full`) on the final commit is green on every job.
