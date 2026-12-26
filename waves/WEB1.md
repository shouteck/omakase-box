# WEB1 wave: code nothing reaches in the board

Station: platform. Brief: remove what nothing reaches any more in packages/box-platform. No behaviour, wording, layout
or database change. Branch wave/WEB1 from master 51732560.

## What was removed, and the proof

Each name was searched in packages, tests, scripts and kitchen.

- `components/Methods.jsx` (LABELS, MethodLine, MethodList): `git grep -n "Methods\.jsx\|MethodList\|MethodLine"` finds
  nothing outside the file. The `LABELS` in bt61-agreement and json-agreement are those tests' own tables.
- `components/ui.jsx`: Title, Section, SideSection, Facts, Primary, Soft, CodeBlock, CommandWindow, TheirWords, Stale,
  Badge, Button, Empty, Row, Rows, Table. `git grep "import .*ui\.jsx"` shows the only names imported: Quiet,
  SampleNote, fmtDate, fmtTime, plural (Soft was imported by Methods.jsx alone). No test imports the file.
- `components/Copy.jsx`: imported by ui.jsx's removed blocks only.
- `Glyph` (Bounties.jsx), `EthMark` (icons.jsx), `throughHere` and `connectWords` (pay-ways.ts), the type `SetupKind`
  (payment-setup.ts): `git grep -w` finds the definition only.
- Two unused imports in paypal-pay.ts: `tsc --noUnusedLocals` named them.
- CSS: `.window`, `.story`, `.arrive` with their two keyframes (globals.css); `.pj`, `.kbd`, `.shade`, `.signouts`, `.bt`,
  `.stp`, `.cc.ppal`/`.on1`/`.on2`, `.scan .ok` (site.css). No class attribute or classList call uses them.

No test was changed or removed: no test covers only what went.

## Checked on the built site

`next build` of master and of the branch: the pages' HTML is the same apart from asset names and script tags. The
compiled CSS loses only the rules above and the utility classes and theme variables that the removed components alone
used; no `var()` left in it, or in a component, points at a removed variable.

Local: typecheck green; pf15, paypal and pages-site-and-security: 89 pass, 1 fails ("the install line names what the
release attaches", `omakase-box: command not found`), and that one fails the same way on master on this computer.

## Left in place

- `src/agent-input.ts` (agentJson, agentSlot): nothing imports it. Removing it also needs its line in
  `docs/box-v4/register.json`, or the walkthrough coverage test fails; that folder is outside this wave.
- Used by tests only, and the tests also protect live behaviour: `isSetUp` (pf15), `paymentSetup` (pf59),
  `ownerRecord`, `notCountedOnRecord` (payments).
- `paymentSetupFacts` takes an unused `env` and has a branch with two equal arms: a simplification, not dead code.
- `?vault=return` in MeView.jsx: nothing on the board builds that address now; removing it would change which tab an old
  link opens.
- `.om.dark` rules in site.css: no element gets the class; they sit beside the live dark-mode rules.
- Theme tokens in globals.css that no page uses now (the contrast test reads some of them).
- CSS was checked class by class, not selector by selector: a selector whose classes are all used but never together
  would not have been found.

## Database, listed and not dropped

Tables no code reads: `pay_repositories`, `payment_preferences`, `paypal_vault`, `paypal_vault_setup`. Columns:
`pay_settings.limit_per_bounty`, `bounties.merge_rail`.
