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
  work_commit TEXT NOT NULL
, gone_at TEXT, mark TEXT, task_key TEXT);
-- CR1: the bounties the circle asks GitHub about (circle.ts). NULL: not in it. '': to be read whatever GitHub says.
CREATE INDEX IF NOT EXISTS bounties_circle ON bounties (id) WHERE mark IS NOT NULL;
CREATE INDEX IF NOT EXISTS bounties_board ON bounties (issue_state, created_at);
-- DK1: the fingerprint of the task (task-text.ts taskKeyText), which `post` asks by. Not unique: GitHub decides the text,
-- and an edit or a reopening may make two open bounties equal.
CREATE INDEX IF NOT EXISTS bounties_task ON bounties (repository, poster_id, task_key) WHERE task_key IS NOT NULL;
-- DK1: one row for each post that has not finished (posted-call.ts). `until`: the run that holds it may work until then.
CREATE TABLE IF NOT EXISTS posting (
  repository TEXT NOT NULL COLLATE NOCASE,
  poster_id INTEGER NOT NULL,
  task_key TEXT NOT NULL,
  bounty_id TEXT NOT NULL,
  run TEXT NOT NULL,
  until INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  PRIMARY KEY (repository, poster_id, task_key)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS pull_requests (
  bounty_id TEXT NOT NULL,
  number INTEGER NOT NULL,
  author TEXT NOT NULL,
  author_id INTEGER,
  state TEXT NOT NULL,
  opened_at TEXT NOT NULL,
  head_sha TEXT,
  PRIMARY KEY (bounty_id, number)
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
-- Automatic payment (PF11). Stripe holds the card and the money; the board holds only Stripe's ids.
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
-- An owner's saved card.
CREATE TABLE IF NOT EXISTS pay_settings (
  github_id INTEGER PRIMARY KEY,
  customer_id TEXT NOT NULL,
  payment_method TEXT,
  card_label TEXT
);
-- PF59: the owner's one setup for automatic payment, on every bounty they post with the tool. No row: no maximum was
-- ever set, so nothing is paid automatically. on_at NULL: turned off. Nothing accepted before on_at is paid.
CREATE TABLE IF NOT EXISTS automatic_payment (
  github_id INTEGER PRIMARY KEY,
  maximum INTEGER,
  on_at TEXT,
  CHECK (on_at IS NULL OR maximum IS NOT NULL)
);
-- One row per bounty: the accepted solution takes all, so a bounty is charged at most once.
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
, origin TEXT CHECK (origin IN ('merge', 'agent', 'owner')),
  -- A claim's own `at` while it has asked for no payment. NULL, or any other value: a payment may have been asked for.
  unsent INTEGER);
CREATE INDEX IF NOT EXISTS charges_intent ON charges (payment_intent);
-- A solver's connected PayPal account. Only the account ID: never an email.
CREATE TABLE IF NOT EXISTS paypal_accounts (
  github_id INTEGER PRIMARY KEY,
  payer_id TEXT NOT NULL,
  at INTEGER NOT NULL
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
-- PF71: the owner accepts one solution by comment. Accepting is not merging and starts a payment. One row per bounty:
-- the first accepted solution, final once written; after a full refund a later accept may take its place.
CREATE TABLE IF NOT EXISTS acceptances (
  bounty_id TEXT PRIMARY KEY,
  pull_number INTEGER NOT NULL,
  commit_sha TEXT NOT NULL,
  comment_id INTEGER NOT NULL,
  accepted_at TEXT NOT NULL
);
-- PF78: what the minute run still has to do (to-do.ts), and the indexes it asks by.
CREATE TABLE IF NOT EXISTS to_do (
  bounty_id TEXT NOT NULL,
  what TEXT NOT NULL CHECK (what IN ('pay', 'picture', 'refund')),
  due_at INTEGER NOT NULL,
  PRIMARY KEY (bounty_id, what)
);
CREATE INDEX IF NOT EXISTS to_do_due ON to_do (what, due_at);
CREATE INDEX IF NOT EXISTS bounties_repository ON bounties (repository);
CREATE INDEX IF NOT EXISTS bounties_gone ON bounties (id) WHERE gone_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS repositories_read ON repositories (read_at);
CREATE INDEX IF NOT EXISTS charges_state ON charges (state, at);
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
  ('pf74.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf75.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf76.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf77.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf78.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf79.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf80.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('pf81.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('al1.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('cr1.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('cr1-after.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('dk1.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('lb1.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board'),
  ('lb1-after.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'in the schema of a new board');
