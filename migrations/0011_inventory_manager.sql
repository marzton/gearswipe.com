PRAGMA foreign_keys = ON;

-- Inventory manager Phase 0 (docs/INVENTORY-MANAGER-PLAN.md): canonical
-- GearSwipe-owned inventory records, import run records, and re-pull diff
-- proposals. Supplier feeds are evidence sources; gs_id is the canonical
-- identity. Imported is not listed: nothing here is read by the storefront.
-- Timestamps are epoch milliseconds, set explicitly by the importer.

CREATE TABLE inventory_records (
  gs_id TEXT PRIMARY KEY NOT NULL,
  source_provider TEXT NOT NULL,
  source_id TEXT NOT NULL,
  upc TEXT,
  source_title TEXT NOT NULL,
  source_description TEXT,
  source_url TEXT,
  source_evidence_ref TEXT NOT NULL,
  source_payload_hash TEXT NOT NULL,
  source_license_attribution TEXT NOT NULL,
  retrieved_at INTEGER NOT NULL,
  normalization_version TEXT NOT NULL,
  confidence TEXT NOT NULL,
  dealer_cost_cents INTEGER NOT NULL,
  msrp_cents INTEGER,
  map_cents INTEGER,
  currency TEXT NOT NULL DEFAULT 'USD',
  qty_on_hand INTEGER NOT NULL DEFAULT 0,
  po_eta_date TEXT,
  availability_checked_at INTEGER NOT NULL,
  dropship_eligible TEXT NOT NULL DEFAULT 'unknown'
    CHECK (dropship_eligible IN ('unknown', 'confirmed', 'no')),
  eligibility_note TEXT,
  eligibility_confirmed_at INTEGER,
  gs_title TEXT,
  gs_description TEXT,
  category TEXT,
  approved_selling_price_cents INTEGER,
  medusa_product_id TEXT,
  state TEXT NOT NULL DEFAULT 'imported'
    CHECK (state IN ('imported', 'needs_review', 'approved', 'pushed_draft', 'listed', 'rejected')),
  state_changed_at INTEGER NOT NULL,
  approved_by TEXT,
  approved_at INTEGER,
  rejection_reason TEXT,
  source_missing_since INTEGER,
  check_flags_json TEXT NOT NULL DEFAULT '[]'
);
CREATE UNIQUE INDEX inventory_records_source_key
  ON inventory_records (source_provider, source_id);
CREATE INDEX inventory_records_state ON inventory_records (state);
CREATE INDEX inventory_records_upc ON inventory_records (upc);

CREATE TABLE inventory_import_runs (
  id TEXT PRIMARY KEY NOT NULL,
  source_provider TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'completed', 'failed')),
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  rows_seen INTEGER NOT NULL DEFAULT 0,
  rows_new INTEGER NOT NULL DEFAULT 0,
  rows_changed INTEGER NOT NULL DEFAULT 0,
  rows_unchanged INTEGER NOT NULL DEFAULT 0,
  rows_missing INTEGER NOT NULL DEFAULT 0,
  rows_skipped INTEGER NOT NULL DEFAULT 0,
  proposals_created INTEGER NOT NULL DEFAULT 0,
  detail_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE inventory_diff_proposals (
  id TEXT PRIMARY KEY NOT NULL,
  gs_id TEXT NOT NULL REFERENCES inventory_records (gs_id),
  run_id TEXT NOT NULL REFERENCES inventory_import_runs (id),
  changes_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'dismissed')),
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  resolved_by TEXT
);
CREATE INDEX inventory_diff_proposals_record
  ON inventory_diff_proposals (gs_id, status);
CREATE INDEX inventory_diff_proposals_run
  ON inventory_diff_proposals (run_id);
