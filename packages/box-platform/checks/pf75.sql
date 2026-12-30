-- Read only. Run right before the release that pf75.sql belongs to, on the database as it is before that migration.
-- No rows: the migration loses nothing that matters. Any row: stop and look.
--   node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --json --command "$(grep -v '^--' checks/pf75.sql)"
-- No rows prints as "results": [].
SELECT 'listed or approval bounty' AS found, id FROM bounties WHERE source = 'listed' OR approval IS NOT NULL
UNION ALL SELECT 'event record', bounty_id FROM events
UNION ALL SELECT 'charge asked for by comment', bounty_id FROM charges WHERE origin = 'agent'
UNION ALL SELECT 'by-hand record not from the solver', bounty_id FROM paid_clicks WHERE to_login IS NULL OR by_login != to_login COLLATE NOCASE;
