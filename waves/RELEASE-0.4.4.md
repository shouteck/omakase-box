# Release 0.4.4

Owner decisions: none

Scope: release the Monid no-CLI posting and payment changes (#56 and #58) with the matching agent docs and site copy (#60 and #61). Bump the npm CLI, Agent Skill and plugin, hosted MCP Worker and MCP Registry metadata. Publish the matching skill to ClawHub; no Glama. This cut changes no payment behavior.

## Plan

1. Run CI and the poster-to-paid rehearsal with local stand-ins.
2. Pack the merged CLI for the owner to publish; synchronize the skill repository and deploy the merged Worker.
3. Update both listings and verify each public surface against the same version.

## Done when

- CI and the local poster-to-paid rehearsal are green. No live payment or bounty is created.
- npm, the public skill and plugin, MCP initialize, the MCP Registry and ClawHub report 0.4.4. The Worker build SHA matches the release commit on master.

## Changed expectations

- tests/platform/pf6-registry.test.ts::validates the remote-only document against the vendored schema — pin the new release version and describe poster approval without implying that payment must be manual.
