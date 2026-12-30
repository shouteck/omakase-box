-- PF78: the list the minute run works from, and the indexes its other questions use.
--
-- RUN THIS FILE BEFORE THE NEW CODE IS DEPLOYED: the new code reads and writes the table. The code before it works with the
-- database as this file leaves it. The list starts empty; the first run of the new code fills it. Running it again changes
-- nothing.
--   node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --file migrations/pf78.sql

CREATE TABLE IF NOT EXISTS to_do (
  bounty_id TEXT NOT NULL,
  what TEXT NOT NULL CHECK (what IN ('pay', 'read', 'refund')),
  due_at INTEGER NOT NULL,
  PRIMARY KEY (bounty_id, what)
);
CREATE INDEX IF NOT EXISTS to_do_due ON to_do (what, due_at);
CREATE INDEX IF NOT EXISTS bounties_repository ON bounties (repository);
CREATE INDEX IF NOT EXISTS bounties_gone ON bounties (id) WHERE gone_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS bounties_seen ON bounties (seen_at) WHERE gone_at IS NULL;
CREATE INDEX IF NOT EXISTS repositories_read ON repositories (read_at);
CREATE INDEX IF NOT EXISTS repositories_no_languages ON repositories (read_at) WHERE languages IS NULL;
CREATE INDEX IF NOT EXISTS charges_state ON charges (state, at);

INSERT OR IGNORE INTO migrations (name, applied_at, note) VALUES ('pf78.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'the to-do list of the minute run, and its indexes');
