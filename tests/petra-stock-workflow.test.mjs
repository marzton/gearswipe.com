import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { parsePetraFeed } from "../lib/inventory/petra.ts";
import {
  applyStockRefresh,
  decodePetraBytes,
  loadListedFromDb,
  planStockRefresh,
  REFRESH_UPDATE_SQL,
  RECORD_REFRESH_RUN_SQL,
  stockFreshness,
} from "../lib/inventory/petra-stock-refresh.ts";
import {
  buildStockAlertEmail,
  runStockAlert,
} from "../lib/inventory/stock-alert.ts";

const DAY = 24 * 60 * 60 * 1000;
const FEED = parsePetraFeed(
  decodePetraBytes(
    readFileSync(
      new URL("./fixtures/petra-prodlist-2026-12-10.csv", import.meta.url),
    ),
  ),
  "petra-prodlist-2026-12-10.csv",
);
const FILE_TIME = Date.UTC(2026, 11, 10, 15, 20, 1);

function listedFor(sku, overrides = {}) {
  const row = FEED.rows.find((r) => r.sourceId === sku);
  return {
    gs_id: `inv_${sku}`,
    source_provider: "petra",
    source_payload_hash: `stored-hash-${sku}`,
    source_missing_since: null,
    newest_pending_proposal_at: null,
    newest_import_at: null,
    source_id: sku,
    qty_on_hand: 1,
    po_eta_date: null,
    dealer_cost_cents: row.dealerCostCents,
    map_cents: row.mapCents,
    approved_selling_price_cents: Math.max(
      row.mapCents ?? 0,
      row.dealerCostCents + 100,
    ),
    availability_checked_at: FILE_TIME - 8 * DAY,
    ...overrides,
  };
}

/** A D1 stand-in: records bound statements and reports the given changes. */
function fakeDb(listed, changesFor = () => 1) {
  const batches = [];
  return {
    batches,
    prepare(sql) {
      return {
        sql,
        params: [],
        bind(...values) {
          return { ...this, params: values };
        },
        async run() {
          return { meta: { changes: changesFor(this.params) } };
        },
        async all() {
          return { results: listed };
        },
      };
    },
    async batch(statements) {
      batches.push(statements);
      return Promise.all(statements.map((s) => s.run()));
    },
  };
}

test("apply runs one guarded UPDATE per refreshed item in a single batch", async () => {
  const listed = [listedFor("PIOTSA2000LB"), listedFor("HBSF20G5SIOT")];
  const db = fakeDb(listed, (params) => (params[8] === "HBSF20G5SIOT" ? 0 : 1));
  const plan = planStockRefresh(
    FEED.rows,
    await loadListedFromDb(db),
    FILE_TIME,
    FILE_TIME + 1000,
  );
  const result = await applyStockRefresh(
    db,
    plan.updates,
    FILE_TIME,
    FILE_TIME + 1000,
  );
  assert.equal(db.batches.length, 1);
  // Two guarded updates, then the record of this file's time.
  assert.equal(db.batches[0].length, 3);
  assert.equal(db.batches[0][2].sql, RECORD_REFRESH_RUN_SQL);
  assert.match(String(db.batches[0][2].params.at(-1)), /"sourceCheckedAt":/);
  for (const statement of db.batches[0].slice(0, 2)) {
    assert.equal(statement.sql, REFRESH_UPDATE_SQL);
    // Guards: gs_id, source_id, approved price, stored hash, missing marker, older check.
    assert.equal(statement.params.length, 14);
    assert.equal(statement.params[2], FILE_TIME);
    assert.equal(statement.params[3], FILE_TIME + 1000);
    assert.equal(statement.params[12], FILE_TIME);
  }
  assert.deepEqual(result.applied, ["PIOTSA2000LB"]);
  assert.deepEqual(result.skipped, ["HBSF20G5SIOT"]);
});

test("apply with every item held still records the file's time", async () => {
  const db = fakeDb([]);
  assert.deepEqual(await applyStockRefresh(db, [], FILE_TIME, FILE_TIME, 3), { applied: [], skipped: [] });
  assert.equal(db.batches.length, 1);
  assert.equal(db.batches[0].length, 1);
  assert.equal(db.batches[0][0].sql, RECORD_REFRESH_RUN_SQL);
  assert.match(String(db.batches[0][0].params.at(-1)), /"held":3/);
});

test("freshness reports ok, soon and expired against the 7-day limit", () => {
  const checked = Date.UTC(2026, 11, 10, 15, 20, 0);
  const rows = [
    { availability_checked_at: checked },
    { availability_checked_at: checked + DAY },
  ];
  assert.equal(stockFreshness(rows, checked + 2 * DAY).level, "ok");
  assert.equal(stockFreshness(rows, checked + 5 * DAY + 1).level, "soon");
  // Same boundary as checkout: still sellable at exactly 7 days, refused after.
  assert.equal(stockFreshness(rows, checked + 7 * DAY).level, "soon");
  const expired = stockFreshness(rows, checked + 7 * DAY + 1);
  assert.equal(expired.level, "expired");
  assert.equal(expired.expiresAt, checked + 7 * DAY);
  // Only the item past the limit counts as refused.
  assert.equal(stockFreshness(rows, checked + 7 * DAY + 1).staleCount, 1);
  assert.equal(stockFreshness([], checked).level, "none");
  assert.equal(
    stockFreshness([{ availability_checked_at: null }], checked).level,
    "expired",
  );
});

test("the alert email names the deadline and the stock page, and stays quiet when fine", () => {
  const checked = Date.UTC(2026, 11, 10, 15, 20, 0);
  const rows = Array.from({ length: 9 }, () => ({
    availability_checked_at: checked,
  }));
  assert.equal(
    buildStockAlertEmail(
      stockFreshness(rows, checked + DAY),
      "https://gearswipe.com/admin/stock",
    ),
    null,
  );
  const soon = buildStockAlertEmail(
    stockFreshness(rows, checked + 6 * DAY),
    "https://gearswipe.com/admin/stock",
  );
  assert.match(soon.subject, /runs out Thu, Dec 17, 10:20 AM EST/);
  assert.match(soon.text, /oldest of the 9 stock checks/);
  assert.match(soon.text, /https:\/\/gearswipe\.com\/admin\/stock/);
  const expired = buildStockAlertEmail(
    stockFreshness(rows, checked + 8 * DAY),
    "https://gearswipe.com/admin/stock",
  );
  assert.match(expired.subject, /refusing 9 of 9 Petra items/);
});

test("the daily run sends one email to the support route only when needed", async () => {
  const checked = Date.UTC(2026, 11, 10, 15, 20, 0);
  const listed = [
    listedFor("PIOTSA2000LB", { availability_checked_at: checked }),
  ];
  const sent = [];
  const send = async (message) => {
    sent.push(message);
    return { success: true };
  };
  const fine = await runStockAlert(fakeDb(listed), send, {
    siteOrigin: "https://gearswipe.com",
    now: checked + DAY,
  });
  assert.deepEqual(fine, { level: "ok", sent: false });
  const late = await runStockAlert(fakeDb(listed), send, {
    siteOrigin: "https://gearswipe.com",
    now: checked + 8 * DAY,
  });
  assert.deepEqual(late, { level: "expired", sent: true });
  assert.equal(sent.length, 1);
  assert.ok(sent[0].to.includes("support@gearswipe.com"));
});
