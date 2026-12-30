-- PF81: to_do.what also takes 'picture'.
--
-- RUN THIS FILE BEFORE THE NEW CODE IS DEPLOYED. The code now running works with it: it writes no picture line and takes
-- none. Every line and the index are kept. Running it again changes nothing.
--   node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --file migrations/pf81.sql

-- The new table is made under its own name, so it reads as it does in schema.sql.
CREATE TABLE to_do_copy AS SELECT bounty_id, what, due_at FROM to_do;
DROP TABLE to_do;
CREATE TABLE to_do (
  bounty_id TEXT NOT NULL,
  what TEXT NOT NULL CHECK (what IN ('pay', 'picture', 'read', 'refund')),
  due_at INTEGER NOT NULL,
  PRIMARY KEY (bounty_id, what)
);
INSERT INTO to_do (bounty_id, what, due_at) SELECT bounty_id, what, due_at FROM to_do_copy;
DROP TABLE to_do_copy;
CREATE INDEX IF NOT EXISTS to_do_due ON to_do (what, due_at);

INSERT OR IGNORE INTO migrations (name, applied_at, note) VALUES ('pf81.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'to_do.what takes picture');
