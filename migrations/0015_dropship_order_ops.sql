-- Dropship order operations: chargeback tracking, FTC Mail Order Rule
-- delay notices, and the carrier name typed for "Other" carriers.
-- Additive only.

-- Carrier name as the operator typed it when the carrier is "other"
-- (e.g. "OnTrac"). tracking_carrier stays normalized for tracking links.
ALTER TABLE gearswipe_dropship_orders ADD COLUMN tracking_carrier_label TEXT;

-- Delay notice: the new expected ship date (YYYY-MM-DD) and the claim
-- column for the buyer email. The claim is cleared when the date changes,
-- so each new date is announced once.
ALTER TABLE gearswipe_dropship_orders ADD COLUMN promised_ship_date TEXT;
ALTER TABLE gearswipe_dropship_orders ADD COLUMN delay_notified_at INTEGER;

-- Disputes (chargebacks) from charge.dispute.created / charge.dispute.closed.
ALTER TABLE gearswipe_dropship_orders ADD COLUMN disputed_at INTEGER;
ALTER TABLE gearswipe_dropship_orders ADD COLUMN dispute_status TEXT;
ALTER TABLE gearswipe_dropship_orders ADD COLUMN stripe_dispute_id TEXT;
-- One owner alert per dispute event type (claim columns).
ALTER TABLE gearswipe_dropship_orders ADD COLUMN dispute_opened_alerted_at INTEGER;
ALTER TABLE gearswipe_dropship_orders ADD COLUMN dispute_closed_alerted_at INTEGER;

-- Anti-hoarding: a keyed hash (HMAC) of the shopper's network address
-- (never the address itself), so one network can't hold every unit in open
-- checkouts.
ALTER TABLE gearswipe_dropship_orders ADD COLUMN hold_key TEXT;
CREATE INDEX gearswipe_dropship_orders_hold_key
  ON gearswipe_dropship_orders (hold_key, status, created_at);

-- Disputes arrive keyed by payment intent.
CREATE INDEX gearswipe_dropship_orders_payment_intent
  ON gearswipe_dropship_orders (stripe_payment_intent);
