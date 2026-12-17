import assert from "node:assert/strict";
import test from "node:test";

import { searchCatalog } from "../lib/catalog-search.ts";
import { summarizeCart } from "../lib/cart.ts";
import {
  findStoreProduct,
  storeProducts,
  unlistedStoreProducts,
} from "../lib/store-catalog.ts";

// Hidden at Robert's direction (Dec 15, 2026): no stock source behind them.
const UNLISTED_IDS = ["yubikey-5-nfc", "ssd-ram-kit", "meta-glasses"];

test("unlisted items are kept as data but are not in the public catalog", () => {
  assert.deepEqual(
    unlistedStoreProducts.map((p) => p.id),
    UNLISTED_IDS,
  );
  for (const id of UNLISTED_IDS) {
    assert.ok(!storeProducts.some((p) => p.id === id), id);
  }
});

test("unlisted items cannot be found, searched, or carted", () => {
  for (const id of UNLISTED_IDS) {
    assert.equal(findStoreProduct(id), null, id);
    assert.deepEqual(searchCatalog(id), [], id);
  }
  const summary = summarizeCart(UNLISTED_IDS.map((productId) => ({ productId, quantity: 1 })));
  assert.equal(summary.lines.length, 0);
});
