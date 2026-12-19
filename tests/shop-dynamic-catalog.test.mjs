import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  findShopProduct,
  listedRowToStoreProduct,
  loadListedInventoryProducts,
  loadShopProducts,
} from "../lib/shop-catalog.ts";
import { storeProducts } from "../lib/store-catalog.ts";

const migrations = ["0011_inventory_manager.sql", "0012_inventory_external_purchase_url.sql"].map(
  (name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"),
);

function createDb({ migrate = true } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  if (migrate) for (const sql of migrations) sqlite.exec(sql);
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
function insertRecord(sqlite, overrides = {}) {
  seq += 1;
  const row = {
    gs_id: `gs_test_${seq}`,
    source_provider: "petra",
    source_id: `SKU${seq}`,
    source_title: `Source title ${seq}`,
    source_evidence_ref: "feed:2026-12-10",
    source_payload_hash: "sha256:x",
    source_license_attribution: "Petra feed",
    retrieved_at: 1,
    normalization_version: "1",
    confidence: "high",
    dealer_cost_cents: 10000,
    map_cents: 20000,
    qty_on_hand: 5,
    availability_checked_at: 1,
    dropship_eligible: "confirmed",
    gs_title: `Listed product ${seq}`,
    gs_description: "Approved copy.",
    category: "Car audio",
    approved_selling_price_cents: 25000,
    state: "listed",
    state_changed_at: 1,
    external_purchase_url: "https://www.amazon.com/dp/B000000000",
    ...overrides,
  };
  const columns = Object.keys(row);
  sqlite
    .prepare(
      `INSERT INTO inventory_records (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    )
    .run(...columns.map((c) => row[c]));
  return row;
}

test("a fully listed record appears on /shop as an external product", async () => {
  const { sqlite, db } = createDb();
  const row = insertRecord(sqlite);
  const products = await loadShopProducts(db);
  assert.equal(products.length, storeProducts.length + 1);
  const listed = products.at(-1);
  assert.equal(listed.id, row.gs_id);
  assert.equal(listed.name, row.gs_title);
  assert.equal(listed.priceCents, 25000);
  assert.equal(listed.priceLabel, "$250.00");
  assert.equal(listed.actionType, "external");
  assert.equal(listed.actionLabel, "Buy on Amazon");
  assert.equal(listed.externalPurchaseUrl, "https://www.amazon.com/dp/B000000000");
});

test("records that fail any gate never reach /shop", async () => {
  const { sqlite, db } = createDb();
  for (const state of ["imported", "needs_review", "approved", "pushed_draft", "rejected"]) {
    insertRecord(sqlite, { state });
  }
  insertRecord(sqlite, { dropship_eligible: "unknown" });
  insertRecord(sqlite, { dropship_eligible: "no" });
  insertRecord(sqlite, { approved_selling_price_cents: null });
  insertRecord(sqlite, { qty_on_hand: 0 });
  insertRecord(sqlite, { approved_selling_price_cents: 19999 }); // below MAP
  assert.deepEqual(await loadListedInventoryProducts(db), []);
});

test("a listed record without a safe https URL cannot be bought", async () => {
  const { sqlite, db } = createDb();
  insertRecord(sqlite, { external_purchase_url: null });
  insertRecord(sqlite, { external_purchase_url: "http://www.amazon.com/dp/B0" });
  insertRecord(sqlite, { external_purchase_url: "javascript:alert(1)" });
  const listed = await loadListedInventoryProducts(db);
  assert.equal(listed.length, 3);
  for (const product of listed) assert.equal(product.externalPurchaseUrl, undefined);
});

test("a non-Amazon https URL gets a generic buy label", () => {
  const product = listedRowToStoreProduct({
    gs_id: "gs_x",
    gs_title: null,
    source_title: "Feed title",
    gs_description: null,
    category: null,
    approved_selling_price_cents: 130000,
    external_purchase_url: "https://shop.example/item",
  });
  assert.equal(product.name, "Feed title");
  assert.equal(product.category, "Catalog");
  assert.equal(product.actionLabel, "Buy");
  assert.equal(product.priceLabel, "$1,300.00");
});

test("an unmigrated or missing database falls back to the static catalog", async () => {
  const { db } = createDb({ migrate: false });
  assert.deepEqual(await loadShopProducts(db), storeProducts);
  assert.deepEqual(await loadShopProducts(undefined), storeProducts);
});

test("product pages resolve static and listed records, and nothing else", async () => {
  const { sqlite, db } = createDb();
  const listed = insertRecord(sqlite);
  const hidden = insertRecord(sqlite, { state: "approved" });
  assert.equal((await findShopProduct(db, "windows-11-pro-key"))?.id, "windows-11-pro-key");
  assert.equal(await findShopProduct(db, "custom-pc-build"), null);
  assert.equal((await findShopProduct(db, listed.gs_id))?.id, listed.gs_id);
  assert.equal(await findShopProduct(db, hidden.gs_id), null);
  assert.equal(await findShopProduct(db, "yubikey-5-nfc"), null);
});

test("sitemap lists every product /shop shows, including listed inventory", async () => {
  const { buildSitemapEntries, SITE_URL } = await import("../lib/sitemap-entries.ts");
  const { sqlite, db } = createDb();
  const listed = insertRecord(sqlite);
  insertRecord(sqlite, { state: "needs_review" }); // not public, must not be listed
  const urls = buildSitemapEntries(await loadShopProducts(db)).map((entry) => entry.url);

  assert.ok(urls.includes(`${SITE_URL}/shop`));
  assert.ok(urls.includes(`${SITE_URL}/shop/${listed.gs_id}`));
  for (const product of storeProducts) assert.ok(urls.includes(`${SITE_URL}/shop/${product.id}`));
  assert.equal(urls.filter((url) => url.includes("/shop/gs_test_")).length, 1);
  assert.equal(new Set(urls).size, urls.length);
});

test("sitemap falls back to the static catalog when D1 is unavailable", async () => {
  const { buildSitemapEntries, SITE_URL } = await import("../lib/sitemap-entries.ts");
  const urls = buildSitemapEntries(await loadShopProducts(undefined)).map((entry) => entry.url);
  assert.equal(
    urls.filter((url) => url.startsWith(`${SITE_URL}/shop/`)).length,
    storeProducts.length,
  );
});

test("sitemap lists a product id once and encodes it", async () => {
  const { buildSitemapEntries, SITE_URL } = await import("../lib/sitemap-entries.ts");
  const urls = buildSitemapEntries([{ id: "a b" }, { id: "a b" }, { id: "" }]).map((entry) => entry.url);
  assert.deepEqual(
    urls.filter((url) => url.startsWith(`${SITE_URL}/shop/`)),
    [`${SITE_URL}/shop/a%20b`],
  );
});
