-- PL1: charges.unsent. While a claim has asked Stripe for no payment, it holds the claim's own time.
--
-- RUN THIS FILE BEFORE THE NEW CODE IS DEPLOYED: the new code reads and writes the column. No row is updated: an empty
-- value counts as "a payment may have been asked for", and so does every claim made by code that does not know the column.
-- Run it once: SQLite cannot add a column twice, so a second run fails and changes nothing.
--   node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --file migrations/pf80.sql

ALTER TABLE charges ADD COLUMN unsent INTEGER;

INSERT OR IGNORE INTO migrations (name, applied_at, note) VALUES ('pf80.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'charges.unsent');
