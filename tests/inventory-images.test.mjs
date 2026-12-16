import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  inventoryImageKey,
  inventoryImagePath,
  loadInventoryImage,
  MAX_IMAGE_BYTES,
} from "../lib/inventory-images.ts";
import { listedRowToStoreProduct } from "../lib/shop-catalog.ts";

const migrations = ["0011_inventory_manager.sql", "0012_inventory_external_purchase_url.sql"].map(
  (name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"),
);
const PETRA_IMAGE = "http://petraimages.com.s3.amazonaws.com/600x600/PIODMHWT5000NEX.jpg";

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
        async first() {
          return sqlite.prepare(sql).get(...params) ?? null;
        },
        async all() {
          return { results: sqlite.prepare(sql).all(...params) };
        },
        async run() {
          return { meta: { changes: Number(sqlite.prepare(sql).run(...params).changes) } };
        },
      };
      return statement;
    },
  };
  return { sqlite, db };
}

function insert(sqlite, gsId, overrides = {}) {
  const row = {
    gs_id: gsId,
    source_provider: "petra",
    source_id: gsId.toUpperCase(),
    source_title: "Title",
    source_url: PETRA_IMAGE,
    source_evidence_ref: "feed",
    source_payload_hash: "sha256:x",
    source_license_attribution: "Petra",
    retrieved_at: 1,
    normalization_version: "1",
    confidence: "high",
    dealer_cost_cents: 100,
    qty_on_hand: 3,
    availability_checked_at: 1,
    dropship_eligible: "confirmed",
    approved_selling_price_cents: 500,
    state: "listed",
    state_changed_at: 1,
    ...overrides,
  };
  const cols = Object.keys(row);
  sqlite
    .prepare(`INSERT INTO inventory_records (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`)
    .run(...cols.map((c) => row[c]));
}

function memoryBucket() {
  const store = new Map();
  return {
    store,
    async get(key) {
      return store.get(key) ?? null;
    },
    async put(key, value, options) {
      store.set(key, { body: value, httpMetadata: options?.httpMetadata });
    },
  };
}

function imageFetch(calls, { type = "image/jpeg", bytes = 10, status = 200 } = {}) {
  return async (url) => {
    calls.push(url);
    return new Response(new Uint8Array(bytes), { status, headers: { "content-type": type } });
  };
}

test("first request copies a listed record's image into R2; later requests read R2", async () => {
  const { sqlite, db } = createDb();
  insert(sqlite, "inv_a");
  const bucket = memoryBucket();
  const calls = [];
  const first = await loadInventoryImage({ db, bucket, gsId: "inv_a", fetchImpl: imageFetch(calls) });
  assert.equal(first.ok, true);
  assert.equal(first.cached, false);
  assert.deepEqual(calls, [PETRA_IMAGE]);
  assert.ok(bucket.store.has(inventoryImageKey("inv_a")));

  const second = await loadInventoryImage({ db, bucket, gsId: "inv_a", fetchImpl: imageFetch(calls) });
  assert.equal(second.ok, true);
  assert.equal(second.cached, true);
  assert.equal(calls.length, 1);
});

test("records that are not listed, or fail a gate, are never fetched", async () => {
  const { sqlite, db } = createDb();
  insert(sqlite, "inv_imported", { state: "imported" });
  insert(sqlite, "inv_nostock", { qty_on_hand: 0 });
  insert(sqlite, "inv_unconfirmed", { dropship_eligible: "unknown" });
  const bucket = memoryBucket();
  const calls = [];
  for (const id of ["inv_imported", "inv_nostock", "inv_unconfirmed", "inv_missing"]) {
    const result = await loadInventoryImage({ db, bucket, gsId: id, fetchImpl: imageFetch(calls) });
    assert.equal(result.ok, false, id);
    assert.equal(result.status, 404, id);
  }
  assert.equal(calls.length, 0);
  assert.equal(bucket.store.size, 0);
});

test("only allowlisted supplier image hosts are fetched", async () => {
  const { sqlite, db } = createDb();
  insert(sqlite, "inv_other", { source_url: "http://evil.example/x.jpg" });
  const calls = [];
  const result = await loadInventoryImage({ db, bucket: memoryBucket(), gsId: "inv_other", fetchImpl: imageFetch(calls) });
  assert.equal(result.ok, false);
  assert.equal(calls.length, 0);
});

test("non-image, failed, or oversized responses are not stored", async () => {
  const { sqlite, db } = createDb();
  insert(sqlite, "inv_b");
  for (const opts of [{ type: "text/html" }, { status: 404 }, { bytes: MAX_IMAGE_BYTES + 1 }, { bytes: 0 }]) {
    const bucket = memoryBucket();
    const result = await loadInventoryImage({ db, bucket, gsId: "inv_b", fetchImpl: imageFetch([], opts) });
    assert.equal(result.ok, false, JSON.stringify(opts));
    assert.equal(bucket.store.size, 0);
  }
});

test("bad ids and a missing database fail closed", async () => {
  const { db } = createDb();
  assert.equal((await loadInventoryImage({ db, bucket: memoryBucket(), gsId: "../x" })).status, 400);
  assert.equal((await loadInventoryImage({ db: undefined, bucket: memoryBucket(), gsId: "inv_a" })).status, 503);
});

test("without a bucket a listed image passes through from the supplier, uncached", async () => {
  const { sqlite, db } = createDb();
  insert(sqlite, "inv_a");
  const calls = [];
  const first = await loadInventoryImage({ db, bucket: undefined, gsId: "inv_a", fetchImpl: imageFetch(calls) });
  assert.equal(first.ok, true);
  assert.equal(first.cached, false);
  const second = await loadInventoryImage({ db, bucket: undefined, gsId: "inv_a", fetchImpl: imageFetch(calls) });
  assert.equal(second.ok, true);
  assert.equal(calls.length, 2);
  // Unlisted records still never reach the supplier.
  assert.equal((await loadInventoryImage({ db, bucket: undefined, gsId: "inv_missing", fetchImpl: imageFetch(calls) })).status, 404);
  assert.equal(calls.length, 2);
});

test("listed products point at the GearSwipe image route only for allowlisted sources", () => {
  const base = {
    gs_id: "inv_c",
    gs_title: "T",
    source_title: "T",
    gs_description: null,
    category: null,
    approved_selling_price_cents: 100,
    external_purchase_url: null,
  };
  assert.equal(listedRowToStoreProduct({ ...base, source_url: PETRA_IMAGE }).imageUrl, inventoryImagePath("inv_c", PETRA_IMAGE));
  assert.equal(inventoryImagePath("inv_c", PETRA_IMAGE), "/api/store/image?id=inv_c");
  assert.equal(listedRowToStoreProduct({ ...base, source_url: "https://other.example/a.jpg" }).imageUrl, undefined);
  assert.equal(listedRowToStoreProduct({ ...base, source_url: null }).imageUrl, undefined);
});
