import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { parsePetraFeed } from "../lib/inventory/petra.ts";
import {
  loadListed,
  planStockRefresh,
} from "../scripts/petra-stock-refresh.mjs";

const FEED = parsePetraFeed(
  new TextDecoder("windows-1252").decode(
    readFileSync(
      new URL("./fixtures/petra-prodlist-2026-12-10.csv", import.meta.url),
    ),
  ),
  "petra-prodlist-2026-12-10.csv",
);
const NOW = Date.UTC(2026, 11, 10, 15, 20, 1);
const RETRIEVED = Date.UTC(2026, 11, 17, 14, 0, 0);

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
    source_payload_hash: `stored-hash-${sku}`,
    source_missing_since: null,
    newest_pending_proposal_at: null,
    newest_import_at: null,
    source_id: sku,
    qty_on_hand: row.qtyOnHand,
    po_eta_date: row.poEtaDate,
    dealer_cost_cents: row.dealerCostCents,
    map_cents: row.mapCents,
    approved_selling_price_cents: Math.max(
      row.mapCents ?? 0,
      (row.dealerCostCents ?? 0) + 100,
    ),
    ...overrides,
  };
}

const SKUS = ["PIOTSA2000LB", "HBSF20G5SIOT"];

test("refreshes stock only, with the new check time, for listed items in the file", () => {
  const listed = SKUS.map((sku) => listedFor(sku, { qty_on_hand: 1 }));
  const { updates, held, sql } = planStockRefresh(
    FEED.rows,
    listed,
    NOW,
    RETRIEVED,
  );
  assert.equal(held.length, 0);
  assert.equal(updates.length, 2);
  // The last statement records this file's time for the ordering guards.
  assert.equal(sql.length, 3);
  assert.match(sql[2], /^INSERT OR IGNORE INTO inventory_import_runs .*'stock-refresh', 'completed'/);
  sql.slice(0, 2).forEach((statement, i) => {
    const cut = statement.indexOf(" WHERE ");
    const [setPart, wherePart] = [statement.slice(0, cut), statement.slice(cut + 7)];
    assert.match(
      setPart,
      /^UPDATE inventory_records SET qty_on_hand = \d+, po_eta_date = (NULL|'[\d-]+'), /,
    );
    assert.ok(
      setPart.includes(
        `availability_checked_at = ${NOW}, retrieved_at = ${RETRIEVED}`,
      ),
    );
    // The new stock carries the new file's evidence.
    const row = feedRow(updates[i].record.source_id);
    assert.ok(
      setPart.includes(`source_evidence_ref = '${row.sourceEvidenceRef}'`),
    );
    assert.ok(
      setPart.includes(`source_payload_hash = '${row.sourcePayloadHash}'`),
    );
    assert.ok(setPart.includes("normalization_version = 'petra-csv-v1'"));
    // Nothing about price, cost, title or state is ever set.
    assert.doesNotMatch(setPart, /price|cost|title|state/i);
    // A stale export fails closed: the approved price must still match.
    assert.equal(
      wherePart,
      `gs_id = '${updates[i].record.gs_id}' AND source_provider = 'petra' ` +
        `AND source_id = '${updates[i].record.source_id}' AND state = 'listed' ` +
        `AND approved_selling_price_cents = ${updates[i].record.approved_selling_price_cents} ` +
        `AND source_payload_hash = '${updates[i].record.source_payload_hash}' ` +
        `AND source_missing_since IS NULL ` +
        `AND (availability_checked_at IS NULL OR availability_checked_at < ${NOW}) ` +
        `AND NOT EXISTS (SELECT 1 FROM inventory_import_runs r WHERE r.source_provider = 'petra' ` +
        `AND r.status = 'completed' ` +
        `AND COALESCE(json_extract(r.detail_json, '$.sourceCheckedAt'), r.started_at) > ${NOW});`,
    );
  });
  assert.equal(updates[0].qty, feedRow(SKUS[0]).qtyOnHand);
});

test("holds an item whose new Petra cost reaches the approved price", () => {
  const record = listedFor("PIOTSA2000LB");
  const rows = FEED.rows.map((r) =>
    r.sourceId === "PIOTSA2000LB"
      ? { ...r, dealerCostCents: record.approved_selling_price_cents }
      : r,
  );
  const { updates, held } = planStockRefresh(rows, [record], NOW);
  assert.equal(updates.length, 0);
  assert.match(held[0].reason, /cost/);
});

test("holds an item whose Petra cost or MAP changed, even when the price still fits", () => {
  const record = listedFor("PIOTSA2000LB");
  const rows = FEED.rows.map((r) =>
    r.sourceId === "PIOTSA2000LB" ? { ...r, dealerCostCents: r.dealerCostCents - 50 } : r,
  );
  const { updates, held } = planStockRefresh(rows, [record], NOW);
  assert.equal(updates.length, 0);
  assert.match(held[0].reason, /Petra changed cost .*review the price/);
});

test("holds an item whose Petra cost is blank or zero in the new file", () => {
  const record = listedFor("PIOTSA2000LB");
  for (const cost of [null, 0, -100]) {
    const rows = FEED.rows.map((r) =>
      r.sourceId === "PIOTSA2000LB" ? { ...r, dealerCostCents: cost } : r,
    );
    const { updates, held } = planStockRefresh(rows, [record], NOW);
    assert.equal(updates.length, 0, String(cost));
    assert.match(held[0].reason, /blank, zero or unreadable/);
  }
});

test("holds an item whose new MAP is above the approved price", () => {
  const record = listedFor("PIOTSA2000LB");
  const rows = FEED.rows.map((r) =>
    r.sourceId === "PIOTSA2000LB"
      ? { ...r, mapCents: record.approved_selling_price_cents + 1 }
      : r,
  );
  const { updates, held } = planStockRefresh(rows, [record], NOW);
  assert.equal(updates.length, 0);
  assert.match(held[0].reason, /MAP/);
});

test("holds an item missing from the file and notes a sold-out one", () => {
  const missing = listedFor("PIOTSA2000LB", { source_id: "NOT-IN-FILE" });
  const soldOut = listedFor("HBSF20G5SIOT");
  const rows = FEED.rows.map((r) =>
    r.sourceId === "HBSF20G5SIOT" ? { ...r, qtyOnHand: -3 } : r,
  );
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
  // A row with no provider refuses the whole export; other providers are skipped.
  const { source_provider: _omit, ...unnamed } = rows[0];
  assert.throws(() => loadListed([unnamed]), /source_provider/);
  const { source_payload_hash: _hash, ...unhashed } = rows[0];
  assert.throws(() => loadListed([unhashed]), /source_payload_hash/);
  const { source_missing_since: _missing, ...unmarked } = rows[0];
  assert.throws(() => loadListed([unmarked]), /source_missing_since/);
  const { newest_pending_proposal_at: _proposal, ...unproposed } = rows[0];
  assert.throws(() => loadListed([unproposed]), /newest_pending_proposal_at/);
  const { newest_import_at: _import, ...unimported } = rows[0];
  assert.throws(() => loadListed([unimported]), /newest_import_at/);
  assert.deepEqual(
    loadListed([...rows, { ...rows[0], source_provider: "dh" }]),
    rows,
  );
});

test("holds an item whose stored stock check is as new as the file", () => {
  const record = listedFor("PIOTSA2000LB", { availability_checked_at: NOW });
  const { updates, held } = planStockRefresh(FEED.rows, [record], NOW);
  assert.equal(updates.length, 0);
  assert.match(held[0].reason, /already stored/);
});

test("holds an item that an import as new as the file found missing", () => {
  const missing = listedFor("PIOTSA2000LB", { source_missing_since: NOW });
  const earlier = listedFor("HBSF20G5SIOT", { source_missing_since: NOW - 1000 });
  const { updates, held } = planStockRefresh(FEED.rows, [missing, earlier], NOW);
  assert.deepEqual(updates.map((u) => u.record.source_id), ["HBSF20G5SIOT"]);
  assert.match(held[0].reason, /missing from Petra/);
});

test("holds an item with a pending change from an import as new as the file", () => {
  const newer = listedFor("PIOTSA2000LB", { newest_pending_proposal_at: NOW + 1000 });
  const older = listedFor("HBSF20G5SIOT", { newest_pending_proposal_at: NOW - 1000 });
  const { updates, held } = planStockRefresh(FEED.rows, [newer, older], NOW);
  assert.deepEqual(updates.map((u) => u.record.source_id), ["HBSF20G5SIOT"]);
  assert.match(held[0].reason, /waiting for review/);
});

test("holds every item when a newer Petra file was already fully imported", () => {
  // A newer import may have found the item missing again, or seen a change it
  // didn't file twice; neither leaves a per-item mark newer than this file.
  const newer = listedFor("PIOTSA2000LB", { newest_import_at: NOW + 1000 });
  const same = listedFor("HBSF20G5SIOT", { newest_import_at: NOW });
  const { updates, held } = planStockRefresh(FEED.rows, [newer, same], NOW);
  assert.deepEqual(updates.map((u) => u.record.source_id), ["HBSF20G5SIOT"]);
  assert.match(held[0].reason, /newer Petra file was already imported/);
});

test("the new check time comes from Petra's Generated stamp, read as New York time", async () => {
  const { generatedStampToEpochMs } =
    await import("../scripts/petra-stock-refresh.mjs");
  // Dec 10 import stored 1796916000000 for "Generated 12-10-2026 at 10:20:01am" (EST, UTC-5).
  assert.equal(
    generatedStampToEpochMs("Generated 12-10-2026 at 10:20:01am"),
    1796916001000,
  );
  assert.equal(
    generatedStampToEpochMs("Generated 12-17-2026 at 1:05:00pm"),
    Date.UTC(2026, 11, 17, 18, 5, 0),
  );
  // Daylight time is UTC-4.
  assert.equal(
    generatedStampToEpochMs("Generated 07-01-2026 at 9:00:00am"),
    Date.UTC(2026, 6, 1, 13, 0, 0),
  );
  assert.equal(
    generatedStampToEpochMs("Generated 12-01-2026 at 12:00:00am"),
    Date.UTC(2026, 11, 1, 5, 0, 0),
  );
  assert.equal(generatedStampToEpochMs(null), null);
});

test("rejects a Generated stamp that names no real time", async () => {
  const { generatedStampToEpochMs } =
    await import("../scripts/petra-stock-refresh.mjs");
  for (const bad of [
    "Generated 13-10-2026 at 10:20:01am",
    "Generated 02-30-2026 at 10:20:01am",
    "Generated 12-40-2026 at 10:20:01am",
    "Generated 12-10-2026 at 19:20:01pm",
    "Generated 12-10-2026 at 10:75:01am",
    "Generated 12-10-2026 at 10:20:01am extra",
    "Shipped 12-10-2026 at 10:20:01am",
  ]) {
    assert.equal(generatedStampToEpochMs(bad), null, bad);
  }
});

test("the command line refuses a file stamped in the future", async () => {
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync, writeFileSync: write, readFileSync: read } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "petra-future-"));
  const fixture = read(new URL("./fixtures/petra-prodlist-2026-12-10.csv", import.meta.url), "latin1");
  const nextYear = new Date().getUTCFullYear() + 1;
  const future = fixture.replace(/"Generated","\d{2}-\d{2}-\d{4}"/, `"Generated","01-01-${nextYear}"`);
  assert.notEqual(future, fixture);
  write(join(dir, "prodlist.csv"), future, "latin1");
  write(join(dir, "listed.json"), JSON.stringify([listedFor("PIOTSA2000LB")]));
  const run = spawnSync(
    process.execPath,
    [
      new URL("../scripts/petra-stock-refresh.mjs", import.meta.url).pathname,
      "--file",
      join(dir, "prodlist.csv"),
      "--listed",
      join(dir, "listed.json"),
    ],
    { encoding: "utf8" },
  );
  assert.equal(run.status, 2, run.stderr);
  assert.match(run.stderr, /in the future/);
});

test("pending proposals are dated by their feed's own time, so the same file still refreshes", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { LISTED_FOR_REFRESH_SQL } = await import("../lib/inventory/petra-stock-refresh.ts");
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE inventory_records (gs_id TEXT, source_provider TEXT, source_id TEXT, qty_on_hand INTEGER,
    po_eta_date TEXT, dealer_cost_cents INTEGER, map_cents INTEGER, approved_selling_price_cents INTEGER,
    availability_checked_at INTEGER, source_payload_hash TEXT, source_missing_since INTEGER, state TEXT);
    CREATE TABLE inventory_import_runs (id TEXT, source_provider TEXT, status TEXT, started_at INTEGER, detail_json TEXT NOT NULL DEFAULT '{}');
    CREATE TABLE inventory_diff_proposals (id TEXT, gs_id TEXT, run_id TEXT, status TEXT, created_at INTEGER);`);
  const record = listedFor("PIOTSA2000LB", { availability_checked_at: NOW - 8 * 24 * 60 * 60 * 1000 });
  db.prepare(
    "INSERT INTO inventory_records VALUES (?,?,?,?,?,?,?,?,?,?,?, 'listed')",
  ).run(record.gs_id, "petra", record.source_id, 1, null, record.dealer_cost_cents, record.map_cents,
    record.approved_selling_price_cents, record.availability_checked_at, record.source_payload_hash, null);
  // The full import ran 5 minutes after Petra made the file and parked a quantity change.
  db.prepare("INSERT INTO inventory_import_runs VALUES ('run_1', 'petra', 'completed', ?, ?)").run(
    NOW + 5 * 60 * 1000,
    JSON.stringify({ sourceCheckedAt: NOW }),
  );
  db.prepare("INSERT INTO inventory_diff_proposals VALUES ('p1', ?, 'run_1', 'pending', ?)").run(record.gs_id, NOW + 5 * 60 * 1000);
  const [row] = db.prepare(LISTED_FOR_REFRESH_SQL).all();
  assert.equal(row.newest_pending_proposal_at, NOW);
  assert.equal(row.newest_import_at, NOW);
  const listed = loadListed([{ ...row }]);
  const sameFile = planStockRefresh(FEED.rows, listed, NOW);
  assert.equal(sameFile.updates.length, 1, JSON.stringify(sameFile.held));
  const olderFile = planStockRefresh(FEED.rows, listed, NOW - 60 * 1000);
  assert.equal(olderFile.updates.length, 0);
  db.close();
});

test("refresh SQL made before a newer full import changes nothing when run after it", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { REFRESH_UPDATE_SQL, refreshParams } = await import("../lib/inventory/petra-stock-refresh.ts");
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE inventory_records (gs_id TEXT, source_provider TEXT, source_id TEXT, qty_on_hand INTEGER,
    po_eta_date TEXT, dealer_cost_cents INTEGER, map_cents INTEGER, approved_selling_price_cents INTEGER,
    availability_checked_at INTEGER, source_payload_hash TEXT, source_missing_since INTEGER, state TEXT,
    retrieved_at INTEGER, source_evidence_ref TEXT, normalization_version TEXT);
    CREATE TABLE inventory_import_runs (id TEXT, source_provider TEXT, status TEXT, started_at INTEGER, detail_json TEXT NOT NULL DEFAULT '{}');`);
  const record = listedFor("PIOTSA2000LB", { availability_checked_at: NOW - 8 * 24 * 60 * 60 * 1000 });
  db.prepare(
    "INSERT INTO inventory_records (gs_id, source_provider, source_id, qty_on_hand, approved_selling_price_cents, availability_checked_at, source_payload_hash, state) VALUES (?,?,?,?,?,?,?, 'listed')",
  ).run(record.gs_id, "petra", record.source_id, 1, record.approved_selling_price_cents, record.availability_checked_at, record.source_payload_hash);
  const { updates } = planStockRefresh(FEED.rows, [record], NOW);
  assert.equal(updates.length, 1);
  // A newer Petra file is fully imported before the planned SQL runs.
  db.prepare("INSERT INTO inventory_import_runs VALUES ('run_2', 'petra', 'completed', ?, ?)").run(
    NOW + 2000,
    JSON.stringify({ sourceCheckedAt: NOW + 1000 }),
  );
  const late = db.prepare(REFRESH_UPDATE_SQL).run(...refreshParams(updates[0], NOW, NOW + 3000));
  assert.equal(late.changes, 0);
  // Without that newer import, the same UPDATE applies.
  db.exec("DELETE FROM inventory_import_runs");
  const onTime = db.prepare(REFRESH_UPDATE_SQL).run(...refreshParams(updates[0], NOW, NOW + 3000));
  assert.equal(onTime.changes, 1);
  db.close();
});

test("a refresh that held everything still blocks an older file afterwards", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { readFileSync } = await import("node:fs");
  const { RECORD_REFRESH_RUN_SQL, refreshRunParams, LISTED_FOR_REFRESH_SQL } = await import(
    "../lib/inventory/petra-stock-refresh.ts"
  );
  const db = new DatabaseSync(":memory:");
  // The real tables, from the migration.
  db.exec(readFileSync(new URL("../migrations/0011_inventory_manager.sql", import.meta.url), "utf8"));
  const record = listedFor("PIOTSA2000LB", { availability_checked_at: NOW - 8 * 24 * 60 * 60 * 1000 });
  db.prepare(
    `INSERT INTO inventory_records (gs_id, source_provider, source_id, source_title, source_evidence_ref,
      source_payload_hash, source_license_attribution, retrieved_at, normalization_version, confidence,
      dealer_cost_cents, qty_on_hand, approved_selling_price_cents, availability_checked_at, state, state_changed_at)
     VALUES (?, 'petra', ?, 't', 'ev', ?, 'petra', 1, 'v', 'high', ?, 1, ?, ?, 'listed', 1)`,
  ).run(record.gs_id, record.source_id, record.source_payload_hash, record.dealer_cost_cents,
    record.approved_selling_price_cents, record.availability_checked_at);
  // A newer file was applied but held every item (say, a cost rise).
  db.prepare(RECORD_REFRESH_RUN_SQL).run(...refreshRunParams(NOW + 1000, NOW + 2000, 0, 1));
  const listed = loadListed(db.prepare(LISTED_FOR_REFRESH_SQL).all().map((r) => ({ ...r })));
  assert.equal(listed[0].newest_import_at, NOW + 1000);
  const older = planStockRefresh(FEED.rows, listed, NOW);
  assert.equal(older.updates.length, 0);
  assert.match(older.held[0].reason, /newer Petra file/);
  db.close();
});

test("holds an item whose Petra quantity is unreadable instead of marking it sold out", () => {
  const record = listedFor("PIOTSA2000LB");
  const rows = FEED.rows.map((r) =>
    r.sourceId === "PIOTSA2000LB" ? { ...r, qtyOnHand: 0, normalizationFlags: ["qty_unreadable"] } : r,
  );
  const { updates, held } = planStockRefresh(rows, [record], NOW);
  assert.equal(updates.length, 0);
  assert.match(held[0].reason, /quantity .* unreadable/);
});
