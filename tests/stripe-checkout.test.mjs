import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import Stripe from "stripe";

import {
  claimKeyForOrder,
  countAvailableKeys,
  createOrder,
  attachStripeSession,
  getLicenseKeyById,
  insertLicenseKeys,
} from "../lib/license-pool.ts";
import {
  assertTestModeSecretKey,
  buildCheckoutSessionParams,
  createCheckoutSessionForProduct,
  fulfillCheckoutSession,
  isStripeCheckoutProduct,
  StripeCheckoutError,
  verifyWebhookEvent,
} from "../lib/stripe-checkout.ts";
import { findStoreProduct } from "../lib/store-catalog.ts";

const migrationSql = readFileSync(
  new URL("../migrations/0010_stripe_checkout.sql", import.meta.url),
  "utf8",
);

/** Adapt node:sqlite to the D1-shaped handle lib/license-pool.ts expects. */
function createTestDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(migrationSql);
  return {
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
}

const WIN = "windows-11-pro-key";
const AV = "antivirus-suite";

test("only the two digital products are Stripe-checkout eligible", () => {
  assert.equal(isStripeCheckoutProduct(findStoreProduct(WIN)), true);
  assert.equal(isStripeCheckoutProduct(findStoreProduct(AV)), true);
  assert.equal(isStripeCheckoutProduct(findStoreProduct("yubikey-5-nfc")), false);
  assert.equal(isStripeCheckoutProduct(findStoreProduct("custom-pc-build")), false);
  assert.equal(isStripeCheckoutProduct(findStoreProduct("does-not-exist")), false);
  assert.equal(isStripeCheckoutProduct(null), false);
});

test("checkout session params use the catalog priceCents and order metadata", () => {
  const product = findStoreProduct(WIN);
  const params = buildCheckoutSessionParams({
    product,
    orderId: "order-1",
    origin: "https://gearswipe.example",
  });
  assert.equal(params.mode, "payment");
  assert.equal(params.line_items[0].price_data.unit_amount, 549);
  assert.equal(params.line_items[0].price_data.currency, "usd");
  assert.equal(params.metadata.gearswipe_order_id, "order-1");
  assert.equal(params.metadata.gearswipe_product_id, WIN);
  assert.match(params.success_url, /\{CHECKOUT_SESSION_ID\}$/);
  assert.ok(params.success_url.startsWith("https://gearswipe.example/store/checkout/success"));

  const avParams = buildCheckoutSessionParams({
    product: findStoreProduct(AV),
    orderId: "order-2",
    origin: "https://gearswipe.example",
  });
  assert.equal(avParams.line_items[0].price_data.unit_amount, 1499);
});

test("live Stripe keys are rejected; test keys pass", () => {
  assert.throws(
    () => assertTestModeSecretKey("sk_live_123"),
    (error) => error instanceof StripeCheckoutError && error.code === "live_key_rejected",
  );
  assert.doesNotThrow(() => assertTestModeSecretKey("sk_test_123"));
  assert.doesNotThrow(() => assertTestModeSecretKey("rk_test_123"));
});

test("key insert dedupes and counts availability per product", async () => {
  const db = createTestDb();
  const first = await insertLicenseKeys(db, WIN, ["KEY-A", "KEY-B", "KEY-A"]);
  assert.deepEqual(first, { inserted: 2, skipped: 1 });
  assert.equal(await countAvailableKeys(db, WIN), 2);
  assert.equal(await countAvailableKeys(db, AV), 0);
});

test("claim is atomic: one key can only ever be claimed once", async () => {
  const db = createTestDb();
  await insertLicenseKeys(db, WIN, ["ONLY-KEY"]);
  const orderA = await createOrder(db, { productId: WIN, amountCents: 549 });
  const orderB = await createOrder(db, { productId: WIN, amountCents: 549 });

  const [claimA, claimB] = await Promise.all([
    claimKeyForOrder(db, orderA.id, WIN),
    claimKeyForOrder(db, orderB.id, WIN),
  ]);

  const winners = [claimA, claimB].filter(Boolean);
  assert.equal(winners.length, 1);
  assert.equal(winners[0].key_value, "ONLY-KEY");
  assert.equal(winners[0].status, "sold");
  assert.equal(await countAvailableKeys(db, WIN), 0);

  // A later claim against the empty pool also returns null.
  const orderC = await createOrder(db, { productId: WIN, amountCents: 549 });
  assert.equal(await claimKeyForOrder(db, orderC.id, WIN), null);
});

test("sold-out products never reach Stripe", async () => {
  const db = createTestDb();
  let stripeCalled = false;
  const fakeStripe = {
    checkout: {
      sessions: {
        create: async () => {
          stripeCalled = true;
          return { id: "cs_test_x", url: "https://checkout.stripe.com/x" };
        },
      },
    },
  };

  await assert.rejects(
    () =>
      createCheckoutSessionForProduct({
        db,
        stripe: fakeStripe,
        productId: WIN,
        origin: "https://gearswipe.example",
      }),
    (error) => error instanceof StripeCheckoutError && error.code === "sold_out",
  );
  assert.equal(stripeCalled, false);

  await assert.rejects(
    () =>
      createCheckoutSessionForProduct({
        db,
        stripe: fakeStripe,
        productId: "yubikey-5-nfc",
        origin: "https://gearswipe.example",
      }),
    (error) => error instanceof StripeCheckoutError && error.code === "product_not_eligible",
  );
  assert.equal(stripeCalled, false);
});

test("checkout creation persists a pending order bound to the session", async () => {
  const db = createTestDb();
  await insertLicenseKeys(db, AV, ["AV-KEY-1"]);
  const fakeStripe = {
    checkout: {
      sessions: {
        create: async (params) => {
          assert.equal(params.metadata.gearswipe_product_id, AV);
          return { id: "cs_test_123", url: "https://checkout.stripe.com/pay/cs_test_123" };
        },
      },
    },
  };

  const result = await createCheckoutSessionForProduct({
    db,
    stripe: fakeStripe,
    productId: AV,
    origin: "https://gearswipe.example",
  });

  assert.equal(result.url, "https://checkout.stripe.com/pay/cs_test_123");
  assert.equal(result.order.stripe_session_id, "cs_test_123");
  assert.equal(result.order.amount_cents, 1499);
  assert.equal(result.order.status, "pending");
  // Starting checkout does not consume the key; payment does.
  assert.equal(await countAvailableKeys(db, AV), 1);
});

test("fulfillment delivers one key and duplicate webhooks stay idempotent", async () => {
  const db = createTestDb();
  await insertLicenseKeys(db, WIN, ["DELIVER-ME", "SPARE"]);
  const order = await createOrder(db, { productId: WIN, amountCents: 549 });
  await attachStripeSession(db, order.id, "cs_test_fulfill");

  const session = {
    id: "cs_test_fulfill",
    customer_details: { email: "buyer@example.com" },
  };

  const first = await fulfillCheckoutSession(db, session);
  assert.equal(first.status, "fulfilled");
  assert.equal(first.keyValue, "DELIVER-ME");

  const duplicate = await fulfillCheckoutSession(db, session);
  assert.equal(duplicate.status, "fulfilled");
  assert.equal(duplicate.keyValue, "DELIVER-ME");

  // Exactly one key was consumed across both deliveries.
  assert.equal(await countAvailableKeys(db, WIN), 1);
  const delivered = await getLicenseKeyById(db, first.order.key_id);
  assert.equal(delivered.order_id, order.id);
});

test("fulfillment with an empty pool marks the order fulfillment_failed", async () => {
  const db = createTestDb();
  const order = await createOrder(db, { productId: WIN, amountCents: 549 });
  await attachStripeSession(db, order.id, "cs_test_empty");

  const result = await fulfillCheckoutSession(db, { id: "cs_test_empty" });
  assert.equal(result.status, "fulfillment_failed");
  assert.equal(result.order.status, "fulfillment_failed");
});

test("fulfillment for an unknown session is reported, not invented", async () => {
  const db = createTestDb();
  const result = await fulfillCheckoutSession(db, { id: "cs_test_missing" });
  assert.deepEqual(result, { status: "order_not_found" });
});

test("webhook signatures verify with the real Stripe scheme and reject tampering", () => {
  const stripe = new Stripe("sk_test_dummy");
  const secret = "whsec_test_dummy_secret";
  const payload = JSON.stringify({
    id: "evt_test_1",
    object: "event",
    type: "checkout.session.completed",
    data: { object: { id: "cs_test_fulfill" } },
  });

  const header = stripe.webhooks.generateTestHeaderString({ payload, secret });
  const event = verifyWebhookEvent(stripe, payload, header, secret);
  assert.equal(event.type, "checkout.session.completed");
  assert.equal(event.data.object.id, "cs_test_fulfill");

  assert.throws(() => verifyWebhookEvent(stripe, `${payload} `, header, secret));
  assert.throws(() => verifyWebhookEvent(stripe, payload, header, "whsec_test_wrong"));
});
