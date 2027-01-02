# GN1: a bounty that is gone says so

Base: `dc1e39ac` (`origin/master`) · Branch: `shouteck/gone-bounties`

## What changed

- **The website.** A bounty whose branch is deleted leaves the website, as one whose issue is deleted does (owner,
  2 January 2027). Only while its issue is open and nothing is accepted: nobody can solve it then. The circle's question
  also asks for the branch. When it is missing, the branch and then the issue are read again before anything is removed.
  A closed or an accepted bounty stays as it is, because `close` removes the branch itself.
- **`take` and `submit`** refuse `bounty-not-open` before anything is made or sent: `<id> is no longer available: its branch
  was deleted on GitHub`, `…: its issue was deleted`, or `…: its project is private or was deleted`; GitHub
  answers the same for a private project as for a deleted one. Before, `take` failed in the clone and
  `submit` in the pull request, after the push. One missing only from the website refuses `board-unread` as before, in clearer words.
- **A solver's `status`** says the same. Before, it went on saying `submitted #<n>, waiting for @<poster>` for a deleted
  issue. When the issue or the project is gone it adds that anything earned is still on omakasebox.dev/me.
- **The poster's `status`** says `Omakase Box: not listed, its branch was deleted on GitHub. Close it, then post it again.`
  For a private project it says `Omakase Box: not listed, because the project is private. Anything owed is still on
  omakasebox.dev/me.` In `--json` the bounty's `board` has `branchDeleted: true` or `projectPrivate: true`.
- **`close`** no longer says `Nothing was accepted.` of a bounty the website does not list: one that left the website may
  have been accepted before. It points to omakasebox.dev/me instead.
- A 410 from GitHub, its answer for a deleted issue, reads as a 404 does.

## Known limits

- The website notices a deleted branch within a round, so within about a minute for up to 100 bounties. Until then the
  page still shows the bounty; `take` and `submit` already refuse it.
- Putting the branch back does not list the bounty again. The poster closes it and posts again.
- `take`, `submit` and a solver's `status` ask GitHub for the branch once more. The poster's `status` asks for the
  project and, when the bounty is open, its branch, only for a bounty the website does not list.
- Confirming a missing branch takes two of a run's six reads, so a run removes two such bounties and the next goes on.
- The `posted` call does not ask for the branch. A bounty named to it again by hand is listed until the next round.

## Changed expectations
- fx1.test.ts::an id the website does not know is still to be checked — the refusal has clearer words and no longer says `nothing was taken`, which `submit` printed too
- pf5.test.ts::asks for every open bounty in one batch and keeps each one's facts — five of its six bounties are issues without a branch, and their line now says so
- tests/box/bounty/bt61-text.snapshot.json — `look` of an id the poster has no bounty for also says that GitHub has no issue of theirs for it
