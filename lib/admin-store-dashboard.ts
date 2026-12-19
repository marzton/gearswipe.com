import {
  DROPSHIP_RESERVATION_TTL_MINUTES,
  DROPSHIP_STOCK_MAX_AGE_DAYS,
  type DropshipOrderStatus,
} from "./dropship-checkout.ts";
import type { D1Like } from "./license-pool.ts";

/**
 * The owner's store dashboard (/admin/store): sales, the orders waiting on
 * the owner, and the listable inventory with the reasons each item can or
 * can't be bought. Every read is plain SQL against D1 so the exact queries
 * run in tests against node:sqlite.
 *
 * Money: "sales" are orders the buyer paid for and that weren't cancelled or
 * refunded (paid, ordered_with_supplier, shipped), dated by paid_at. Test
 * orders (livemode != 1) are summed separately and never added to live sales.
 *
 * Listing: listInventoryRecord moves approved | pushed_draft -> listed in one
 * conditional UPDATE that re-checks every /shop gate except state, so a
 * record can't be listed while it would fail them. unlistInventoryRecord
 * moves listed -> pushed_draft (a pause); orders already taken are untouched.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;
/** Show the stock-check age in red, and warn on the page, past this. */
export const STOCK_CHECK_WARN_DAYS = 5;
/** A paid order waiting longer than this gets the amber shipping-time note. */
export const PAID_ORDER_WARN_MS = 24 * 60 * 60 * 1000;
export const STORE_TIME_ZONE = "America/New_York";

const GS_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const SOLD_STATUSES = ["paid", "ordered_with_supplier", "shipped"] as const;
const ALL_STATUSES: readonly DropshipOrderStatus[] = [
  "pending",
  "paid",
  "ordered_with_supplier",
  "shipped",
  "expired",
  "refunded",
  "cancelled",
];

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------

function zoneOffsetMs(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(at));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(at / 1000) * 1000;
}

/** Epoch ms of the start of `now`'s calendar day in the given time zone (DST-safe). */
export function startOfDayInZone(now: number, timeZone: string = STORE_TIME_ZONE): number {
  const local = new Date(now + zoneOffsetMs(now, timeZone));
  const midnightAsUtc = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  // The offset at midnight can differ from the offset now on a DST change day.
  const guess = midnightAsUtc - zoneOffsetMs(now, timeZone);
  return midnightAsUtc - zoneOffsetMs(guess, timeZone);
}

// ---------------------------------------------------------------------------
// Sales summary
// ---------------------------------------------------------------------------

export type SalesTotal = { orders: number; amountCents: number };

export type SalesBucket = {
  /** Paid since midnight America/New_York. */
  today: SalesTotal;
  /** Paid in the last 7 x 24 hours. */
  last7Days: SalesTotal;
  allTime: SalesTotal;
  /** Every order row by status, whatever its outcome (amounts are what was charged or attempted). */
  byStatus: Record<DropshipOrderStatus, SalesTotal>;
};

export type WaitingQueue = {
  count: number;
  /** paid_at of the oldest order in the queue, or null when it's empty. */
  oldestPaidAt: number | null;
};

export type SalesSummary = {
  now: number;
  todayStartsAt: number;
  live: SalesBucket;
  /** Test-mode orders, or null when livemodeOnly was asked for. */
  test: SalesBucket | null;
  /** Live orders waiting on the owner. */
  needsYou: {
    /** paid: place it with the supplier. */
    toPlace: WaitingQueue;
    /** ordered_with_supplier: add tracking once it ships. */
    awaitingTracking: WaitingQueue;
  };
  /** The same queues for test orders (never to be placed with the supplier), or null with livemodeOnly. */
  testNeedsYou: SalesSummary["needsYou"] | null;
};

type SummaryRow = {
  live: number;
  status: string;
  n: number;
  cents: number;
  n_today: number;
  cents_today: number;
  n_week: number;
  cents_week: number;
  oldest_paid_at: number | null;
};

function emptyBucket(): SalesBucket {
  const byStatus = {} as Record<DropshipOrderStatus, SalesTotal>;
  for (const status of ALL_STATUSES) byStatus[status] = { orders: 0, amountCents: 0 };
  return {
    today: { orders: 0, amountCents: 0 },
    last7Days: { orders: 0, amountCents: 0 },
    allTime: { orders: 0, amountCents: 0 },
    byStatus,
  };
}

function emptyNeedsYou(): SalesSummary["needsYou"] {
  return {
    toPlace: { count: 0, oldestPaidAt: null },
    awaitingTracking: { count: 0, oldestPaidAt: null },
  };
}

export const SALES_SUMMARY_SQL = `SELECT CASE WHEN livemode = 1 THEN 1 ELSE 0 END AS live,
       status,
       COUNT(*) AS n,
       COALESCE(SUM(amount_cents), 0) AS cents,
       COALESCE(SUM(CASE WHEN paid_at >= ? THEN 1 ELSE 0 END), 0) AS n_today,
       COALESCE(SUM(CASE WHEN paid_at >= ? THEN amount_cents ELSE 0 END), 0) AS cents_today,
       COALESCE(SUM(CASE WHEN paid_at >= ? THEN 1 ELSE 0 END), 0) AS n_week,
       COALESCE(SUM(CASE WHEN paid_at >= ? THEN amount_cents ELSE 0 END), 0) AS cents_week,
       MIN(paid_at) AS oldest_paid_at
  FROM gearswipe_dropship_orders`;

export async function loadSalesSummary(
  db: D1Like,
  options: { now: number; livemodeOnly?: boolean },
): Promise<SalesSummary> {
  const { now } = options;
  const livemodeOnly = options.livemodeOnly === true;
  const todayStartsAt = startOfDayInZone(now);
  const weekStartsAt = now - 7 * DAY_MS;

  const sql = `${SALES_SUMMARY_SQL}${livemodeOnly ? " WHERE livemode = 1" : ""} GROUP BY live, status`;
  const { results } = await db
    .prepare(sql)
    .bind(todayStartsAt, todayStartsAt, weekStartsAt, weekStartsAt)
    .all<SummaryRow>();

  const live = emptyBucket();
  const test = livemodeOnly ? null : emptyBucket();
  const needsYou = emptyNeedsYou();
  const testNeedsYou = livemodeOnly ? null : emptyNeedsYou();

  for (const row of results) {
    const bucket = row.live === 1 ? live : test;
    const queues = row.live === 1 ? needsYou : testNeedsYou;
    if (!bucket || !queues) continue;
    const status = row.status as DropshipOrderStatus;
    if (!(ALL_STATUSES as readonly string[]).includes(status)) continue;
    const n = Number(row.n);
    const cents = Number(row.cents);
    bucket.byStatus[status] = { orders: n, amountCents: cents };

    if ((SOLD_STATUSES as readonly string[]).includes(status)) {
      bucket.allTime.orders += n;
      bucket.allTime.amountCents += cents;
      bucket.today.orders += Number(row.n_today);
      bucket.today.amountCents += Number(row.cents_today);
      bucket.last7Days.orders += Number(row.n_week);
      bucket.last7Days.amountCents += Number(row.cents_week);
    }

    const oldest = row.oldest_paid_at === null ? null : Number(row.oldest_paid_at);
    if (status === "paid") queues.toPlace = { count: n, oldestPaidAt: oldest };
    if (status === "ordered_with_supplier") queues.awaitingTracking = { count: n, oldestPaidAt: oldest };
  }

  return { now, todayStartsAt, live, test, needsYou, testNeedsYou };
}

export type WaitingOrderRow = {
  id: string;
  status: "paid" | "ordered_with_supplier";
  gs_id: string;
  product_name: string;
  source_provider: string;
  source_sku: string;
  amount_cents: number;
  currency: string;
  livemode: number;
  created_at: number;
  paid_at: number | null;
  ordered_at: number | null;
  supplier_order_ref: string | null;
};

/** Orders waiting on the owner (paid, ordered_with_supplier), oldest paid first. */
export async function listOrdersNeedingOwner(
  db: D1Like,
  options: { livemodeOnly?: boolean; limit?: number } = {},
): Promise<WaitingOrderRow[]> {
  const limit = Math.min(Math.max(Math.floor(options.limit ?? 100), 1), 500);
  const { results } = await db
    .prepare(
      `SELECT id, status, gs_id, product_name, source_provider, source_sku, amount_cents,
              currency, livemode, created_at, paid_at, ordered_at, supplier_order_ref
         FROM gearswipe_dropship_orders
        WHERE status IN ('paid', 'ordered_with_supplier')
          ${options.livemodeOnly ? "AND livemode = 1" : ""}
        ORDER BY COALESCE(paid_at, created_at) ASC, id ASC
        LIMIT ?`,
    )
    .bind(limit)
    .all<WaitingOrderRow>();
  return results;
}

// ---------------------------------------------------------------------------
// Inventory
// ---------------------------------------------------------------------------

export type InventoryBlocker =
  | "not_listed"
  | "not_confirmed"
  | "no_price"
  | "below_map"
  | "below_cost"
  | "no_stock"
  | "stock_check_stale"
  | "external_link";

/** Plain labels for the page. */
export const INVENTORY_BLOCKER_LABELS: Record<InventoryBlocker, string> = {
  not_listed: "Not listed",
  not_confirmed: "Dropship not confirmed",
  no_price: "No approved price",
  below_map: "Price below MAP",
  below_cost: "Price at or below supplier cost",
  no_stock: "No stock",
  stock_check_stale: `Stock check older than ${DROPSHIP_STOCK_MAX_AGE_DAYS} days`,
  external_link: "Has an external buy link",
};

export type InventoryGateFields = {
  state: string;
  dropship_eligible: string;
  approved_selling_price_cents: number | null;
  map_cents: number | null;
  /** Supplier cost; a price at or below it would lose money on every sale. */
  dealer_cost_cents?: number | null;
  qty_on_hand: number;
  availability_checked_at: number;
  external_purchase_url: string | null;
};

export type InventoryDashboardRow = InventoryGateFields & {
  gs_id: string;
  title: string;
  source_provider: string;
  source_sku: string;
  state_changed_at: number;
  /** paid + ordered_with_supplier + pending inside the reservation window. */
  open_orders: number;
  stock_check_age_days: number;
  sellable: boolean;
  blockers: InventoryBlocker[];
};

/**
 * The /shop and dropship checkout gates (LISTED_INVENTORY_SQL,
 * DROPSHIP_PRODUCT_SQL, DROPSHIP_STOCK_MAX_AGE_DAYS) for one record, as
 * reasons. Empty means a buyer can check out now (stock permitting).
 */
export function inventoryBlockers(record: InventoryGateFields, now: number): InventoryBlocker[] {
  const blockers: InventoryBlocker[] = [];
  if (record.state !== "listed") blockers.push("not_listed");
  blockers.push(...gateBlockersExceptStateAndLink(record, now));
  if (record.external_purchase_url !== null && record.external_purchase_url.trim() !== "") {
    blockers.push("external_link");
  }
  return blockers;
}

function gateBlockersExceptStateAndLink(record: InventoryGateFields, now: number): InventoryBlocker[] {
  const blockers: InventoryBlocker[] = [];
  if (record.dropship_eligible !== "confirmed") blockers.push("not_confirmed");
  const price = record.approved_selling_price_cents;
  if (price === null || price <= 0) blockers.push("no_price");
  else if (record.map_cents !== null && price < record.map_cents) blockers.push("below_map");
  else if (record.dealer_cost_cents != null && price <= record.dealer_cost_cents) blockers.push("below_cost");
  if (!(record.qty_on_hand > 0)) blockers.push("no_stock");
  if (now - record.availability_checked_at > DROPSHIP_STOCK_MAX_AGE_DAYS * DAY_MS) {
    blockers.push("stock_check_stale");
  }
  return blockers;
}

type InventoryQueryRow = InventoryGateFields & {
  gs_id: string;
  gs_title: string | null;
  source_title: string;
  source_provider: string;
  source_id: string;
  state_changed_at: number;
  open_orders: number;
};

export const INVENTORY_DASHBOARD_SQL = `SELECT r.gs_id, r.gs_title, r.source_title, r.source_provider, r.source_id,
       r.state, r.state_changed_at, r.dropship_eligible, r.approved_selling_price_cents,
       r.map_cents, r.dealer_cost_cents, r.qty_on_hand, r.availability_checked_at, r.external_purchase_url,
       (SELECT COUNT(*) FROM gearswipe_dropship_orders o
         WHERE o.gs_id = r.gs_id
           AND (o.status IN ('paid', 'ordered_with_supplier')
                OR (o.status = 'pending' AND o.created_at > ?))) AS open_orders
  FROM inventory_records r
 WHERE r.state IN ('approved', 'pushed_draft', 'listed')
 ORDER BY CASE r.state WHEN 'listed' THEN 0 WHEN 'pushed_draft' THEN 1 ELSE 2 END,
          COALESCE(NULLIF(trim(r.gs_title), ''), r.source_title), r.gs_id`;

export async function loadInventoryRows(
  db: D1Like,
  options: { now: number },
): Promise<InventoryDashboardRow[]> {
  const { now } = options;
  const pendingCutoff = now - DROPSHIP_RESERVATION_TTL_MINUTES * 60 * 1000;
  const { results } = await db.prepare(INVENTORY_DASHBOARD_SQL).bind(pendingCutoff).all<InventoryQueryRow>();
  return results.map((row) => {
    const blockers = inventoryBlockers(row, now);
    return {
      gs_id: row.gs_id,
      title: (row.gs_title ?? "").trim() || row.source_title,
      source_provider: row.source_provider,
      source_sku: row.source_id,
      state: row.state,
      state_changed_at: row.state_changed_at,
      dropship_eligible: row.dropship_eligible,
      approved_selling_price_cents: row.approved_selling_price_cents,
      map_cents: row.map_cents,
      dealer_cost_cents: row.dealer_cost_cents ?? null,
      qty_on_hand: row.qty_on_hand,
      availability_checked_at: row.availability_checked_at,
      external_purchase_url: row.external_purchase_url,
      open_orders: Number(row.open_orders),
      stock_check_age_days: Math.max(0, (now - row.availability_checked_at) / DAY_MS),
      sellable: blockers.length === 0,
      blockers,
    };
  });
}

// ---------------------------------------------------------------------------
// List / unlist
// ---------------------------------------------------------------------------

export type InventoryActionCode =
  | "listed"
  | "unlisted"
  | "updated"
  | "deleted"
  | "needs_review"
  | "approved"
  | "rejected"
  | "eligibility_set"
  | "pushed_draft"
  | "not_found"
  | "invalid_transition"
  | "blocked"
  | "invalid_input";

export type InventoryActionResult = {
  ok: boolean;
  code: InventoryActionCode;
  message: string;
  /** Set when code is "blocked": the gates that failed. */
  blockers?: InventoryBlocker[];
};

type ActionOptions = {
  now: number;
  /** The operator's email. There is no listed_by column, so the route logs it. */
  operator: string;
};

async function getGateFields(db: D1Like, gsId: string): Promise<(InventoryGateFields & { gs_id: string }) | null> {
  return db
    .prepare(
      `SELECT gs_id, state, dropship_eligible, approved_selling_price_cents, map_cents,
              dealer_cost_cents, qty_on_hand, availability_checked_at, external_purchase_url
         FROM inventory_records WHERE gs_id = ?`,
    )
    .bind(gsId)
    .first<InventoryGateFields & { gs_id: string }>();
}

function checkInput(gsId: string, options: ActionOptions): InventoryActionResult | null {
  if (typeof options.operator !== "string" || options.operator.trim() === "") {
    return { ok: false, code: "invalid_input", message: "No operator on the request." };
  }
  if (!GS_ID_PATTERN.test(gsId)) return { ok: false, code: "not_found", message: "Item not found." };
  return null;
}

/**
 * approved | pushed_draft -> listed, only while the record passes every
 * listing gate except state: dropship confirmed, an approved price at or
 * above MAP, stock on hand, and a stock check no older than
 * DROPSHIP_STOCK_MAX_AGE_DAYS. One conditional UPDATE, so the checks and
 * the change can't drift apart. An external buy link doesn't block
 * listing (it changes how /shop sells the item, not whether it shows).
 */
export async function listInventoryRecord(
  db: D1Like,
  gsId: string,
  options: ActionOptions,
): Promise<InventoryActionResult> {
  const invalid = checkInput(gsId, options);
  if (invalid) return invalid;
  const { now } = options;
  const freshSince = now - DROPSHIP_STOCK_MAX_AGE_DAYS * DAY_MS;
  const result = await db
    .prepare(
      `UPDATE inventory_records
          SET state = 'listed', state_changed_at = ?
        WHERE gs_id = ?
          AND state IN ('approved', 'pushed_draft')
          AND dropship_eligible = 'confirmed'
          AND approved_selling_price_cents IS NOT NULL
          AND approved_selling_price_cents > 0
          AND (map_cents IS NULL OR approved_selling_price_cents >= map_cents)
          AND (dealer_cost_cents IS NULL OR approved_selling_price_cents > dealer_cost_cents)
          AND qty_on_hand > 0
          AND availability_checked_at >= ?`,
    )
    .bind(now, gsId, freshSince)
    .run();
  if ((result.meta?.changes ?? 0) > 0) {
    return { ok: true, code: "listed", message: "Listed. It shows on /shop now." };
  }

  const record = await getGateFields(db, gsId);
  if (!record) return { ok: false, code: "not_found", message: "Item not found." };
  if (record.state === "listed") {
    return { ok: false, code: "invalid_transition", message: "Already listed." };
  }
  if (record.state !== "approved" && record.state !== "pushed_draft") {
    return {
      ok: false,
      code: "invalid_transition",
      message: `This item is ${record.state.replace(/_/g, " ")}; only approved items can be listed.`,
    };
  }
  const blockers = gateBlockersExceptStateAndLink(record, now);
  return {
    ok: false,
    code: "blocked",
    message: blockers.length
      ? `Can't list: ${blockers.map((b) => INVENTORY_BLOCKER_LABELS[b].toLowerCase()).join(", ")}.`
      : "Can't list right now. Reload and try again.",
    blockers,
  };
}

/** listed -> pushed_draft: takes the item off /shop. Orders already taken are untouched. */
export async function unlistInventoryRecord(
  db: D1Like,
  gsId: string,
  options: ActionOptions,
): Promise<InventoryActionResult> {
  const invalid = checkInput(gsId, options);
  if (invalid) return invalid;
  const result = await db
    .prepare(
      `UPDATE inventory_records
          SET state = 'pushed_draft', state_changed_at = ?
        WHERE gs_id = ? AND state = 'listed'`,
    )
    .bind(options.now, gsId)
    .run();
  if ((result.meta?.changes ?? 0) > 0) {
    return { ok: true, code: "unlisted", message: "Unlisted. It's off /shop; open orders are unchanged." };
  }
  const record = await getGateFields(db, gsId);
  if (!record) return { ok: false, code: "not_found", message: "Item not found." };
  return {
    ok: false,
    code: "invalid_transition",
    message: `This item is ${record.state.replace(/_/g, " ")}, not listed.`,
  };
}

/**
 * Hard-delete an inventory record (operator action from /admin/products).
 * Refused while the record has open orders — paid, placed with the
 * supplier, or a pending checkout inside the reservation window — because
 * those orders still have to be fulfilled against this record. Diff
 * proposals for the record go with it (they reference it by foreign key).
 * Order history itself is never deleted.
 */
export async function deleteInventoryRecord(
  db: D1Like,
  gsId: string,
  options: { now: number },
): Promise<InventoryActionResult> {
  if (!GS_ID_PATTERN.test(gsId)) {
    return { ok: false, code: "not_found", message: "Item not found." };
  }
  const existing = await db
    .prepare(`SELECT gs_id FROM inventory_records WHERE gs_id = ?`)
    .bind(gsId)
    .first<{ gs_id: string }>();
  if (!existing) return { ok: false, code: "not_found", message: "Item not found." };

  const pendingCutoff = options.now - DROPSHIP_RESERVATION_TTL_MINUTES * 60 * 1000;
  const open = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM gearswipe_dropship_orders
        WHERE gs_id = ?
          AND (status IN ('paid', 'ordered_with_supplier')
               OR (status = 'pending' AND created_at > ?))`,
    )
    .bind(gsId, pendingCutoff)
    .first<{ n: number }>();
  const openOrders = Number(open?.n ?? 0);
  if (openOrders > 0) {
    return {
      ok: false,
      code: "blocked",
      message: `Can't delete: ${openOrders} open order${openOrders === 1 ? "" : "s"} still need this record. Unlist it instead.`,
    };
  }

  await db.prepare(`DELETE FROM inventory_diff_proposals WHERE gs_id = ?`).bind(gsId).run();
  const result = await db.prepare(`DELETE FROM inventory_records WHERE gs_id = ?`).bind(gsId).run();
  if ((result.meta?.changes ?? 0) === 0) {
    return { ok: false, code: "not_found", message: "Item not found." };
  }
  return { ok: true, code: "deleted", message: "Deleted. The product and its inventory record are gone." };
}
