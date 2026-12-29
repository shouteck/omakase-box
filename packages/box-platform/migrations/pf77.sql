-- PF77: the keys of comment-by-comment handling and of the former saved comment scan are no longer used.
--
-- RUN THIS FILE AFTER THE NEW CODE IS DEPLOYED AND AFTER pf76.sql. The new code works both with these keys and without
-- them. Running it again changes nothing.
--   node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --file migrations/pf77.sql

DELETE FROM meta WHERE key GLOB 'accept_command/*' OR key GLOB 'payment_comment_scan/*';

INSERT OR IGNORE INTO migrations (name, applied_at, note) VALUES ('pf77.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'dropped the keys of comment-by-comment handling');
