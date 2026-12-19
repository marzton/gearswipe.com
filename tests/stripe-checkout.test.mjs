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
  getOrderById,
  getOrderByStripeSessionId,
  insertLicenseKeys,
  markOrderExpired,
} from "../lib/license-pool.ts";
import {
  assertTestModeSecretKey,
  buildCheckoutSessionParams,
  createCheckoutSessionForProduct,
  createStripeClient,
  expireOrderForUnpaidSession,
  fulfillCheckoutSession,
  isStripeCheckoutProduct,
  isStripeLiveModeEnabled,
  StripeCheckoutError,
  verifyWebhookEvent,
  verifyStripeWebhookSignature,
  isLiveSecretKey,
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
  // Card statements read "GOLDSHORE* GEARSWIPE" with the shared account prefix.
  assert.equal(params.payment_intent_data.statement_descriptor_suffix, "GEARSWIPE");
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

test("live keys pass only when live mode is switched on", () => {
  assert.doesNotThrow(() => assertTestModeSecretKey("sk_live_123", { allowLive: true }));
  assert.doesNotThrow(() => assertTestModeSecretKey("rk_live_123", { allowLive: true }));
  assert.doesNotThrow(() => assertTestModeSecretKey("sk_test_123", { allowLive: true }));
  assert.throws(() => assertTestModeSecretKey("sk_live_123", { allowLive: false }));
  assert.throws(() => assertTestModeSecretKey("pk_live_123", { allowLive: true }));
  const previous = process.env.STRIPE_LIVE_MODE;
  try {
    process.env.STRIPE_LIVE_MODE = "true";
    assert.equal(isStripeLiveModeEnabled(), false);
    process.env.STRIPE_LIVE_MODE = "1";
    assert.equal(isStripeLiveModeEnabled(), true);
    delete process.env.STRIPE_LIVE_MODE;
    assert.equal(isStripeLiveModeEnabled(), false);
  } finally {
    if (previous === undefined) delete process.env.STRIPE_LIVE_MODE;
    else process.env.STRIPE_LIVE_MODE = previous;
  }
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
    (error) =>
      error instanceof StripeCheckoutError &&
      (error.code === "product_not_eligible" || error.code === "unknown_product"),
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
    payment_status: "paid",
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

  const result = await fulfillCheckoutSession(db, {
    id: "cs_test_empty",
    payment_status: "paid",
  });
  assert.equal(result.status, "fulfillment_failed");
  assert.equal(result.order.status, "fulfillment_failed");
});

test("fulfillment for an unknown session is reported, not invented", async () => {
  const db = createTestDb();
  const result = await fulfillCheckoutSession(db, { id: "cs_test_missing" });
  assert.deepEqual(result, { status: "order_not_found" });
});

test("webhook signatures verify with the real Stripe scheme and reject tampering", async () => {
  const signer = new Stripe("sk_test_dummy");
  // The production client: Fetch HTTP client + SubtleCrypto provider,
  // verified through constructEventAsync exactly as the Edge route does.
  const client = createStripeClient({ STRIPE_SECRET_KEY: "sk_test_dummy" });
  const secret = "whsec_test_dummy_secret";
  const payload = JSON.stringify({
    id: "evt_test_1",
    object: "event",
    type: "checkout.session.completed",
    data: { object: { id: "cs_test_fulfill" } },
  });

  const header = signer.webhooks.generateTestHeaderString({ payload, secret });
  const event = await verifyWebhookEvent(client, payload, header, secret);
  assert.equal(event.type, "checkout.session.completed");
  assert.equal(event.data.object.id, "cs_test_fulfill");

  await assert.rejects(() => verifyWebhookEvent(client, `${payload} `, header, secret));
  await assert.rejects(() => verifyWebhookEvent(client, payload, header, "whsec_test_wrong"));
});

test("the webhook verifies signatures without any API key, so live mode being off can't break it", async () => {
  const signer = new Stripe("sk_test_dummy");
  const secret = "whsec_live_style_secret";
  const payload = JSON.stringify({ id: "evt_1", object: "event", type: "charge.dispute.created", livemode: true, data: { object: { id: "dp_1" } } });
  const header = signer.webhooks.generateTestHeaderString({ payload, secret });
  const event = await verifyStripeWebhookSignature(payload, header, secret);
  assert.equal(event.type, "charge.dispute.created");
  await assert.rejects(() => verifyStripeWebhookSignature(`${payload} `, header, secret));
  await assert.rejects(() => verifyStripeWebhookSignature(payload, header, "whsec_wrong"));
});

test("live keys are recognised by prefix only", () => {
  assert.equal(isLiveSecretKey("sk_live_abc"), true);
  assert.equal(isLiveSecretKey("rk_live_abc"), true);
  assert.equal(isLiveSecretKey("sk_test_abc"), false);
  assert.equal(isLiveSecretKey(undefined), false);
});

test("claim is idempotent per order: repeat and concurrent claims return the same key", async () => {
  const db = createTestDb();
  await insertLicenseKeys(db, WIN, ["FIRST-KEY", "SECOND-KEY"]);
  const order = await createOrder(db, { productId: WIN, amountCents: 549 });

  const [claimA, claimB] = await Promise.all([
    claimKeyForOrder(db, order.id, WIN),
    claimKeyForOrder(db, order.id, WIN),
  ]);
  assert.ok(claimA);
  assert.equal(claimB.id, claimA.id);
  assert.equal(claimA.key_value, "FIRST-KEY");

  // A later retry returns the existing allocation, not a second key.
  const retry = await claimKeyForOrder(db, order.id, WIN);
  assert.equal(retry.id, claimA.id);
  assert.equal(await countAvailableKeys(db, WIN), 1);
});

test("concurrent duplicate fulfillments deliver exactly one key", async () => {
  const db = createTestDb();
  await insertLicenseKeys(db, WIN, ["ONLY-DELIVERED", "SPARE"]);
  const order = await createOrder(db, { productId: WIN, amountCents: 549 });
  await attachStripeSession(db, order.id, "cs_test_race");

  const session = { id: "cs_test_race", payment_status: "paid" };
  const [first, second] = await Promise.all([
    fulfillCheckoutSession(db, session),
    fulfillCheckoutSession(db, session),
  ]);

  assert.equal(first.status, "fulfilled");
  assert.equal(second.status, "fulfilled");
  assert.equal(first.keyValue, "ONLY-DELIVERED");
  assert.equal(second.keyValue, "ONLY-DELIVERED");
  assert.equal(await countAvailableKeys(db, WIN), 1);
});

test("checkout creation reserves the last key: a concurrent checkout is sold out", async () => {
  const db = createTestDb();
  await insertLicenseKeys(db, WIN, ["LAST-KEY"]);
  let sessionsCreated = 0;
  const fakeStripe = {
    checkout: {
      sessions: {
        create: async () => {
          sessionsCreated += 1;
          return {
            id: `cs_test_res_${sessionsCreated}`,
            url: `https://checkout.stripe.com/pay/${sessionsCreated}`,
          };
        },
      },
    },
  };

  const results = await Promise.allSettled([
    createCheckoutSessionForProduct({
      db,
      stripe: fakeStripe,
      productId: WIN,
      origin: "https://gearswipe.example",
    }),
    createCheckoutSessionForProduct({
      db,
      stripe: fakeStripe,
      productId: WIN,
      origin: "https://gearswipe.example",
    }),
  ]);

  const succeeded = results.filter((r) => r.status === "fulfilled");
  const rejected = results.filter((r) => r.status === "rejected");
  assert.equal(succeeded.length, 1);
  assert.equal(rejected.length, 1);
  assert.ok(rejected[0].reason instanceof StripeCheckoutError);
  assert.equal(rejected[0].reason.code, "sold_out");
  // The loser never reached Stripe, so it can never pay for nothing.
  assert.equal(sessionsCreated, 1);
});

test("an abandoned reservation releases its key when the order expires or ages out", async () => {
  const db = createTestDb();
  await insertLicenseKeys(db, WIN, ["HELD-KEY"]);
  let sequence = 0;
  const fakeStripe = {
    checkout: {
      sessions: {
        create: async () => {
          sequence += 1;
          return {
            id: `cs_test_abandon_${sequence}`,
            url: `https://checkout.stripe.com/pay/${sequence}`,
          };
        },
      },
    },
  };
  const start = () =>
    createCheckoutSessionForProduct({
      db,
      stripe: fakeStripe,
      productId: WIN,
      origin: "https://gearswipe.example",
    });

  const first = await start();
  await assert.rejects(start, (error) => error.code === "sold_out");

  // Explicit expiry (session expired / async payment failed) frees the key.
  await markOrderExpired(db, first.order.id);
  const second = await start();
  assert.ok(second.sessionId);

  // So does aging past the reservation window with no payment.
  await db
    .prepare("UPDATE gearswipe_orders SET created_at = '2000-01-01 00:00:00' WHERE id = ?")
    .bind(second.order.id)
    .run();
  const third = await start();
  assert.ok(third.sessionId);
});

test("a failed session bind expires the Stripe session instead of orphaning payment", async () => {
  const inner = createTestDb();
  await insertLicenseKeys(inner, WIN, ["BIND-KEY"]);
  // A D1-shaped wrapper whose session-bind UPDATE reports zero changes,
  // simulating the lost write the review flagged.
  const db = {
    prepare(sql) {
      if (sql.includes("SET stripe_session_id")) {
        const statement = {
          bind() {
            return statement;
          },
          async run() {
            return { meta: { changes: 0 } };
          },
          async first() {
            return null;
          },
          async all() {
            return { results: [] };
          },
        };
        return statement;
      }
      return inner.prepare(sql);
    },
  };
  let expiredSessionId = null;
  const fakeStripe = {
    checkout: {
      sessions: {
        create: async () => ({ id: "cs_test_orphan", url: "https://checkout.stripe.com/pay/orphan" }),
        expire: async (id) => {
          expiredSessionId = id;
        },
      },
    },
  };

  await assert.rejects(() =>
    createCheckoutSessionForProduct({
      db,
      stripe: fakeStripe,
      productId: WIN,
      origin: "https://gearswipe.example",
    }),
  );
  assert.equal(expiredSessionId, "cs_test_orphan");

  // The reservation was released too: a healthy checkout can proceed.
  const recovered = await createCheckoutSessionForProduct({
    db: inner,
    stripe: {
      checkout: {
        sessions: {
          create: async () => ({ id: "cs_test_ok", url: "https://checkout.stripe.com/pay/ok" }),
        },
      },
    },
    productId: WIN,
    origin: "https://gearswipe.example",
  });
  assert.equal(recovered.sessionId, "cs_test_ok");
});

test("fulfillment waits for payment: unpaid sessions deliver nothing, async success delivers", async () => {
  const db = createTestDb();
  await insertLicenseKeys(db, WIN, ["ASYNC-KEY"]);
  const order = await createOrder(db, { productId: WIN, amountCents: 549 });
  await attachStripeSession(db, order.id, "cs_test_async");

  const unpaid = await fulfillCheckoutSession(db, {
    id: "cs_test_async",
    payment_status: "unpaid",
    customer_details: { email: "buyer@example.com" },
  });
  assert.equal(unpaid.status, "awaiting_payment");
  assert.equal((await getOrderById(db, order.id)).status, "pending");
  assert.equal(await countAvailableKeys(db, WIN), 1);

  const paid = await fulfillCheckoutSession(db, {
    id: "cs_test_async",
    payment_status: "paid",
    customer_details: { email: "buyer@example.com" },
  });
  assert.equal(paid.status, "fulfilled");
  assert.equal(paid.keyValue, "ASYNC-KEY");
  assert.equal((await getOrderById(db, order.id)).status, "fulfilled");
});

test("fulfillment reconciles an unbound session through its order metadata", async () => {
  const db = createTestDb();
  await insertLicenseKeys(db, WIN, ["META-KEY"]);
  // Order exists but the session bind was lost (no attach call).
  const order = await createOrder(db, { productId: WIN, amountCents: 549 });

  const result = await fulfillCheckoutSession(db, {
    id: "cs_test_unbound",
    payment_status: "paid",
    metadata: { gearswipe_order_id: order.id },
  });
  assert.equal(result.status, "fulfilled");
  assert.equal(result.keyValue, "META-KEY");

  // The session is bound now, so later deliveries resolve directly.
  const bound = await getOrderByStripeSessionId(db, "cs_test_unbound");
  assert.equal(bound.id, order.id);
  assert.equal(bound.status, "fulfilled");
});

test("an unpaid session end releases the reservation for the next buyer", async () => {
  const db = createTestDb();
  await insertLicenseKeys(db, WIN, ["RELEASE-KEY"]);
  let sequence = 0;
  const fakeStripe = {
    checkout: {
      sessions: {
        create: async () => {
          sequence += 1;
          return {
            id: `cs_test_release_${sequence}`,
            url: `https://checkout.stripe.com/pay/${sequence}`,
          };
        },
      },
    },
  };
  const first = await createCheckoutSessionForProduct({
    db,
    stripe: fakeStripe,
    productId: WIN,
    origin: "https://gearswipe.example",
  });

  const found = await expireOrderForUnpaidSession(db, { id: first.sessionId });
  assert.equal(found, true);
  assert.equal((await getOrderById(db, first.order.id)).status, "expired");

  const second = await createCheckoutSessionForProduct({
    db,
    stripe: fakeStripe,
    productId: WIN,
    origin: "https://gearswipe.example",
  });
  assert.ok(second.sessionId);
});
