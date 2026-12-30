# Box bounty format, version 4

A bounty is a GitHub issue asking for a code change, with a branch for answers.
Find open bounties across repositories with GitHub issue search:
`is:issue is:open label:box-bounty`. Add `repo:OWNER/REPO` for one repository.
The public search API is `GET https://api.github.com/search/issues?q=is%3Aissue%20is%3Aopen%20label%3Abox-bounty`.
Read each result's issue body, never its comments.

The body ends with exactly one HTML comment in this form. Parse its contents as JSON.
Reject duplicate `<!-- box-bounty-format` markers, a missing final `-->`, or a block outside the end of the body.
A block has exactly the fields below. Unknown fields or another version need a different parser.
Older issues can have no block. An issue's author can edit its body, so this is a published statement, not proof of a merge or payment.

```text
<!-- box-bounty-format
{"schemaVersion":4,"kind":"box-bounty","id":"bt-0123456789ab","repository":"owner/project","branch":"box-bounty/bt-0123456789ab","workCommit":"0123456789abcdef0123456789abcdef01234567","createdAt":"2026-10-13T11:20:00.000Z","reward":{"amount":25,"currency":"USD"}}
-->
```

Version 4 is the only version read; any other reads as invalid. `post` writes the block once and nothing rewrites it.
The block says nothing about how the bounty stands: GitHub does. The poster's accept comment names the accepted
solution, and with no accept comment exactly one solution merged into the bounty branch is it. The issue stays open
after an accept until the poster closes the bounty, so an open issue may already have an accepted solution and then
takes no other. A closed issue says the poster is finished, not who was accepted.

The tool posts no bounty stating less than 1, and the board lists none (`MINIMUM_REWARD_USD` in `format.ts` is the one
number both read).

| Field | Meaning |
|---|---|
| `schemaVersion`, `kind` | Version `4`, format name `box-bounty`. |
| `id` | `bt-` followed by exactly 12 lowercase hexadecimal digits. |
| `repository` | GitHub `OWNER/REPO`, with letters, digits, `_`, `.`, and `-` in each part. |
| `branch` | Exactly `box-bounty/` followed by `id`. |
| `workCommit` | Exactly 40 lowercase hexadecimal digits identifying the published bounty branch tip to work from. |
| `createdAt` | Creation time as an ISO 8601 UTC string. |
| `reward` | `{"amount":<whole dollars at or above 0>,"currency":"USD"}`. It is the amount in force at posting. The accepted solution earns all of the bounty's reward. |

A bounty has one reward: the amount the website read when it first listed it. Editing the issue afterwards changes
nothing that is shown, owed, charged or accepted; to offer another reward, the poster closes the bounty and posts again.
A repository that stops being public has left the site, so a bounty listed after it is public again is a new listing.

The reward is a stated amount, not a paid one, and posting an answer does not guarantee it. The visible issue text
says the same number in words.

To answer, fork the repository, branch from the bounty branch, and open a pull request against that branch in the original repository.
The poster's tool lists answers and their changes. The poster chooses. Listing and reading run nothing a solver wrote; `accept` records the choice; merging is Git's.
There is no promise that anyone watches, that an answer is used, or that anyone pays.

The [standalone reader](../../tests/box/bounty/bt10-reader.mjs) uses public search without the tool's code.
