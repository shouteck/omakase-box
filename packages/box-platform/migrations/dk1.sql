-- DK1: `post` asks the website whether a task is already open, and the website remembers an unfinished post (posted-call.ts). Run it BEFORE the deploy: the code before
-- it goes on working with it. It runs in either order with cr1.sql.
-- `task_key` is the fingerprint of a bounty's task. It is the first change, so a second run stops there and changes nothing.
-- Nothing is filled here: the first reading after the deploy does it, as every bounty cr1.sql marks is read then.
ALTER TABLE bounties ADD COLUMN task_key TEXT;
CREATE INDEX IF NOT EXISTS bounties_task ON bounties (repository, poster_id, task_key) WHERE task_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS posting (
  repository TEXT NOT NULL COLLATE NOCASE,
  poster_id INTEGER NOT NULL,
  task_key TEXT NOT NULL,
  bounty_id TEXT NOT NULL,
  run TEXT NOT NULL,
  until INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  PRIMARY KEY (repository, poster_id, task_key)
) WITHOUT ROWID;

INSERT OR IGNORE INTO migrations (name, applied_at, note) VALUES ('dk1.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'bounties.task_key, posting');
