-- PREVIEW-ONLY seed for the GearSwipe Stripe payment test.
--
-- Inserts ONE clearly labeled, NON-REDEEMABLE test license key into the
-- license pool so the preview checkout can prove key reservation and
-- delivery (the success page displays this exact string). It does NOT
-- prove activation — this key activates nothing, anywhere.
--
-- ⚠️  NEVER run this against the production `gearswipe` database.
-- The production pool is loaded only with real, operator-supplied keys
-- through the admin API (see migrations/0010_stripe_checkout.sql).
-- This file may only be applied to the `gearswipe-preview` database,
-- i.e. via:
--   npm run preview:seed          (remote preview database)
--   npm run preview:seed:local    (local Miniflare preview database)
-- Both go through wrangler.preview.toml, which binds only the preview
-- database. scripts/seed-preview-db.sh refuses to run if that ever
-- changes.
--
-- Idempotent: INSERT OR IGNORE matches lib/license-pool.ts
-- insertLicenseKeys semantics; re-running changes nothing.

INSERT OR IGNORE INTO gearswipe_license_keys (product_id, key_value)
VALUES ('windows-11-pro-key', 'TEST-DO-NOT-REDEEM-GEARSWIPE-PREVIEW-0001');
