import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  buildDropshipSessionParams,
  createDropshipCheckoutSession,
  DropshipCheckoutError,
  DROPSHIP_RESERVATION_TTL_MINUTES,
  DROPSHIP_STOCK_MAX_AGE_DAYS,
  expireDropshipSession,
  findDropshipProduct,
  formatDropshipOrderNotice,
  getDropshipOrderById,
  isDropshipCheckoutEnabled,
  isDropshipSession,
  recordPaidDropshipSession,
  shouldSendPaidOrderEmails,
} from "../lib/dropship-checkout.ts";
import { listedRowToStoreProduct, loadListedInventoryProducts } from "../lib/shop-catalog.ts";

const migrations = [
  "0011_inventory_manager.sql",
  "0012_inventory_external_purchase_url.sql",
  "0013_dropship_orders.sql",
  "0014_dropship_order_notifications.sql",
].map((name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"));

const NOW = Date.UTC(2026, 11, 15, 20, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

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
function insertRecord(sqlite, overrides = {}) {
  seq += 1;
  const row = {
    gs_id: `inv_test_${seq}`,
    source_provider: "petra",
    source_id: `PIOSKU${seq}`,
    source_title: `Source title ${seq}`,
    source_evidence_ref: "feed:2026-12-10",
    source_payload_hash: "sha256:x",
    source_license_attribution: "Petra feed",
    retrieved_at: NOW - DAY,
    normalization_version: "1",
    confidence: "high",
    dealer_cost_cents: 10000,
    map_cents: 20000,
    qty_on_hand: 2,
    availability_checked_at: NOW - DAY,
    dropship_eligible: "confirmed",
    gs_title: `Listed product ${seq}`,
    gs_description: "Approved copy.",
    category: "Car audio",
    approved_selling_price_cents: 25000,
    state: "listed",
    state_changed_at: NOW - DAY,
    external_purchase_url: null,
    ...overrides,
  };
  const columns = Object.keys(row);
  sqlite
    .prepare(
      `INSERT INTO inventory_records (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    )
    .run(...columns.map((c) => row[c]));
  return row;
}

function fakeStripe() {
  const created = [];
  const expired = [];
  return {
    created,
    expired,
    checkout: {
      sessions: {
        async create(params) {
          created.push(params);
          return { id: `cs_test_${created.length}`, url: `https://checkout.stripe.com/pay/${created.length}` };
        },
        async expire(id) {
          expired.push(id);
        },
      },
    },
    webhooks: { async constructEventAsync() { throw new Error("unused"); } },
  };
}

test("checkout is off unless DROPSHIP_CHECKOUT_ENABLED is exactly 1", () => {
  const previous = process.env.DROPSHIP_CHECKOUT_ENABLED;
  try {
    delete process.env.DROPSHIP_CHECKOUT_ENABLED;
    assert.equal(isDropshipCheckoutEnabled(), false);
    process.env.DROPSHIP_CHECKOUT_ENABLED = "true";
    assert.equal(isDropshipCheckoutEnabled(), false);
    process.env.DROPSHIP_CHECKOUT_ENABLED = "1";
    assert.equal(isDropshipCheckoutEnabled(), true);
  } finally {
    if (previous === undefined) delete process.env.DROPSHIP_CHECKOUT_ENABLED;
    else process.env.DROPSHIP_CHECKOUT_ENABLED = previous;
  }
});

test("with the switch off, listed items stay 'Not yet available' external products", async () => {
  const { sqlite, db } = createDb();
  insertRecord(sqlite);
  const [product] = await loadListedInventoryProducts(db, { dropshipCheckout: false });
  assert.equal(product.actionType, "external");
  assert.equal(product.externalPurchaseUrl, undefined);
});

test("with the switch on, items without an external link sell here; linked ones stay external", async () => {
  const { sqlite, db } = createDb();
  const local = insertRecord(sqlite);
  const linked = insertRecord(sqlite, { external_purchase_url: "https://www.amazon.com/dp/B000000001" });
  const products = await loadListedInventoryProducts(db, { dropshipCheckout: true });
  const byId = new Map(products.map((p) => [p.id, p]));
  assert.equal(byId.get(local.gs_id).actionType, "dropship");
  assert.equal(byId.get(local.gs_id).actionLabel, "Buy now");
  assert.equal(byId.get(linked.gs_id).actionType, "external");
  assert.equal(byId.get(linked.gs_id).actionLabel, "Buy on Amazon");
  assert.equal(
    listedRowToStoreProduct({ ...local, source_url: null }, {}).actionType,
    "external",
    "default stays external",
  );
});

test("only records passing every listing gate can be bought", async () => {
  const { sqlite, db } = createDb();
  const ok = insertRecord(sqlite);
  const approvedOnly = insertRecord(sqlite, { state: "approved" });
  const unconfirmed = insertRecord(sqlite, { dropship_eligible: "unknown" });
  const belowMap = insertRecord(sqlite, { approved_selling_price_cents: 19999 });
  const noStock = insertRecord(sqlite, { qty_on_hand: 0 });
  const linked = insertRecord(sqlite, { external_purchase_url: "https://www.amazon.com/dp/B0" });
  assert.ok(await findDropshipProduct(db, ok.gs_id));
  for (const row of [approvedOnly, unconfirmed, belowMap, noStock, linked]) {
    assert.equal(await findDropshipProduct(db, row.gs_id), null, row.gs_id);
  }
  assert.equal(await findDropshipProduct(db, "x' OR '1'='1"), null);
});

test("a checkout charges the database price and collects a US shipping address", async () => {
  const { sqlite, db } = createDb();
  const row = insertRecord(sqlite);
  const stripe = fakeStripe();
  const result = await createDropshipCheckoutSession({
    db,
    stripe,
    gsId: row.gs_id,
    origin: "https://gearswipe.com",
    now: NOW,
  });
  assert.equal(result.url, "https://checkout.stripe.com/pay/1");
  const params = stripe.created[0];
  assert.equal(params.mode, "payment");
  assert.equal(params.line_items[0].price_data.unit_amount, 25000);
  assert.deepEqual(params.shipping_address_collection.allowed_countries, ["US"]);
  assert.equal(params.metadata.gearswipe_dropship_order_id, result.order.id);
  assert.equal(params.cancel_url, `https://gearswipe.com/shop/${row.gs_id}`);
  assert.match(params.success_url, /\/shop\/checkout\/success\?session_id=\{CHECKOUT_SESSION_ID\}$/);
  const order = await getDropshipOrderById(db, result.order.id);
  assert.equal(order.status, "pending");
  assert.equal(order.stripe_session_id, "cs_test_1");
  assert.equal(order.source_sku, row.source_id);
  assert.equal(order.amount_cents, 25000);
});

test("a stale supplier stock check blocks checkout", async () => {
  const { sqlite, db } = createDb();
  const row = insertRecord(sqlite, {
    availability_checked_at: NOW - (DROPSHIP_STOCK_MAX_AGE_DAYS + 1) * DAY,
  });
  const stripe = fakeStripe();
  await assert.rejects(
    createDropshipCheckoutSession({ db, stripe, gsId: row.gs_id, origin: "https://x", now: NOW }),
    (error) => error instanceof DropshipCheckoutError && error.code === "stock_check_stale",
  );
  assert.equal(stripe.created.length, 0);
});

test("open orders never exceed supplier stock; abandoned checkouts free up", async () => {
  const { sqlite, db } = createDb();
  const row = insertRecord(sqlite, { qty_on_hand: 2 });
  const stripe = fakeStripe();
  const start = (now) =>
    createDropshipCheckoutSession({ db, stripe, gsId: row.gs_id, origin: "https://x", now });
  await start(NOW);
  await start(NOW);
  await assert.rejects(
    start(NOW),
    (error) => error instanceof DropshipCheckoutError && error.code === "sold_out",
  );
  assert.equal(stripe.created.length, 2);
  // After the reservation window the two pending checkouts stop counting.
  await start(NOW + (DROPSHIP_RESERVATION_TTL_MINUTES + 1) * 60 * 1000);
  assert.equal(stripe.created.length, 3);
});

test("a Stripe failure releases the reservation", async () => {
  const { sqlite, db } = createDb();
  const row = insertRecord(sqlite, { qty_on_hand: 1 });
  const failing = fakeStripe();
  failing.checkout.sessions.create = async () => {
    throw new Error("stripe down");
  };
  await assert.rejects(
    createDropshipCheckoutSession({ db, stripe: failing, gsId: row.gs_id, origin: "https://x", now: NOW }),
  );
  const ok = fakeStripe();
  const result = await createDropshipCheckoutSession({
    db,
    stripe: ok,
    gsId: row.gs_id,
    origin: "https://x",
    now: NOW,
  });
  assert.ok(result.url);
});

test("a paid webhook records the buyer and shipping once; repeats change nothing", async () => {
  const { sqlite, db } = createDb();
  const row = insertRecord(sqlite);
  const stripe = fakeStripe();
  const { order } = await createDropshipCheckoutSession({
    db,
    stripe,
    gsId: row.gs_id,
    origin: "https://x",
    now: NOW,
  });
  const session = {
    id: "cs_test_1",
    payment_status: "paid",
    payment_intent: "pi_test_1",
    metadata: { gearswipe_dropship_order_id: order.id },
    customer_details: { email: "buyer@example.com", name: "Buyer", phone: "+15555550100" },
    collected_information: {
      shipping_details: {
        name: "Buyer Name",
        address: { line1: "1 Main St", city: "Springfield", state: "IL", postal_code: "62701", country: "US" },
      },
    },
  };
  assert.equal(isDropshipSession(session), true);
  assert.equal(isDropshipSession({ id: "cs", metadata: { gearswipe_order_id: "o" } }), false);

  const first = await recordPaidDropshipSession(db, session, NOW + 1000);
  assert.equal(first.status, "paid");
  assert.equal(first.firstTime, true);
  assert.equal(first.order.status, "paid");
  assert.equal(first.order.buyer_email, "buyer@example.com");
  assert.equal(first.order.stripe_payment_intent, "pi_test_1");
  assert.match(first.order.shipping_json, /1 Main St/);

  const again = await recordPaidDropshipSession(db, session, NOW + 2000);
  assert.equal(again.firstTime, false);
  assert.equal(again.order.paid_at, NOW + 1000);

  const notice = formatDropshipOrderNotice(first.order);
  assert.match(notice, new RegExp(row.source_id));
  assert.match(notice, /\$250\.00 USD/);
  assert.match(notice, /Springfield IL 62701/);
});

test("an unpaid completed session waits; an expired session frees the unit", async () => {
  const { sqlite, db } = createDb();
  const row = insertRecord(sqlite, { qty_on_hand: 1 });
  const stripe = fakeStripe();
  const { order } = await createDropshipCheckoutSession({
    db,
    stripe,
    gsId: row.gs_id,
    origin: "https://x",
    now: NOW,
  });
  const session = { id: "cs_test_1", payment_status: "unpaid", metadata: { gearswipe_dropship_order_id: order.id } };
  assert.equal((await recordPaidDropshipSession(db, session, NOW)).status, "awaiting_payment");
  const expired = await expireDropshipSession(db, session, NOW);
  assert.equal(expired.order.status, "expired");
  // The single unit is free again.
  const next = await createDropshipCheckoutSession({
    db,
    stripe,
    gsId: row.gs_id,
    origin: "https://x",
    now: NOW,
  });
  assert.ok(next.url);
});

test("session params never take a price from anywhere but the record", () => {
  const params = buildDropshipSessionParams({
    product: {
      gs_id: "inv_x",
      gs_title: "Title",
      source_title: "Src",
      gs_description: null,
      source_provider: "petra",
      source_id: "SKU",
      approved_selling_price_cents: 12345,
      qty_on_hand: 1,
      availability_checked_at: NOW,
    },
    orderId: "dso_1",
    origin: "https://gearswipe.com",
    sessionExpiresAt: 1,
  });
  assert.equal(params.line_items[0].price_data.unit_amount, 12345);
  assert.equal(params.line_items[0].price_data.product_data.description, undefined);
});

test("a shipped order still holds its unit against the stock snapshot", async () => {
  const { sqlite, db } = createDb();
  const row = insertRecord(sqlite, { qty_on_hand: 1 });
  const stripe = fakeStripe();
  const { order } = await createDropshipCheckoutSession({
    db,
    stripe,
    gsId: row.gs_id,
    origin: "https://x",
    now: NOW,
  });
  await recordPaidDropshipSession(
    db,
    { id: "cs_test_1", payment_status: "paid", metadata: { gearswipe_dropship_order_id: order.id } },
    NOW,
  );
  sqlite.prepare("UPDATE gearswipe_dropship_orders SET status = 'shipped' WHERE id = ?").run(order.id);
  await assert.rejects(
    createDropshipCheckoutSession({
      db,
      stripe,
      gsId: row.gs_id,
      origin: "https://x",
      now: NOW + (DROPSHIP_RESERVATION_TTL_MINUTES + 1) * 60 * 1000,
    }),
    (error) => error instanceof DropshipCheckoutError && error.code === "sold_out",
  );
});

test("a replayed payment for a refunded order sends no order emails", async () => {
  const { sqlite, db } = createDb();
  const row = insertRecord(sqlite);
  const stripe = fakeStripe();
  const { order } = await createDropshipCheckoutSession({ db, stripe, gsId: row.gs_id, origin: "https://x", now: NOW });
  const session = { id: "cs_test_1", payment_status: "paid", metadata: { gearswipe_dropship_order_id: order.id } };
  const first = await recordPaidDropshipSession(db, session, NOW);
  assert.equal(shouldSendPaidOrderEmails(first.order), true);
  sqlite.prepare("UPDATE gearswipe_dropship_orders SET status = 'refunded' WHERE id = ?").run(order.id);
  const replay = await recordPaidDropshipSession(db, session, NOW + 1000);
  assert.equal(replay.status, "paid");
  assert.equal(replay.order.status, "refunded");
  assert.equal(shouldSendPaidOrderEmails(replay.order), false);
});
