-- PF76: the columns, table and keys of the former merge rule and of the hint are dropped.
--
-- RUN THIS FILE AFTER THE NEW CODE IS DEPLOYED AND AFTER pf75.sql, never before: the code before it reads these columns,
-- and the new code works both with them and without them. Run it once: SQLite cannot drop a column twice, so a second run
-- fails and changes nothing. Before any migration of the release, run checks/pf76.sql once (see its top).
--   node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --file migrations/pf76.sql

ALTER TABLE pull_requests DROP COLUMN on_default;
ALTER TABLE pull_requests DROP COLUMN head_on_default_at_sight;
ALTER TABLE pull_requests DROP COLUMN landing_sha;
ALTER TABLE pull_requests DROP COLUMN landing_check;
ALTER TABLE pull_requests DROP COLUMN landing_checked_at;
ALTER TABLE pull_requests DROP COLUMN pushed_new;

DROP TABLE IF EXISTS hints;

DELETE FROM meta WHERE key = 'merge_counts_since' OR key GLOB 'hint_*';

INSERT OR IGNORE INTO migrations (name, applied_at, note) VALUES ('pf76.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'dropped the former merge rule and the hint');
