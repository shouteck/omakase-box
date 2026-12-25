-- PF71: accepting a solution by comment. Run before deploying the code that reads it.
-- It adds one empty table and changes no existing row. A bounty has at most one row: the solution the owner accepted.
-- Until a row exists nothing is accepted, and nothing changes for any bounty. Removing a row (unaccept) is allowed only
-- while no payment has started.
CREATE TABLE IF NOT EXISTS acceptances (
  bounty_id TEXT PRIMARY KEY,
  pull_number INTEGER NOT NULL,
  commit_sha TEXT NOT NULL,
  comment_id INTEGER NOT NULL,
  accepted_at TEXT NOT NULL
);
INSERT OR IGNORE INTO migrations (name, applied_at, note) VALUES ('pf71.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'accepting a solution by comment');
