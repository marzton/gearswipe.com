import assert from "node:assert/strict";
import test from "node:test";

// A minimal browser for lib/cart.ts: localStorage plus events.
const store = new Map();
globalThis.window = {
  localStorage: {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
  },
  dispatchEvent: () => true,
};
globalThis.CustomEvent ??= class CustomEvent extends Event {};

const {
  addDropshipToCart,
  addToCart,
  CART_STORAGE_KEY,
  readCart,
  removeFromCart,
  setCartQuantity,
  summarizeCart,
} = await import("../lib/cart.ts");

test("a gear item goes in the cart once, at one unit, with its display price", () => {
  store.clear();
  assert.equal(addDropshipToCart({ productId: "inv_1", name: "Pioneer head unit", priceCents: 49900 }), "added");
  assert.equal(addDropshipToCart({ productId: "inv_1", name: "Pioneer head unit", priceCents: 49900 }), "already");
  setCartQuantity("inv_1", 5);
  const [entry] = readCart();
  assert.equal(entry.quantity, 1);
  const summary = summarizeCart(readCart());
  assert.equal(summary.dropshipLineCount, 1);
  assert.equal(summary.lines[0].actionType, "dropship");
  assert.equal(summary.lines[0].name, "Pioneer head unit");
  assert.equal(summary.lines[0].priceLabel, "$499.00");
  removeFromCart("inv_1");
  assert.deepEqual(readCart(), []);
});

test("gear and digital items share the cart without mixing", () => {
  store.clear();
  addToCart("windows-11-pro-key", 2);
  addDropshipToCart({ productId: "inv_2", name: "Speaker", priceCents: 12900 });
  const summary = summarizeCart(readCart());
  assert.equal(summary.lines.length, 2);
  assert.equal(summary.lines.find((line) => line.productId === "windows-11-pro-key").quantity, 2);
  assert.equal(summary.dropshipLineCount, 1);
});

test("a hand-edited gear entry can't raise its quantity or carry a bad price", () => {
  store.clear();
  store.set(
    CART_STORAGE_KEY,
    JSON.stringify([{ productId: "inv_3", quantity: 40, kind: "dropship", name: "  ", priceSnapshotCents: -5 }]),
  );
  const [entry] = readCart();
  assert.equal(entry.quantity, 1);
  assert.equal(entry.priceSnapshotCents, undefined);
  assert.equal(entry.name, "inv_3");
  assert.equal(summarizeCart(readCart()).lines[0].priceLabel, "Price at checkout");
});
