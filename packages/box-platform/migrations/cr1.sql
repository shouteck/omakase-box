-- CR1: the circle (src/circle.ts). Run it BEFORE the deploy: the code before it goes on working with it.
-- `mark` says which bounties the circle asks GitHub about: '' for each that belongs in it now (the conditions of
-- to-do.ts, WATCHED), NULL for the others.
-- It is the first change, so a second run stops there and changes nothing.
ALTER TABLE bounties ADD COLUMN mark TEXT;
UPDATE bounties SET mark = '' WHERE gone_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM charges c WHERE c.bounty_id = bounties.id AND c.state IN ('paid', 'disputed'))
  AND NOT EXISTS (SELECT 1 FROM paid_clicks k WHERE k.bounty_id = bounties.id AND k.withdrawn = 0 AND k.by_login = k.to_login COLLATE NOCASE)
  AND (issue_state = 'open' OR closed_at IS NULL OR julianday(closed_at) >= julianday('now', '-30 days')
    OR EXISTS (SELECT 1 FROM acceptances a WHERE a.bounty_id = bounties.id));
CREATE INDEX IF NOT EXISTS bounties_circle ON bounties (id) WHERE mark IS NOT NULL;

-- The new code adds a bounty without seen_at, which cr1-after.sql drops: until then it takes 0. The column alone is made
-- again, so every other column, value and index stays as it is, whether or not pf75.sql has run.
ALTER TABLE bounties RENAME COLUMN seen_at TO seen_at_held;
ALTER TABLE bounties ADD COLUMN seen_at INTEGER NOT NULL DEFAULT 0;
UPDATE bounties SET seen_at = seen_at_held;
ALTER TABLE bounties DROP COLUMN seen_at_held;

INSERT OR IGNORE INTO migrations (name, applied_at, note) VALUES ('cr1.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'bounties.mark');
