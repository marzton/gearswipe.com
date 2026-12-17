-- Dropship orders: one row per Stripe Checkout started for a listed
-- inventory record (migrations 0011 + 0012). The buyer pays GearSwipe;
-- an operator then places the order with the supplier (Petra blind
-- dropship) and records the supplier reference and tracking here.
-- Additive only: no existing table changes.

CREATE TABLE gearswipe_dropship_orders (
  id TEXT PRIMARY KEY NOT NULL,
  gs_id TEXT NOT NULL,
  source_provider TEXT NOT NULL,
  source_sku TEXT NOT NULL,
  product_name TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  currency TEXT NOT NULL DEFAULT 'usd',
  stripe_session_id TEXT UNIQUE,
  stripe_payment_intent TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'paid', 'ordered_with_supplier', 'shipped', 'expired', 'refunded', 'cancelled')),
  buyer_email TEXT,
  buyer_name TEXT,
  shipping_json TEXT,
  supplier_order_ref TEXT,
  tracking_ref TEXT,
  operator_note TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  paid_at INTEGER
);
CREATE INDEX gearswipe_dropship_orders_status
  ON gearswipe_dropship_orders (status, created_at);
CREATE INDEX gearswipe_dropship_orders_gs_id
  ON gearswipe_dropship_orders (gs_id, status);
