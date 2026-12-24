-- PF59: automatic payment is one setup per owner: a saved method and one maximum. Run before deploying the code that reads it.
-- It adds one empty table and changes no row, so nobody's charging changes: an owner has a row only once they confirm the
-- new setup on their page, and until then the code follows what they had (pay_repositories and each method's own limit).
-- on_at NULL: the owner turned automatic payment off.
CREATE TABLE IF NOT EXISTS automatic_payment (
  github_id INTEGER PRIMARY KEY,
  maximum INTEGER,
  on_at TEXT,
  CHECK (on_at IS NULL OR maximum IS NOT NULL)
);
INSERT OR IGNORE INTO migrations (name, applied_at, note) VALUES ('pf59.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'one automatic payment setup per owner');
