import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/**
 * GearSwipe inventory manager — Phase 0 data layer (docs/INVENTORY-MANAGER-PLAN.md).
 *
 * GearSwipe owns these records; supplier feeds are replaceable evidence
 * sources. `gs_id` is the canonical identity. Medusa is a downstream push
 * target only and never appears here as a source of truth.
 *
 * Timestamps are epoch milliseconds stored as plain integers and always set
 * explicitly by the importer/lifecycle code (never DB defaults), so imports
 * are deterministic and testable with an injected clock.
 */

export const inventoryRecords = sqliteTable(
  "inventory_records",
  {
    gsId: text("gs_id").primaryKey(),
    sourceProvider: text("source_provider").notNull(),
    /** Supplier SKU (for Petra: the PETRA SKU column). */
    sourceId: text("source_id").notNull(),
    /** Nullable; primary dedupe key when present. Bogus feed values (e.g. "NONE") are normalized to null at import and flagged instead. */
    upc: text("upc"),

    // Source evidence (required group — a record with no source_evidence_ref
    // cannot leave `imported`).
    sourceTitle: text("source_title").notNull(),
    sourceDescription: text("source_description"),
    sourceUrl: text("source_url"),
    /** Where the raw evidence is retained: feed file + row number, export file + line, or stored payload blob key. */
    sourceEvidenceRef: text("source_evidence_ref").notNull(),
    /** Hash of the raw source row/payload as received. */
    sourcePayloadHash: text("source_payload_hash").notNull(),
    /** The source's license/attribution requirements for its data and images; carried into every downstream use. */
    sourceLicenseAttribution: text("source_license_attribution").notNull(),
    retrievedAt: integer("retrieved_at").notNull(),
    normalizationVersion: text("normalization_version").notNull(),
    confidence: text("confidence").notNull(),

    // Commercials (source-owned; the importer may refresh these only on
    // unapproved records — see the importer for the state rules).
    dealerCostCents: integer("dealer_cost_cents").notNull(),
    msrpCents: integer("msrp_cents"),
    mapCents: integer("map_cents"),
    currency: text("currency").notNull().default("USD"),

    // Availability.
    qtyOnHand: integer("qty_on_hand").notNull().default(0),
    poEtaDate: text("po_eta_date"),
    availabilityCheckedAt: integer("availability_checked_at").notNull(),

    // Operator fields. No feed carries dropship eligibility; it is set by
    // the operator from supplier confirmation only.
    dropshipEligible: text("dropship_eligible").notNull().default("unknown"),
    eligibilityNote: text("eligibility_note"),
    eligibilityConfirmedAt: integer("eligibility_confirmed_at"),

    // GearSwipe fields. Adapters never write these. approvedSellingPriceCents
    // is set ONLY by the operator at the `approved` transition — never
    // computed from source fields — and is the only price a push may read.
    gsTitle: text("gs_title"),
    gsDescription: text("gs_description"),
    category: text("category"),
    approvedSellingPriceCents: integer("approved_selling_price_cents"),
    medusaProductId: text("medusa_product_id"),
    // Operator-set purchase URL shown on /shop once the record is listed
    // (migration 0012). Nullable: no URL means "Not yet available".
    externalPurchaseUrl: text("external_purchase_url"),

    // Lifecycle. Staleness is NOT a state; it is derived from
    // availabilityCheckedAt (see lib/inventory/lifecycle.ts).
    state: text("state").notNull().default("imported"),
    stateChangedAt: integer("state_changed_at").notNull(),
    approvedBy: text("approved_by"),
    approvedAt: integer("approved_at"),
    /** Plan §4: a rejection keeps its reason. Cleared on un-reject. */
    rejectionReason: text("rejection_reason"),
    /** Set when a re-pull no longer contains this record's source row. A flag for operator review — never an automatic state change. */
    sourceMissingSince: integer("source_missing_since"),

    /** Mechanical-check flags from the latest import sighting, JSON array of flag codes (see lib/inventory/types.ts). Flagged, never silently fixed. */
    checkFlagsJson: text("check_flags_json").notNull().default("[]"),
  },
  (table) => [
    uniqueIndex("inventory_records_source_key").on(table.sourceProvider, table.sourceId),
    index("inventory_records_state").on(table.state),
    index("inventory_records_upc").on(table.upc),
  ],
);

/** One row per import/re-pull run (plan §6). */
export const inventoryImportRuns = sqliteTable("inventory_import_runs", {
  id: text("id").primaryKey(),
  sourceProvider: text("source_provider").notNull(),
  /** Feed/export identifier the run consumed (file name or operator-supplied ref). */
  sourceRef: text("source_ref").notNull(),
  status: text("status").notNull().default("running"),
  startedAt: integer("started_at").notNull(),
  finishedAt: integer("finished_at"),
  rowsSeen: integer("rows_seen").notNull().default(0),
  rowsNew: integer("rows_new").notNull().default(0),
  /** Rows whose mapped source content changed (in-place updates on unapproved records + proposals filed). */
  rowsChanged: integer("rows_changed").notNull().default(0),
  rowsUnchanged: integer("rows_unchanged").notNull().default(0),
  /** Existing records whose source row was absent from this run. */
  rowsMissing: integer("rows_missing").notNull().default(0),
  /** Rows skipped because they failed required-field checks (fail closed). */
  rowsSkipped: integer("rows_skipped").notNull().default(0),
  proposalsCreated: integer("proposals_created").notNull().default(0),
  detailJson: text("detail_json").notNull().default("{}"),
});

/**
 * A pending review proposal on a record (plan §6): a re-pull that finds
 * changed source values on a record it may not mutate files the change here
 * instead. Approved values stay untouched until an operator accepts.
 */
export const inventoryDiffProposals = sqliteTable(
  "inventory_diff_proposals",
  {
    id: text("id").primaryKey(),
    gsId: text("gs_id")
      .notNull()
      .references(() => inventoryRecords.gsId),
    runId: text("run_id")
      .notNull()
      .references(() => inventoryImportRuns.id),
    /** JSON array of { field, from, to } over mapped source-owned fields. */
    changesJson: text("changes_json").notNull(),
    status: text("status").notNull().default("pending"),
    createdAt: integer("created_at").notNull(),
    resolvedAt: integer("resolved_at"),
    resolvedBy: text("resolved_by"),
  },
  (table) => [
    index("inventory_diff_proposals_record").on(table.gsId, table.status),
    index("inventory_diff_proposals_run").on(table.runId),
  ],
);
