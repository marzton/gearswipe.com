import type { D1Like } from "../license-pool.ts";
import { inventoryImagePath } from "../inventory-images.ts";
import { loadMerchandisingSignals, type MerchandisingSignals } from "./merchandising.ts";
import { FRESHNESS_WINDOW_MS } from "./types.ts";

/**
 * Read model for the Phase 1 review queue (app/admin/products,
 * docs/INVENTORY-MANAGER-PLAN.md §8). One row per non-rejected inventory
 * record, merchandising signals merged in. This is a read-only view —
 * every action it links to goes through lib/inventory/lifecycle.ts via
 * app/api/admin/inventory/[id]/route.ts, never a direct write here.
 */

export interface ReviewQueueRow {
  gsId: string;
  state: string;
  stateChangedAt: number;
  sourceProvider: string;
  sourceId: string;
  sourceTitle: string;
  sourceDescription: string | null;
  sourceUrl: string | null;
  sourceEvidenceRef: string;
  gsTitle: string | null;
  gsDescription: string | null;
  category: string | null;
  dealerCostCents: number;
  msrpCents: number | null;
  mapCents: number | null;
  approvedSellingPriceCents: number | null;
  qtyOnHand: number;
  poEtaDate: string | null;
  availabilityCheckedAt: number;
  dropshipEligible: string;
  rejectionReason: string | null;
  medusaProductId: string | null;
  /**
   * Serving path for the record's image, set only once the record is
   * `listed` — /api/store/image's own gate (lib/inventory-images.ts) is
   * deliberately scoped to listed, sellable records only, as a public
   * safety boundary. Before that, sourceUrl is the evidence link instead.
   */
  imagePath: string | undefined;
  stale: boolean;
  signals: MerchandisingSignals;
}

interface RecordRow {
  gs_id: string;
  state: string;
  state_changed_at: number;
  source_provider: string;
  source_id: string;
  source_title: string;
  source_description: string | null;
  source_url: string | null;
  source_evidence_ref: string;
  gs_title: string | null;
  gs_description: string | null;
  category: string | null;
  dealer_cost_cents: number;
  msrp_cents: number | null;
  map_cents: number | null;
  approved_selling_price_cents: number | null;
  qty_on_hand: number;
  po_eta_date: string | null;
  availability_checked_at: number;
  dropship_eligible: string;
  rejection_reason: string | null;
  medusa_product_id: string | null;
}

const REVIEW_QUEUE_SQL = `
  SELECT gs_id, state, state_changed_at, source_provider, source_id, source_title,
         source_description, source_url, source_evidence_ref, gs_title, gs_description,
         category, dealer_cost_cents, msrp_cents, map_cents, approved_selling_price_cents,
         qty_on_hand, po_eta_date, availability_checked_at, dropship_eligible, rejection_reason,
         medusa_product_id
    FROM inventory_records
   WHERE state != 'rejected' OR state_changed_at > ?
   ORDER BY CASE state
              WHEN 'needs_review' THEN 0
              WHEN 'imported' THEN 1
              WHEN 'approved' THEN 2
              WHEN 'pushed_draft' THEN 3
              WHEN 'listed' THEN 4
              ELSE 5
            END,
            COALESCE(NULLIF(trim(gs_title), ''), source_title)`;

/** Recently-rejected records stay visible for a short window so a reject isn't a silent disappearance. */
const RECENT_REJECTION_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

export async function loadReviewQueueRows(
  db: D1Like,
  options: { now: number },
): Promise<ReviewQueueRow[]> {
  const { now } = options;
  const [{ results }, signals] = await Promise.all([
    db.prepare(REVIEW_QUEUE_SQL).bind(now - RECENT_REJECTION_WINDOW_MS).all<RecordRow>(),
    loadMerchandisingSignals(db, { now }),
  ]);

  return results.map((row) => {
    const emptySignals: MerchandisingSignals = {
      gsId: row.gs_id,
      unitsSold7d: 0,
      unitsSold30d: 0,
      unitsSoldAllTime: 0,
      revenueCents7d: 0,
      revenueCentsAllTime: 0,
      pnlCents7d: 0,
      pnlCentsAllTime: 0,
      salesRatio7d: 0,
      tags: [],
    };
    return {
      gsId: row.gs_id,
      state: row.state,
      stateChangedAt: row.state_changed_at,
      sourceProvider: row.source_provider,
      sourceId: row.source_id,
      sourceTitle: row.source_title,
      sourceDescription: row.source_description,
      sourceUrl: row.source_url,
      sourceEvidenceRef: row.source_evidence_ref,
      gsTitle: row.gs_title,
      gsDescription: row.gs_description,
      category: row.category,
      dealerCostCents: row.dealer_cost_cents,
      msrpCents: row.msrp_cents,
      mapCents: row.map_cents,
      approvedSellingPriceCents: row.approved_selling_price_cents,
      qtyOnHand: row.qty_on_hand,
      poEtaDate: row.po_eta_date,
      availabilityCheckedAt: row.availability_checked_at,
      dropshipEligible: row.dropship_eligible,
      rejectionReason: row.rejection_reason,
      medusaProductId: row.medusa_product_id,
      imagePath: row.state === "listed" ? inventoryImagePath(row.gs_id, row.source_url) : undefined,
      stale: now - row.availability_checked_at > FRESHNESS_WINDOW_MS,
      signals: signals.get(row.gs_id) ?? emptySignals,
    };
  });
}
