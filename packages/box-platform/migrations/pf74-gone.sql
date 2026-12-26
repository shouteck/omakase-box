-- PF74: a bounty whose issue or repository can no longer be read is kept while its reward is owed; gone_at says since when.
-- Run this file once, before pf74.sql: SQLite cannot add a column twice, so a second run fails and changes nothing.
ALTER TABLE bounties ADD COLUMN gone_at TEXT;
INSERT OR IGNORE INTO migrations (name, applied_at, note) VALUES ('pf74-gone.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'the gone_at column');
