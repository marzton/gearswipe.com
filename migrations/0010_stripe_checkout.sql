PRAGMA foreign_keys = ON;

-- Stripe Checkout digital delivery: license key pool + orders.
-- Keys are loaded by operators through the admin API; never seed demo keys.

CREATE TABLE gearswipe_license_keys (
  id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
  product_id TEXT NOT NULL,
  key_value TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'sold')),
  order_id TEXT,
  created_at INTEGER NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at INTEGER NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX gearswipe_license_keys_product_status
  ON gearswipe_license_keys (product_id, status, created_at);

CREATE TABLE gearswipe_orders (
  id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
  product_id TEXT NOT NULL,
  key_id TEXT,
  amount_cents INTEGER NOT NULL,
  stripe_session_id TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'paid', 'fulfilled', 'fulfillment_failed', 'expired')),
  buyer_email TEXT,
  created_at INTEGER NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at INTEGER NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX gearswipe_orders_product_status
  ON gearswipe_orders (product_id, status, created_at);
