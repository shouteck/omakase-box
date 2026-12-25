-- PF72: the languages of a repository, most used first, at most three, as a JSON list of names. language stays as it is.
-- It adds one nullable column and changes no existing row; a repository gets its list the next time it is read.
ALTER TABLE repositories ADD COLUMN languages TEXT;
INSERT OR IGNORE INTO migrations (name, applied_at, note) VALUES ('pf72.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'the languages of a repository');
