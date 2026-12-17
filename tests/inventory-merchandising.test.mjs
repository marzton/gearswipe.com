import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  loadMerchandisingSignals,
  HOT_UNITS_7D_THRESHOLD,
  NEW_WINDOW_DAYS,
} from "../lib/inventory/merchandising.ts";
import { loadReviewQueueRows } from "../lib/inventory/review-queue.ts";

const migrations = [
  "0011_inventory_manager.sql",
  "0012_inventory_external_purchase_url.sql",
  "0013_dropship_orders.sql",
  "0014_dropship_order_notifications.sql",
].map((name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"));

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);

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
    id: `dso_merch${String(seq).padStart(4, "0")}`,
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
    msrp_cents: 12000,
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

test("hot: 3+ sold units in 7 days tags the record, fewer does not", async () => {
  const { sqlite, db } = createDb();
  const hotId = insertRecord(sqlite, { gs_id: "inv_hot" });
  const coldId = insertRecord(sqlite, { gs_id: "inv_cold" });
  for (let i = 0; i < HOT_UNITS_7D_THRESHOLD; i++) {
    insertOrder(sqlite, { gs_id: hotId, status: "paid", paid_at: NOW - HOUR * (i + 1), amount_cents: 9900 });
  }
  insertOrder(sqlite, { gs_id: coldId, status: "paid", paid_at: NOW - HOUR, amount_cents: 9900 });

  const signals = await loadMerchandisingSignals(db, { now: NOW });
  assert.equal(signals.get(hotId).unitsSold7d, HOT_UNITS_7D_THRESHOLD);
  assert.ok(signals.get(hotId).tags.includes("hot"));
  assert.equal(signals.get(coldId).unitsSold7d, 1);
  assert.ok(!signals.get(coldId).tags.includes("hot"));
});

test("new: tags records whose state changed inside the window, not outside it", async () => {
  const { sqlite, db } = createDb();
  const freshId = insertRecord(sqlite, { gs_id: "inv_fresh", state_changed_at: NOW - DAY });
  const oldId = insertRecord(sqlite, {
    gs_id: "inv_old",
    state_changed_at: NOW - (NEW_WINDOW_DAYS + 1) * DAY,
  });

  const signals = await loadMerchandisingSignals(db, { now: NOW });
  assert.ok(signals.get(freshId).tags.includes("new"));
  assert.ok(!signals.get(oldId).tags.includes("new"));
});

test("deal: price at least 10% under MSRP tags the record; a small discount does not", async () => {
  const { sqlite, db } = createDb();
  const dealId = insertRecord(sqlite, {
    gs_id: "inv_deal",
    msrp_cents: 10000,
    approved_selling_price_cents: 8900, // 11% off
    map_cents: 8000,
  });
  const fullPriceId = insertRecord(sqlite, {
    gs_id: "inv_full",
    msrp_cents: 10000,
    approved_selling_price_cents: 9900, // 1% off
    map_cents: 8000,
  });

  const signals = await loadMerchandisingSignals(db, { now: NOW });
  assert.ok(signals.get(dealId).tags.includes("deal"));
  assert.ok(!signals.get(fullPriceId).tags.includes("deal"));
});

test("PnL: revenue minus current dealer cost on sold units, 7d and all-time", async () => {
  const { sqlite, db } = createDb();
  const id = insertRecord(sqlite, { gs_id: "inv_pnl", dealer_cost_cents: 4000 });
  // In-window: 2 sold at $99 each.
  insertOrder(sqlite, { gs_id: id, status: "paid", paid_at: NOW - HOUR, amount_cents: 9900 });
  insertOrder(sqlite, { gs_id: id, status: "shipped", paid_at: NOW - 2 * HOUR, amount_cents: 9900 });
  // Out of the 7-day window but still all-time: 1 sold at $99, 10 days ago.
  insertOrder(sqlite, { gs_id: id, status: "paid", paid_at: NOW - 10 * DAY, amount_cents: 9900 });
  // Not a sale: pending order must not count anywhere.
  insertOrder(sqlite, { gs_id: id, status: "pending", paid_at: null, created_at: NOW - HOUR, amount_cents: 9900 });

  const signals = await loadMerchandisingSignals(db, { now: NOW });
  const s = signals.get(id);
  assert.equal(s.unitsSold7d, 2);
  assert.equal(s.unitsSoldAllTime, 3);
  assert.equal(s.revenueCents7d, 19800);
  assert.equal(s.pnlCents7d, 19800 - 4000 * 2);
  assert.equal(s.revenueCentsAllTime, 29700);
  assert.equal(s.pnlCentsAllTime, 29700 - 4000 * 3);
});

test("review queue: includes imported/needs_review states the sales dashboard omits, excludes old rejections", async () => {
  const { sqlite, db } = createDb();
  const importedId = insertRecord(sqlite, { gs_id: "inv_imported", state: "imported", state_changed_at: NOW - DAY });
  const needsReviewId = insertRecord(sqlite, { gs_id: "inv_needs_review", state: "needs_review" });
  const oldRejectedId = insertRecord(sqlite, {
    gs_id: "inv_old_rejected",
    state: "rejected",
    state_changed_at: NOW - 30 * DAY,
    rejection_reason: "duplicate",
  });
  const recentRejectedId = insertRecord(sqlite, {
    gs_id: "inv_recent_rejected",
    state: "rejected",
    state_changed_at: NOW - DAY,
    rejection_reason: "price too low",
  });

  const rows = await loadReviewQueueRows(db, { now: NOW });
  const byId = Object.fromEntries(rows.map((r) => [r.gsId, r]));

  assert.ok(byId[importedId], "imported record should appear");
  assert.ok(byId[needsReviewId], "needs_review record should appear");
  assert.ok(byId[recentRejectedId], "a rejection within the visibility window should still appear");
  assert.equal(byId[oldRejectedId], undefined, "an old rejection should drop out of the queue");
  assert.equal(byId[recentRejectedId].rejectionReason, "price too low");
});

test("review queue: pre-listed records never get the public image-serving path, even with an allowed source host", async () => {
  const { sqlite, db } = createDb();
  const approvedId = insertRecord(sqlite, {
    gs_id: "inv_preview",
    state: "approved",
    source_url: "https://petraimages.com.s3.amazonaws.com/img.jpg",
  });

  const rows = await loadReviewQueueRows(db, { now: NOW });
  const row = rows.find((r) => r.gsId === approvedId);
  assert.equal(row.imagePath, undefined, "approved (not listed) must not get the listed-only image path");
  assert.equal(row.sourceUrl, "https://petraimages.com.s3.amazonaws.com/img.jpg");
});
