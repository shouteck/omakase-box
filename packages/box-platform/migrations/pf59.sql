-- PF59: automatic payment is one setup per owner: a saved method and one maximum. Run before deploying the code that reads it.
-- It adds one empty table and changes no existing row. An owner has a row once they set the maximum on their page; until then
-- nothing is paid automatically for them. pay_repositories and the old limit_per_bounty columns stay, and nothing reads them.
-- on_at NULL: the owner turned automatic payment off.
CREATE TABLE IF NOT EXISTS automatic_payment (
  github_id INTEGER PRIMARY KEY,
  maximum INTEGER,
  on_at TEXT,
  CHECK (on_at IS NULL OR maximum IS NOT NULL)
);
INSERT OR IGNORE INTO migrations (name, applied_at, note) VALUES ('pf59.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'one automatic payment setup per owner');
