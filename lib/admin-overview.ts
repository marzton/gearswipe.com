import {
  INVENTORY_BLOCKER_LABELS,
  PAID_ORDER_WARN_MS,
  STOCK_CHECK_WARN_DAYS,
  type InventoryDashboardRow,
  type SalesSummary,
  type WaitingOrderRow,
} from "./admin-store-dashboard.ts";

/**
 * The /admin home overview: the store numbers from lib/admin-store-dashboard
 * (the exact reads /admin/store runs) reduced to what the owner needs at a
 * glance — what sold, what is waiting on them, and what in the shop can or
 * can't be bought right now. Pure aggregation so it runs in tests without a
 * database; the numbers are never invented here, only reshaped.
 *
 * Live vs test: needs-you queues and the waiting list are LIVE orders only.
 * Test-mode sales are reported separately and never added to live sales,
 * matching the store dashboard's own rule.
 */

export type AdminOverview = {
  now: number;
  sales: {
    today: { orders: number; amountCents: number };
    last7Days: { orders: number; amountCents: number };
    allTime: { orders: number; amountCents: number };
    /** Test-mode totals, or null when there are no test orders at all. */
    test: { orders: number; amountCents: number } | null;
  };
  needsYou: {
    /** Live paid orders waiting to be placed with the supplier. */
    toPlace: { count: number; oldestPaidAt: number | null };
    /** Live orders placed with the supplier, waiting for tracking. */
    awaitingTracking: { count: number; oldestPaidAt: number | null };
    total: number;
  };
  /** The longest-waiting live orders, oldest first. */
  waitingOrders: Array<{
    id: string;
    status: "paid" | "ordered_with_supplier";
    productName: string;
    amountCents: number;
    currency: string;
    waitingSince: number;
    waitMs: number;
    /** Paid and waiting past PAID_ORDER_WARN_MS — the ship-or-refund window. */
    overdue: boolean;
  }>;
  inventory: {
    /** Records in approved / pushed_draft / listed (the dashboard set). */
    total: number;
    listed: number;
    /** Listed and passing every buy gate right now. */
    sellableNow: number;
    outOfStock: number;
    /** Listed items whose stock check is older than the warn threshold. */
    listedWithStaleCheck: number;
    /** Items that can't be bought, with the plain-language reasons. */
    blocked: Array<{ gsId: string; title: string; reasons: string[] }>;
  };
};

const WAITING_LIST_LIMIT = 5;
const BLOCKED_LIST_LIMIT = 5;

export function buildAdminOverview(
  summary: SalesSummary,
  waiting: WaitingOrderRow[],
  inventory: InventoryDashboardRow[],
  now: number,
): AdminOverview {
  const liveWaiting = waiting.filter((order) => order.livemode === 1);

  const test = summary.test;
  const hasTestOrders =
    test !== null && Object.values(test.byStatus).some((total) => total.orders > 0);

  const listed = inventory.filter((row) => row.state === "listed");

  return {
    now,
    sales: {
      today: summary.live.today,
      last7Days: summary.live.last7Days,
      allTime: summary.live.allTime,
      test: hasTestOrders && test
        ? { orders: test.allTime.orders, amountCents: test.allTime.amountCents }
        : null,
    },
    needsYou: {
      toPlace: summary.needsYou.toPlace,
      awaitingTracking: summary.needsYou.awaitingTracking,
      total: summary.needsYou.toPlace.count + summary.needsYou.awaitingTracking.count,
    },
    waitingOrders: liveWaiting.slice(0, WAITING_LIST_LIMIT).map((order) => {
      const waitingSince = order.paid_at ?? order.created_at;
      const waitMs = Math.max(0, now - waitingSince);
      return {
        id: order.id,
        status: order.status,
        productName: order.product_name,
        amountCents: order.amount_cents,
        currency: order.currency,
        waitingSince,
        waitMs,
        overdue: order.status === "paid" && waitMs > PAID_ORDER_WARN_MS,
      };
    }),
    inventory: {
      total: inventory.length,
      listed: listed.length,
      sellableNow: listed.filter((row) => row.sellable).length,
      outOfStock: inventory.filter((row) => row.blockers.includes("no_stock")).length,
      listedWithStaleCheck: listed.filter(
        (row) => row.stock_check_age_days > STOCK_CHECK_WARN_DAYS,
      ).length,
      blocked: inventory
        .filter((row) => !row.sellable)
        .slice(0, BLOCKED_LIST_LIMIT)
        .map((row) => ({
          gsId: row.gs_id,
          title: row.title,
          reasons: row.blockers.map((blocker) => INVENTORY_BLOCKER_LABELS[blocker]),
        })),
    },
  };
}
