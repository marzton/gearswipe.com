import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { parsePetraFeed } from "../lib/inventory/petra.ts";
import { loadListed, planStockRefresh } from "../scripts/petra-stock-refresh.mjs";

const FEED = parsePetraFeed(
  readFileSync(new URL("./fixtures/petra-prodlist-2026-12-10.csv", import.meta.url), "utf8"),
  "petra-prodlist-2026-12-10.csv",
);
const NOW = Date.UTC(2026, 11, 17, 14, 0, 0);

function feedRow(sku) {
  const row = FEED.rows.find((r) => r.sourceId === sku);
  assert.ok(row, `fixture has ${sku}`);
  return row;
}

function listedFor(sku, overrides = {}) {
  const row = feedRow(sku);
  return {
    gs_id: `inv_${sku}`,
    source_provider: "petra",
    source_id: sku,
    qty_on_hand: row.qtyOnHand,
    po_eta_date: row.poEtaDate,
    dealer_cost_cents: row.dealerCostCents,
    map_cents: row.mapCents,
    approved_selling_price_cents: Math.max(row.mapCents ?? 0, (row.dealerCostCents ?? 0) + 100),
    ...overrides,
  };
}

const SKUS = ["PIOTSA2000LB", "HBSF20G5SIOT"];

test("refreshes stock only, with the new check time, for listed items in the file", () => {
  const listed = SKUS.map((sku) => listedFor(sku, { qty_on_hand: 1 }));
  const { updates, held, sql } = planStockRefresh(FEED.rows, listed, NOW);
  assert.equal(held.length, 0);
  assert.equal(updates.length, 2);
  for (const statement of sql) {
    assert.match(statement, /^UPDATE inventory_records SET qty_on_hand = \d+, po_eta_date = (NULL|'[\d-]+'), availability_checked_at = \d+ WHERE gs_id = 'inv_\w+' AND state = 'listed';$/);
    assert.ok(statement.includes(`availability_checked_at = ${NOW}`));
    assert.doesNotMatch(statement, /price|cost|title|state =\s*'(?!listed)/i);
  }
  assert.equal(updates[0].qty, feedRow(SKUS[0]).qtyOnHand);
});

test("holds an item whose new Petra cost reaches the approved price", () => {
  const record = listedFor("PIOTSA2000LB");
  const rows = FEED.rows.map((r) =>
    r.sourceId === "PIOTSA2000LB" ? { ...r, dealerCostCents: record.approved_selling_price_cents } : r,
  );
  const { updates, held } = planStockRefresh(rows, [record], NOW);
  assert.equal(updates.length, 0);
  assert.match(held[0].reason, /cost/);
});

test("holds an item whose new MAP is above the approved price", () => {
  const record = listedFor("PIOTSA2000LB");
  const rows = FEED.rows.map((r) =>
    r.sourceId === "PIOTSA2000LB" ? { ...r, mapCents: record.approved_selling_price_cents + 1 } : r,
  );
  const { updates, held } = planStockRefresh(rows, [record], NOW);
  assert.equal(updates.length, 0);
  assert.match(held[0].reason, /MAP/);
});

test("holds an item missing from the file and notes a sold-out one", () => {
  const missing = listedFor("PIOTSA2000LB", { source_id: "NOT-IN-FILE" });
  const soldOut = listedFor("HBSF20G5SIOT");
  const rows = FEED.rows.map((r) => (r.sourceId === "HBSF20G5SIOT" ? { ...r, qtyOnHand: -3 } : r));
  const { updates, held } = planStockRefresh(rows, [missing, soldOut], NOW);
  assert.equal(held[0].reason, "not in this Petra file");
  assert.equal(updates[0].qty, 0);
  assert.ok(updates[0].notes.some((n) => /out of stock/.test(n)));
});

test("reads listed rows from a D1 response or a plain array, and rejects a bad clock", () => {
  const rows = [listedFor("PIOTSA2000LB")];
  assert.deepEqual(loadListed([{ results: rows }]), rows);
  assert.deepEqual(loadListed(rows), rows);
  assert.throws(() => planStockRefresh(FEED.rows, rows, Number.NaN));
});

test("the new check time comes from Petra's Generated stamp, not the clock", async () => {
  const { generatedStampToEpochMs } = await import("../scripts/petra-stock-refresh.mjs");
  // Dec 10 import stored 1796916000000 for "Generated 12-10-2026 at 10:20:01am".
  assert.equal(generatedStampToEpochMs("Generated 12-10-2026 at 10:20:01am"), 1796916001000);
  assert.equal(generatedStampToEpochMs("Generated 12-17-2026 at 1:05:00pm"), Date.UTC(2026, 11, 17, 18, 5, 0));
  assert.equal(generatedStampToEpochMs(null), null);
});
