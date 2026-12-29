# AP1: remove `apply`; `accept` ends a bounty

Milestone: launch · Base: `3fb0887d` (`wave/ST1`) · Branch: `wave/AP1`
Owner decisions: the command `apply` is removed; the words of the skill text and the next steps, as given in the brief
Horizon: short

## Outcome

Omakase Box delivers solutions. The poster picks one with `accept`, and that ends the bounty. Bringing the code into a branch is
Git's. The tool has ten commands: post, status, look, accept, close, discover, take, submit, setup, help.

## What changed

- The command, its options, help line, JSON document and exports are gone, with `answer.ts`, `ignored.ts` and `ownerMerge`,
  which nothing else used.
- `accept` never merges into or changes the poster's working branch. After it records the acceptance it does the same clean-up
  `close` does (`finishBranch`), only when the accepted commit is contained in HEAD or GitHub marks the pull request merged.
  Running the same `accept` again does the clean-up that became possible since. A clean-up that cannot finish leaves the
  acceptance standing and prints `Branch kept: …`; JSON carries `branchKept`.
- Printed next steps offer `accept` alone; an accepted solution reads `next: #<n> is accepted`.
- The skill text's command block and five bullets are the given words; the skill repository copy is regenerated.
- Docs, the website's `/start` page, the local rehearsal and the sandbox run scripts follow. Sandbox run 6 is "merge, then
  accept". The demo replay merges with Git, then accepts.
- No tracked product or test file names `.gitignore` any more, so it is inert and the workflow's re-include of it is gone.
- The rules for who is owed and the website's payment code are unchanged.

## Surface removals (ordered by the brief)

- command `apply`, its options and positionals
- JSON document `apply@4` and its fields
- refusals `accept-incomplete`, `ignored-file-in-the-way`, `merge-conflict`, `merge-failed`

## Done when

- a. `ap1-accept.test.ts::not merged: the working tree, HEAD, index and bounty branch are untouched`
- b. `ap1-accept.test.ts::merged by hand, then accept: owed, the pull request marked merged, the branch gone, one comment`
- c. `ap1-accept.test.ts::accept, then a merge by hand, then accept again: the same end state, still one comment`
- d. `ap1-accept.test.ts::merged on GitHub and in the default branch, then accept: the branch is gone, one comment` and
  `ap1-accept.test.ts::merged on GitHub into the bounty branch only, then accept: the branch is its one holder and stays`
- e. `ap1-accept.test.ts::in the middle of an unfinished merge, with uncommitted changes: accepted, nothing lost`
- f. `ap1-accept.test.ts::a clean-up GitHub refuses: accepted, exit code 0, the Branch kept line, and branchKept in JSON`
- g. `ap1-accept.test.ts::apply is an unknown command, and no help, printed line, page or skill text names it`
- The push run and one full run are green on the final commit.

## Changed expectations

- answer.test.ts::a conflict with .box/ untracked — the default state — is left to Git, and the bounty stays open — the clash is met by git merge, not by apply; status and the following accept are still checked
- answer.test.ts::changed, added and deleted paths are all carried into the merge — the merge is made with git merge; the paths it carries are still checked
- answer.test.ts::an answer lands at answered and waits; apply is a separate command that merges it naming the bounty — retitled or rewritten without apply: the merge is git merge and accept ends the bounty
- answer.test.ts::a conflicting answer reports the paths dry — no merge ran — and apply still proves the abort boundary — retitled or rewritten without apply: the merge is git merge and accept ends the bounty
- answer.test.ts::an added-file answer applies and lands its bytes naming the bounty — retitled or rewritten without apply: the merge is git merge and accept ends the bounty
- answer.test.ts::apply on a dirty path the merge would overwrite is a named refusal, not damage — proved only what apply's merge did to the poster's tree; accept writes nothing there
- answer.test.ts::apply names what it lacks; close ends an open bounty once — retitled or rewritten without apply: the merge is git merge and accept ends the bounty
- answer.test.ts::nothing a solver wrote runs — look fires no filter, driver or hook, and apply runs no hook — retitled or rewritten without apply: the merge is git merge and accept ends the bounty
- answer.test.ts::an autocrlf=true checkout lands an existing-file change — a CRLF-clean file is not a false dirty refusal — proved only what apply's merge did to the poster's tree; accept writes nothing there
- answer.test.ts::a solver-added path that exists ignored in the worktree is a named refusal — porcelain never lists ignored files — proved only what apply's merge did to the poster's tree; accept writes nothing there
- bt10.test.ts::apply leaves the issue text, edits included, exactly as it was — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt10.test.ts::malformed metadata refuses a merge, and never prevents outside close or branch removal — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt102.test.ts::signed in as another account, the poster's own issue is refused — apply is replaced by accept, or git merge then accept; the payment, refusal and comment checks stay
- bt102.test.ts::a live branch at another commit, or gone, is refused — look still refuses a moved branch; accept records the choice and never merged the branch's content, so that refusal was apply's
- bt102.test.ts::edited by an account GitHub does not name counts as another account — apply is replaced by accept, or git merge then accept; the payment, refusal and comment checks stay
- bt102.test.ts::a reward other than this machine's does not wait (BT103: no setting of this machine is a term of a bounty); the poster's own edit is not held — apply is replaced by accept, or git merge then accept; the payment, refusal and comment checks stay
- bt102.test.ts::merged and pushed: the next copy finds the merge there and writes nothing on GitHub — apply is replaced by accept, or git merge then accept; the payment, refusal and comment checks stay
- bt102.test.ts::two copies: the one that looked first merges the accepted solution and posts nothing — apply is replaced by accept, or git merge then accept; the payment, refusal and comment checks stay
- bt102.test.ts::comments that cannot be read: nothing is merged or sent; a rerun writes exactly one comment — apply is replaced by accept, or git merge then accept; the payment, refusal and comment checks stay
- bt102.test.ts::a closed issue with a standing accept for another pull request refuses, and posts nothing — apply is replaced by accept, or git merge then accept; the payment, refusal and comment checks stay
- bt102.test.ts::`${poster ? 'the posting machine' : 'a clone'} whose GitHub writes failed retries after another copy finished: one comment` — the merge is git merge, and a failed accept now answers github-command-failed
- bt102.test.ts::a first copy commented and never closed the issue: the second copy closes it and posts nothing — apply is replaced by accept, or git merge then accept; the payment, refusal and comment checks stay
- bt102.test.ts::the commit in the issue changed after the look: refused — apply is replaced by accept, or git merge then accept; the payment, refusal and comment checks stay
- bt102.test.ts::it keeps nothing once posted: status lists the account's issues once, and an edit by another account needs --reward — apply is replaced by accept, or git merge then accept; the payment, refusal and comment checks stay
- bt102.test.ts::look, then apply, with no shared notes: the exact solution is merged and the issue closed — apply is replaced by accept, or git merge then accept; the payment, refusal and comment checks stay
- bt102.test.ts::merged on another copy and not pushed: this copy merges the accepted solution itself and posts nothing — there is no merge by the tool to repeat; accepting again still posts nothing
- bt102.test.ts::a standing accept whose pull request GitHub says is merged: apply on a second copy sends no second accept or comment — apply is replaced by accept, or git merge then accept; the payment, refusal and comment checks stay
- bt102.test.ts::a commit of its own under the bounty: the look names it, and a merge stated again by its own command lands — accept is stated again in place of apply; only apply's printout repeated the commit, look still names it
- bt102.test.ts::signed in as another account after the look: apply refuses before it merges — apply is replaced by accept, or git merge then accept; the payment, refusal and comment checks stay
- bt104.test.ts::with no permission ever given, post and apply run without a prompt or a refusal — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt105.test.ts::the website's record wins with every comment gone: status, look, accept, apply and close say the same — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt105.test.ts::the website is told before the issue is closed, by apply and close too; with no website `recorded` is null — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt105.test.ts::the poster's own pull request is no solution: accept and apply refuse, and nothing is sent — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt105.test.ts::apply still merges the accepted solution while the issue is closed — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt106.test.ts::reward-edited names the present amount; a stated amount must equal it — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt107.test.ts::every refusal changes nothing: a moved or short commit, no commit, an accept of another pull request, a reward edited by another account — the next step offers accept alone; apply is replaced by accept, or git merge then accept
- bt107.test.ts::look with GitHub unreadable: the collected solution and its change print, the last line is the nothing-accepted line without the owed part, and exit is 0; --json asks GitHub for nothing — the next step offers accept alone; apply is replaced by accept, or git merge then accept
- bt107.test.ts::accept, then apply the same pull request: the accept stands, apply merges, and GitHub has one comment — the next step offers accept alone; apply is replaced by accept, or git merge then accept
- bt107.test.ts::accept 61, then apply 62: refused already-accepted with the accept words, and nothing is merged or posted — the next step offers accept alone; apply is replaced by accept, or git merge then accept
- bt107.test.ts::apply alone, with nothing accepted: the merge is the acceptance, and GitHub gets the same one comment accept would post — the next step offers accept alone; apply is replaced by accept, or git merge then accept
- bt107.test.ts::look ends with the line that says what merging means: both settle it with a reward owed; apply once one is accepted; another is told which is accepted — the next step offers accept alone; apply is replaced by accept, or git merge then accept
- bt107.test.ts::apply 2 names pull request 2 after pull request 1 moved: the old commit of 1 is refused, pull request 2 is merged and its accept names it — the next step offers accept alone; apply is replaced by accept, or git merge then accept
- bt116.test.ts::apply without look, after the merge on GitHub: the only comments are the accept comment and Applied, and the branch is kept until the default branch has the merge — apply without look is accept without look; the same comments and branch checks
- bt117.test.ts::a reward another account edited refuses a merge without --reward on the copy that posted it — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt117.test.ts::post on A; B lists, looks and accepts; A shows it accepted and refuses to apply another — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt117.test.ts::post, look, status, accept, apply and close — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- tests/box/bounty/bt119-apply.test.ts:: — renamed to bt119.test.ts: the tests of apply's own merge are removed, the accept, close and merged-solution tests are there
- bt11b-pass.test.ts::a pull request that cannot be read at apply merges nothing — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt11b.test.ts::applying a solution with a recognised link tells the owner whom to pay, twice — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt11b.test.ts::a merged $0 bounty or a bounty closed without merge never mentions pay — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt14.test.ts::a paid apply with no website says the acceptance and that it is not known whether paid — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt15-guarantees.test.ts::foreign attributes and executable source run no sentinel during collection or merge — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt17.test.ts::the posting and collecting journey, command by command — the pull request, look and apply — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt19.test.ts::reads the whole journey as one document that agrees with the text view — applied, --full unchanged — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- tests/box/bounty/bt21.test.ts:: — its one test proved only the state apply's conflicting merge left behind; accept merges nothing
- bt26.test.ts::an apply merge message has no snapshot: line, for a new record and for one carrying a snapshot field — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt37.test.ts::a draft appears as waiting only after it is ready for review — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt37.test.ts::with an upstream: ahead count and `git push`; main and pull refs untouched — proved only apply's next: git push line
- bt37.test.ts::with no upstream: `git push -u origin <branch>`; main and pull refs untouched — proved only apply's next: git push line
- bt37.test.ts::detached HEAD: the local fact without a fabricated publish command — proved only apply's next: git push line
- bt38.test.ts::PL3 (review and decide): their refusals name a next step — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt43.test.ts::prints an account name bare only in GitHub's login shape — apply is replaced by accept in the hostile text, or by git merge then accept
- bt43.test.ts::look prints the solver's lines inside one block, the footer once, and the tool's next step after it — apply is replaced by accept in the hostile text, or by git merge then accept
- bt43.test.ts::a planted failure whose message carries a line break and a next: line prints as one line — apply is replaced by accept in the hostile text, or by git merge then accept
- bt43.test.ts::a refusal and a usage line carrying a typed line break or control print escaped on one line; the declared multi-line refusal keeps its lines — apply is replaced by accept in the hostile text, or by git merge then accept
- bt43.test.ts::a completed post's issue body prints the licence names quoted — apply is replaced by accept in the hostile text, or by git merge then accept
- bt43.test.ts::a solver's file name prints quoted in the status listing, apply's untracked-file refusal and its conflict refusal — the two refusals were apply's merge; the quoted listing is still checked
- bt43.test.ts::a subject merged by one apply is printed by neither apply nor a later apply's conflict refusal — proved only apply's output and its conflict refusal
- bt43.test.ts::a subject merged by apply and published by a later post is printed by neither the post nor the close — apply is replaced by accept in the hostile text, or by git merge then accept
- bt49.test.ts::--full prints the file list and the named line, not one line of the diff — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt51.test.ts::a refused push keeps the branch and says so; close pushes and finishes — apply is replaced by accept, or git merge then accept; accept does not refuse on a changed branch, it keeps it and pushes nothing
- bt51.test.ts::a mark a moment after the push, as on real GitHub, finishes in the same command — apply is replaced by accept, or git merge then accept; accept does not refuse on a changed branch, it keeps it and pushes nothing
- bt51.test.ts::a late mark keeps the branch at the head; the retry completes without a second push — apply is replaced by accept, or git merge then accept; accept does not refuse on a changed branch, it keeps it and pushes nothing
- bt51.test.ts::apply: GitHub marks the pull request merged, then the bounty branch goes; never the default branch — apply is replaced by accept, or git merge then accept; accept does not refuse on a changed branch, it keeps it and pushes nothing
- bt51.test.ts::apply after a hand merge, the same — apply is replaced by accept, or git merge then accept; accept does not refuse on a changed branch, it keeps it and pushes nothing
- bt51.test.ts::a missing branch is never recreated: apply refuses and nothing is merged — apply is replaced by accept, or git merge then accept; accept does not refuse on a changed branch, it keeps it and pushes nothing
- bt51.test.ts::solution 2 pushed onto the branch: apply of 1 merges here, and the branch keeps 2 — apply is replaced by accept, or git merge then accept; accept does not refuse on a changed branch, it keeps it and pushes nothing
- bt51.test.ts::a tip that belongs to no pull request is refused as changed and nothing is pushed — apply is replaced by accept, or git merge then accept; accept does not refuse on a changed branch, it keeps it and pushes nothing
- bt51.test.ts::accept settles a solution though the branch was changed by hand; apply still refuses it — apply is replaced by accept, or git merge then accept; accept does not refuse on a changed branch, it keeps it and pushes nothing
- bt51.test.ts::a pull request force-pushed after collection: apply merges nothing, collects the new head, and the branch stays where it was — apply is replaced by accept, or git merge then accept; accept does not refuse on a changed branch, it keeps it and pushes nothing
- bt51.test.ts::apply's output ends with the push the owner still has to make, and no reminder with it — proved only apply's next: git push line
- bt52.test.ts::the posting machine runs afterwards: it sees the bounty ended, and nothing is done twice — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt52.test.ts::two machines racing: the second has already looked, merges the accepted solution itself and posts nothing — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt52.test.ts::fresh clone, apply: merges, and GitHub marks it merged — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt53.test.ts::5. the solving half is in the README: find a bounty, and connect Stripe to be paid; no permission step — carried from wave ST1, which this branch starts from: the test quotes ST1's decided skill text (see waves/ST1.md)
- tests/box/bounty/bt55.test.ts:: — its one test proved only that apply's refused merge left the tree clean; accept merges nothing
- bt61-agreement.test.ts::the journey: post, apply, close — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt61-journey.test.ts::apply: the merge, the accept and the push still to make — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- tests/box/bounty/bt61-text.snapshot.json:: — apply's help line, next steps and journey row are gone; the journey runs accept in its place
- bt62.test.ts::the static surface is not empty: the walkers found the table, the codes and the refusals — the tool has ten commands, and the four refusals only apply gave are gone
- tests/box/bounty/bt6b-holes.test.ts:: — every test proved only which configured programs apply's merge ran; the merge is now the poster's own Git
- tests/box/bounty/bt6b-second.test.ts:: — every test proved only which configured programs apply's merge ran; the merge is now the poster's own Git
- tests/box/bounty/bt6b-third.test.ts:: — every test proved only which configured programs apply's merge ran; the merge is now the poster's own Git
- bt6b.test.ts::look, accept, status, close and a refused apply run no configured program; the merge itself runs the poster's settings — apply's merge is gone; look, accept, status and close still run no configured program
- bt6b.test.ts::lands a solution as today when every configured command resolves outside the repository — filters applied — proved only which configured programs apply's merge ran
- bt7-cli.test.ts::names and runs the whole CLI journey with omitted ids, preserving unrelated dirty and staged owner files — look, the staged-change refusal and the reset — the parts that proved apply's merge, its staged-change refusal and the revert are removed; the look half stays
- bt7-cli.test.ts::names and runs the whole CLI journey with omitted ids, preserving unrelated dirty and staged owner files — the clash, the merge and the revert — the parts that proved apply's merge, its staged-change refusal and the revert are removed; the look half stays
- bt7-correction.test.ts::an answer names look and apply; hidden characters are escaped in look output; a clashing apply has one next step — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt7-filters.test.ts::a clean apply leaves the working-tree form and a clean status; look prints the stored form and runs no filter; undo is clean too — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt7-git-channels.test.ts::keeps reference hooks disabled through look, apply and close — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt7-refusals.test.ts::a clashing apply is left as Git leaves it, and after `git merge --abort` the worktree and index are as before — proved only apply's handling of a conflicting merge
- bt7b.test.ts::a clashing apply names the files, accepts nothing, and leaves the merge to Git — proved only apply's handling of a conflicting merge
- bt7b.test.ts::apply names a pull request that does not exist — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- github-history.test.ts::a returned .gitattributes names no filter or hook — nothing solver-carried executes on fetch, report or merge — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- github.test.ts::lists facts, collects the answer, applies, closes and removes the branch — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- github.test.ts::collects and applies an answer from outside author %s — nothing a solver wrote runs — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- github.test.ts::keeps the merge when the accept cannot be written, and the rerun accepts without another merge — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- github.test.ts::routes the built CLI post, status and PR commands through the adapter — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- json-agreement.test.ts::shows the task as the poster's words, names take only while it can be taken, and writes nothing — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- json-agreement.test.ts::the collected and applied views — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- pf16.test.ts::states the decision facts, carries the marker, and steers nobody — carried from wave ST1, which this branch starts from: the test quotes ST1's decided skill text (see waves/ST1.md)
- pf27.test.ts::apply of the commit look showed merges nothing; look shows the new commit; apply then takes it — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- pf6-moved-head.test.ts::look reads the head as it is now; apply of the head shown before refuses and merges nothing — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- pf6.test.ts::the skill is a trusted front door to local execution and read-only discovery — carried from wave ST1, which this branch starts from: the test quotes ST1's decided skill text (see waves/ST1.md)
- pf64.test.ts::accept and its payment line: only what one read of the website supports — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- report.test.ts::states who sent it and when, the change, the merge read, flags, the nothing-was-run sentence, and the next command — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- report.test.ts::each pull request is named by its number — no ref is kept, status lists both — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- bt108-runs.test.ts::run 6: merge without accept: exactly one Stripe payment — apply is removed: accept, or git merge then accept, stands in its place and the title says so; checks of apply's own merge result are gone
- account.test.ts::the how-to text tells a solver where to connect a way to be paid, on the address asked — carried from wave ST1, which this branch starts from: the test quotes ST1's decided skill text (see waves/ST1.md)
- llms.test.ts::is plain text in the llms.txt shape: a title, a summary, then sections of links — carried from wave ST1, which this branch starts from: the test quotes ST1's decided skill text (see waves/ST1.md)
- bt65.test.ts::4. every command answers --help with usage, exit 0, and changes nothing — the tool has ten commands
