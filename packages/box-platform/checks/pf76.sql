-- Read only. Run once, before any migration of the release that pf76.sql belongs to, on the database as it is then; it is
-- not run again later. It reads only what every form of the database has, before pf71.sql and after pf76.sql alike.
--   node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --json --command "$(grep -v '^--' checks/pf76.sql)"
-- No rows prints as "results": [].
-- Only an accept makes a solver owed. Each row is a rewarded bounty with a merged solution (a pull request that is not the
-- poster's own) and no payment recorded: none by the solver, and no charge paid, refunded or disputed. Look whether it was
-- accepted, and tell its poster if it was not.
SELECT b.id AS bounty,
  group_concat(p.number, ' ') AS pull_requests,
  CASE WHEN EXISTS (SELECT 1 FROM automatic_payment a WHERE a.github_id = b.poster_id AND a.on_at IS NOT NULL) THEN 'on' ELSE 'off' END AS automatic_payment,
  (SELECT c.state FROM charges c WHERE c.bounty_id = b.id) AS charge_state,
  (SELECT m.value FROM meta m WHERE m.key = 'merge_payment_off/' || b.id) AS merge_payment_off
FROM bounties b
JOIN pull_requests p ON p.bounty_id = b.id AND p.state = 'merged'
  AND NOT (COALESCE(p.author_id = b.poster_id, 0) OR p.author = b.poster COLLATE NOCASE)
WHERE b.amount > 0
  AND NOT EXISTS (SELECT 1 FROM paid_clicks k WHERE k.bounty_id = b.id AND k.withdrawn = 0 AND k.by_login = k.to_login COLLATE NOCASE)
  AND NOT EXISTS (SELECT 1 FROM charges c WHERE c.bounty_id = b.id AND c.state IN ('paid', 'refunded', 'disputed'))
GROUP BY b.id
ORDER BY b.id;
