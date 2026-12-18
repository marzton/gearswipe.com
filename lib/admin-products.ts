import {
  STOCK_CHECK_WARN_DAYS,
  type InventoryDashboardRow,
} from "./admin-store-dashboard.ts";
import { DROPSHIP_STOCK_MAX_AGE_DAYS } from "./dropship-checkout.ts";
import type { ReviewQueueRow } from "./inventory/review-queue.ts";
import type { InventoryRecord } from "./inventory/types.ts";

/**
 * The combined Products view (/admin/products): the review queue and the
 * store inventory dashboard are two reads of the SAME table
 * (inventory_records, keyed by gs_id) — the queue carries curation fields
 * and sales signals for every non-rejected record, the dashboard carries
 * the buy gates (sellable, blockers, open orders) for the approved /
 * pushed_draft / listed subset. This module joins them into one row per
 * product so the admin has a single home for a product and its inventory.
 */

export type StockCheckState = "fresh" | "aging" | "expired";

/**
 * Stock-check freshness, matching the gates the shop itself enforces:
 * past STOCK_CHECK_WARN_DAYS (5) the store dashboard warns; past
 * DROPSHIP_STOCK_MAX_AGE_DAYS (7) checkout stops for the item.
 */
export function stockCheckState(availabilityCheckedAt: number, now: number): StockCheckState {
  const ageMs = now - availabilityCheckedAt;
  if (ageMs > DROPSHIP_STOCK_MAX_AGE_DAYS * 24 * 60 * 60 * 1000) return "expired";
  if (ageMs > STOCK_CHECK_WARN_DAYS * 24 * 60 * 60 * 1000) return "aging";
  return "fresh";
}

export const STOCK_CHECK_LABELS: Record<StockCheckState, string> = {
  fresh: "Checked",
  aging: "Check getting old",
  expired: "Check expired — checkout stopped",
};

/** Same rule /admin/store used: listable when the only blockers are state or an external link. */
export function canListNow(row: InventoryDashboardRow): boolean {
  return row.blockers.every((b) => b === "not_listed" || b === "external_link");
}

export type CombinedProductRow = {
  review: ReviewQueueRow;
  /** Null until the record reaches approved / pushed_draft / listed, where the buy gates apply. */
  inventory: InventoryDashboardRow | null;
  stockCheck: StockCheckState;
  stockCheckAgeDays: number;
};

export function mergeProductRows(
  reviewRows: ReviewQueueRow[],
  inventoryRows: InventoryDashboardRow[],
  now: number,
): CombinedProductRow[] {
  const byGsId = new Map(inventoryRows.map((row) => [row.gs_id, row]));
  return reviewRows.map((review) => ({
    review,
    inventory: byGsId.get(review.gsId) ?? null,
    stockCheck: stockCheckState(review.availabilityCheckedAt, now),
    stockCheckAgeDays: Math.max(0, (now - review.availabilityCheckedAt) / (24 * 60 * 60 * 1000)),
  }));
}

// ---------------------------------------------------------------------------
// Add / edit: the operator write paths for the combined Products page.
// Validation lives here (not in components, not in routes) so every writer
// enforces the same rules and the rules run in tests.
// ---------------------------------------------------------------------------

export const MANUAL_SOURCE_PROVIDER = "manual";

export type ManualProductInput = {
  /** Supplier SKU / source id, unique within the manual provider. */
  sourceId: string;
  title: string;
  description?: string | null;
  upc?: string | null;
  dealerCostCents: number;
  msrpCents?: number | null;
  mapCents?: number | null;
  qtyOnHand: number;
};

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function optionalCents(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return null;
  return isNonNegativeInteger(value) ? value : undefined;
}

/** Validate an add-product request body. Returns the typed input or an error message. */
export function parseManualProductInput(
  body: Record<string, unknown>,
): { input: ManualProductInput } | { error: string } {
  const sourceId = typeof body.sourceId === "string" ? body.sourceId.trim() : "";
  if (!sourceId) return { error: "A SKU / source id is required." };
  const title = typeof body.title === "string" ? body.title.trim() : "";
  if (!title) return { error: "A product title is required." };
  if (!isNonNegativeInteger(body.dealerCostCents)) {
    return { error: "Dealer cost must be a whole number of cents, 0 or more." };
  }
  const msrpCents = optionalCents(body.msrpCents);
  if (msrpCents === undefined) return { error: "MSRP must be a whole number of cents, 0 or more." };
  const mapCents = optionalCents(body.mapCents);
  if (mapCents === undefined) return { error: "MAP must be a whole number of cents, 0 or more." };
  const qtyOnHand = body.qtyOnHand === undefined ? 0 : body.qtyOnHand;
  if (!isNonNegativeInteger(qtyOnHand)) {
    return { error: "Quantity on hand must be a whole number, 0 or more." };
  }
  return {
    input: {
      sourceId,
      title,
      description: typeof body.description === "string" ? body.description : null,
      upc: typeof body.upc === "string" && body.upc.trim() ? body.upc.trim() : null,
      dealerCostCents: body.dealerCostCents,
      msrpCents,
      mapCents,
      qtyOnHand,
    },
  };
}

/**
 * Build the inventory record for an operator-added product. It enters the
 * pipeline as `imported` with the operator as its evidence — the same state
 * a feed import lands in, so every later step (review, approve, list) works
 * unchanged. The gsId is supplied by the caller (the route derives it with
 * the importer's gsIdFor digest scheme: inv_ + sha256("manual:<sku>")).
 */
export function buildManualRecord(input: ManualProductInput, gsId: string, now: number): InventoryRecord {
  return {
    gsId,
    sourceProvider: MANUAL_SOURCE_PROVIDER,
    sourceId: input.sourceId,
    upc: input.upc ?? null,
    sourceTitle: input.title,
    sourceDescription: input.description ?? null,
    sourceUrl: null,
    sourceEvidenceRef: "manual entry by operator",
    sourcePayloadHash: `manual:${input.sourceId}`,
    sourceLicenseAttribution: "operator-entered",
    retrievedAt: now,
    normalizationVersion: "manual-1",
    confidence: "operator",
    dealerCostCents: input.dealerCostCents,
    msrpCents: input.msrpCents ?? null,
    mapCents: input.mapCents ?? null,
    currency: "USD",
    qtyOnHand: input.qtyOnHand,
    poEtaDate: null,
    availabilityCheckedAt: now,
    dropshipEligible: "unknown",
    eligibilityNote: null,
    eligibilityConfirmedAt: null,
    gsTitle: null,
    gsDescription: null,
    category: null,
    approvedSellingPriceCents: null,
    medusaProductId: null,
    state: "imported",
    stateChangedAt: now,
    approvedBy: null,
    approvedAt: null,
    rejectionReason: null,
    sourceMissingSince: null,
    checkFlags: [],
  };
}

export type ProductUpdatePatch = Partial<
  Pick<
    InventoryRecord,
    | "gsTitle"
    | "gsDescription"
    | "category"
    | "dealerCostCents"
    | "msrpCents"
    | "mapCents"
    | "qtyOnHand"
    | "availabilityCheckedAt"
  >
>;

/**
 * Validate an edit request body into a store patch. The approved selling
 * price is deliberately NOT editable here — plan §4 makes Approve its only
 * writer, so a price can never change silently under a live listing.
 * `markStockChecked: true` stamps availabilityCheckedAt = now (the operator
 * just verified the quantity by hand).
 */
export function buildUpdatePatch(
  body: Record<string, unknown>,
  now: number,
): { patch: ProductUpdatePatch } | { error: string } {
  const patch: ProductUpdatePatch = {};

  if (body.gsTitle !== undefined) {
    if (typeof body.gsTitle !== "string") return { error: "Title must be text." };
    patch.gsTitle = body.gsTitle.trim() ? body.gsTitle.trim() : null;
  }
  if (body.gsDescription !== undefined) {
    if (typeof body.gsDescription !== "string") return { error: "Description must be text." };
    patch.gsDescription = body.gsDescription.trim() ? body.gsDescription.trim() : null;
  }
  if (body.category !== undefined) {
    if (typeof body.category !== "string") return { error: "Category must be text." };
    patch.category = body.category.trim() ? body.category.trim() : null;
  }
  if (body.dealerCostCents !== undefined) {
    if (!isNonNegativeInteger(body.dealerCostCents)) {
      return { error: "Dealer cost must be a whole number of cents, 0 or more." };
    }
    patch.dealerCostCents = body.dealerCostCents;
  }
  if (body.msrpCents !== undefined) {
    const value = optionalCents(body.msrpCents);
    if (value === undefined) return { error: "MSRP must be a whole number of cents, 0 or more." };
    patch.msrpCents = value;
  }
  if (body.mapCents !== undefined) {
    const value = optionalCents(body.mapCents);
    if (value === undefined) return { error: "MAP must be a whole number of cents, 0 or more." };
    patch.mapCents = value;
  }
  if (body.qtyOnHand !== undefined) {
    if (!isNonNegativeInteger(body.qtyOnHand)) {
      return { error: "Quantity on hand must be a whole number, 0 or more." };
    }
    patch.qtyOnHand = body.qtyOnHand;
  }
  if (body.markStockChecked === true) {
    patch.availabilityCheckedAt = now;
  }

  if (Object.keys(patch).length === 0) return { error: "Nothing to update." };
  return { patch };
}
