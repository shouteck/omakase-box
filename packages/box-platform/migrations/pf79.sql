-- OA1: pull_requests.pushed is dropped. An accept is the one thing that makes a solver owed, so how a pull request was
-- merged is not kept.
--
-- RUN THIS FILE AFTER THE NEW CODE IS DEPLOYED, never before: the code before it reads this column, and the new code works
-- both with it and without it. Run it once: SQLite cannot drop a column twice, so a second run fails and changes nothing.
--   node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --file migrations/pf79.sql

ALTER TABLE pull_requests DROP COLUMN pushed;

INSERT OR IGNORE INTO migrations (name, applied_at, note) VALUES ('pf79.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'dropped pull_requests.pushed');
