-- Claim an operator refund before contacting Stripe; an interrupted request
-- stays on hold until its provider outcome can be verified.
ALTER TABLE gearswipe_dropship_orders ADD COLUMN refund_started_at INTEGER;
