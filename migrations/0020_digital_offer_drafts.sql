-- Private first-party digital offer staging. No rows, keys or prices are seeded.
-- Storefront, price approval, fulfillment and checkout are not changed by this migration.
CREATE TABLE gearswipe_digital_offer_drafts (
  gs_id TEXT PRIMARY KEY NOT NULL
    CHECK (length(gs_id) BETWEEN 1 AND 80 AND gs_id NOT GLOB '*[^a-z0-9_-]*' AND gs_id GLOB '[a-z0-9]*'),
  checkout_product_id TEXT NOT NULL UNIQUE
    CHECK (length(checkout_product_id) BETWEEN 1 AND 80 AND checkout_product_id NOT GLOB '*[^a-z0-9_-]*' AND checkout_product_id GLOB '[a-z0-9]*'),
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  category TEXT NOT NULL CHECK (length(trim(category)) BETWEEN 1 AND 100),
  description TEXT NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 2000),
  proposed_price_cents INTEGER CHECK (
    proposed_price_cents IS NULL OR
    (typeof(proposed_price_cents) = 'integer' AND proposed_price_cents BETWEEN 1 AND 99999999)
  ),
  staged_by TEXT NOT NULL CHECK (length(trim(staged_by)) BETWEEN 1 AND 200),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
