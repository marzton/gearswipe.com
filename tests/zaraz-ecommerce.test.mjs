import assert from "node:assert/strict";
import test from "node:test";

import { orderCompletedPayload, productAddedPayload, trackOrderCompleted } from "../lib/zaraz-ecommerce.ts";

test("Product Added carries the item and its dollar price", () => {
  assert.deepEqual(
    productAddedPayload({ productId: "inv_1", productName: "Pioneer TS-A2000LB", amountCents: 20000 }),
    { product_id: "inv_1", sku: "inv_1", name: "Pioneer TS-A2000LB", price: 200, quantity: 1, currency: "USD", value: 200 },
  );
});

test("Order Completed uses the order number and every cart item", () => {
  const payload = orderCompletedPayload({
    number: "GS-ABC12345",
    amountCents: 48000,
    productName: "2 items",
    items: [
      { productId: "inv_1", productName: "Sub 8", amountCents: 20000 },
      { productId: "inv_2", productName: "Sub 12", amountCents: 28000 },
    ],
  });
  assert.equal(payload.order_id, "GS-ABC12345");
  assert.equal(payload.total, 480);
  assert.equal(payload.currency, "USD");
  assert.deepEqual(payload.products.map((p) => [p.product_id, p.price]), [["inv_1", 200], ["inv_2", 280]]);
});

test("a single-item order without an items list still lists its product", () => {
  const payload = orderCompletedPayload({ number: "GS-1", amountCents: 20000, productId: "inv_1", productName: "Sub 8" });
  assert.deepEqual(payload.products, [{ product_id: "inv_1", sku: "inv_1", name: "Sub 8", price: 200, quantity: 1 }]);
});

test("test-mode orders and orders without a number are never counted as sales", () => {
  assert.equal(orderCompletedPayload({ number: "GS-1", testMode: true, amountCents: 20000, productName: "x" }), null);
  assert.equal(orderCompletedPayload({ number: null, amountCents: 20000, productName: "x" }), null);
});

test("no buyer details are sent", () => {
  const text = JSON.stringify(orderCompletedPayload({ number: "GS-1", amountCents: 1, productName: "x" }));
  for (const field of ["email", "phone", "address", "name\":\"Robert"]) assert.ok(!text.includes(field), field);
});

// --- trackOrderCompleted: status gate and once-only marker -------------


function fakeWindow() {
  const store = new Map();
  const sent = [];
  globalThis.window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    },
  };
  return {
    store,
    sent,
    loadZaraz() {
      globalThis.window.zaraz = { ecommerce: (event, params) => sent.push([event, params]) };
    },
  };
}

const paid = { number: "GS-LIVE0001", status: "paid", amountCents: 20000, productId: "inv_1", productName: "Sub 8" };
const fast = { waitMs: 20, stepMs: 5 };

test("no Zaraz yet: nothing is marked, and a later visit still sends the sale", async (t) => {
  t.after(() => delete globalThis.window);
  const w = fakeWindow();
  assert.equal(await trackOrderCompleted(paid, fast), false);
  assert.equal(w.store.size, 0);
  w.loadZaraz();
  assert.equal(await trackOrderCompleted(paid, fast), true);
  assert.deepEqual(w.sent.map(([event, p]) => [event, p.order_id]), [["Order Completed", "GS-LIVE0001"]]);
});

test("Zaraz that loads while waiting still gets the sale", async (t) => {
  t.after(() => delete globalThis.window);
  const w = fakeWindow();
  setTimeout(() => w.loadZaraz(), 10);
  assert.equal(await trackOrderCompleted(paid, { waitMs: 200, stepMs: 5 }), true);
  assert.equal(w.sent.length, 1);
});

test("a refresh after a sent sale does not count it twice", async (t) => {
  t.after(() => delete globalThis.window);
  const w = fakeWindow();
  w.loadZaraz();
  assert.equal(await trackOrderCompleted(paid, fast), true);
  assert.equal(await trackOrderCompleted(paid, fast), false);
  assert.equal(w.sent.length, 1);
});

test("unpaid, refunded and test orders send nothing and leave no marker", async (t) => {
  t.after(() => delete globalThis.window);
  const w = fakeWindow();
  w.loadZaraz();
  for (const status of ["pending", "expired", "cancelled", "refunded"]) {
    assert.equal(await trackOrderCompleted({ ...paid, status }, fast), false, status);
  }
  assert.equal(await trackOrderCompleted({ ...paid, testMode: true }, fast), false);
  assert.equal(w.sent.length, 0);
  assert.equal(w.store.size, 0);
});
