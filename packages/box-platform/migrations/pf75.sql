-- PF75: the tables and columns nothing reads or writes any more are dropped.
--
-- RUN THIS FILE AFTER THE NEW CODE IS DEPLOYED, never before: the code before it reads these columns, and the new code
-- works both with them and without them. It is the one migration that goes on in this order. Run it once: SQLite cannot
-- drop a column twice, so a second run fails and changes nothing. Before the release, checks/pf75.sql must return no rows.
--   node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --file migrations/pf75.sql

DROP INDEX IF EXISTS bounties_listed;
ALTER TABLE bounties DROP COLUMN approved_by;
ALTER TABLE bounties DROP COLUMN events_read_at;
ALTER TABLE bounties DROP COLUMN listed_seq;
ALTER TABLE bounties DROP COLUMN source;
ALTER TABLE bounties DROP COLUMN listed_by_id;
ALTER TABLE bounties DROP COLUMN listed_by;
ALTER TABLE bounties DROP COLUMN issue_author;
ALTER TABLE bounties DROP COLUMN approval;
ALTER TABLE bounties DROP COLUMN approval_proof;
ALTER TABLE bounties DROP COLUMN approval_at;
ALTER TABLE bounties DROP COLUMN approved_amount;
ALTER TABLE bounties DROP COLUMN merge_consent;
ALTER TABLE bounties DROP COLUMN merge_rail;

ALTER TABLE pull_requests DROP COLUMN association;
ALTER TABLE pull_requests DROP COLUMN draft;
ALTER TABLE pull_requests DROP COLUMN updated_at;
ALTER TABLE pull_requests DROP COLUMN checks_state;
ALTER TABLE pull_requests DROP COLUMN checks_sha;
ALTER TABLE pull_requests DROP COLUMN checks_read_at;

ALTER TABLE pay_settings DROP COLUMN limit_per_bounty;

DROP TABLE IF EXISTS events;
DROP TABLE IF EXISTS payment_preferences;
DROP TABLE IF EXISTS pay_repositories;
DROP TABLE IF EXISTS paypal_vault;
DROP TABLE IF EXISTS paypal_vault_setup;

DELETE FROM meta WHERE key GLOB 'removed_approval/*' OR key GLOB 'approval_unedited/*' OR key GLOB 'paypal_action/*'
  OR key GLOB 'timeline_pages/*' OR key GLOB 'listed_turn_*' OR key GLOB 'listed_details_*' OR key GLOB 'payment_command/*'
  OR key GLOB 'payment_comments/*' OR key GLOB 'edited_comment/pay/*' OR key GLOB 'edited_comment/approve/*';

INSERT OR IGNORE INTO migrations (name, applied_at, note) VALUES ('pf75.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'dropped what nothing reads');
