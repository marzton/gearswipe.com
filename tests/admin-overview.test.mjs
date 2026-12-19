import assert from "node:assert/strict";
import test from "node:test";

import { buildAdminOverview } from "../lib/admin-overview.ts";

const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

function bucket(today, last7Days, allTime, paidTotal) {
  return {
    today,
    last7Days,
    allTime,
    byStatus: { paid: paidTotal },
  };
}

function summary() {
  return {
    now: NOW,
    todayStartsAt: NOW - 12 * HOUR,
    live: bucket(
      { orders: 2, amountCents: 30000 },
      { orders: 4, amountCents: 55000 },
      { orders: 9, amountCents: 120000 },
      { orders: 9, amountCents: 120000 },
    ),
    test: bucket(
      { orders: 5, amountCents: 99900 },
      { orders: 5, amountCents: 99900 },
      { orders: 5, amountCents: 99900 },
      { orders: 5, amountCents: 99900 },
    ),
    needsYou: {
      toPlace: { count: 1, oldestPaidAt: NOW - 2 * DAY },
      awaitingTracking: { count: 1, oldestPaidAt: NOW - HOUR },
    },
    testNeedsYou: null,
  };
}

function waiting(overrides = {}) {
  return {
    id: "ord_1",
    status: "paid",
    gs_id: "inv_1",
    product_name: "Widget",
    source_provider: "petra",
    source_sku: "SKU-1",
    amount_cents: 15000,
    currency: "USD",
    livemode: 1,
    created_at: NOW - 2 * DAY,
    paid_at: NOW - 2 * DAY,
    ordered_at: null,
    supplier_order_ref: null,
    ...overrides,
  };
}

function inventoryRow(overrides = {}) {
  return {
    gs_id: "inv_1",
    title: "Widget",
    source_provider: "petra",
    source_sku: "SKU-1",
    state: "listed",
    qty_on_hand: 3,
    approved_selling_price_cents: 10000,
    map_cents: 10000,
    external_purchase_url: null,
    availability_checked_at: NOW - DAY,
    stock_check_age_days: 1,
    sellable: true,
    blockers: [],
    open_orders: 0,
    ...overrides,
  };
}

test("overview takes needs-you from the summary and keeps test orders separate", () => {
  const overview = buildAdminOverview(
    summary(),
    [waiting(), waiting({ id: "ord_test", livemode: 0, amount_cents: 99900 })],
    [],
    NOW,
  );
  assert.equal(overview.needsYou.toPlace.count, 1);
  assert.equal(overview.needsYou.awaitingTracking.count, 1);
  assert.equal(overview.needsYou.total, 2);
  // The test-mode order never reaches the live waiting list.
  assert.deepEqual(overview.waitingOrders.map((order) => order.id), ["ord_1"]);
  // Test sales are reported on their own line, never summed into live.
  assert.deepEqual(overview.sales.test, { orders: 5, amountCents: 99900 });
  assert.equal(overview.sales.today.amountCents, 30000);
  assert.equal(overview.sales.allTime.orders, 9);
});

test("no test bucket means no test line", () => {
  const noTest = { ...summary(), test: null };
  const overview = buildAdminOverview(noTest, [], [], NOW);
  assert.equal(overview.sales.test, null);
});

test("a paid order waiting past 24h is flagged overdue; a placed one is not", () => {
  const overview = buildAdminOverview(
    summary(),
    [
      waiting({ id: "ord_old" }),
      waiting({ id: "ord_fresh", created_at: NOW - HOUR, paid_at: NOW - HOUR }),
      waiting({ id: "ord_placed_old", status: "ordered_with_supplier", ordered_at: NOW - DAY }),
    ],
    [],
    NOW,
  );
  const byId = new Map(overview.waitingOrders.map((order) => [order.id, order]));
  assert.equal(byId.get("ord_old")?.overdue, true);
  assert.equal(byId.get("ord_fresh")?.overdue, false);
  assert.equal(byId.get("ord_placed_old")?.overdue, false);
});

test("inventory aggregates count listed, buyable, stock-outs and stale checks", () => {
  const overview = buildAdminOverview(
    summary(),
    [],
    [
      inventoryRow(),
      inventoryRow({ gs_id: "inv_2", title: "Gadget", sellable: false, qty_on_hand: 0, blockers: ["no_stock"] }),
      inventoryRow({
        gs_id: "inv_3",
        title: "Gizmo",
        state: "approved",
        sellable: false,
        stock_check_age_days: 9,
        blockers: ["not_listed", "stock_check_stale"],
      }),
      inventoryRow({
        gs_id: "inv_4",
        title: "Doohickey",
        sellable: false,
        stock_check_age_days: 8,
        blockers: ["stock_check_stale"],
      }),
      inventoryRow({ gs_id: "inv_5", title: "Whatsit", stock_check_age_days: 6 }),
    ],
    NOW,
  );
  assert.equal(overview.inventory.total, 5);
  assert.equal(overview.inventory.listed, 4);
  assert.equal(overview.inventory.sellableNow, 2);
  assert.equal(overview.inventory.outOfStock, 1);
  // Listed with a check older than the 5-day warn threshold: inv_4 (8d) and inv_5 (6d).
  assert.equal(overview.inventory.listedWithStaleCheck, 2);
  // Blocked list: every not-sellable row, with plain-language reasons.
  assert.deepEqual(overview.inventory.blocked.map((row) => row.gsId), ["inv_2", "inv_3", "inv_4"]);
  assert.deepEqual(overview.inventory.blocked[1].reasons, [
    "Not listed",
    "Stock check older than 7 days",
  ]);
});
