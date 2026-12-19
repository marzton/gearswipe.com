import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  getStripeAdminEnv,
  loadStripeCommerce,
  parseDbTimestamp,
  stripeKeyKind,
  summarizeStripeConfig,
  webhookActivityState,
} from "../lib/stripe-admin.ts";

// Dummy values only: these exist to exercise presence/kind logic and must
// never be real credentials. The summaries must never echo them back.
const DUMMY_TEST_SECRET = "sk_test_dummy0000000000000000";
const DUMMY_LIVE_SECRET = "sk_live_dummy0000000000000000";
const DUMMY_TEST_PUBLISHABLE = "pk_test_dummy0000000000000000";
const DUMMY_WEBHOOK_SECRET = "whsec_dummy0000000000000000";
const DUMMY_RESEND_KEY = "re_dummy0000000000000000";

test("empty environment: nothing configured, no mode, nothing leaks", () => {
  const summary = summarizeStripeConfig({});
  assert.equal(summary.secretKey.configured, false);
  assert.equal(summary.secretKey.kind, null);
  assert.equal(summary.publishableKey.configured, false);
  assert.equal(summary.webhookSecretConfigured, false);
  assert.equal(summary.webhookHandlerReady, false);
  assert.equal(summary.liveModeEnabled, false);
  assert.equal(summary.checkoutConfigured, false);
  assert.equal(summary.mode, "not_configured");
  assert.equal(summary.resendConfigured, false);
});

test("test key: test mode, checkout ready, webhook and resend flags independent", () => {
  const summary = summarizeStripeConfig({
    STRIPE_SECRET_KEY: DUMMY_TEST_SECRET,
    NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: DUMMY_TEST_PUBLISHABLE,
    STRIPE_WEBHOOK_SECRET: DUMMY_WEBHOOK_SECRET,
    RESEND_API_KEY: DUMMY_RESEND_KEY,
  });
  assert.equal(summary.mode, "test");
  assert.equal(summary.secretKey.kind, "test");
  assert.equal(summary.publishableKey.kind, "test");
  assert.equal(summary.checkoutConfigured, true);
  assert.equal(summary.webhookSecretConfigured, true);
  assert.equal(summary.webhookHandlerReady, true);
  assert.equal(summary.resendConfigured, true);

  const serialized = JSON.stringify(summary);
  for (const secret of [DUMMY_TEST_SECRET, DUMMY_TEST_PUBLISHABLE, DUMMY_WEBHOOK_SECRET, DUMMY_RESEND_KEY]) {
    assert.ok(!serialized.includes(secret), "summary must never contain a key value");
  }
});

test("live key without STRIPE_LIVE_MODE is blocked, not silently live", () => {
  const summary = summarizeStripeConfig({ STRIPE_SECRET_KEY: DUMMY_LIVE_SECRET });
  assert.equal(summary.secretKey.kind, "live");
  assert.equal(summary.mode, "live_key_blocked");
  assert.equal(summary.checkoutConfigured, false);
});

test("live key with STRIPE_LIVE_MODE=1 is live mode", () => {
  const summary = summarizeStripeConfig({
    STRIPE_SECRET_KEY: DUMMY_LIVE_SECRET,
    STRIPE_LIVE_MODE: "1",
  });
  assert.equal(summary.mode, "live");
  assert.equal(summary.liveModeEnabled, true);
  assert.equal(summary.checkoutConfigured, true);
});

test("unrecognized secret value is configured-but-unusable, never echoed", () => {
  const summary = summarizeStripeConfig({ STRIPE_SECRET_KEY: "not-a-stripe-key" });
  assert.equal(summary.secretKey.configured, true);
  assert.equal(summary.secretKey.kind, "unrecognized");
  assert.equal(summary.mode, "not_configured");
  assert.equal(summary.checkoutConfigured, false);
  assert.ok(!JSON.stringify(summary).includes("not-a-stripe-key"));
});

test("stripeKeyKind classifies by documented prefix only", () => {
  assert.equal(stripeKeyKind("rk_test_abc"), "test");
  assert.equal(stripeKeyKind("rk_live_abc"), "live");
  assert.equal(stripeKeyKind("pk_live_abc"), "live");
  assert.equal(stripeKeyKind("  sk_test_abc  "), "test");
  assert.equal(stripeKeyKind(""), null);
  assert.equal(stripeKeyKind(undefined), null);
  assert.equal(stripeKeyKind("whsec_abc"), "unrecognized");
});

test("getStripeAdminEnv reads presence from process.env without exposing values", () => {
  const previous = process.env.RESEND_API_KEY;
  process.env.RESEND_API_KEY = DUMMY_RESEND_KEY;
  try {
    const env = getStripeAdminEnv();
    assert.equal(env.RESEND_API_KEY, DUMMY_RESEND_KEY);
    assert.equal(summarizeStripeConfig(env).resendConfigured, true);
  } finally {
    if (previous === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = previous;
  }
});

test("webhook activity: not configured beats everything, then no-events, recent, stale", () => {
  const now = Date.UTC(2026, 11, 18, 12, 0, 0);
  assert.equal(
    webhookActivityState({ webhookHandlerReady: false, lastPaymentEventAt: now, now }),
    "not_configured",
  );
  assert.equal(
    webhookActivityState({ webhookHandlerReady: true, lastPaymentEventAt: null, now }),
    "no_events",
  );
  assert.equal(
    webhookActivityState({ webhookHandlerReady: true, lastPaymentEventAt: now - 60_000, now }),
    "recent",
  );
  assert.equal(
    webhookActivityState({
      webhookHandlerReady: true,
      lastPaymentEventAt: now - 30 * 24 * 60 * 60 * 1000,
      now,
    }),
    "stale",
  );
});

test("parseDbTimestamp handles epoch ms and CURRENT_TIMESTAMP text", () => {
  assert.equal(parseDbTimestamp(1_700_000_000_000), 1_700_000_000_000);
  assert.equal(parseDbTimestamp("2026-12-17 15:04:05"), Date.UTC(2026, 11, 17, 15, 4, 5));
  assert.equal(parseDbTimestamp(null), null);
  assert.equal(parseDbTimestamp(""), null);
  assert.equal(parseDbTimestamp("not a date"), null);
});

const migrationNames = [
  "0010_stripe_checkout.sql",
  "0013_dropship_orders.sql",
  "0014_dropship_order_notifications.sql",
  "0015_dropship_order_ops.sql",
  "0017_dropship_order_tax.sql",
];
const migrationSql = migrationNames.map((name) =>
  readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"),
);

/** Adapt node:sqlite to the D1-shaped handle lib/stripe-admin.ts expects. */
function createTestDb() {
  const sqlite = new DatabaseSync(":memory:");
  for (const sql of migrationSql) sqlite.exec(sql);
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

function insertDropshipOrder(db, overrides) {
  const row = {
    id: "ord_drop_1",
    gs_id: "gs_test_item",
    source_provider: "petra",
    source_sku: "SKU-1",
    product_name: "Test Widget",
    quantity: 1,
    amount_cents: 5000,
    currency: "usd",
    stripe_session_id: "cs_test_drop_1",
    stripe_payment_intent: "pi_test_drop_1",
    status: "paid",
    buyer_email: "buyer@example.com",
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
    paid_at: 1_700_000_100_000,
    livemode: 0,
    total_cents: 5400,
    tax_cents: 400,
    stripe_refund_id: null,
    dispute_status: null,
    ...overrides,
  };
  db.prepare(
    `INSERT INTO gearswipe_dropship_orders
       (id, gs_id, source_provider, source_sku, product_name, quantity, amount_cents,
        currency, stripe_session_id, stripe_payment_intent, status, buyer_email,
        created_at, updated_at, paid_at, livemode, total_cents, tax_cents,
        stripe_refund_id, dispute_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      row.id, row.gs_id, row.source_provider, row.source_sku, row.product_name,
      row.quantity, row.amount_cents, row.currency, row.stripe_session_id,
      row.stripe_payment_intent, row.status, row.buyer_email, row.created_at,
      row.updated_at, row.paid_at, row.livemode, row.total_cents, row.tax_cents,
      row.stripe_refund_id, row.dispute_status,
    )
    .run();
}

test("empty database: honest empty commerce, no last payment event", async () => {
  const db = createTestDb();
  const commerce = await loadStripeCommerce(db);
  assert.deepEqual(commerce.orders, []);
  assert.deepEqual(commerce.refunds, []);
  assert.equal(commerce.lastPaymentEventAt, null);
  assert.deepEqual(commerce.counts, { dropship: 0, digital: 0, refunded: 0 });
});

test("commerce: both lanes listed newest-first, refunds and last payment event derived", async () => {
  const db = createTestDb();
  insertDropshipOrder(db, {});
  insertDropshipOrder(db, {
    id: "ord_drop_2",
    product_name: "Refunded Widget",
    status: "refunded",
    stripe_session_id: "cs_test_drop_2",
    stripe_refund_id: "re_test_123",
    created_at: 1_700_000_200_000,
    updated_at: 1_700_000_200_000,
    paid_at: 1_700_000_200_000,
  });
  // Digital order, fulfilled later than both dropship payments; its
  // timestamps are CURRENT_TIMESTAMP text, as migration 0010 declares.
  db.prepare(
    `INSERT INTO gearswipe_orders (id, product_id, amount_cents, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind("ord_digital_1", "windows-11-pro-key", 549, "fulfilled", "2026-12-17 15:04:05", "2026-12-17 15:04:05")
    .run();

  const commerce = await loadStripeCommerce(db);
  assert.equal(commerce.orders.length, 3);
  assert.deepEqual(commerce.counts, { dropship: 2, digital: 1, refunded: 1 });

  const digital = commerce.orders.find((order) => order.lane === "digital");
  assert.equal(digital.productName, "Windows 11 Pro Key");
  assert.equal(digital.label, "GS-IGITAL_1");
  assert.equal(digital.currency, "usd");
  assert.equal(digital.livemode, null);

  const firstDropship = commerce.orders.find((order) => order.id === "ord_drop_1");
  assert.equal(firstDropship.amountCents, 5400, "total_cents (paid total) wins over item price");
  assert.equal(firstDropship.livemode, false);

  assert.equal(commerce.refunds.length, 1);
  assert.equal(commerce.refunds[0].stripeRefundId, "re_test_123");

  // The digital order's paid-state update is the newest payment evidence.
  assert.equal(commerce.lastPaymentEventAt, Date.UTC(2026, 11, 17, 15, 4, 5));
});

test("auth gating: the Stripe page sits under the same /admin layout gate as every admin page", () => {
  const layout = readFileSync(new URL("../app/admin/layout.tsx", import.meta.url), "utf8");
  assert.match(layout, /requireAdminAuth/);
  assert.match(layout, /@\/lib\/admin-auth/);

  const page = readFileSync(new URL("../app/admin/stripe/page.tsx", import.meta.url), "utf8");
  // No page-local auth bypass or alternate session check: the layout's
  // requireAdminAuth is the single gate, exactly as for /admin/orders.
  assert.ok(!page.includes("getServerSession"), "page must not run its own session check");
  assert.ok(!page.includes("authorizeOperator"), "page must not re-implement operator auth");
  assert.match(page, /force-dynamic/);
  assert.match(page, /index: false/);

  const dashboard = readFileSync(new URL("../app/admin/page.tsx", import.meta.url), "utf8");
  assert.match(dashboard, /href="\/admin\/stripe"/);
});
