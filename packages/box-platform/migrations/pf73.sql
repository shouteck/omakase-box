-- A merge into the bounty branch counts. Adds two nullable columns and the time the rule arrived, and changes no
-- existing row. Run once on the live database before the deploy:
--   node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --file migrations/pf73.sql
ALTER TABLE pull_requests ADD COLUMN pushed INTEGER;
ALTER TABLE pull_requests ADD COLUMN pushed_new INTEGER;
INSERT OR IGNORE INTO meta (key, value) VALUES ('merge_counts_since', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
INSERT OR IGNORE INTO migrations (name, applied_at, note) VALUES ('pf73.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'a merge into the bounty branch counts');
