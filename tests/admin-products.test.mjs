import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

import {
  buildManualRecord,
  buildUpdatePatch,
  canListNow,
  mergeProductRows,
  parseManualProductInput,
  stockCheckState,
} from "../lib/admin-products.ts";
import { deleteInventoryRecord } from "../lib/admin-store-dashboard.ts";
import {
  approveRecord,
  setDropshipEligibility,
  transitionRecord,
} from "../lib/inventory/lifecycle.ts";
import { createLocalInventoryDb } from "../lib/inventory/store.ts";

const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

// --- fixtures ---------------------------------------------------------------

function reviewRow(overrides = {}) {
  return {
    gsId: "inv_1",
    sourceProvider: "petra",
    sourceId: "SKU-1",
    upc: null,
    sourceTitle: "Source title",
    sourceDescription: null,
    sourceUrl: null,
    gsTitle: null,
    gsDescription: null,
    category: null,
    dealerCostCents: 5000,
    msrpCents: 12000,
    mapCents: 10000,
    approvedSellingPriceCents: null,
    currency: "USD",
    qtyOnHand: 3,
    availabilityCheckedAt: NOW - DAY,
    dropshipEligible: "unknown",
    eligibilityNote: null,
    state: "needs_review",
    stateChangedAt: NOW - DAY,
    approvedBy: null,
    approvedAt: null,
    rejectionReason: null,
    medusaProductId: null,
    hasPhoto: false,
    underMap: false,
    underCost: false,
    nearMap: false,
    marginCents: null,
    marginPct: null,
    marginThin: false,
    stale: false,
    checkFlags: [],
    ...overrides,
  };
}

function inventoryRow(overrides = {}) {
  return {
    gs_id: "inv_1",
    title: "Source title",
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

// --- the join ----------------------------------------------------------------

test("mergeProductRows joins review and inventory rows on gs_id", () => {
  const merged = mergeProductRows(
    [reviewRow(), reviewRow({ gsId: "inv_2", sourceId: "SKU-2" })],
    [inventoryRow()],
    NOW,
  );
  assert.equal(merged.length, 2);
  assert.equal(merged[0].inventory?.gs_id, "inv_1");
  assert.equal(merged[0].inventory?.open_orders, 0);
  // Intake states (imported/needs_review) have no dashboard row yet.
  assert.equal(merged[1].inventory, null);
});

test("stockCheckState follows the 5-day warn / 7-day stop thresholds", () => {
  assert.equal(stockCheckState(NOW - 1 * DAY, NOW), "fresh");
  assert.equal(stockCheckState(NOW - 5 * DAY, NOW), "fresh");
  assert.equal(stockCheckState(NOW - 5 * DAY - 1, NOW), "aging");
  assert.equal(stockCheckState(NOW - 7 * DAY, NOW), "aging");
  assert.equal(stockCheckState(NOW - 7 * DAY - 1, NOW), "expired");
  assert.equal(stockCheckState(NOW - 30 * DAY, NOW), "expired");
});

test("canListNow mirrors the store dashboard rule", () => {
  assert.equal(canListNow(inventoryRow({ blockers: ["not_listed"] })), true);
  assert.equal(canListNow(inventoryRow({ blockers: ["not_listed", "external_link"] })), true);
  assert.equal(canListNow(inventoryRow({ blockers: ["not_listed", "stock_check_stale"] })), false);
  assert.equal(canListNow(inventoryRow({ blockers: ["no_stock"] })), false);
});

// --- add ---------------------------------------------------------------------

test("parseManualProductInput validates the add form", () => {
  const ok = parseManualProductInput({
    sourceId: " MANUAL-1 ",
    title: "Widget",
    dealerCostCents: 4200,
    qtyOnHand: 2,
  });
  assert.equal("input" in ok, true);
  if ("input" in ok) {
    assert.equal(ok.input.sourceId, "MANUAL-1");
    assert.equal(ok.input.msrpCents, null);
    assert.equal(ok.input.qtyOnHand, 2);
  }
  assert.equal("error" in parseManualProductInput({ title: "X", dealerCostCents: 1 }), true);
  assert.equal(
    "error" in parseManualProductInput({ sourceId: "S", title: "X", dealerCostCents: -5 }),
    true,
  );
  assert.equal(
    "error" in parseManualProductInput({ sourceId: "S", title: "X", dealerCostCents: 10.5 }),
    true,
  );
});

test("buildManualRecord enters the pipeline as an imported record", () => {
  const parsed = parseManualProductInput({
    sourceId: "MANUAL-1",
    title: "Widget",
    dealerCostCents: 4200,
    qtyOnHand: 2,
  });
  assert.equal("input" in parsed, true);
  if (!("input" in parsed)) return;
  const record = buildManualRecord(parsed.input, "inv_manual1", NOW);
  assert.equal(record.state, "imported");
  assert.equal(record.sourceProvider, "manual");
  assert.equal(record.sourceTitle, "Widget");
  assert.equal(record.dealerCostCents, 4200);
  assert.equal(record.availabilityCheckedAt, NOW);
  assert.equal(record.dropshipEligible, "unknown");
  assert.deepEqual(record.checkFlags, []);
});

// --- edit --------------------------------------------------------------------

test("buildUpdatePatch validates fields and stamps stock checks", () => {
  const parsed = buildUpdatePatch(
    { gsTitle: " New title ", qtyOnHand: 5, markStockChecked: true },
    NOW,
  );
  assert.equal("patch" in parsed, true);
  if ("patch" in parsed) {
    assert.equal(parsed.patch.gsTitle, "New title");
    assert.equal(parsed.patch.qtyOnHand, 5);
    assert.equal(parsed.patch.availabilityCheckedAt, NOW);
  }
  // Blank title clears the override (falls back to the source title).
  const cleared = buildUpdatePatch({ gsTitle: "  " }, NOW);
  assert.equal("patch" in cleared && cleared.patch.gsTitle, null);
  // The approved selling price is never editable through this path.
  const sneaky = buildUpdatePatch({ approvedSellingPriceCents: 1 }, NOW);
  assert.equal("error" in sneaky, true);
  assert.equal("error" in buildUpdatePatch({ dealerCostCents: -1 }, NOW), true);
  assert.equal("error" in buildUpdatePatch({ qtyOnHand: 1.5 }, NOW), true);
  assert.equal("error" in buildUpdatePatch({}, NOW), true);
});

// --- add + edit + lifecycle, exercised through the real store ----------------

function freshStore() {
  const sqlite = new DatabaseSync(":memory:");
  for (const file of [
    "0011_inventory_manager.sql",
    "0012_inventory_external_purchase_url.sql",
    "0013_dropship_orders.sql",
    "0014_dropship_order_notifications.sql",
  ]) {
    sqlite.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), "utf8"));
  }
  return { sqlite };
}

test("add → review → approve → eligibility, through the store the route uses", async () => {
  const { store, close } = createLocalInventoryDb(":memory:");
  const parsed = parseManualProductInput({
    sourceId: "MANUAL-9",
    title: "Hand-added widget",
    dealerCostCents: 4200,
    qtyOnHand: 4,
  });
  assert.equal("input" in parsed, true);
  if (!("input" in parsed)) return;
  const record = buildManualRecord(parsed.input, "inv_manual9", NOW);
  await store.insertRecord(record);

  const inserted = await store.getRecord("inv_manual9");
  assert.equal(inserted?.state, "imported");
  assert.equal(inserted?.qtyOnHand, 4);

  // Edit: rename + restock + stamp the stock check.
  const patchResult = buildUpdatePatch(
    { gsTitle: "Renamed widget", qtyOnHand: 7, markStockChecked: true },
    NOW + DAY,
  );
  assert.equal("patch" in patchResult, true);
  if (!("patch" in patchResult)) return;
  await store.updateRecord("inv_manual9", patchResult.patch);
  const edited = await store.getRecord("inv_manual9");
  assert.equal(edited?.gsTitle, "Renamed widget");
  assert.equal(edited?.qtyOnHand, 7);
  assert.equal(edited?.availabilityCheckedAt, NOW + DAY);
  // The approved price survived the edit untouched (it was never set).
  assert.equal(edited?.approvedSellingPriceCents, null);

  // Pipeline: advance, set eligibility, approve with a price. The lifecycle
  // functions throw on an illegal move, so reaching the asserts is the proof.
  await transitionRecord(store, "inv_manual9", "needs_review", NOW);
  await setDropshipEligibility(store, "inv_manual9", { value: "confirmed", now: NOW });
  await approveRecord(store, "inv_manual9", {
    by: "op@example.com",
    approvedSellingPriceCents: 9900,
    now: NOW,
  });
  const final = await store.getRecord("inv_manual9");
  assert.equal(final?.state, "approved");
  assert.equal(final?.approvedSellingPriceCents, 9900);
  assert.equal(final?.dropshipEligible, "confirmed");
  close();
});

// --- delete -------------------------------------------------------------------

function d1Shim(sqlite) {
  return {
    prepare(sql) {
      return {
        bind(...params) {
          const stmt = sqlite.prepare(sql);
          return {
            async first() {
              return stmt.get(...params) ?? null;
            },
            async all() {
              return { results: stmt.all(...params) };
            },
            async run() {
              const res = stmt.run(...params);
              return { meta: { changes: res.changes } };
            },
          };
        },
      };
    },
  };
}

function seedRecord(sqlite, gsId) {
  sqlite
    .prepare(
      `INSERT INTO inventory_records
         (gs_id, source_provider, source_id, source_title, source_evidence_ref,
          source_payload_hash, source_license_attribution, retrieved_at,
          normalization_version, confidence, dealer_cost_cents, availability_checked_at,
          state, state_changed_at)
       VALUES (?, 'manual', ?, 'Widget', 'manual entry by operator', 'manual:x',
               'operator-entered', ?, 'manual-1', 'operator', 1000, ?, 'listed', ?)`,
    )
    .run(gsId, `SKU-${gsId}`, NOW, NOW, NOW);
}

test("deleteInventoryRecord removes the record and its proposals", async () => {
  const { sqlite } = freshStore();
  const db = d1Shim(sqlite);
  seedRecord(sqlite, "inv_del1");
  sqlite
    .prepare(
      `INSERT INTO inventory_import_runs (id, source_provider, source_ref, started_at)
       VALUES ('run1', 'manual', 'test', ?)`,
    )
    .run(NOW);
  sqlite
    .prepare(
      `INSERT INTO inventory_diff_proposals (id, gs_id, run_id, changes_json, created_at)
       VALUES ('prop1', 'inv_del1', 'run1', '[]', ?)`,
    )
    .run(NOW);

  const result = await deleteInventoryRecord(db, "inv_del1", { now: NOW });
  assert.equal(result.ok, true);
  assert.equal(result.code, "deleted");
  const remaining = sqlite.prepare(`SELECT COUNT(*) AS n FROM inventory_records`).get();
  assert.equal(remaining.n, 0);
  const proposals = sqlite.prepare(`SELECT COUNT(*) AS n FROM inventory_diff_proposals`).get();
  assert.equal(proposals.n, 0);
});

test("deleteInventoryRecord refuses while orders are open, allows when closed", async () => {
  const { sqlite } = freshStore();
  const db = d1Shim(sqlite);
  seedRecord(sqlite, "inv_del2");
  sqlite
    .prepare(
      `INSERT INTO gearswipe_dropship_orders
         (id, gs_id, source_provider, source_sku, product_name, status, amount_cents, currency, created_at, updated_at)
       VALUES ('ord_open', 'inv_del2', 'manual', 'SKU-inv_del2', 'Widget', 'paid', 5000, 'USD', ?, ?)`,
    )
    .run(NOW, NOW);

  const blocked = await deleteInventoryRecord(db, "inv_del2", { now: NOW });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "blocked");

  sqlite.prepare(`UPDATE gearswipe_dropship_orders SET status = 'refunded' WHERE id = 'ord_open'`).run();
  const allowed = await deleteInventoryRecord(db, "inv_del2", { now: NOW });
  assert.equal(allowed.ok, true);

  const missing = await deleteInventoryRecord(db, "inv_del2", { now: NOW });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "not_found");

  // Order history was not deleted with the record.
  const orders = sqlite.prepare(`SELECT COUNT(*) AS n FROM gearswipe_dropship_orders`).get();
  assert.equal(orders.n, 1);
});

// --- component ↔ route contract ------------------------------------------------

test("every action the Products controls post is dispatched by the route", () => {
  const route = readFileSync(
    new URL("../app/api/admin/inventory/[id]/route.ts", import.meta.url),
    "utf8",
  );
  const component = readFileSync(
    new URL("../components/admin-product-actions.tsx", import.meta.url),
    "utf8",
  );
  for (const action of [
    "advance_to_review",
    "approve",
    "reject",
    "set_eligibility",
    "list",
    "unlist",
    "update",
  ]) {
    assert.match(component, new RegExp(`action: "${action}"`), `component posts ${action}`);
    assert.match(route, new RegExp(`action === "${action}"`), `route dispatches ${action}`);
  }
  assert.match(component, /method: "DELETE"/, "component issues DELETE");
  assert.match(route, /export async function DELETE/, "route handles DELETE");

  const addForm = readFileSync(
    new URL("../components/admin-product-add.tsx", import.meta.url),
    "utf8",
  );
  const collection = readFileSync(
    new URL("../app/api/admin/inventory/route.ts", import.meta.url),
    "utf8",
  );
  assert.match(addForm, /fetch\("\/api\/admin\/inventory"/, "add form posts to the collection route");
  assert.match(collection, /export async function POST/, "collection route handles POST");
});
