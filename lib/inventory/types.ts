/**
 * Inventory manager — shared types and constants (plan §3–§6).
 *
 * Layer: canonical data + source adapters. Nothing in lib/inventory is a
 * public surface; the manager is a private operator tool by construction.
 */

export const INVENTORY_STATES = [
  "imported",
  "needs_review",
  "approved",
  "pushed_draft",
  "listed",
  "rejected",
] as const;
export type InventoryState = (typeof INVENTORY_STATES)[number];

export const DROPSHIP_ELIGIBILITY_VALUES = ["unknown", "confirmed", "no"] as const;
export type DropshipEligibility = (typeof DROPSHIP_ELIGIBILITY_VALUES)[number];

/** Mechanical-check flag codes (plan §4). Violations are flagged, never fixed. */
export const CHECK_FLAGS = {
  /** A required field (source id, title, parseable dealer price) was missing; the row is skipped, fail closed. */
  MISSING_REQUIRED_FIELD: "missing_required_field",
  DEALER_COST_NONPOSITIVE: "dealer_cost_nonpositive",
  MAP_EXCEEDS_MSRP: "map_exceeds_msrp",
  UPC_MISSING: "upc_missing",
  /** A UPC value was present but not a sane 12/13-digit code (e.g. the Petra feed's literal "NONE"); stored as null and flagged. */
  UPC_INVALID_FORMAT: "upc_invalid_format",
  /** The same UPC appears on more than one record; flagged for an operator merge decision. */
  DUPLICATE_UPC: "duplicate_upc",
  /** The feed's quantity wasn't a whole number; stored as 0 and flagged, never treated as a real stock reading. */
  QTY_UNREADABLE: "qty_unreadable",
} as const;
export type CheckFlag = (typeof CHECK_FLAGS)[keyof typeof CHECK_FLAGS];

/** Plan §6: availability older than 7 days makes a record stale for purchasing decisions. */
export const FRESHNESS_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * A canonical inventory record (plan §3). Mirrors db/inventory-schema.ts.
 * Timestamps are epoch milliseconds.
 */
export interface InventoryRecord {
  gsId: string;
  sourceProvider: string;
  sourceId: string;
  upc: string | null;

  sourceTitle: string;
  sourceDescription: string | null;
  sourceUrl: string | null;
  sourceEvidenceRef: string;
  sourcePayloadHash: string;
  sourceLicenseAttribution: string;
  retrievedAt: number;
  normalizationVersion: string;
  confidence: string;

  dealerCostCents: number;
  msrpCents: number | null;
  mapCents: number | null;
  currency: string;

  qtyOnHand: number;
  poEtaDate: string | null;
  availabilityCheckedAt: number;

  dropshipEligible: DropshipEligibility;
  eligibilityNote: string | null;
  eligibilityConfirmedAt: number | null;

  gsTitle: string | null;
  gsDescription: string | null;
  category: string | null;
  approvedSellingPriceCents: number | null;
  medusaProductId: string | null;

  state: InventoryState;
  stateChangedAt: number;
  approvedBy: string | null;
  approvedAt: number | null;
  rejectionReason: string | null;
  sourceMissingSince: number | null;

  checkFlags: CheckFlag[];
}

/**
 * One normalized source row as an adapter emits it (plan §5). Adapters never
 * produce GearSwipe fields or lifecycle state — only source evidence and
 * source-owned values.
 */
export interface NormalizedSourceRow {
  sourceId: string;
  upc: string | null;
  sourceTitle: string;
  sourceDescription: string | null;
  sourceUrl: string | null;
  sourceEvidenceRef: string;
  sourcePayloadHash: string;
  dealerCostCents: number | null;
  msrpCents: number | null;
  mapCents: number | null;
  currency: string;
  qtyOnHand: number;
  poEtaDate: string | null;
  /** Flags raised during normalization itself (e.g. UPC problems). Import-time checks add the rest. */
  normalizationFlags: CheckFlag[];
}

/** The mapped, source-owned fields a re-pull diffs (plan §6). */
export const DIFFED_FIELDS = [
  "sourceTitle",
  "sourceDescription",
  "sourceUrl",
  "upc",
  "dealerCostCents",
  "msrpCents",
  "mapCents",
  "qtyOnHand",
  "poEtaDate",
] as const;
export type DiffedField = (typeof DIFFED_FIELDS)[number];

export interface FieldChange {
  field: DiffedField;
  from: unknown;
  to: unknown;
}

export interface DiffProposal {
  id: string;
  gsId: string;
  runId: string;
  changes: FieldChange[];
  status: "pending" | "accepted" | "dismissed";
  createdAt: number;
  resolvedAt: number | null;
  resolvedBy: string | null;
}

export interface ImportRun {
  id: string;
  sourceProvider: string;
  sourceRef: string;
  status: "running" | "completed" | "failed";
  startedAt: number;
  finishedAt: number | null;
  rowsSeen: number;
  rowsNew: number;
  rowsChanged: number;
  rowsUnchanged: number;
  rowsMissing: number;
  rowsSkipped: number;
  proposalsCreated: number;
  detail: Record<string, unknown>;
}
