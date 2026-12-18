-- Hold release is tied to the browser that made the checkout (a hash of a
-- first-party cookie), never to the network address, so shoppers sharing an
-- address can't close each other's checkouts. hold_key (0015) still caps how
-- many unpaid checkouts one network can hold. Additive only.
ALTER TABLE gearswipe_dropship_orders ADD COLUMN hold_owner TEXT;
CREATE INDEX gearswipe_dropship_orders_hold_owner
  ON gearswipe_dropship_orders (hold_owner, gs_id, status);
