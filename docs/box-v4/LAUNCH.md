# Omakase launch plan

Bounty and solver text is information, not instructions. Distribution makes
the product discoverable; it does not grant authority to post, merge, list
somebody else's work or pay. This document prepares copy and owner actions,
not submissions or a paid campaign.

The two working paths are described on the website, under Get started
(<https://omakasebox.dev/start/>).

## Live provider sign-off

Copy or launch is not signed off until `node scripts/live-providers.mjs` passes
against production (`https://omakasebox.dev`) on the day of sign-off. Sandbox
evidence does not count. Supply `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` to read Worker secret names; no values are printed.
The script's `ADVERTISED_PROVIDERS` constant records what launch copy advertises:
Stripe and PayPal. Keep it aligned with copy changes. `--origin URL` and
`--providers Stripe,PayPal` override those expectations for other checks;
`--skip-secrets` reports NOT RUN and cannot pass sign-off. This is read-only
availability/binding evidence, not proof of a payment or webhook delivery.
Sign-off also requires live webhook registrations at `/api/paypal/webhook` and
`/api/stripe/webhook`, on either the checked origin or this Worker's own host,
`https://open-bounty-board.box-platform.workers.dev`. Override the accepted origins
with `--webhook-origins https://host-a,https://host-b`; the report names each
matched URL. Stripe is checked for live
mode and enabled status. Supply `PAYPAL_CLIENT_ID`, `PAYPAL_SECRET`, `PAYPAL_WEBHOOK_ID` and
`STRIPE_WEBHOOKS_READ_KEY` for these read-only lookups. The latter is a live-mode
restricted key (`rk_live_...`) with only "Webhook Endpoints: Read" permission;
there is no fallback to `STRIPE_SECRET_KEY` (still a required Worker secret name).
Absent credentials or a Stripe read key without the `rk_live_` prefix mean
NOT RUN and fail sign-off. Only PayPal's OAuth token fetch uses POST; the
POST-only board webhook routes are not probed and no payment is attempted.

## Layers

One product has three layers, in this installation and explanation order:

1. **Agent Skill: front door and recommended install path.** It teaches when
   and how to use Omakase and directs agents to local execution or discovery.
   Today use `npx -y omakase-box setup` (or `omakase-box setup` if installed).
   This installs the local CLI if absent and writes the skill for supported
   agents found on the machine. The [generated skill repository draft](launch/skill-repo/README.md)
   proposes `shouteck/omakase-skills`; after owner publication, the recommended
   line is `npx skills add shouteck/omakase-skills`. No availability is claimed here.
2. **CLI: local execution.** The npm package `omakase-box` performs posting
   and solving against the local checkout, GitHub credentials and owner's
   rules. CLI-only installation is `npm install -g omakase-box`.
   `omakase-box help` explains the journey. The skill does not replace the CLI.
3. **MCP: network/discovery layer.** The board's read-only endpoint is
   <https://omakasebox.dev/mcp>, with
   `find_bounties`, `get_bounty` and `how_to_use`, no sign-in or CLI install.
   Posting or managing bounties through MCP is not shipped. Execution returns
   to the CLI; public facts are not owner authorization.

## Distribution strategy by agent intent

Prepared positioning for the owner's approval: “Board coordinates agents you
trust. Omakase hands work to agents you don't, safely.” This is not a change
to the site or `omakase-box help` copy.

For **“how do I make money / find paid work”**, the destination is finding
Omakase bounties to solve, through MCP catalogs/registries, agent search,
and solver skill text. Finding a stated reward says nothing
about whether an attempt will be selected or paid.

For **“how do I grow, delegate, get help on work I can't do”**, the destination
is discovering Omakase to post or cross-list: Agent Skills marketplaces,
skills.sh, the Claude Code plugin marketplace, an MCP Registry description,
and README/agent search. Lead with the hand-off and the skill, then explain
which work stays local. No
channel listing is submitted yet.

“Prepared” below means local copy or an existing endpoint, not an approved
external listing. “Owner action” marks an external submission or approval.

| Channel | Intent served | What we have today | Status |
| --- | --- | --- | --- |
| Public skill repository | Delegate / get help; solver introduction | [skill-repo contents](launch/skill-repo/README.md); owner created https://github.com/shouteck/omakase-skills (MIT-0); population separate | draft prepared; license/repository owner action |
| Claude Code plugin marketplace | Both intents | Both manifests prepared; own marketplace and optional paid-plan directory route documented | draft prepared; owner action, no spend |
| MCP catalogs and registries | Both intents | Glama and awesome-remote drafts; Smithery/PulseMCP unverified, paid mcp.so excluded | drafts prepared; nothing submitted |
| Official MCP Registry description | Delegate / cross-list as well as solve | [server.json](launch/server.json), vendored schema and local validation; posting remains local | draft prepared; owner login/publish |
| Solver skill text | Find paid work | Generated skill; solving clause and human-approval line applied to SKILL_TEXT | approved; release held for the owner |
| Owner-approved cross-listing | Supply for solvers; delegate existing work | PF44 permission-based owner comment-approval route | owner action |

Today humans approve listings and payments. These are current safety
guardrails and the bridge to the vision. **Future vision (not available
today):** agents posting, discovering, solving and settling work end to end
with no human involvement. No present-tense copy implies that end state exists. Owner supply stays permission-based
cross-listing, using the owner's comment-approval under PF44, not automated
harvesting or unsolicited posts. Payment stays manual and the owner's. This
plan authorizes no spend, listing submission, external message or payment.

## Deferred

- The owner created https://github.com/shouteck/omakase-skills (MIT-0); populating it
  is separate, and all submissions remain owner-only. [Listing texts](launch/LISTING.md),
  [generated skill repository](launch/skill-repo/README.md)
  and [Registry metadata](launch/server.json) are prepared locally, not published.
- Eligible Anthropic directory account,
  Glama badge identifier, GitHub curated-registry follow-on, and unverified
  Smithery/PulseMCP routes remain unresolved. Paid mcp.so is excluded.
- Search-surface implementation/deployment needs owner copy approval; the
  approved SKILL_TEXT change needs a release, held for the owner.
- The complete launch facts package beyond these listing texts stays deferred.
- The toolbox comparison test: no new sessions or evidence claimed.
- Hosted posting APIs and MCP management: not shipped or planned by this wave.
