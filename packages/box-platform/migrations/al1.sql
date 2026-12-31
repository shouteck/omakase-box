-- AL1: RUN THIS FILE AFTER THE NEW CODE IS DEPLOYED. It deletes the rows of the two `meta` keys the website no longer
-- writes or reads: the place reached in an issue's comment list, and the edited-comment note. Running it again changes nothing.
--   node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --file migrations/al1.sql

DELETE FROM meta WHERE key GLOB 'decision_scan/*' OR key GLOB 'edited_comment/accept/*';

INSERT OR IGNORE INTO migrations (name, applied_at, note) VALUES ('al1.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'dropped the comment list rows');
