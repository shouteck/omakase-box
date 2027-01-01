-- LB1: pull_requests.merged_at is dropped. A solution is open, closed or accepted, and nothing keeps whether GitHub
-- shows it merged.
--
-- RUN THIS FILE ABOUT A DAY AFTER THE NEW CODE IS DEPLOYED, never before: the code before it reads this column, and the
-- new code works both with it and without it. It runs before or after pf75.sql to pf79.sql and cr1-after.sql. Run it
-- once: SQLite cannot drop a column twice, so a second run fails and changes nothing.
--   node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --file migrations/lb1-after.sql

ALTER TABLE pull_requests DROP COLUMN merged_at;

INSERT OR IGNORE INTO migrations (name, applied_at, note) VALUES ('lb1-after.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'dropped pull_requests.merged_at');
