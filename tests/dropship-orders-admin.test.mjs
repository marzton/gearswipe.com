import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  cancelDropshipCheckout,
  cancelDropshipOrder,
  listDropshipOrders,
  markOrderedWithSupplier,
  markShipped,
} from "../lib/dropship-orders-admin.ts";

const migrations = [
  "0011_inventory_manager.sql",
  "0012_inventory_external_purchase_url.sql",
  "0013_dropship_orders.sql",
  "0014_dropship_order_notifications.sql",
  "0015_dropship_order_ops.sql",
  "0016_dropship_hold_owner.sql",
  "0017_dropship_order_tax.sql",
  "0018_dropship_checkout_groups.sql",
  "0019_dropship_refund_attempt.sql",
].map((name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"));

const NOW = Date.UTC(2026, 11, 15, 20, 0, 0);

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
function insertOrder(sqlite, overrides = {}) {
  seq += 1;
  const row = {
    id: `dso_test${String(seq).padStart(4, "0")}`,
    gs_id: "inv_1",
    source_provider: "petra",
    source_sku: "PIOSKU1",
    product_name: "Pioneer head unit",
    quantity: 1,
    amount_cents: 25000,
    currency: "usd",
    stripe_session_id: `cs_test_${seq}`,
    stripe_payment_intent: `pi_test_${seq}`,
    status: "paid",
    buyer_email: "buyer@example.com",
    buyer_name: "Pat Buyer",
    shipping_json: null,
    created_at: NOW - 60_000 + seq,
    updated_at: NOW - 60_000,
    paid_at: NOW - 50_000,
    ...overrides,
  };
  const columns = Object.keys(row);
  sqlite
    .prepare(
      `INSERT INTO gearswipe_dropship_orders (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    )
    .run(...Object.values(row));
  return row.id;
}

function getRow(sqlite, id) {
  return sqlite.prepare("SELECT * FROM gearswipe_dropship_orders WHERE id = ?").get(id);
}

function fakeStripe({ fail = false } = {}) {
  const calls = [];
  return {
    calls,
    checkout: { sessions: { create: async () => ({ id: "cs", url: "https://x" }) } },
    webhooks: { constructEventAsync: async () => ({}) },
    refunds: {
      async create(params, options) {
        calls.push({ params, options });
        if (fail) throw new Error("card_declined");
        return { id: "re_test_123", status: "succeeded" };
      },
    },
  };
}

test("list: newest first, status filter, limit clamp", async () => {
  const { sqlite, db } = createDb();
  const a = insertOrder(sqlite, { created_at: NOW - 3000 });
  const b = insertOrder(sqlite, { created_at: NOW - 1000, status: "shipped" });
  const c = insertOrder(sqlite, { created_at: NOW - 2000, status: "pending" });
  assert.deepEqual((await listDropshipOrders(db)).map((o) => o.id), [b, c, a]);
  assert.deepEqual((await listDropshipOrders(db, { status: "shipped" })).map((o) => o.id), [b]);
  assert.deepEqual(await listDropshipOrders(db, { status: "nonsense" }), []);
  assert.equal((await listDropshipOrders(db, { limit: 1 })).length, 1);
  assert.equal((await listDropshipOrders(db, { limit: 0 })).length, 1);
  assert.equal((await listDropshipOrders(db, { limit: 5000 })).length, 3);
});

test("ordered with supplier: only from paid", async () => {
  const { sqlite, db } = createDb();
  const id = insertOrder(sqlite);
  const result = await markOrderedWithSupplier(db, id, { supplierOrderRef: " PET-778 ", now: NOW });
  assert.equal(result.ok, true);
  assert.equal(result.order.status, "ordered_with_supplier");
  assert.equal(result.order.supplier_order_ref, "PET-778");
  assert.equal(result.order.ordered_at, NOW);

  const again = await markOrderedWithSupplier(db, id, { supplierOrderRef: "PET-999", now: NOW });
  assert.deepEqual([again.ok, again.code], [false, "invalid_transition"]);
  assert.equal(getRow(sqlite, id).supplier_order_ref, "PET-778");

  const pending = insertOrder(sqlite, { status: "pending" });
  assert.equal((await markOrderedWithSupplier(db, pending, { supplierOrderRef: "X1" })).code, "invalid_transition");
  assert.equal((await markOrderedWithSupplier(db, "dso_missing", { supplierOrderRef: "X1" })).code, "not_found");
});

test("ship: from paid or ordered, stores normalized carrier and tracking", async () => {
  const { sqlite, db } = createDb();
  const fromPaid = insertOrder(sqlite);
  const r1 = await markShipped(db, fromPaid, { carrier: "UPS", trackingNumber: "1Z999AA10123456784", now: NOW });
  assert.equal(r1.ok, true);
  assert.equal(r1.order.status, "shipped");
  assert.equal(r1.order.tracking_carrier, "ups");
  assert.equal(r1.order.tracking_ref, "1Z999AA10123456784");
  assert.equal(r1.order.shipped_at, NOW);

  const fromOrdered = insertOrder(sqlite, { status: "ordered_with_supplier" });
  const r2 = await markShipped(db, fromOrdered, { carrier: "FedEx", trackingNumber: "7712 3456 7890", now: NOW });
  assert.equal(r2.ok, true);
  assert.equal(r2.order.tracking_carrier, "fedex");
});

test("ship: refused for pending, refunded, cancelled, expired", async () => {
  const { sqlite, db } = createDb();
  for (const status of ["pending", "refunded", "cancelled", "expired"]) {
    const id = insertOrder(sqlite, { status });
    const result = await markShipped(db, id, { carrier: "usps", trackingNumber: "9400111899223", now: NOW });
    assert.deepEqual([result.ok, result.code], [false, "invalid_transition"], status);
    const row = getRow(sqlite, id);
    assert.equal(row.status, status);
    assert.equal(row.tracking_ref, null);
  }
});

test("ship: tracking correction keeps shipped_at", async () => {
  const { sqlite, db } = createDb();
  const id = insertOrder(sqlite);
  await markShipped(db, id, { carrier: "ups", trackingNumber: "1ZWRONG0001", now: NOW });
  const fixed = await markShipped(db, id, { carrier: "usps", trackingNumber: "9400111899223", now: NOW + 3_600_000 });
  assert.equal(fixed.ok, true);
  assert.equal(fixed.order.tracking_carrier, "usps");
  assert.equal(fixed.order.tracking_ref, "9400111899223");
  assert.equal(fixed.order.shipped_at, NOW);
  assert.equal(fixed.order.updated_at, NOW + 3_600_000);
});

test("input validation", async () => {
  const { sqlite, db } = createDb();
  const id = insertOrder(sqlite);
  const bad = async (promise) => assert.equal((await promise).code, "invalid_input");
  await bad(markOrderedWithSupplier(db, id, { supplierOrderRef: "   " }));
  await bad(markOrderedWithSupplier(db, id, { supplierOrderRef: "x".repeat(101) }));
  await bad(markOrderedWithSupplier(db, id, { supplierOrderRef: "ref\nnext" }));
  await bad(markShipped(db, id, { carrier: "", trackingNumber: "1Z999AA1" }));
  await bad(markShipped(db, id, { carrier: "ups", trackingNumber: "abc" }));
  await bad(markShipped(db, id, { carrier: "ups", trackingNumber: "1".repeat(41) }));
  await bad(markShipped(db, id, { carrier: "ups", trackingNumber: "1Z99<script>" }));
  await bad(cancelDropshipOrder(db, null, id, { refund: false, reason: "r".repeat(501) }));
  await bad(cancelDropshipOrder(db, null, id, { refund: "yes" }));
  assert.equal(getRow(sqlite, id).status, "paid");
});

test("cancel without refund: from paid or ordered, appends reason", async () => {
  const { sqlite, db } = createDb();
  const id = insertOrder(sqlite, { status: "ordered_with_supplier", operator_note: "earlier note" });
  const stripe = fakeStripe();
  const result = await cancelDropshipOrder(db, stripe, id, { refund: false, reason: "Petra out of stock", now: NOW });
  assert.equal(result.ok, true);
  assert.equal(result.order.status, "cancelled");
  assert.equal(result.order.cancelled_at, NOW);
  assert.match(result.order.operator_note, /^earlier note\n.*Cancelled: Petra out of stock$/);
  assert.equal(stripe.calls.length, 0);
});

test("cancel refused for shipped, refunded, pending, missing", async () => {
  const { sqlite, db } = createDb();
  const stripe = fakeStripe();
  for (const status of ["shipped", "refunded", "cancelled", "pending"]) {
    const id = insertOrder(sqlite, { status });
    for (const refund of [false, true]) {
      const result = await cancelDropshipOrder(db, stripe, id, { refund, now: NOW });
      assert.deepEqual([result.ok, result.code], [false, "invalid_transition"], `${status} refund=${refund}`);
    }
    assert.equal(getRow(sqlite, id).status, status);
  }
  assert.equal(stripe.calls.length, 0);
  assert.equal((await cancelDropshipOrder(db, stripe, "dso_nope", { refund: true })).code, "not_found");
});

test("cancel with refund: calls Stripe with payment intent and idempotency key, stores refund id", async () => {
  const { sqlite, db } = createDb();
  const id = insertOrder(sqlite, { stripe_payment_intent: "pi_test_abc" });
  const stripe = fakeStripe();
  const result = await cancelDropshipOrder(db, stripe, id, { refund: true, reason: "Buyer asked", now: NOW });
  assert.equal(result.ok, true);
  assert.equal(result.order.status, "refunded");
  assert.equal(result.order.stripe_refund_id, "re_test_123");
  assert.equal(result.order.cancelled_at, NOW);
  assert.match(result.order.operator_note, /Refunded: Buyer asked \(Stripe refund re_test_123\)/);
  assert.equal(stripe.calls.length, 1);
  assert.deepEqual(stripe.calls[0].params, {
    payment_intent: "pi_test_abc",
    metadata: { gearswipe_dropship_order_id: id },
  });
  assert.deepEqual(stripe.calls[0].options, { idempotencyKey: `refund-${id}` });
});

test("cancel with refund: ambiguous Stripe failure holds the order and never creates again", async () => {
  const { sqlite, db } = createDb();
  const id = insertOrder(sqlite);
  const before = getRow(sqlite, id);
  const stripe = fakeStripe({ fail: true });
  await assert.rejects(cancelDropshipOrder(db, stripe, id, { refund: true, now: NOW }), /card_declined/);
  assert.deepEqual({ ...getRow(sqlite, id) }, { ...before, refund_started_at: NOW, updated_at: NOW });
  const retry = await cancelDropshipOrder(db, stripe, id, { refund: true, now: NOW + 90_000_000 });
  assert.equal(retry.code, "refund_unconfirmed");
  assert.equal(stripe.calls.length, 1);
});

test("cancel with refund: no payment intent is refused without calling Stripe", async () => {
  const { sqlite, db } = createDb();
  const id = insertOrder(sqlite, { stripe_payment_intent: null });
  const stripe = fakeStripe();
  const result = await cancelDropshipOrder(db, stripe, id, { refund: true, now: NOW });
  assert.equal(result.code, "invalid_transition");
  assert.equal(stripe.calls.length, 0);
  assert.equal(getRow(sqlite, id).status, "paid");
});

test("ship: a changed tracking number lets the shipped email go again; the same one doesn't", async () => {
  const { sqlite, db } = createDb();
  const id = insertOrder(sqlite);
  await markShipped(db, id, { carrier: "ups", trackingNumber: "1Z999AA10123456784", now: NOW });
  sqlite.prepare("UPDATE gearswipe_dropship_orders SET buyer_shipped_notified_at = ? WHERE id = ?").run(NOW, id);
  await markShipped(db, id, { carrier: "ups", trackingNumber: "1Z999AA10123456784", now: NOW + 1 });
  assert.equal(getRow(sqlite, id).buyer_shipped_notified_at, NOW);
  await markShipped(db, id, { carrier: "fedex", trackingNumber: "123456789012", now: NOW + 2 });
  assert.equal(getRow(sqlite, id).buyer_shipped_notified_at, null);
});

test("refunding one item of a cart order refunds only its price and tax share", async () => {
  const { sqlite, db } = createDb();
  const lead = insertOrder(sqlite, { checkout_id: "dsc_c1", stripe_payment_intent: "pi_c1", tax_cents: 2000, total_cents: 27000 });
  insertOrder(sqlite, { checkout_id: "dsc_c1", stripe_session_id: null, stripe_payment_intent: "pi_c1", amount_cents: 30000, tax_cents: 2400, total_cents: 32400 });
  const stripe = fakeStripe();
  const result = await cancelDropshipOrder(db, stripe, lead, { refund: true, now: NOW });
  assert.equal(result.ok, true);
  assert.equal(stripe.calls.length, 1);
  assert.equal(stripe.calls[0].params.payment_intent, "pi_c1");
  assert.equal(stripe.calls[0].params.amount, 27000);
  assert.equal(stripe.calls[0].options.idempotencyKey, `refund-${lead}`);
});

test("a single-item order still refunds the whole payment, with no amount", async () => {
  const { sqlite, db } = createDb();
  const id = insertOrder(sqlite);
  const stripe = fakeStripe();
  await cancelDropshipOrder(db, stripe, id, { refund: true, now: NOW });
  assert.equal("amount" in stripe.calls[0].params, false);
});

test("cancelling a whole cart order refunds each open line and skips shipped ones", async () => {
  const { sqlite, db } = createDb();
  const lead = insertOrder(sqlite, { checkout_id: "dsc_c2", stripe_payment_intent: "pi_c2", total_cents: 27000, tax_cents: 2000 });
  const second = insertOrder(sqlite, { checkout_id: "dsc_c2", stripe_session_id: null, stripe_payment_intent: "pi_c2", amount_cents: 30000, total_cents: 32400, tax_cents: 2400 });
  const shipped = insertOrder(sqlite, { checkout_id: "dsc_c2", stripe_session_id: null, stripe_payment_intent: "pi_c2", status: "shipped" });
  const stripe = fakeStripe();
  const result = await cancelDropshipCheckout(db, stripe, second, { refund: true, now: NOW });
  assert.equal(result.ok, true);
  assert.deepEqual(result.orders.map((order) => order.id), [lead, second]);
  assert.deepEqual(result.skipped.map((order) => order.id), [shipped]);
  assert.deepEqual(stripe.calls.map((call) => call.params.amount), [27000, 32400]);
  assert.equal(getRow(sqlite, lead).status, "refunded");
  assert.equal(getRow(sqlite, second).status, "refunded");
  assert.equal(getRow(sqlite, shipped).status, "shipped");
});

test("pending refund holds fulfillment, stores its reference and only finalizes after retrieving success", async () => {
  const { sqlite, db } = createDb();
  const id = insertOrder(sqlite);
  const stripe = fakeStripe();
  const succeeded = stripe.refunds.create;
  stripe.refunds.create = async (...args) => ({ ...await succeeded(...args), status: "pending" });
  const retrieves = [];
  stripe.refunds.retrieve = async (id) => { retrieves.push(id); return { id, status: "succeeded" }; };
  const pending = await cancelDropshipOrder(db, stripe, id, { refund: true, now: NOW });
  assert.equal(pending.code, "refund_pending");
  assert.equal(getRow(sqlite, id).status, "paid");
  assert.equal(getRow(sqlite, id).stripe_refund_id, "re_test_123");
  assert.equal((await markShipped(db, id, { carrier: "ups", trackingNumber: "1Z999AA10123456784" })).ok, false);
  assert.equal((await markOrderedWithSupplier(db, id, { supplierOrderRef: "PO-123" })).ok, false);
  assert.equal((await cancelDropshipOrder(db, null, id, { refund: false })).ok, false);
  const completed = await cancelDropshipOrder(db, stripe, id, { refund: true, now: NOW + 1 });
  assert.equal(completed.order.status, "refunded");
  assert.deepEqual(retrieves, ["re_test_123"]);
  assert.equal(stripe.calls.length, 1);
});

test("failed or unknown refund does not finalize or create another refund on retry", async () => {
  const { sqlite, db } = createDb();
  const id = insertOrder(sqlite);
  const stripe = fakeStripe();
  const succeeded = stripe.refunds.create;
  stripe.refunds.create = async (...args) => ({ ...await succeeded(...args), status: "failed" });
  stripe.refunds.retrieve = async (id) => ({ id, status: "failed" });
  for (const now of [NOW, NOW + 90_000_000]) {
    const result = await cancelDropshipOrder(db, stripe, id, { refund: true, now });
    assert.equal(result.code, "refund_unconfirmed");
    assert.equal(getRow(sqlite, id).status, "paid");
  }
  assert.equal(stripe.calls.length, 1);
});

test("a group reports pending separately and returns only completed items for buyer notice", async () => {
  const { sqlite, db } = createDb();
  const a = insertOrder(sqlite, { checkout_id: "dsc_refund_pending", stripe_payment_intent: "pi_group", total_cents: 25000 });
  const b = insertOrder(sqlite, { checkout_id: "dsc_refund_pending", stripe_session_id: null, stripe_payment_intent: "pi_group", total_cents: 30000 });
  const stripe = fakeStripe();
  const succeeded = stripe.refunds.create;
  stripe.refunds.create = async (...args) => {
    const value = await succeeded(...args);
    return { id: args[0].amount === 25000 ? "re_first" : "re_second", status: args[0].amount === 25000 ? "pending" : value.status };
  };
  const result = await cancelDropshipCheckout(db, stripe, a, { refund: true, now: NOW });
  assert.equal(result.ok, true);
  assert.deepEqual(result.orders.map(({ id }) => id), [b]);
  assert.deepEqual(result.skipped.map(({ id }) => id), [a]);
  assert.equal(result.refundIssues[0].code, "refund_pending");
  assert.deepEqual(stripe.calls.map(({ params }) => params.amount), [25000, 30000]);
});

test("checking a refund without a stored reference never creates one", async () => {
  const { sqlite, db } = createDb();
  const id = insertOrder(sqlite);
  const stripe = fakeStripe();
  const result = await cancelDropshipOrder(db, stripe, id, { refund: true, checkOnly: true, now: NOW });
  assert.equal(result.code, "refund_unconfirmed");
  assert.equal(stripe.calls.length, 0);
  assert.equal(getRow(sqlite, id).refund_started_at, null);
});
