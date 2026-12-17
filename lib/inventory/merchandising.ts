import type { D1Like } from "../license-pool.ts";

/**
 * Curation signals for the Phase 1 review queue (app/admin/products).
 *
 * This is a display/sort layer on top of the inventory manager plan
 * (docs/INVENTORY-MANAGER-PLAN.md) — it reads inventory_records and
 * gearswipe_dropship_orders, writes nothing, and never feeds back into
 * lifecycle state, pricing, or the push gate. "Sales ratio," "PnL," and the
 * hot/new/deal/holiday tags below are rule-based heuristics with a single
 * clearly-labeled threshold each — tune the constants, not the shape.
 *
 * PnL here is realized margin on SOLD units only (paid + ordered_with_supplier
 * + shipped orders), using the record's current dealer_cost_cents as a
 * stand-in for cost-at-sale-time — the schema has no per-order cost
 * snapshot, so a dealer cost change shifts historical PnL. Good enough for
 * curation triage; not an accounting figure.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;

/** Orders counted as a completed sale for ratio/PnL purposes (admin-store-dashboard.ts SOLD_STATUSES). */
const SOLD_STATUSES = ["paid", "ordered_with_supplier", "shipped"] as const;

/** A record first approved/listed within this window shows the "new" tag. */
export const NEW_WINDOW_DAYS = 14;
/** Units sold in the last 7 days at or above this count shows the "hot" tag. */
export const HOT_UNITS_7D_THRESHOLD = 3;
/** Selling price this far below MSRP (as a fraction) shows the "deal" tag. */
export const DEAL_DISCOUNT_FRACTION = 0.1;
/** Deal-band price range (cents) and minimum unit margin for "holiday potential" — a gift-priced, profitable item with no sales drag. */
export const HOLIDAY_PRICE_MIN_CENTS = 1500;
export const HOLIDAY_PRICE_MAX_CENTS = 20000;
export const HOLIDAY_MIN_MARGIN_CENTS = 500;

export type MerchandisingTag = "new" | "hot" | "deal" | "holiday_potential";

export interface MerchandisingSignals {
  gsId: string;
  /** Units sold (SOLD_STATUSES) in the trailing 7 and 30 days. */
  unitsSold7d: number;
  unitsSold30d: number;
  unitsSoldAllTime: number;
  revenueCents7d: number;
  revenueCentsAllTime: number;
  /** (revenue - dealer_cost * units) on sold units, current dealer cost. */
  pnlCents7d: number;
  pnlCentsAllTime: number;
  /** unitsSold7d / 7 — a plain daily velocity figure, not normalized against category. */
  salesRatio7d: number;
  tags: MerchandisingTag[];
}

interface SignalRow {
  gs_id: string;
  state: string;
  state_changed_at: number;
  dealer_cost_cents: number | null;
  approved_selling_price_cents: number | null;
  msrp_cents: number | null;
  units_7d: number | null;
  units_30d: number | null;
  units_all: number | null;
  revenue_7d_cents: number | null;
  revenue_all_cents: number | null;
}

/** All non-rejected records with their sold-order aggregates, as of `now`. */
export const MERCHANDISING_SIGNALS_SQL = `
  SELECT
    r.gs_id,
    r.state,
    r.state_changed_at,
    r.dealer_cost_cents,
    r.approved_selling_price_cents,
    r.msrp_cents,
    (SELECT COUNT(*) FROM gearswipe_dropship_orders o
       WHERE o.gs_id = r.gs_id AND o.status IN (${SOLD_STATUSES.map(() => "?").join(",")})
         AND COALESCE(o.paid_at, o.created_at) > ?) AS units_7d,
    (SELECT COUNT(*) FROM gearswipe_dropship_orders o
       WHERE o.gs_id = r.gs_id AND o.status IN (${SOLD_STATUSES.map(() => "?").join(",")})
         AND COALESCE(o.paid_at, o.created_at) > ?) AS units_30d,
    (SELECT COUNT(*) FROM gearswipe_dropship_orders o
       WHERE o.gs_id = r.gs_id AND o.status IN (${SOLD_STATUSES.map(() => "?").join(",")})) AS units_all,
    (SELECT COALESCE(SUM(o.amount_cents), 0) FROM gearswipe_dropship_orders o
       WHERE o.gs_id = r.gs_id AND o.status IN (${SOLD_STATUSES.map(() => "?").join(",")})
         AND COALESCE(o.paid_at, o.created_at) > ?) AS revenue_7d_cents,
    (SELECT COALESCE(SUM(o.amount_cents), 0) FROM gearswipe_dropship_orders o
       WHERE o.gs_id = r.gs_id AND o.status IN (${SOLD_STATUSES.map(() => "?").join(",")})) AS revenue_all_cents
  FROM inventory_records r
  WHERE r.state != 'rejected'`;

export async function loadMerchandisingSignals(
  db: D1Like,
  options: { now: number },
): Promise<Map<string, MerchandisingSignals>> {
  const { now } = options;
  const since7d = now - 7 * DAY_MS;
  const since30d = now - 30 * DAY_MS;

  const { results } = await db
    .prepare(MERCHANDISING_SIGNALS_SQL)
    .bind(
      ...SOLD_STATUSES, since7d,
      ...SOLD_STATUSES, since30d,
      ...SOLD_STATUSES,
      ...SOLD_STATUSES, since7d,
      ...SOLD_STATUSES,
    )
    .all<SignalRow>();

  const out = new Map<string, MerchandisingSignals>();
  for (const row of results) {
    const unitsSold7d = Number(row.units_7d ?? 0);
    const unitsSold30d = Number(row.units_30d ?? 0);
    const unitsSoldAllTime = Number(row.units_all ?? 0);
    const revenueCents7d = Number(row.revenue_7d_cents ?? 0);
    const revenueCentsAllTime = Number(row.revenue_all_cents ?? 0);
    const dealerCost = row.dealer_cost_cents ?? 0;
    const pnlCents7d = revenueCents7d - dealerCost * unitsSold7d;
    const pnlCentsAllTime = revenueCentsAllTime - dealerCost * unitsSoldAllTime;

    const tags: MerchandisingTag[] = [];
    if (now - row.state_changed_at <= NEW_WINDOW_DAYS * DAY_MS) tags.push("new");
    if (unitsSold7d >= HOT_UNITS_7D_THRESHOLD) tags.push("hot");

    const price = row.approved_selling_price_cents;
    const msrp = row.msrp_cents;
    if (price !== null && msrp !== null && msrp > 0 && price <= msrp * (1 - DEAL_DISCOUNT_FRACTION)) {
      tags.push("deal");
    }
    if (
      price !== null &&
      price >= HOLIDAY_PRICE_MIN_CENTS &&
      price <= HOLIDAY_PRICE_MAX_CENTS &&
      price - dealerCost >= HOLIDAY_MIN_MARGIN_CENTS
    ) {
      tags.push("holiday_potential");
    }

    out.set(row.gs_id, {
      gsId: row.gs_id,
      unitsSold7d,
      unitsSold30d,
      unitsSoldAllTime,
      revenueCents7d,
      revenueCentsAllTime,
      pnlCents7d,
      pnlCentsAllTime,
      salesRatio7d: unitsSold7d / 7,
      tags,
    });
  }
  return out;
}
