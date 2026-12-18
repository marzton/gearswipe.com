import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  inventoryBlockers,
  listInventoryRecord,
  listOrdersNeedingOwner,
  loadInventoryRows,
  loadSalesSummary,
  startOfDayInZone,
  unlistInventoryRecord,
} from "../lib/admin-store-dashboard.ts";
import { canTransition } from "../lib/inventory/lifecycle.ts";

const migrations = [
  "0011_inventory_manager.sql",
  "0012_inventory_external_purchase_url.sql",
  "0013_dropship_orders.sql",
  "0014_dropship_order_notifications.sql",
].map((name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"));

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
// 3 PM in New York on Dec 15, 2026 (EST, UTC-5). NY midnight = 05:00 UTC.
const NOW = Date.UTC(2026, 11, 15, 20, 0, 0);
const NY_MIDNIGHT = Date.UTC(2026, 11, 15, 5, 0, 0);
const OP = { now: NOW, operator: "owner@example.com" };

function createDb() {
  const sqlite = new DatabaseSync(":memory:");
  for (const sql of migrations) sqlite.exec(sql);
  const db = {
    prepare(sql) {
      let params = [];
      const statement = {
        bind(...values) {
          params = values;
          return statement;
        },
        async run() {
          const result = sqlite.prepare(sql).run(...params);
          return { meta: { changes: Number(result.changes) } };
        },
        async first() {
          return sqlite.prepare(sql).get(...params) ?? null;
        },
        async all() {
          return { results: sqlite.prepare(sql).all(...params) };
        },
      };
      return statement;
    },
  };
  return { sqlite, db };
}

let seq = 0;
function insertOrder(sqlite, overrides = {}) {
  seq += 1;
  const row = {
    id: `dso_dash${String(seq).padStart(4, "0")}`,
    gs_id: "inv_a",
    source_provider: "petra",
    source_sku: "SKU-A",
    product_name: "Item A",
    quantity: 1,
    amount_cents: 10000,
    currency: "usd",
    status: "paid",
    created_at: NOW - HOUR,
    updated_at: NOW - HOUR,
    paid_at: NOW - HOUR,
    livemode: 1,
    ...overrides,
  };
  const columns = Object.keys(row);
  sqlite
    .prepare(
      `INSERT INTO gearswipe_dropship_orders (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    )
    .run(...Object.values(row));
  return row.id;
}

function insertRecord(sqlite, overrides = {}) {
  seq += 1;
  const row = {
    gs_id: `inv_${seq}`,
    source_provider: "petra",
    source_id: `SKU${seq}`,
    source_title: `Source title ${seq}`,
    source_evidence_ref: "petra-feed-2026-12-14.csv#1",
    source_payload_hash: "hash",
    source_license_attribution: "Petra",
    retrieved_at: NOW - DAY,
    normalization_version: "1",
    confidence: "high",
    dealer_cost_cents: 5000,
    map_cents: 9000,
    qty_on_hand: 3,
    availability_checked_at: NOW - DAY,
    dropship_eligible: "confirmed",
    approved_selling_price_cents: 9900,
    state: "approved",
    state_changed_at: NOW - 2 * DAY,
    ...overrides,
  };
  const columns = Object.keys(row);
  sqlite
    .prepare(`INSERT INTO inventory_records (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
    .run(...Object.values(row));
  return row.gs_id;
}

function stateOf(sqlite, gsId) {
  return { ...sqlite.prepare("SELECT state, state_changed_at FROM inventory_records WHERE gs_id = ?").get(gsId) };
}

test("New York day start handles EST, EDT and the DST change days", () => {
  assert.equal(startOfDayInZone(NOW), NY_MIDNIGHT);
  // 11 PM New York on Dec 15 is Dec 16 04:00 UTC: still Dec 15 there.
  assert.equal(startOfDayInZone(Date.UTC(2026, 11, 16, 4, 0, 0)), NY_MIDNIGHT);
  // Summer (EDT, UTC-4).
  assert.equal(startOfDayInZone(Date.UTC(2026, 6, 4, 18, 0, 0)), Date.UTC(2026, 6, 4, 4, 0, 0));
  // Spring forward, Mar 8 2026: midnight is still EST.
  assert.equal(startOfDayInZone(Date.UTC(2026, 2, 8, 18, 0, 0)), Date.UTC(2026, 2, 8, 5, 0, 0));
  // Fall back, Nov 1 2026: midnight is still EDT.
  assert.equal(startOfDayInZone(Date.UTC(2026, 10, 1, 18, 0, 0)), Date.UTC(2026, 10, 1, 4, 0, 0));
});

test("sales summary: live and test kept apart, windows and statuses counted", async () => {
  const { sqlite, db } = createDb();
  // Live, today.
  insertOrder(sqlite, { status: "paid", amount_cents: 10000, paid_at: NOW - HOUR });
  insertOrder(sqlite, { status: "shipped", amount_cents: 20000, paid_at: NY_MIDNIGHT + 1 });
  // Live, yesterday evening NY (inside 7 days, not today).
  insertOrder(sqlite, { status: "ordered_with_supplier", amount_cents: 30000, paid_at: NY_MIDNIGHT - 1 });
  // Live, 10 days ago.
  insertOrder(sqlite, { status: "shipped", amount_cents: 40000, paid_at: NOW - 10 * DAY });
  // Live, refunded and cancelled: not sales.
  insertOrder(sqlite, { status: "refunded", amount_cents: 50000, paid_at: NOW - HOUR });
  insertOrder(sqlite, { status: "cancelled", amount_cents: 60000, paid_at: NOW - HOUR });
  // Live, never paid.
  insertOrder(sqlite, { status: "pending", amount_cents: 70000, paid_at: null });
  insertOrder(sqlite, { status: "expired", amount_cents: 80000, paid_at: null });
  // Test orders.
  insertOrder(sqlite, { status: "paid", amount_cents: 99900, paid_at: NOW - HOUR, livemode: 0 });
  insertOrder(sqlite, { status: "ordered_with_supplier", amount_cents: 1000, paid_at: NOW - 3 * DAY, livemode: 0 });

  const summary = await loadSalesSummary(db, { now: NOW });
  assert.equal(summary.todayStartsAt, NY_MIDNIGHT);
  assert.deepEqual(summary.live.today, { orders: 2, amountCents: 30000 });
  assert.deepEqual(summary.live.last7Days, { orders: 3, amountCents: 60000 });
  assert.deepEqual(summary.live.allTime, { orders: 4, amountCents: 100000 });
  assert.deepEqual(summary.live.byStatus.paid, { orders: 1, amountCents: 10000 });
  assert.deepEqual(summary.live.byStatus.shipped, { orders: 2, amountCents: 60000 });
  assert.deepEqual(summary.live.byStatus.refunded, { orders: 1, amountCents: 50000 });
  assert.deepEqual(summary.live.byStatus.cancelled, { orders: 1, amountCents: 60000 });
  assert.deepEqual(summary.live.byStatus.pending, { orders: 1, amountCents: 70000 });
  assert.deepEqual(summary.live.byStatus.expired, { orders: 1, amountCents: 80000 });

  assert.deepEqual(summary.test.today, { orders: 1, amountCents: 99900 });
  assert.deepEqual(summary.test.last7Days, { orders: 2, amountCents: 100900 });
  assert.deepEqual(summary.test.allTime, { orders: 2, amountCents: 100900 });

  assert.deepEqual(summary.needsYou.toPlace, { count: 1, oldestPaidAt: NOW - HOUR });
  assert.deepEqual(summary.needsYou.awaitingTracking, { count: 1, oldestPaidAt: NY_MIDNIGHT - 1 });
  assert.deepEqual(summary.testNeedsYou.toPlace, { count: 1, oldestPaidAt: NOW - HOUR });
  assert.deepEqual(summary.testNeedsYou.awaitingTracking, { count: 1, oldestPaidAt: NOW - 3 * DAY });

  const liveOnly = await loadSalesSummary(db, { now: NOW, livemodeOnly: true });
  assert.equal(liveOnly.test, null);
  assert.equal(liveOnly.testNeedsYou, null);
  assert.deepEqual(liveOnly.live, summary.live);
});

test("sales summary on an empty table is all zeros", async () => {
  const { db } = createDb();
  const summary = await loadSalesSummary(db, { now: NOW });
  assert.deepEqual(summary.live.allTime, { orders: 0, amountCents: 0 });
  assert.deepEqual(summary.needsYou.toPlace, { count: 0, oldestPaidAt: null });
});

test("orders needing the owner: paid and placed only, oldest paid first", async () => {
  const { sqlite, db } = createDb();
  const newer = insertOrder(sqlite, { status: "paid", paid_at: NOW - HOUR });
  const older = insertOrder(sqlite, { status: "ordered_with_supplier", paid_at: NOW - 2 * DAY });
  const test = insertOrder(sqlite, { status: "paid", paid_at: NOW - 3 * DAY, livemode: 0 });
  insertOrder(sqlite, { status: "shipped", paid_at: NOW - 5 * DAY });
  insertOrder(sqlite, { status: "pending", paid_at: null });
  assert.deepEqual((await listOrdersNeedingOwner(db)).map((o) => o.id), [test, older, newer]);
  assert.deepEqual((await listOrdersNeedingOwner(db, { livemodeOnly: true })).map((o) => o.id), [older, newer]);
});

const GOOD = {
  state: "listed",
  dropship_eligible: "confirmed",
  approved_selling_price_cents: 9900,
  map_cents: 9000,
  qty_on_hand: 2,
  availability_checked_at: NOW - DAY,
  external_purchase_url: null,
};

test("blockers: one per failing gate, none when everything passes", () => {
  assert.deepEqual(inventoryBlockers(GOOD, NOW), []);
  assert.deepEqual(inventoryBlockers({ ...GOOD, state: "pushed_draft" }, NOW), ["not_listed"]);
  assert.deepEqual(inventoryBlockers({ ...GOOD, dropship_eligible: "unknown" }, NOW), ["not_confirmed"]);
  assert.deepEqual(inventoryBlockers({ ...GOOD, approved_selling_price_cents: null }, NOW), ["no_price"]);
  assert.deepEqual(inventoryBlockers({ ...GOOD, approved_selling_price_cents: 8999 }, NOW), ["below_map"]);
  assert.deepEqual(
    inventoryBlockers({ ...GOOD, map_cents: null, dealer_cost_cents: 9900 }, NOW),
    ["below_cost"],
  );
  assert.deepEqual(inventoryBlockers({ ...GOOD, approved_selling_price_cents: 9000 }, NOW), []);
  assert.deepEqual(inventoryBlockers({ ...GOOD, map_cents: null, approved_selling_price_cents: 1 }, NOW), []);
  assert.deepEqual(inventoryBlockers({ ...GOOD, qty_on_hand: 0 }, NOW), ["no_stock"]);
  assert.deepEqual(inventoryBlockers({ ...GOOD, availability_checked_at: NOW - 7 * DAY }, NOW), []);
  assert.deepEqual(inventoryBlockers({ ...GOOD, availability_checked_at: NOW - 7 * DAY - 1 }, NOW), [
    "stock_check_stale",
  ]);
  assert.deepEqual(inventoryBlockers({ ...GOOD, external_purchase_url: "https://www.amazon.com/dp/X" }, NOW), [
    "external_link",
  ]);
  assert.deepEqual(inventoryBlockers({ ...GOOD, external_purchase_url: "  " }, NOW), []);
  assert.deepEqual(
    inventoryBlockers(
      { ...GOOD, state: "approved", dropship_eligible: "no", qty_on_hand: 0, availability_checked_at: 0 },
      NOW,
    ),
    ["not_listed", "not_confirmed", "no_stock", "stock_check_stale"],
  );
});

test("inventory rows: states shown, open orders counted like the reservation rule", async () => {
  const { sqlite, db } = createDb();
  const listed = insertRecord(sqlite, { state: "listed", gs_title: "  ", source_title: "Listed one" });
  const draft = insertRecord(sqlite, { state: "pushed_draft", gs_title: "Draft one" });
  const approved = insertRecord(sqlite, { state: "approved", qty_on_hand: 0 });
  insertRecord(sqlite, { state: "needs_review" });
  insertRecord(sqlite, { state: "rejected" });
  insertRecord(sqlite, { state: "imported" });

  insertOrder(sqlite, { gs_id: listed, status: "paid" });
  insertOrder(sqlite, { gs_id: listed, status: "ordered_with_supplier" });
  insertOrder(sqlite, { gs_id: listed, status: "pending", created_at: NOW - 10 * 60 * 1000, paid_at: null });
  insertOrder(sqlite, { gs_id: listed, status: "pending", created_at: NOW - 36 * 60 * 1000, paid_at: null });
  insertOrder(sqlite, { gs_id: listed, status: "shipped" });
  insertOrder(sqlite, { gs_id: listed, status: "refunded" });
  insertOrder(sqlite, { gs_id: listed, status: "expired", paid_at: null });
  insertOrder(sqlite, { gs_id: draft, status: "paid" });

  const rows = await loadInventoryRows(db, { now: NOW });
  assert.deepEqual(rows.map((r) => r.gs_id), [listed, draft, approved]);
  const [l, d, a] = rows;
  assert.equal(l.title, "Listed one");
  assert.equal(l.open_orders, 3);
  assert.equal(l.sellable, true);
  assert.deepEqual(l.blockers, []);
  assert.equal(l.source_sku.startsWith("SKU"), true);
  assert.ok(Math.abs(l.stock_check_age_days - 1) < 1e-9);
  assert.equal(d.title, "Draft one");
  assert.equal(d.open_orders, 1);
  assert.equal(d.sellable, false);
  assert.deepEqual(d.blockers, ["not_listed"]);
  assert.equal(a.open_orders, 0);
  assert.deepEqual(a.blockers, ["not_listed", "no_stock"]);
});

test("list: succeeds from approved and pushed_draft when every gate passes", async () => {
  const { sqlite, db } = createDb();
  const fromApproved = insertRecord(sqlite, { state: "approved" });
  const fromDraft = insertRecord(sqlite, { state: "pushed_draft", map_cents: null });
  const withLink = insertRecord(sqlite, { external_purchase_url: "https://www.amazon.com/dp/X" });
  for (const id of [fromApproved, fromDraft, withLink]) {
    const result = await listInventoryRecord(db, id, OP);
    assert.equal(result.ok, true, id);
    assert.equal(result.code, "listed");
    assert.deepEqual(stateOf(sqlite, id), { state: "listed", state_changed_at: NOW });
  }
  const again = await listInventoryRecord(db, fromApproved, OP);
  assert.equal(again.ok, false);
  assert.equal(again.code, "invalid_transition");
});

test("list: refuses each failing gate and changes nothing", async () => {
  const cases = [
    [{ dropship_eligible: "unknown" }, "not_confirmed"],
    [{ dropship_eligible: "no" }, "not_confirmed"],
    [{ approved_selling_price_cents: null }, "no_price"],
    [{ approved_selling_price_cents: 0 }, "no_price"],
    [{ approved_selling_price_cents: 8999 }, "below_map"],
    [{ qty_on_hand: 0 }, "no_stock"],
    [{ availability_checked_at: NOW - 7 * DAY - 1 }, "stock_check_stale"],
  ];
  for (const [overrides, blocker] of cases) {
    const { sqlite, db } = createDb();
    const id = insertRecord(sqlite, overrides);
    const result = await listInventoryRecord(db, id, OP);
    assert.equal(result.ok, false, blocker);
    assert.equal(result.code, "blocked", blocker);
    assert.deepEqual(result.blockers, [blocker]);
    assert.equal(stateOf(sqlite, id).state, "approved", blocker);
  }

  const { sqlite, db } = createDb();
  for (const state of ["imported", "needs_review", "rejected"]) {
    const id = insertRecord(sqlite, { state });
    const result = await listInventoryRecord(db, id, OP);
    assert.equal(result.code, "invalid_transition", state);
    assert.equal(stateOf(sqlite, id).state, state);
  }
  assert.equal((await listInventoryRecord(db, "inv_missing", OP)).code, "not_found");
  assert.equal((await listInventoryRecord(db, "bad id!", OP)).code, "not_found");
  const id = insertRecord(sqlite);
  assert.equal((await listInventoryRecord(db, id, { now: NOW, operator: " " })).code, "invalid_input");
  assert.equal(stateOf(sqlite, id).state, "approved");
});

test("unlist: only from listed, back to pushed_draft, orders untouched", async () => {
  const { sqlite, db } = createDb();
  const listed = insertRecord(sqlite, { state: "listed" });
  const orderId = insertOrder(sqlite, { gs_id: listed, status: "paid" });
  const result = await unlistInventoryRecord(db, listed, OP);
  assert.equal(result.ok, true);
  assert.equal(result.code, "unlisted");
  assert.deepEqual(stateOf(sqlite, listed), { state: "pushed_draft", state_changed_at: NOW });
  assert.equal(
    sqlite.prepare("SELECT status FROM gearswipe_dropship_orders WHERE id = ?").get(orderId).status,
    "paid",
  );
  // Re-listing works once it passes the gates again.
  assert.equal((await listInventoryRecord(db, listed, OP)).ok, true);

  for (const state of ["approved", "pushed_draft", "needs_review", "rejected", "imported"]) {
    const id = insertRecord(sqlite, { state });
    const refused = await unlistInventoryRecord(db, id, OP);
    assert.equal(refused.ok, false, state);
    assert.equal(refused.code, "invalid_transition", state);
    assert.equal(stateOf(sqlite, id).state, state);
  }
  assert.equal((await unlistInventoryRecord(db, "inv_missing", OP)).code, "not_found");
});

test("lifecycle model agrees: listed can go back to pushed_draft only", () => {
  assert.equal(canTransition("listed", "pushed_draft"), true);
  assert.equal(canTransition("listed", "approved"), false);
  assert.equal(canTransition("listed", "rejected"), false);
  assert.equal(canTransition("pushed_draft", "listed"), true);
});
