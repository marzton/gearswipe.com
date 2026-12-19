import assert from "node:assert/strict";
import test from "node:test";

import { isKeyDeliveryProduct, isPubliclyVisible } from "../lib/key-product-visibility.ts";
import { storeProducts } from "../lib/store-catalog.ts";

const dropship = { id: "inv_7389920562ea91b0b221d136", actionType: "dropship" };

test("the two license-key products are key-delivery products", () => {
  for (const id of ["windows-11-pro-key", "antivirus-suite"]) {
    const product = storeProducts.find((p) => p.id === id);
    assert.ok(product, id);
    assert.equal(isKeyDeliveryProduct(product), true, id);
  }
  assert.equal(isKeyDeliveryProduct(dropship), false);
});

test("a key product is public only while a key is in stock", () => {
  const key = { id: "windows-11-pro-key", actionType: "buy" };
  assert.equal(isPubliclyVisible(key, "InStock"), true);
  assert.equal(isPubliclyVisible(key, "OutOfStock"), false);
  assert.equal(isPubliclyVisible(key, null), false);
});

test("dropship products are always public, whatever the key pool says", () => {
  assert.equal(isPubliclyVisible(dropship, null), true);
  assert.equal(isPubliclyVisible(dropship, "OutOfStock"), true);
});
