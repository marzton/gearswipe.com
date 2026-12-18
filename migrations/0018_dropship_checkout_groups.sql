-- One Stripe payment for a whole cart (lib/dropship-checkout.ts,
-- createDropshipCartCheckoutSession). Each item in the cart stays one order
-- row holding one unit, so stock counting is unchanged; the rows paid in
-- the same Stripe Checkout share checkout_id. The first row (the lead line)
-- carries the Stripe session id, since stripe_session_id is UNIQUE.
-- Additive only: existing rows keep checkout_id NULL.
ALTER TABLE gearswipe_dropship_orders ADD COLUMN checkout_id TEXT;
CREATE INDEX gearswipe_dropship_orders_checkout
  ON gearswipe_dropship_orders (checkout_id, status);
