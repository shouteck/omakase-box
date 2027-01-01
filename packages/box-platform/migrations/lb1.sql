-- LB1: a solution is open, closed or accepted. A row stored as 'merged' becomes open, or closed when its author is the
-- bounty's poster (by GitHub id, else by name), who is never paid for their own.
--
-- RUN THIS FILE RIGHT AFTER THE NEW CODE IS DEPLOYED, before the other files that follow a deploy. Until it has run, the
-- new code reads a stored 'merged' as open. It runs before or after pf75.sql to pf79.sql and cr1-after.sql, and running
-- it again changes nothing.
--   node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --file migrations/lb1.sql

UPDATE pull_requests SET state = CASE WHEN EXISTS (SELECT 1 FROM bounties b WHERE b.id = pull_requests.bounty_id
    AND CASE WHEN pull_requests.author_id IS NOT NULL AND b.poster_id IS NOT NULL THEN pull_requests.author_id = b.poster_id
      ELSE pull_requests.author = b.poster COLLATE NOCASE END)
  THEN 'closed' ELSE 'open' END
  WHERE state = 'merged';

INSERT OR IGNORE INTO migrations (name, applied_at, note) VALUES ('lb1.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'no solution is stored as merged');
