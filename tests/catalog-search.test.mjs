import assert from "node:assert/strict";
import test from "node:test";

import { searchCatalog } from "../lib/catalog-search.ts";
import { storeProducts } from "../lib/store-catalog.ts";

test("empty query returns the full catalog", () => {
  const results = searchCatalog("");
  assert.equal(results.length, storeProducts.length);
  assert.deepEqual(
    results.map((r) => r.id),
    storeProducts.map((p) => p.id),
  );
});

test("whitespace-only query returns the full catalog", () => {
  assert.equal(searchCatalog("   ").length, storeProducts.length);
});

test("matches name case-insensitively", () => {
  const results = searchCatalog("WINDOWS");
  assert.deepEqual(
    results.map((r) => r.id),
    ["windows-11-pro-key"],
  );
});

test("matches id case-insensitively", () => {
  const results = searchCatalog("Antivirus-SUITE");
  assert.deepEqual(
    results.map((r) => r.id),
    ["antivirus-suite"],
  );
});

test("matches description substring", () => {
  const results = searchCatalog("activation");
  assert.deepEqual(
    results.map((r) => r.id),
    ["windows-11-pro-key"],
  );
});

test("no match returns an empty array", () => {
  assert.deepEqual(searchCatalog("no-such-product-zzz"), []);
});

test("results carry the search contract shape", () => {
  const [first] = searchCatalog("windows");
  assert.equal(first.id, "windows-11-pro-key");
  assert.equal(first.name, "Windows 11 Pro Key");
  assert.equal(first.priceCents, 549);
  assert.equal(first.url, "/shop");
  assert.equal(typeof first.description, "string");

  const [quote] = searchCatalog("custom pc");
  assert.equal(quote.id, "custom-pc-build");
  assert.equal(quote.priceCents, null);
});
