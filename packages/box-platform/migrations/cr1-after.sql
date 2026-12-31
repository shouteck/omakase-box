-- CR1, AFTER the deploy: the code before it reads what this drops. It runs before or after pf75.sql to pf79.sql.
-- A bounty the older code listed after cr1.sql has no mark: it gets one if it belongs, with the conditions of cr1.sql.
UPDATE bounties SET mark = '' WHERE mark IS NULL AND gone_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM charges c WHERE c.bounty_id = bounties.id AND c.state IN ('paid', 'disputed'))
  AND NOT EXISTS (SELECT 1 FROM paid_clicks k WHERE k.bounty_id = bounties.id AND k.withdrawn = 0 AND k.by_login = k.to_login COLLATE NOCASE)
  AND (issue_state = 'open' OR closed_at IS NULL OR julianday(closed_at) >= julianday('now', '-30 days')
    OR EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = bounties.id));

ALTER TABLE bounties DROP COLUMN seen_at;
ALTER TABLE bounties DROP COLUMN details_read_at;
DROP INDEX IF EXISTS repositories_no_languages;

-- to_do.what takes 'pay', 'picture' and 'refund'.
CREATE TABLE to_do_copy AS SELECT bounty_id, what, due_at FROM to_do WHERE what != 'read';
DROP TABLE to_do;
CREATE TABLE to_do (
  bounty_id TEXT NOT NULL,
  what TEXT NOT NULL CHECK (what IN ('pay', 'picture', 'refund')),
  due_at INTEGER NOT NULL,
  PRIMARY KEY (bounty_id, what)
);
INSERT INTO to_do (bounty_id, what, due_at) SELECT bounty_id, what, due_at FROM to_do_copy;
DROP TABLE to_do_copy;
CREATE INDEX IF NOT EXISTS to_do_due ON to_do (what, due_at);

DELETE FROM meta WHERE key IN ('search_tried_at', 'search_complete_at', 'search_changed', 'issue_search_at', 'pull_search_at') OR key GLOB 'member_branch_miss:*';

INSERT OR IGNORE INTO migrations (name, applied_at, note) VALUES ('cr1-after.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'dropped the search, the full list and the read lines');
