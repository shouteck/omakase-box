# Contributing

[AGENTS.md](AGENTS.md) has the rules every change follows. [STATUS.md](STATUS.md) says where things are, [PLAN.md](PLAN.md) what comes next, and [KITCHEN.md](docs/box-v4/KITCHEN.md) how a unit of work runs. To start with an agent, open the project and give it `START.md`.

- `packages/box-bounty` and `packages/box-cli`: the command-line tool
- `packages/box-platform`: the website, omakasebox.dev

## Build

This needs Node 24.

```bash
git clone https://github.com/shouteck/omakase-box
cd omakase-box
npm ci --prefix scripts/tooling --ignore-scripts
node scripts/pnpm.mjs install --frozen-lockfile
node scripts/pnpm.mjs build
npm install -g ./packages/box-cli
omakase-box setup
```

## Test

```bash
node scripts/verify.mjs test:box-bounty test:kitchen
```

## Older work

The first Box platform is on the branch `archive/box-platform-2026-10`. Files removed in wave K52 are at the tag `history/before-K52`: `git show history/before-K52:<path>`.
