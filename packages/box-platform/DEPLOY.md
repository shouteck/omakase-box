# Deploying the board

The open bounty board is the website in this folder: a public list of bounties on public GitHub repositories. This guide puts it on Cloudflare's free plan.

Whoever deploys needs a GitHub account, Git, Node 24 and a terminal. Total cost: **$0 a month**. No step asks for a payment card, except that adding the R2 plan for the bounty pictures may ("Bounty pictures" below). If Cloudflare or GitHub asks for one anywhere else, stop and do not enter it: the free route has changed, so read their current free plan before going on.

On the free plans, going over a limit stops the service until the next day; it never charges. Limits, as Cloudflare publishes them: 100,000 Worker requests a day; D1 5 million rows read and 100,000 written a day, 5 GB stored; Workers Logs 200,000 events a day, kept 3 days.

Get the code and install it:

```bash
git clone https://github.com/shouteck/omakase-box.git
```

```bash
cd omakase-box
```

```bash
node scripts/pnpm.mjs install
```

Then move to this folder, where every command below runs:

```bash
cd packages/box-platform
```

| Step | What you do | Where | Cost |
|---|---|---|---|
| 1 | Create a Cloudflare account | cloudflare.com | $0 |
| 2 | Log wrangler, Cloudflare's command-line tool, in | terminal, then browser | $0 |
| 3 | Create the database, put its id in `wrangler.toml`, apply the schema | terminal, editor | $0 |
| 4 | Build and deploy; note the address | terminal | $0 |
| 5 | Create the GitHub OAuth app | github.com | $0 |
| 6 | Set the two sign-in secrets, then try signing in | terminal, browser | $0 |
| 7 | Create and set the GitHub read token (required) | github.com, terminal | $0 |

Once it runs, four things keep it safe, each its own section below: **Applying a migration** (always before the code that needs it), **Keeping a copy** of the database outside Cloudflare, **Restoring the database** to an earlier minute, and **Rolling back the Worker** to an earlier version. **Watching the board** says how a failure reaches you, and **When something has gone wrong** says the order to use them in.

## 1. Cloudflare account

Sign up at https://dash.cloudflare.com/sign-up with an email and a password, and verify the email. Choose the Free plan if asked.

## 2. Log wrangler in

```bash
node node_modules/wrangler/bin/wrangler.js login
```

A browser page asks you to allow wrangler; allow it. Wrangler keeps its login on this machine, so any program you run here as this user can deploy with it, including an agent you ask to redeploy or read logs.

## 3. The database

```bash
node node_modules/wrangler/bin/wrangler.js d1 create open-bounty-board
```

It prints a `database_id`, which is not a secret. If wrangler offers to add it to the config, answer no. Open `wrangler.toml` in this folder and replace the value of `database_id` with it, and commit that edit in your clone so a later deploy keeps it. Do this before step 4; otherwise the deploy reaches someone else's database id and fails. Then apply the schema:

```bash
node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --file schema.sql
```

## 4. Build and deploy

Each Next build writes `/version.json` with the full `git rev-parse HEAD` and UTC build time. CI may supply `GITHUB_SHA` instead; an empty or malformed SHA fails the build. Wrangler also runs this build before bundling, so a deploy cannot reuse an old version file. After deployment, read the public `/version.json` to identify the source commit (responses are not cached).

```bash
node node_modules/next/dist/bin/next build
```

```bash
node node_modules/wrangler/bin/wrangler.js deploy
```

If asked, choose a `workers.dev` subdomain. **It becomes part of the board's public address**, so pick a name you are happy to show. The command prints the address: `https://open-bounty-board.<your-subdomain>.workers.dev`. The steps below call it the board's address. This repository's board is also served at its own domain, **https://omakasebox.dev**, a custom domain on the same Worker set in Cloudflare's dashboard (not in `wrangler.toml`); that is the address users and the launch documents name, and both answer with the same `/version.json`.

Open that address. The board now answers. A new address can refuse secure connections for its first minute. The front page should appear at once; the board cannot ask GitHub about its bounties until step 7. Sign-in says it is not set up until step 6.

## 5. GitHub OAuth app

At https://github.com/settings/applications/new:

- Application name: `Open bounty board`
- Homepage URL: the board's address
- Authorization callback URL (GitHub may call it Redirect URI): the board's address followed by `/auth/github/callback`
- Leave "Enable Device Flow" off.

Register it. The page shows the Client ID. Press "Generate a new client secret" and keep that page open for the next step; GitHub shows the secret only once.

## 6. The sign-in secrets

Each command asks you to paste the value, and it goes straight to Cloudflare. Never paste it into a chat or a file. No redeploy is needed.

```bash
node node_modules/wrangler/bin/wrangler.js secret put GITHUB_OAUTH_CLIENT_ID
```

```bash
node node_modules/wrangler/bin/wrangler.js secret put GITHUB_OAUTH_CLIENT_SECRET
```

To check: open the board's address followed by `/sign-in/` and sign in with GitHub. You come back signed in, and GitHub asks only for your public profile. If it fails, the usual causes are a callback address that differs from the board's, or the ID and secret swapped: correct the app's page, or run the two commands again.

## 7. The GitHub read token (required)

Once a minute the board asks GitHub about the next 100 of its bounties in one GraphQL question, and GitHub answers GraphQL only with a token. Without one, `/bounties.json` says GitHub refused the sign-in and nothing on the board changes by itself. A token also has 5,000 reads an hour, where an address without one has 60.

At https://github.com/settings/personal-access-tokens/new, which makes a fine-grained token:

- Token name: `open-bounty-board`
- Resource owner: your own account
- Expiration: No expiration, or the longest offered. It can only read public repositories.
- Repository access: **Public repositories**
- Permissions: add none.

Press "Generate token" and copy it; GitHub shows it only once. Do not use a classic token. This one cannot read a private repository, which is the point.

```bash
node node_modules/wrangler/bin/wrangler.js secret put GITHUB_TOKEN
```

Paste the token when asked. No redeploy is needed. To check: within a minute or two `/bounties.json` shows `"stale":null` and a `read_at` of the last minute (an empty board shows the same).

**To check a token can answer a GraphQL question**, before a release that needs it, with the token you set (GitHub does not show a set secret again: if you no longer hold it, make a new one and set it). These lines ask for it without showing it, hand it to `curl` on standard input so it is in no command line, history or log, and forget it:

```bash
read -rs TOKEN
printf 'Authorization: Bearer %s\n' "$TOKEN" | curl -sS -H @- https://api.github.com/graphql -d '{"query":"query{repository(owner:\"shouteck\",name:\"omakase-box\"){visibility}}"}'
unset TOKEN
```

It must answer `{"data":{"repository":{"visibility":"PUBLIC"}}}`. An answer with `"message"` or `"errors"` means the token cannot be used.

**If the token has an expiry date, the board stops updating when it passes:** GitHub then answers 401, the board keeps everything it holds, shows what it last read, and `/bounties.json` gives the reason in `"stale"`. Before that date, make a new token and run `secret put` again.

## Applying a migration

A migration is a file in `migrations/` that changes the database's shape. A file that adds goes on **before** the code that needs it: the new code may read a column the old database lacks. A file that drops goes on **after** the deploy: the code before it still reads what it drops. Since PF37 the database records which files it holds, in its `migrations` table, so you ask it rather than remember. From this folder:

1. Ask the board what it holds, saving the answer outside the repository:

   ```bash
   node migrate.mjs
   ```

   It changes nothing. It prints one `wrangler d1 execute … --json --command "SELECT name FROM migrations"` line. Run that line; the answer goes to `applied.json` three folders up, outside the repository.
2. Ask what is still to run:

   ```bash
   node migrate.mjs --applied ../../../applied.json
   ```

   It prints one `wrangler d1 execute open-bounty-board --remote --file migrations/<name>` line per file the board does not hold yet, in groups, **Before the deploy**, **After the deploy** and **About a day after the deploy**, each in the order to run it, or "Nothing to apply". A board from before PF37 has no record; its first group starts with `migrations/pf37.sql`, which records the seven older files with that day's date (their real dates are unknown).
3. Run each line of the first group, in order. Each answers "Executed … queries".
4. Build and deploy as in step 4.
5. Run each line of the second group, in order.
6. About a day later, run each line of the third group.

After the deploy go `lb1.sql` (first), `al1.sql`, `cr1-after.sql`, `pf75.sql`, `pf76.sql`, `pf77.sql` and `pf79.sql`; the newer code works with and without them. `pf74.sql` goes before the deploy and once more right after it, so it is printed in both groups. `lb1-after.sql` goes about a day after the deploy.

**`migrations/cr1.sql` goes before the deploy, last of that group.** It adds `bounties.mark`, which says which bounties the board asks GitHub about, marks those that belong (open, accepted or closed for at most 30 days, until paid), and lets a bounty be added without `seen_at`; the older code works with it. A second run stops at its first statement and changes nothing. Before this deploy, check the token (step 7).

**`migrations/dk1.sql`** goes before the deploy, after `cr1.sql`. It adds `bounties.task_key` (a fingerprint of the task) by which the website finds an open bounty of the same task, and the table `posting`, where it remembers a post that has not finished; the older code works with it, and it runs in either order with `cr1.sql`. A second run stops at its first statement and changes nothing. It fills nothing: the first reading after the deploy does, since `cr1.sql` marks every bounty the board asks about. Had `cr1.sql` gone out with an earlier deploy, run this once after `dk1.sql`, so that they are all read again: `--command "UPDATE bounties SET mark = '' WHERE mark IS NOT NULL"`.

**`migrations/cr1-after.sql`** first marks a bounty that belongs and has no mark (one the older code listed after `cr1.sql`), then drops `bounties.seen_at` and `bounties.details_read_at`, the lines of the to-do list that said when to read a bounty, and the keys of the searches. The older code reads them. It runs before or after `pf75.sql` to `pf79.sql`.

**`migrations/lb1.sql`** goes right after the deploy, before the other files of that group. A solution is open, closed or accepted: the file makes each row stored as `merged` `open`, or `closed` when its author is the bounty's poster. Until it has run, the board reads such a row as open. Running it again changes nothing.

**`migrations/lb1-after.sql`** goes about a day after the deploy. It drops `pull_requests.merged_at`, which the older code reads.

Both run before or after `pf75.sql` to `pf79.sql` and `cr1-after.sql`, and neither changes an acceptance, a charge or a payment.

**`migrations/al1.sql`** deletes the rows of the comment list's saved place and of the edited-comment note.

**`migrations/pf75.sql`** drops tables and columns the older code still reads. Right before that release, `checks/pf75.sql` (read only) must return no rows, which prints as `"results": []`:

```bash
node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --json --command "$(grep -v '^--' checks/pf75.sql)"
```

**`migrations/pf76.sql`** drops the columns, the table and the keys of the older merge rule and of the "look now" hint. Run `checks/pf76.sql` (read only) once, before **any** migration of that release, on the database as it is then; it is not run again later. Only an accept makes a solver owed. Each row is a rewarded bounty with a merged solution and no payment recorded: look whether it was accepted, and tell its poster if it was not. No rows prints as `"results": []`.

```bash
node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --json --command "$(grep -v '^--' checks/pf76.sql)"
```

**`migrations/pf77.sql`** deletes the keys of comment-by-comment handling and of the former saved comment scan.

**`migrations/pf78.sql` goes before the deploy, as usual.** It adds the `to_do` table and indexes the minute run works from; older code does not read them. The first run after the deploy fills the list.

**`migrations/pf79.sql`** drops `pull_requests.pushed`, which the older code reads.

**`migrations/pf81.sql` goes before the deploy, as usual.** It lets the `to_do` table hold picture lines; the older code works with it.

A new migration file ends with its own `INSERT OR IGNORE INTO migrations (name, applied_at, note) VALUES ('<its name>', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), '<what it does>');`, and its name is added to the record at the end of `schema.sql`, so a new board starts with it.

## Bounty pictures

Each listed bounty has a picture in the R2 bucket `omakase-box-pictures`, at `pictures.omakasebox.dev/<id>.svg`. All of this is done **before the deploy**: `migrations/pf81.sql`, and the four steps below. From this folder:

1. Add the R2 plan to the account, first: in Cloudflare's dashboard, **Storage & databases → R2 → Overview**, and finish its checkout. It has a free monthly allowance; the checkout may ask for a payment method.
2. Create the bucket:

   ```bash
   node node_modules/wrangler/bin/wrangler.js r2 bucket create omakase-box-pictures
   ```

3. Connect the domain to it. `<zone id>` is the id of the `omakasebox.dev` zone, shown on the domain's Overview page in the dashboard:

   ```bash
   node node_modules/wrangler/bin/wrangler.js r2 bucket domain add omakase-box-pictures --domain pictures.omakasebox.dev --zone-id <zone id>
   ```

4. In the dashboard, open the `omakasebox.dev` zone, **Caching → Configuration**, and set **Browser Cache TTL** to **Respect Existing Headers**.

## Keeping a copy

A copy of the database outside Cloudflare, for the day Cloudflare cannot give it back. Keep one after any change that matters, and at least monthly. From this folder:

```bash
node node_modules/wrangler/bin/wrangler.js d1 export open-bounty-board --remote --output=../../../open-bounty-board-YYYY-MM-DD.sql
```

- **The board stops answering while the export runs** (Cloudflare: "A running export will block other database requests"). On today's board it takes seconds.
- **The command prints a download link that works for one hour** and fetches the whole copy. Do not paste its output anywhere: a chat, an issue, a log.
- **The file holds people's GitHub ids and their payment connections.** Name it with the date, as above, and keep it outside this repository and outside any folder that syncs to a cloud service. Never commit it, attach it or share it. Delete old copies you no longer need.
- To check a copy is usable, load it into any SQLite tool; it is plain SQL (PF37 loaded one into a local SQLite: every table and the migration record came back).
- To bring a copy back into an empty database: `node node_modules/wrangler/bin/wrangler.js d1 execute <database> --remote --file <the copy>`.

### Scheduled encrypted copies (PF47)

`.github/workflows/d1-backup.yml` runs daily at 03:23 UTC when the repository variable `D1_BACKUP_ENABLED` is exactly `true`, and on demand from Actions → **d1-backup** → **Run workflow** (the manual run bypasses the enable switch). Schedules run from the default branch; merely pushing a wave branch does not enable one. It exports `open-bounty-board`, suppresses Wrangler's output (including the download link), checks the dump has every board table (one a migration not yet recorded on the board may be absent, PF75), records each table's row count, and encrypts the SQL with **age** before uploading it to GitHub Actions artifacts, outside Cloudflare. Retention is **90 days**, not permanent storage. Watch for failed runs and expiring copies; a successful workflow is not proof that a private key is still available.

Owner setup, once:

1. On an offline, trusted machine install age and run `age-keygen -o board-backup-key.txt`. It prints a public recipient beginning `age1`. Keep the private key file offline, outside this repository and cloud-sync folders, with a second secure offline copy. Never put the private key in GitHub secrets, a workflow, an artifact or chat. Losing it makes backups unreadable.
2. In this repository's **Settings → Secrets and variables → Actions → Variables**, set `D1_BACKUP_AGE_RECIPIENT` to that **public recipient**. This variable is not the private key.
3. Under **Secrets**, set `CLOUDFLARE_ACCOUNT_ID` for the account holding the board, and `CLOUDFLARE_API_TOKEN` to an account-scoped token with **D1 read/export permission** for that account (Cloudflare's D1 Read permission). Do not grant Worker deploy or D1 write permission for backups. The job refuses missing settings by name without printing their values.
4. Set the repository variable `D1_BACKUP_ENABLED=true`. Once the workflow is on the default branch, run it manually once and check its artifact and counts. Do a restore drill with the private key before relying on the schedule. No production export or restore was run during PF47's local implementation checks.

This repository is public: **any GitHub user can download its Actions artifacts**. Only `board.sql.age` and `board-manifest.json` are uploaded; the SQL plaintext is removed, including on step failure. The manifest contains table names and counts, not rows; those counts are public metadata. Export still briefly blocks the board as described above. GitHub artifacts have no independent availability guarantee; retain important encrypted copies elsewhere under the owner's control before they expire. Key rotation affects future backups only: retain the old key for older artifacts.

### Restore an encrypted copy into a new database

Only the owner performs the remote steps. Follow **“When something has gone wrong”** below first, including deciding whether Time Travel or a Worker rollback is the right repair. Never overwrite the live database to test a backup. On a trusted machine, outside the repository and cloud-sync folders:

1. Download the desired **d1-backup** Actions artifact and extract `board.sql.age` and `board-manifest.json`. Note its run date; use a copy from before the incident. Treat the downloaded manifest as public count metadata, not an authenticated integrity signature.
2. Decrypt locally with `age -d -i /secure/offline/board-backup-key.txt -o /secure/restore/board.sql /secure/restore/board.sql.age`. Keep the plaintext private; never paste SQL, key material or export output into a ticket. The age recipient's private key is needed here, not on GitHub.
3. From `packages/box-platform`, validate this **trusted owner-generated dump** and compare every table count:

   ```bash
   node backup.mjs manifest /secure/restore/board.sql > /secure/restore/actual-manifest.json
   node backup.mjs compare /secure/restore/board-manifest.json /secure/restore/actual-manifest.json
   ```

   The commands print only counts; malformed, incomplete or mismatched copies exit nonzero with a `backup-*` refusal. This script executes SQL in scratch SQLite: never feed it an untrusted third-party dump. Counts detect missing tables/rows, not changed values with equal counts. age detects ciphertext tampering; it does not authenticate the public artifact's origin.
4. Create a **new empty D1** in the intended account, e.g. `node node_modules/wrangler/bin/wrangler.js d1 create board-restored-YYYY-MM-DD`. Record its ID; do **not** change the live binding yet. Do not apply `schema.sql` or migrations first: the export supplies its schema and migration record. Restore:

   ```bash
   node node_modules/wrangler/bin/wrangler.js d1 execute board-restored-YYYY-MM-DD --remote --file /secure/restore/board.sql
   ```

5. Export that **new** database back to a second private SQL file, suppressing all export output so the download link is not logged:

   ```bash
   node node_modules/wrangler/bin/wrangler.js d1 export board-restored-YYYY-MM-DD --remote --output /secure/restore/restored.sql >/dev/null 2>&1
   node backup.mjs manifest /secure/restore/restored.sql > /secure/restore/restored-manifest.json
   node backup.mjs compare /secure/restore/board-manifest.json /secure/restore/restored-manifest.json
   ```

   Stop on any command failure. Also inspect the restored facts relevant to the incident before trusting them. A matching count does not prove the chosen backup was from a good moment.
6. With the owner's explicit production approval, update `[[d1_databases]]` in `wrangler.toml`: retain `binding = "DB"`, change `database_name` and `database_id` to the new database, then follow this guide's build/deploy steps. Pause writes while switching so old and new databases cannot diverge. Keep the old database and its binding identifiers for rollback until the restored board is checked. Update the backup workflow's database name too, so future copies follow the new binding. This is a production change, never part of a drill.
7. Remove local plaintext SQL and decrypted scratch data when finished; keep ciphertext, the manifest and offline key according to the owner's retention policy. Do not upload plaintext as evidence.

For a repeatable **offline/local-only** export → restore → count check (no credentials, deployment or production access), from this folder run:

```bash
node backup.mjs drill
```

It makes separate disposable Wrangler configs and local D1 state outside the checkout, loads `schema.sql`, seeds synthetic rows including payment connections, exports locally, restores into a second fresh local D1 and compares all table counts. Both sides' counts are printed and scratch directories are removed. `d1 export --local` has no `--persist-to` flag; the separate configs give it separate adjacent `.wrangler/state` directories.

## When something has gone wrong

In this order (a fresh reader of this guide had to guess it, PF37):

1. **If the code is the problem, roll it back first** ("Rolling back the Worker" below), so it stops writing bad data while you repair the database.
2. **Take a copy now** ("Keeping a copy"). A restore loses everything written after the moment you choose; the copy keeps those rows, such as payments recorded since, so they can be looked up afterwards.
3. **Find the moment.** `node node_modules/wrangler/bin/wrangler.js deployments list` shows when each version went live: bad data from bad code starts at that time. `node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --command "SELECT name, applied_at FROM migrations ORDER BY applied_at"` shows when each migration went on. Choose a moment a few minutes before the earlier of the two.
4. **Restore the database once, to that moment** ("Restoring the database"). If both a migration and bad writes need undoing, the earlier moment covers both.

## Restoring the database

Cloudflare keeps the database's history and can put it back to **any minute in the last 7 days** on the free plan (30 on Workers Paid). It overwrites the database in place, and it can itself be undone. Tried for real on a throwaway database in PF37. From this folder:

1. Check the database can do this: `node node_modules/wrangler/bin/wrangler.js d1 list`. The `version` column for `open-bounty-board` must say `production`; it did on 14 November 2026. If it says anything else, this restore is not available: build a new database from your latest copy instead ("Keeping a copy", last line).
2. Choose the moment, as a Unix time in seconds, a few minutes **before** the bad change (`date -d "2026-11-14 09:30 UTC" +%s` in Git Bash). Ask which point in history that is:

   ```bash
   node node_modules/wrangler/bin/wrangler.js d1 time-travel info open-bounty-board --timestamp=<unix seconds>
   ```

   It answers "Timestamp … corresponds with bookmark …". This only checks the moment exists; the restore below takes the same timestamp.
3. Restore:

   ```bash
   node node_modules/wrangler/bin/wrangler.js d1 time-travel restore open-bounty-board --timestamp=<unix seconds>
   ```

   It answers "restored back to bookmark …" and **"To undo this operation, you can restore to the previous bookmark: <bookmark>"**. Copy that bookmark before doing anything else. Queries running at that moment are cancelled.
4. **Read what you restored** before trusting it: `node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --command "SELECT COUNT(*) FROM bounties"`, or the table the bad change touched. In PF37, changes made seconds apart could not be told apart: a restore to a moment seconds after the last write went back to before it. Minutes apart, it was exact.
5. If it is not what you wanted, undo with the bookmark from step 3, then choose another moment. Every restore, an undo too, prints its own "previous bookmark": copy it each time.

   ```bash
   node node_modules/wrangler/bin/wrangler.js d1 time-travel restore open-bounty-board --bookmark=<the bookmark from step 3>
   ```

What is lost: everything the board wrote after the chosen moment, such as payments recorded and sign-ins. GitHub's side is read again by the next refresh.

## Rolling back the Worker

Putting the previous code back. Tried for real on a throwaway Worker in PF37. From this folder:

1. See the versions, newest last:

   ```bash
   node node_modules/wrangler/bin/wrangler.js versions list
   ```

   Each has a "Version ID" and a "Created" time. The wave file of each deploy (`waves/PF<n>.md` at the repository's root) names the version it replaced.
2. Roll back to the one you want:

   ```bash
   node node_modules/wrangler/bin/wrangler.js rollback <version id> --message "why"
   ```

   It answers "SUCCESS … has been deployed to 100% of traffic". The live board answers with that version within seconds.
3. **The database is not rolled back with it** (Cloudflare: resources connected to the Worker "will not be changed"). If a migration went on with the code you are leaving:
   - a migration that only **added** a table or a column stays: the older code ignores it;
   - anything else (a column renamed, a value rewritten): restore the database to the moment before that migration, as above.

   Cloudflare refuses a rollback across a change of the database binding itself. Then deploy the older code instead: check out the commit it came from (`git log` names each deploy's wave), build and deploy as in step 4.

## Watching the board

`.github/workflows/watch.yml` runs every 30 minutes (at :17 and :47) and on demand from the repository's Actions tab. It reads the board's front page and `/bounties.json`, and fails when the board does not answer, says its last read of GitHub failed, or has not read GitHub for 60 minutes. A healthy board shows a minute or two, since the board asks GitHub every minute; the cron can slip. **A failed run is the notice:** GitHub emails the repository's owner. It has no secret and no permission, and it writes nothing.

- To watch another address, set a repository variable `BOARD_ADDRESS` (Settings, Secrets and variables, Actions, Variables). Unset, the watch reads the `workers.dev` address, the same Worker as https://omakasebox.dev; set it to `https://omakasebox.dev` to watch the public address itself.
- To run it by hand: `node scripts/watch.mjs https://omakasebox.dev` from the repository's root.
- **GitHub turns off a scheduled workflow after 60 days with no activity in the repository.** The Actions tab then shows "This scheduled workflow is disabled"; its **Enable workflow** button turns it back on.

What it cannot see: a payment that fails, a Stripe or PayPal webhook that never arrives, sign-in being broken. The board publishes no number for these yet (PF37's Result proposes some).

## History: updating boards deployed before a migration record

Kept as they were written. A board deployed since PF37 uses "Applying a migration" above, which names these files too.

### Updating a board deployed before automatic payment

Once only, in this order, before deploying the new code. Skipping the first command breaks every refresh, because the new code writes columns the old database lacks.

```bash
node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --file migrations/pf11.sql
```

```bash
node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --file schema.sql
```

Then build and deploy as in step 4.

### Updating a board deployed before limits per repository (PF19)

Once only, before deploying this code. Each repository already on takes its owner's one limit, so nothing an owner set changes.

```bash
node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --file migrations/pf19.sql
```

Then build and deploy as in step 4.

### Updating a board deployed before "new since" (PF22)

Once only, before deploying this code. Bounties already listed take their order from when they were posted, so a solver starting from the beginning sees each once. Pull requests learn whether they are drafts at their next read.

```bash
node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --file migrations/pf22.sql
```

Then build and deploy as in step 4.

### Updating a board deployed before PF28

Once only, before deploying this code. Each bounty's event chain gets its own read time, starting from when its details were last read, so nothing is read again all at once.

```bash
node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --file migrations/pf28.sql
```

Then build and deploy as in step 4.

### Updating a board deployed before PF59

Before deploying this code, and before the next daily backup reads the new code. It adds one empty table, `automatic_payment`, and changes nothing else: the code already running ignores it, so it is safe to run early and safe to leave in place if you roll the Worker back.

```bash
node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --file migrations/pf59.sql
```

Then build and deploy as in step 4. Nobody is charged for anything new: the old repository switches and limits are read no more, and an owner with a saved card has bounties paid automatically only after they set the maximum on their page. The old tables and columns stay in the database.

## Automatic payment (optional)

Without a Stripe key the board works as before: its pages say automatic payment is not set up, and solvers are paid by hand. Turning it on takes real payments, so only you can do it, and it is only ever your own Stripe account:

1. Finish your Stripe account's activation, and set up Connect so that merchants collect payments directly. A new platform has Accounts v1 off, and the board does not need it on.
2. In Stripe's dashboard, under Developers, add a webhook endpoint at `<your board's address>/api/stripe/webhook`. Listen to events on connected accounts: `account.updated`, `account.application.deauthorized`, `payment_intent.succeeded`, `checkout.session.completed`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.closed`.
3. Set both secrets, pasting each when asked:

```bash
node node_modules/wrangler/bin/wrangler.js secret put STRIPE_SECRET_KEY
```

```bash
node node_modules/wrangler/bin/wrangler.js secret put STRIPE_WEBHOOK_SECRET
```

This is your full secret key (`sk_live_...`), from https://dashboard.stripe.com/apikeys. The board creates each solver's account through Stripe's Accounts v2, and a restricted key cannot: Stripe's page offers it only None or Read there (PF18).

**That makes this key the one thing to guard.** It can do anything on your Stripe account, including refunds and payouts, and it can charge any saved card to any connected account. The owner's limit and the payee are enforced by the board's code, not by Stripe, so whoever holds this key can bypass both. Paste it only at the command above, never in a chat or a file. If it may have leaked, roll it in Stripe's dashboard at once, then set the new one. To turn Stripe off on the board, remove the secret; its pages go back to saying it is not set up:

```bash
node node_modules/wrangler/bin/wrangler.js secret delete STRIPE_SECRET_KEY
```

**Before you set it, limit where it works.** At https://dashboard.stripe.com/api-access-policies create a policy, type **Advanced**, allowing only ASN `13335` (Cloudflare). Then on the API keys page, on this key's **⋯** menu, choose **Manage access policy** and select it. Stripe then refuses the key from anywhere but Cloudflare and notifies you of each refused request; the board keeps working (proven in a sandbox, PF18). It does not stop someone running code on Cloudflare too, so it narrows the risk and does not remove it. Look at the key's request logs now and then (**⋯**, **View request logs**).

Move to a restricted key if Stripe offers one with Write on Accounts v2. These are the other calls it would need, proven on v2 accounts in test mode: Account Links, Customers and Payment Methods, Write; Setup Intents, Read; on connected accounts, Checkout Sessions, Payment Methods and Payment Intents, Write; Charges and Disputes, Read.

## Paying through PayPal (optional)

Without PayPal's keys the board works as before, and its pages say PayPal is not set up. Taking real payments is the owner's to turn on. The board holds nothing: the money goes straight to the account the accepted solver connected.

1. For a board that already has a database, run `migrations/pf13.sql` once, then `schema.sql`, before deploying this code.
2. Open a PayPal Business account, and create a live REST app on PayPal's developer dashboard.
3. Turn on Log in with PayPal for the app, with the return URL `<your board's address>/auth/paypal/callback`, and only the PayPal account ID (payer ID) as the information requested. PayPal reviews a live app, which it says typically takes a few weeks, and asks for privacy policy and user agreement addresses.
4. Add a webhook at `<your board's address>/api/paypal/webhook`, for `CHECKOUT.ORDER.APPROVED`, `PAYMENT.CAPTURE.REFUNDED`, `PAYMENT.CAPTURE.REVERSED`, `CUSTOMER.DISPUTE.CREATED` and `CUSTOMER.DISPUTE.RESOLVED`.
5. Set the three secrets, pasting each when asked:

```bash
node node_modules/wrangler/bin/wrangler.js secret put PAYPAL_CLIENT_ID
```

```bash
node node_modules/wrangler/bin/wrangler.js secret put PAYPAL_SECRET
```

```bash
node node_modules/wrangler/bin/wrangler.js secret put PAYPAL_WEBHOOK_ID
```

Proven only in PayPal's sandbox. A refund made on the solver's own account sent the app no event there, so the board re-reads each paid capture; a dispute on that account may reach the board only as a later reversal.

PayPal never pays by itself, so the tables `paypal_vault`, `paypal_vault_setup` and `payment_preferences`, and the `merge_rail` column, are no longer used. The owner may empty them.

## Undoing it

The last command ends wrangler's Cloudflare login on this machine, for any other project too.

```bash
node node_modules/wrangler/bin/wrangler.js delete
```

```bash
node node_modules/wrangler/bin/wrangler.js d1 delete open-bounty-board
```

```bash
node node_modules/wrangler/bin/wrangler.js logout
```

On GitHub, delete the OAuth app at https://github.com/settings/developers and the token at https://github.com/settings/personal-access-tokens.
