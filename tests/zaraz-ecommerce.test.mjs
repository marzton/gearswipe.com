import assert from "node:assert/strict";
import test from "node:test";

import { orderCompletedPayload, productAddedPayload } from "../lib/zaraz-ecommerce.ts";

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
