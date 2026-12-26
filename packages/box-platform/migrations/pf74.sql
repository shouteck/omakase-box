-- PF74: who is never charged without a new choice. Changes no table (the column is in pf74-gone.sql, run first). Safe to
-- run twice, and safe with the code before it still running. Run it before the deploy, and once more after it:
--   node node_modules/wrangler/bin/wrangler.js d1 execute open-bounty-board --remote --file migrations/pf74.sql

-- Automatic payment is on only where a Stripe card is saved. The maximum stays.
UPDATE automatic_payment SET on_at = NULL WHERE on_at IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM pay_settings s WHERE s.github_id = automatic_payment.github_id AND s.payment_method IS NOT NULL);

-- What waited for a choice between card and PayPal, or stands unsettled at PayPal, is never charged by itself.
INSERT OR IGNORE INTO meta (key, value) SELECT 'merge_payment_off/' || bounty_id, 'former-rule' FROM charges
  WHERE state = 'choose-rail' OR (provider = 'paypal' AND state NOT IN ('paid', 'refunded', 'disputed'));

-- A solution settled as not counted under the former rule, by someone other than the poster, is the same: owed, paid by a person.
INSERT OR IGNORE INTO meta (key, value) SELECT 'merge_payment_off/' || c.bounty_id, 'former-rule' FROM charges c JOIN bounties b ON b.id = c.bounty_id
  WHERE c.state = 'not-counted' AND c.solver IS NOT NULL AND c.solver != b.poster COLLATE NOCASE;

-- A record commit stored without a type may be a read that failed: on a bounty not paid, it is read once more, at the
-- board's usual pace. Once only.
UPDATE bounties SET events_read_at = 0 WHERE NOT EXISTS (SELECT 1 FROM meta WHERE key = 'pf74_events')
  AND id IN (SELECT bounty_id FROM events WHERE type IS NULL)
  AND id NOT IN (SELECT bounty_id FROM charges WHERE state IN ('paid', 'refunded', 'disputed')
    UNION SELECT bounty_id FROM events WHERE type = 'paid' AND withdrawn = 0
    UNION SELECT bounty_id FROM paid_clicks WHERE withdrawn = 0);
DELETE FROM events WHERE type IS NULL AND NOT EXISTS (SELECT 1 FROM meta WHERE key = 'pf74_events')
  AND bounty_id NOT IN (SELECT bounty_id FROM charges WHERE state IN ('paid', 'refunded', 'disputed')
    UNION SELECT bounty_id FROM events WHERE type = 'paid' AND withdrawn = 0
    UNION SELECT bounty_id FROM paid_clicks WHERE withdrawn = 0);
INSERT OR IGNORE INTO meta (key, value) VALUES ('pf74_events', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));

INSERT OR IGNORE INTO migrations (name, applied_at, note) VALUES ('pf74.sql', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), 'no automatic charge without a new choice');
