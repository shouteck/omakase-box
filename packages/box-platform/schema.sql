-- The board's store: only identifiers and facts it read from GitHub. Run as-is
-- by D1 (wrangler d1 execute --file) and by the local shim on node:sqlite.
CREATE TABLE IF NOT EXISTS repositories (
  name TEXT PRIMARY KEY COLLATE NOCASE,
  language TEXT,
  default_branch TEXT NOT NULL,
  read_at INTEGER NOT NULL,
  languages TEXT
);
CREATE TABLE IF NOT EXISTS bounties (
  id TEXT PRIMARY KEY,
  repository TEXT NOT NULL COLLATE NOCASE,
  issue_number INTEGER NOT NULL,
  title TEXT NOT NULL,
  task TEXT NOT NULL,
  poster TEXT NOT NULL,
  poster_id INTEGER,
  issue_state TEXT NOT NULL,
  closed_at TEXT,
  amount INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  work_commit TEXT NOT NULL,
  approved_by TEXT,
  seen_at INTEGER NOT NULL,
  details_read_at INTEGER NOT NULL DEFAULT 0,
  -- PF28: the event chain is read as its own step, so neither step can hold up the other or the rest.
  events_read_at INTEGER NOT NULL DEFAULT 0,
  -- PF22: the order the board first listed it in, so "new since" never skips one read late.
  listed_seq INTEGER,
  -- PF32: how the bounty came in: 'posted' (the tool's block in the issue) or 'listed' (the board form, an existing
  -- issue). A listed bounty's reward is the lister's word on the board; who listed it, by GitHub id. Removing a listed
  -- bounty (only before any merge or payment) deletes it, as a repository gone private does.
  source TEXT NOT NULL DEFAULT 'posted',
  listed_by_id INTEGER,
  listed_by TEXT,
  -- The issue's own author, whose words the task is (the lister may be someone who can write to the repository).
  issue_author TEXT
, approval TEXT, approval_proof TEXT, approval_at TEXT, approved_amount INTEGER, merge_consent INTEGER NOT NULL DEFAULT 0, merge_rail TEXT CHECK (merge_rail IN ('stripe', 'paypal')), gone_at TEXT);
-- PF44 (written as the live board's ALTER TABLE leaves it, so both schemas read the same): approval NULL, approved when it
-- came in (posted, or listed by someone with authority). 'pending': imported by anyone and not yet approved: hidden from the
-- open list, nothing promised, nothing paid. 'comment': approved by the comment whose address is approval_proof, written on
-- the issue by its author, or by someone GitHub calls OWNER or COLLABORATOR.
CREATE INDEX IF NOT EXISTS bounties_board ON bounties (issue_state, created_at);
CREATE INDEX IF NOT EXISTS bounties_listed ON bounties (listed_seq);
-- BT67: head_on_default_at_sight — was the head already on the default branch when the board first read the pull
-- request open? 1 yes, 0 no, NULL not read (first seen merged, or the compare did not answer). Set once; a yes is work
-- that landed before the pull request, and its merge owes nothing. Written as ALTER TABLE leaves it, so a migrated board
-- and a new one read the same.
CREATE TABLE IF NOT EXISTS pull_requests (
  bounty_id TEXT NOT NULL,
  number INTEGER NOT NULL,
  author TEXT NOT NULL,
  author_id INTEGER,
  state TEXT NOT NULL,
  opened_at TEXT NOT NULL,
  merged_at TEXT,
  association TEXT,
  head_sha TEXT,
  on_default INTEGER,
  -- PF22: GitHub's draft flag and last activity, from the list the refresh already reads.
  draft INTEGER,
  updated_at TEXT,
  -- PF29: what GitHub's checks said on an open attempt's head: passing, failing, pending, none, or unread (the read
  -- failed). For the head in checks_sha only; a head that moved is due again.
  checks_state TEXT,
  checks_sha TEXT,
  checks_read_at INTEGER NOT NULL DEFAULT 0, head_on_default_at_sight INTEGER, landing_sha TEXT, landing_check TEXT, landing_checked_at INTEGER NOT NULL DEFAULT 0, pushed INTEGER, pushed_new INTEGER,
  PRIMARY KEY (bounty_id, number)
);
CREATE TABLE IF NOT EXISTS events (
  bounty_id TEXT NOT NULL,
  sha TEXT NOT NULL,
  at TEXT,
  type TEXT,
  pull_request INTEGER,
  amount INTEGER,
  withdrawn INTEGER,
  kind TEXT,
  PRIMARY KEY (bounty_id, sha)
);
-- People: the GitHub identity and what each chose to publish. No token, no email
-- beyond one a solver lists, and a session holds only the hash of its cookie.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  github_id INTEGER NOT NULL,
  login TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS methods (
  github_id INTEGER NOT NULL,
  login TEXT NOT NULL COLLATE NOCASE,
  position INTEGER NOT NULL,
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  chain TEXT,
  visibility TEXT NOT NULL,
  PRIMARY KEY (github_id, position)
);
CREATE INDEX IF NOT EXISTS methods_login ON methods (login);
CREATE TABLE IF NOT EXISTS receipts (
  bounty_id TEXT PRIMARY KEY,
  payee TEXT NOT NULL,
  says TEXT NOT NULL,
  record_at TEXT NOT NULL,
  at TEXT NOT NULL
);
-- The owner's "paid" click, or its withdrawal: one standing row, weighed against the chain's events by date.
CREATE TABLE IF NOT EXISTS paid_clicks (
  bounty_id TEXT PRIMARY KEY,
  by_login TEXT NOT NULL,
  to_login TEXT,
  amount INTEGER,
  withdrawn INTEGER NOT NULL,
  at TEXT NOT NULL
);
-- Pay on merge (PF11). Stripe holds the card and the money; the board holds only Stripe's ids.
-- A solver's own account, tied to the GitHub id that connected it.
CREATE TABLE IF NOT EXISTS stripe_accounts (
  github_id INTEGER PRIMARY KEY,
  account_id TEXT NOT NULL UNIQUE,
  ready INTEGER NOT NULL DEFAULT 0
, ready_at TEXT, ready_version INTEGER);
CREATE TRIGGER IF NOT EXISTS stripe_ready_changed AFTER UPDATE OF ready ON stripe_accounts
WHEN (NEW.ready_version IS OLD.ready_version AND NEW.ready_at IS OLD.ready_at) OR (NEW.ready = 0 AND NEW.ready_at IS NOT NULL) OR (NEW.ready = 1 AND (NEW.ready_at IS NULL OR (OLD.ready = 0 AND NEW.ready_at IS OLD.ready_at)))
BEGIN
  UPDATE stripe_accounts SET ready_at = CASE WHEN NEW.ready = 0 THEN NULL WHEN OLD.ready = 0 OR NEW.ready_at IS NULL THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') ELSE NEW.ready_at END,
    ready_version = CASE WHEN NEW.ready_version IS OLD.ready_version THEN MAX(COALESCE(OLD.ready_version, 0), CAST(strftime('%s', 'now') AS INTEGER) * 2 + CASE WHEN NEW.ready = 0 THEN 1 ELSE 0 END) ELSE NEW.ready_version END WHERE github_id = NEW.github_id;
END;
-- An owner's saved card. limit_per_bounty is from before PF59 and read by nothing; automatic_payment.maximum replaced it.
CREATE TABLE IF NOT EXISTS pay_settings (
  github_id INTEGER PRIMARY KEY,
  customer_id TEXT NOT NULL,
  payment_method TEXT,
  card_label TEXT,
  limit_per_bounty INTEGER
);
CREATE TABLE IF NOT EXISTS payment_preferences (
  github_id INTEGER PRIMARY KEY,
  rail TEXT CHECK (rail IN ('stripe', 'paypal')),
  fallback INTEGER NOT NULL DEFAULT 0 CHECK (fallback IN (0, 1))
);
-- PF59: the owner's one setup for automatic payment, on every bounty they post with the tool. No row: no maximum was
-- ever set, so nothing is paid automatically. on_at NULL: turned off. Nothing merged before on_at is paid.
CREATE TABLE IF NOT EXISTS automatic_payment (
  github_id INTEGER PRIMARY KEY,
  maximum INTEGER,
  on_at TEXT,
  CHECK (on_at IS NULL OR maximum IS NOT NULL)
);
-- From before PF59: the owner's switch, per repository, with its one exact reward (PF19, PF20). Nothing reads or writes it.
CREATE TABLE IF NOT EXISTS pay_repositories (
  github_id INTEGER NOT NULL,
  repository TEXT NOT NULL COLLATE NOCASE,
  on_at TEXT NOT NULL,
  limit_per_bounty INTEGER,
  PRIMARY KEY (github_id, repository)
);
-- One row per bounty: merged takes all, so a bounty is charged at most once.
CREATE TABLE IF NOT EXISTS charges (
  bounty_id TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  pull_number INTEGER,
  solver TEXT,
  account_id TEXT,
  amount INTEGER,
  payment_method TEXT,
  payment_intent TEXT,
  at INTEGER NOT NULL,
  -- NULL is Stripe. 'paypal': account_id is the PayPal account ID, payment_intent the order, then the capture.
  provider TEXT
, origin TEXT CHECK (origin IN ('merge', 'agent', 'owner')));
CREATE INDEX IF NOT EXISTS charges_intent ON charges (payment_intent);
-- A solver's connected PayPal account. Only the account ID: never an email.
CREATE TABLE IF NOT EXISTS paypal_accounts (
  github_id INTEGER PRIMARY KEY,
  payer_id TEXT NOT NULL,
  at INTEGER NOT NULL
);
-- When a hint last moved this bounty's read earlier. Kept one minute; nothing else from a hint is kept.
CREATE TABLE IF NOT EXISTS hints (
  bounty_id TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS paypal_vault (
  github_id INTEGER PRIMARY KEY,
  payment_token TEXT NOT NULL,
  label TEXT NOT NULL,
  limit_per_bounty INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS paypal_vault_setup (
  github_id INTEGER PRIMARY KEY,
  setup_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS log (
  at INTEGER NOT NULL,
  reason TEXT NOT NULL,
  issue TEXT
);
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT OR IGNORE INTO meta (key, value) VALUES ('pf52_deployed_at', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
INSERT OR IGNORE INTO meta (key, value) VALUES ('merge_counts_since', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
-- PF71: the owner accepts one solution by comment. Accepting is not merging and starts a payment. One row per bounty:
-- the first accepted solution; unaccept removes it until a payment has started.
CREATE TABLE IF NOT EXISTS acceptances (
  bounty_id TEXT PRIMARY KEY,
  pull_number INTEGER NOT NULL,
  commit_sha TEXT NOT NULL,
  comment_id INTEGER NOT NULL,
  accepted_at TEXT NOT NULL
);
-- PF37: which migration files this database holds. A new board is built from this schema, which already holds every one;
-- a live board gets the table from migrations/pf37.sql. A new migration adds its own line here and ends with its own insert.
CREATE TABLE IF NOT EXISTS migrations (
  name TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL,
  note TEXT
);
INSERT OR IGNORE INTO migrations (name, applied_at, note) VALUES
  ('pf11.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf13.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf19.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf22.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf28.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf29.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf32.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf37.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf38-bt67.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf44.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf45-bt68.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf46-bt68.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf47-bt68.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf52.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf59.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf71.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf72.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf73.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf74-gone.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf74.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board');
