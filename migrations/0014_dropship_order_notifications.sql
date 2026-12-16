-- Dropship order follow-up: test/live marker, carrier for tracking links,
-- and one timestamp per customer/operator email so each goes out once.
-- Additive only.

ALTER TABLE gearswipe_dropship_orders ADD COLUMN livemode INTEGER NOT NULL DEFAULT 0;
ALTER TABLE gearswipe_dropship_orders ADD COLUMN tracking_carrier TEXT;
ALTER TABLE gearswipe_dropship_orders ADD COLUMN ordered_at INTEGER;
ALTER TABLE gearswipe_dropship_orders ADD COLUMN shipped_at INTEGER;
ALTER TABLE gearswipe_dropship_orders ADD COLUMN cancelled_at INTEGER;
ALTER TABLE gearswipe_dropship_orders ADD COLUMN stripe_refund_id TEXT;
ALTER TABLE gearswipe_dropship_orders ADD COLUMN operator_notified_at INTEGER;
ALTER TABLE gearswipe_dropship_orders ADD COLUMN buyer_confirmed_at INTEGER;
ALTER TABLE gearswipe_dropship_orders ADD COLUMN buyer_shipped_notified_at INTEGER;
ALTER TABLE gearswipe_dropship_orders ADD COLUMN buyer_cancelled_notified_at INTEGER;
