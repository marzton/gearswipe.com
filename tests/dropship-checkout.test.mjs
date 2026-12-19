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
  paymentMismatch,
  DROPSHIP_TAX_CODE,
  shopperHoldKey,
  checkoutHoldOwner,
  holdNetwork,
  readCheckoutCookie,
  DROPSHIP_MAX_OPEN_HOLDS_PER_SHOPPER,
  isDropshipSession,
  recordPaidDropshipSession,
  shouldSendPaidOrderEmails,
  checkDropshipBuyable,
  createDropshipCartCheckoutSession,
  allocateTaxCents,
  getDropshipOrderLines,
} from "../lib/dropship-checkout.ts";
import { listedRowToStoreProduct, loadListedInventoryProducts } from "../lib/shop-catalog.ts";

const migrations = [
  "0011_inventory_manager.sql",
  "0012_inventory_external_purchase_url.sql",
  "0013_dropship_orders.sql",
  "0014_dropship_order_notifications.sql",
  "0015_dropship_order_ops.sql",
  "0016_dropship_hold_owner.sql",
  "0017_dropship_order_tax.sql",
  "0018_dropship_checkout_groups.sql",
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

test("test orders never hold live stock, and live orders never hold test stock", async () => {
  const { sqlite, db } = createDb();
  const row = insertRecord(sqlite, { qty_on_hand: 1 });
  const testStripe = fakeStripe();
  await createDropshipCheckoutSession({ db, stripe: testStripe, gsId: row.gs_id, origin: "https://x", now: NOW });
  // The one unit is held by a test checkout, so a second test checkout is refused...
  await assert.rejects(
    createDropshipCheckoutSession({ db, stripe: testStripe, gsId: row.gs_id, origin: "https://x", now: NOW }),
    (error) => error instanceof DropshipCheckoutError && error.code === "sold_out",
  );
  // ...but a live buyer can still take it.
  const liveStripe = fakeStripe();
  liveStripe.checkout.sessions.create = async (params) => {
    liveStripe.created.push(params);
    return { id: "cs_live_1", url: "https://checkout.stripe.com/pay/live", livemode: true };
  };
  const live = await createDropshipCheckoutSession({
    db,
    stripe: liveStripe,
    gsId: row.gs_id,
    origin: "https://x",
    now: NOW,
    livemode: true,
  });
  assert.equal(live.order.livemode, 1);
  assert.equal((await getDropshipOrderById(db, live.order.id)).livemode, 1);
  await assert.rejects(
    createDropshipCheckoutSession({ db, stripe: liveStripe, gsId: row.gs_id, origin: "https://x", now: NOW, livemode: true }),
    (error) => error instanceof DropshipCheckoutError && error.code === "sold_out",
  );
});

test("a live order is marked live from the start, so a pending buyer never sees the test banner", async () => {
  const { sqlite, db } = createDb();
  const row = insertRecord(sqlite);
  const stripe = fakeStripe();
  stripe.checkout.sessions.create = async () => ({ id: "cs_live_2", url: "https://checkout.stripe.com/pay/l2", livemode: true });
  const { order } = await createDropshipCheckoutSession({ db, stripe, gsId: row.gs_id, origin: "https://x", now: NOW });
  const stored = await getDropshipOrderById(db, order.id);
  assert.equal(stored.status, "pending");
  assert.equal(stored.livemode, 1);
});

test("checkout leaves out bank debits that settle days later", () => {
  const row = { gs_id: "inv_x", source_provider: "petra", source_id: "SKU", source_title: "T", gs_title: "T", gs_description: "", approved_selling_price_cents: 100 };
  const params = buildDropshipSessionParams({ product: row, orderId: "dso_x", origin: "https://x", sessionExpiresAt: 1 });
  assert.ok(params.excluded_payment_method_types.includes("us_bank_account"));
  assert.ok(!params.excluded_payment_method_types.includes("card"));
});

test("a payment that differs from the order's price is flagged for the owner", async () => {
  assert.equal(paymentMismatch({ amount_cents: 25000, currency: "usd" }, { amount_total: 25000, currency: "usd" }), null);
  assert.equal(paymentMismatch({ amount_cents: 25000, currency: "usd" }, {}), null);
  assert.match(paymentMismatch({ amount_cents: 25000, currency: "usd" }, { amount_total: 100, currency: "usd" }), /100 cents/);
  assert.match(paymentMismatch({ amount_cents: 25000, currency: "usd" }, { amount_total: 25000, currency: "cad" }), /CAD/);

  const { sqlite, db } = createDb();
  const row = insertRecord(sqlite);
  const stripe = fakeStripe();
  const { order } = await createDropshipCheckoutSession({ db, stripe, gsId: row.gs_id, origin: "https://x", now: NOW });
  const result = await recordPaidDropshipSession(
    db,
    { id: order.stripe_session_id, payment_status: "paid", amount_total: 1, currency: "usd", metadata: { gearswipe_dropship_order_id: order.id } },
    NOW,
  );
  assert.equal(result.status, "paid");
  assert.match(result.paymentWarning, /1 cents/);
});

test("checkout never offers a coupon or promotion code box", () => {
  const row = { gs_id: "inv_x", source_provider: "petra", source_id: "SKU", source_title: "T", gs_title: "T", gs_description: "", approved_selling_price_cents: 100 };
  const params = buildDropshipSessionParams({ product: row, orderId: "dso_x", origin: "https://x", sessionExpiresAt: 1 });
  assert.equal(params.allow_promotion_codes, false);
  assert.equal(params.discounts, undefined);
});

test("an item priced at or below supplier cost can't be bought", async () => {
  const { sqlite, db } = createDb();
  const row = insertRecord(sqlite, { dealer_cost_cents: 25000, map_cents: null, approved_selling_price_cents: 25000 });
  await assert.rejects(
    createDropshipCheckoutSession({ db, stripe: fakeStripe(), gsId: row.gs_id, origin: "https://x", now: NOW }),
    (error) => error instanceof DropshipCheckoutError && error.code === "unknown_product",
  );
});

test("one network can't hold every unit in open checkouts", async () => {
  const { sqlite, db } = createDb();
  const items = [1, 2, 3, 4].map(() => insertRecord(sqlite, { qty_on_hand: 5 }));
  const stripe = fakeStripe();
  const holdKey = await shopperHoldKey("203.0.113.7", "secret");
  assert.match(holdKey, /^[0-9a-f]{32}$/);
  assert.equal(await shopperHoldKey("", "secret"), null);
  assert.notEqual(holdKey, await shopperHoldKey("203.0.113.7", "other-secret"));
  for (let i = 0; i < DROPSHIP_MAX_OPEN_HOLDS_PER_SHOPPER; i += 1) {
    await createDropshipCheckoutSession({ db, stripe, gsId: items[i].gs_id, origin: "https://x", now: NOW, holdKey });
  }
  await assert.rejects(
    createDropshipCheckoutSession({ db, stripe, gsId: items[3].gs_id, origin: "https://x", now: NOW, holdKey }),
    (error) => error instanceof DropshipCheckoutError && error.code === "too_many_holds",
  );
  const other = await shopperHoldKey("198.51.100.9", "secret");
  await createDropshipCheckoutSession({ db, stripe, gsId: items[3].gs_id, origin: "https://x", now: NOW, holdKey: other });
});

test("IPv6 shoppers are grouped by their /64 network", () => {
  assert.equal(holdNetwork("2001:db8:1:2:aaaa::1"), "2001:db8:1:2::/64");
  assert.equal(holdNetwork("2001:0db8:0001:0002:ffff:1:2:3"), "2001:db8:1:2::/64");
  assert.equal(holdNetwork("2001:db8::5"), "2001:db8:0:0::/64");
  assert.equal(holdNetwork("203.0.113.7"), "203.0.113.7");
});

test("a retry in the same browser frees that browser's earlier hold and closes its Stripe page", async () => {
  const { sqlite, db } = createDb();
  const row = insertRecord(sqlite, { qty_on_hand: 1 });
  const stripe = fakeStripe();
  const holdOwner = await checkoutHoldOwner("0123456789abcdef0123456789abcdef");
  const first = await createDropshipCheckoutSession({ db, stripe, gsId: row.gs_id, origin: "https://x", now: NOW, holdOwner });
  const second = await createDropshipCheckoutSession({ db, stripe, gsId: row.gs_id, origin: "https://x", now: NOW + 1000, holdOwner });
  assert.deepEqual(stripe.expired, [first.sessionId]);
  assert.equal((await getDropshipOrderById(db, first.order.id)).status, "expired");
  assert.equal((await getDropshipOrderById(db, second.order.id)).status, "pending");
});

test("another shopper on the same network never has their checkout closed", async () => {
  const { sqlite, db } = createDb();
  const row = insertRecord(sqlite, { qty_on_hand: 1 });
  const stripe = fakeStripe();
  const holdKey = await shopperHoldKey("203.0.113.50", "secret");
  const alice = await checkoutHoldOwner("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  const bob = await checkoutHoldOwner("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
  const first = await createDropshipCheckoutSession({ db, stripe, gsId: row.gs_id, origin: "https://x", now: NOW, holdKey, holdOwner: alice });
  await assert.rejects(
    createDropshipCheckoutSession({ db, stripe, gsId: row.gs_id, origin: "https://x", now: NOW + 1000, holdKey, holdOwner: bob }),
    (error) => error instanceof DropshipCheckoutError && error.code === "sold_out",
  );
  assert.deepEqual(stripe.expired, []);
  assert.equal((await getDropshipOrderById(db, first.order.id)).status, "pending");
});

test("a hold released mid-checkout can't be bound to a payable Stripe session", async () => {
  const { sqlite, db } = createDb();
  const row = insertRecord(sqlite, { qty_on_hand: 1 });
  const stripe = fakeStripe();
  // Simulate the row being released while Stripe is still creating the session.
  stripe.checkout.sessions.create = async (params) => {
    stripe.created.push(params);
    sqlite.prepare("UPDATE gearswipe_dropship_orders SET status = 'expired'").run();
    return { id: "cs_test_race", url: "https://checkout.stripe.com/pay/race" };
  };
  await assert.rejects(
    createDropshipCheckoutSession({ db, stripe, gsId: row.gs_id, origin: "https://x", now: NOW }),
  );
  assert.deepEqual(stripe.expired, ["cs_test_race"]);
});

test("only a well-formed checkout cookie is read", () => {
  assert.equal(readCheckoutCookie("a=1; gs_checkout=0123456789abcdef0123456789abcdef"), "0123456789abcdef0123456789abcdef");
  assert.equal(readCheckoutCookie("gs_checkout=../../etc"), null);
  assert.equal(readCheckoutCookie(null), null);
});

test("with Stripe Tax on, checkout adds tax on top of the database price", async () => {
  const { sqlite, db } = createDb();
  const row = insertRecord(sqlite);
  const stripe = fakeStripe();
  await createDropshipCheckoutSession({ db, stripe, gsId: row.gs_id, origin: "https://x", now: NOW, automaticTax: true });
  const params = stripe.created[0];
  assert.deepEqual(params.automatic_tax, { enabled: true });
  assert.equal(params.line_items[0].price_data.unit_amount, 25000);
  assert.equal(params.line_items[0].price_data.tax_behavior, "exclusive");
  assert.equal(params.line_items[0].price_data.product_data.tax_code, DROPSHIP_TAX_CODE);
  assert.deepEqual(params.shipping_address_collection.allowed_countries, ["US"]);

  const fresh = createDb();
  const off = fakeStripe();
  const second = insertRecord(fresh.sqlite);
  await createDropshipCheckoutSession({ db: fresh.db, stripe: off, gsId: second.gs_id, origin: "https://x", now: NOW });
  assert.equal(off.created[0].automatic_tax, undefined);
  assert.equal(off.created[0].line_items[0].price_data.tax_behavior, undefined);
});

test("a taxed payment records the tax and total and raises no price warning", async () => {
  const { sqlite, db } = createDb();
  const row = insertRecord(sqlite);
  const stripe = fakeStripe();
  const { order } = await createDropshipCheckoutSession({ db, stripe, gsId: row.gs_id, origin: "https://x", now: NOW, automaticTax: true });
  const result = await recordPaidDropshipSession(
    db,
    {
      id: order.stripe_session_id,
      payment_status: "paid",
      amount_subtotal: 25000,
      amount_total: 27156,
      total_details: { amount_tax: 2156 },
      currency: "usd",
      metadata: { gearswipe_dropship_order_id: order.id },
    },
    NOW,
  );
  assert.equal(result.status, "paid");
  assert.equal(result.paymentWarning, null);
  const stored = await getDropshipOrderById(db, order.id);
  assert.equal(stored.tax_cents, 2156);
  assert.equal(stored.total_cents, 27156);
  assert.equal(stored.amount_cents, 25000);
  // Without a subtotal, tax is taken off the total before comparing.
  assert.equal(paymentMismatch({ amount_cents: 25000, currency: "usd" }, { amount_total: 27156, total_details: { amount_tax: 2156 } }), null);
});

test("Buy now's cart check uses checkout's gates and reserves nothing", async () => {
  const { sqlite, db } = createDb();
  const ok = insertRecord(sqlite, { qty_on_hand: 1 });
  const stale = insertRecord(sqlite, { availability_checked_at: NOW - (DROPSHIP_STOCK_MAX_AGE_DAYS + 1) * DAY });
  const hidden = insertRecord(sqlite, { state: "approved" });

  assert.deepEqual(await checkDropshipBuyable(db, ok.gs_id, { now: NOW }), {
    gsId: ok.gs_id,
    name: ok.gs_title,
    priceCents: 25000,
  });
  const held = sqlite.prepare("SELECT COUNT(*) AS n FROM gearswipe_dropship_orders").get();
  assert.equal(Number(held.n), 0);

  await assert.rejects(checkDropshipBuyable(db, stale.gs_id, { now: NOW }), (e) => e.code === "stock_check_stale");
  await assert.rejects(checkDropshipBuyable(db, hidden.gs_id, { now: NOW }), (e) => e.code === "unknown_product");
  const empty = insertRecord(sqlite, { qty_on_hand: 0 });
  await assert.rejects(
    checkDropshipBuyable(db, empty.gs_id, { now: NOW }),
    (e) => e.code === "sold_out" && e.message === `${empty.gs_title} is sold out.`,
  );

  // The one unit is held by an open checkout: the cart check says sold out.
  await createDropshipCheckoutSession({ db, stripe: fakeStripe(), gsId: ok.gs_id, origin: "https://g.example", now: NOW });
  await assert.rejects(checkDropshipBuyable(db, ok.gs_id, { now: NOW }), (e) => e.code === "sold_out");
});

test("a checkout started from the cart sends Stripe's Back link to the cart", async () => {
  const { sqlite, db } = createDb();
  const row = insertRecord(sqlite);
  const stripe = fakeStripe();
  await createDropshipCheckoutSession({ db, stripe, gsId: row.gs_id, origin: "https://g.example", now: NOW, returnTo: "cart" });
  assert.equal(stripe.created[0].cancel_url, "https://g.example/cart");
  const again = insertRecord(sqlite);
  await createDropshipCheckoutSession({ db, stripe, gsId: again.gs_id, origin: "https://g.example", now: NOW });
  assert.equal(stripe.created[1].cancel_url, `https://g.example/shop/${again.gs_id}`);
});

const cartRows = (sqlite) =>
  sqlite.prepare("SELECT * FROM gearswipe_dropship_orders ORDER BY rowid").all();

test("a whole cart pays in one Stripe Checkout, one order line per item", async () => {
  const { sqlite, db } = createDb();
  const a = insertRecord(sqlite, { approved_selling_price_cents: 25000 });
  const b = insertRecord(sqlite, { approved_selling_price_cents: 30000 });
  const stripe = fakeStripe();
  const result = await createDropshipCartCheckoutSession({
    db,
    stripe,
    gsIds: [a.gs_id, b.gs_id, a.gs_id],
    origin: "https://g.example",
    now: NOW,
  });

  assert.equal(stripe.created.length, 1);
  const params = stripe.created[0];
  assert.deepEqual(
    params.line_items.map((item) => [item.price_data.product_data.name, item.price_data.unit_amount, item.quantity]),
    [
      [a.gs_title, 25000, 1],
      [b.gs_title, 30000, 1],
    ],
  );
  assert.equal(params.cancel_url, "https://g.example/cart");
  assert.equal(params.allow_promotion_codes, false);

  const rows = cartRows(sqlite);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.status === "pending" && row.checkout_id === rows[0].checkout_id));
  assert.match(rows[0].checkout_id, /^dsc_/);
  assert.equal(rows[0].stripe_session_id, result.sessionId);
  assert.equal(rows[1].stripe_session_id, null);
  assert.equal(params.metadata.gearswipe_dropship_order_id, rows[0].id);
  assert.equal(params.metadata.gearswipe_dropship_checkout_id, rows[0].checkout_id);
  assert.equal(result.lines.length, 2);
});

test("one sold-out item frees the whole cart and never reaches Stripe", async () => {
  const { sqlite, db } = createDb();
  const a = insertRecord(sqlite);
  const gone = insertRecord(sqlite, { qty_on_hand: 1 });
  await createDropshipCheckoutSession({ db, stripe: fakeStripe(), gsId: gone.gs_id, origin: "https://g.example", now: NOW });
  const stripe = fakeStripe();
  await assert.rejects(
    createDropshipCartCheckoutSession({ db, stripe, gsIds: [a.gs_id, gone.gs_id], origin: "https://g.example", now: NOW }),
    (error) => error.code === "sold_out" && error.productId === gone.gs_id,
  );
  assert.equal(stripe.created.length, 0);
  const cartLines = cartRows(sqlite).filter((row) => row.checkout_id);
  assert.equal(cartLines.length, 1);
  assert.equal(cartLines[0].status, "expired");
});

test("a stale stock check on any cart item stops the cart and names the item", async () => {
  const { sqlite, db } = createDb();
  const a = insertRecord(sqlite);
  const stale = insertRecord(sqlite, { availability_checked_at: NOW - (DROPSHIP_STOCK_MAX_AGE_DAYS + 1) * DAY });
  await assert.rejects(
    createDropshipCartCheckoutSession({ db, stripe: fakeStripe(), gsIds: [a.gs_id, stale.gs_id], origin: "https://g.example", now: NOW }),
    (error) => error.code === "stock_check_stale" && error.productId === stale.gs_id,
  );
  assert.equal(cartRows(sqlite).length, 0);
});

test("a cart counts as one open checkout toward the network cap", async () => {
  const { sqlite, db } = createDb();
  const ids = Array.from({ length: DROPSHIP_MAX_OPEN_HOLDS_PER_SHOPPER + 1 }, () => insertRecord(sqlite).gs_id);
  const holdKey = await shopperHoldKey("203.0.113.9", "secret");
  const result = await createDropshipCartCheckoutSession({
    db,
    stripe: fakeStripe(),
    gsIds: ids,
    origin: "https://g.example",
    now: NOW,
    holdKey,
  });
  assert.equal(result.lines.length, ids.length);
});

test("a cart of one item takes the single-item checkout", async () => {
  const { sqlite, db } = createDb();
  const a = insertRecord(sqlite);
  const stripe = fakeStripe();
  await createDropshipCartCheckoutSession({ db, stripe, gsIds: [a.gs_id], origin: "https://g.example", now: NOW });
  const [row] = cartRows(sqlite);
  assert.equal(row.checkout_id, null);
  assert.equal(stripe.created[0].metadata.gearswipe_dropship_checkout_id, undefined);
  assert.equal(stripe.created[0].cancel_url, "https://g.example/cart");
});

test("tax splits across cart lines to the cent", () => {
  assert.deepEqual(allocateTaxCents([25000, 30000], 4400), [2000, 2400]);
  assert.deepEqual(allocateTaxCents([1000, 1000, 1000], 100), [33, 33, 34]);
  assert.deepEqual(allocateTaxCents([500], 0), [0]);
});

test("a paid cart session marks every line paid, with its share of the tax", async () => {
  const { sqlite, db } = createDb();
  const a = insertRecord(sqlite, { approved_selling_price_cents: 25000 });
  const b = insertRecord(sqlite, { approved_selling_price_cents: 30000 });
  const started = await createDropshipCartCheckoutSession({
    db,
    stripe: fakeStripe(),
    gsIds: [a.gs_id, b.gs_id],
    origin: "https://g.example",
    now: NOW,
  });
  const session = {
    id: started.sessionId,
    payment_status: "paid",
    payment_intent: "pi_cart_1",
    amount_subtotal: 55000,
    amount_total: 59400,
    total_details: { amount_tax: 4400 },
    currency: "usd",
    metadata: {
      gearswipe_dropship_order_id: started.order.id,
      gearswipe_dropship_checkout_id: started.order.checkout_id,
    },
    customer_details: { email: "buyer@example.com", name: "Pat Buyer" },
    shipping_details: { name: "Pat Buyer", address: { line1: "1 Main St", city: "Islip", state: "NY", postal_code: "11751", country: "US" } },
  };
  assert.equal(isDropshipSession(session), true);
  const paid = await recordPaidDropshipSession(db, session, NOW + 1000);
  assert.equal(paid.status, "paid");
  assert.equal(paid.firstTime, true);
  assert.equal(paid.paymentWarning, null);
  assert.equal(paid.lines.length, 2);
  assert.equal(paid.order.id, started.order.id);
  const rows = cartRows(sqlite);
  assert.deepEqual(rows.map((row) => [row.status, row.tax_cents, row.total_cents, row.stripe_payment_intent]), [
    ["paid", 2000, 27000, "pi_cart_1"],
    ["paid", 2400, 32400, "pi_cart_1"],
  ]);
  assert.ok(rows.every((row) => row.buyer_email === "buyer@example.com"));

  const again = await recordPaidDropshipSession(db, session, NOW + 2000);
  assert.equal(again.firstTime, false);
  assert.equal((await getDropshipOrderLines(db, paid.order)).length, 2);
});

test("a cart paid with a different total is flagged against the cart's sum", async () => {
  const { sqlite, db } = createDb();
  const a = insertRecord(sqlite, { approved_selling_price_cents: 25000 });
  const b = insertRecord(sqlite, { approved_selling_price_cents: 30000 });
  const started = await createDropshipCartCheckoutSession({ db, stripe: fakeStripe(), gsIds: [a.gs_id, b.gs_id], origin: "https://g.example", now: NOW });
  const paid = await recordPaidDropshipSession(
    db,
    { id: started.sessionId, payment_status: "paid", amount_subtotal: 25000, amount_total: 25000, currency: "usd", metadata: { gearswipe_dropship_order_id: started.order.id } },
    NOW + 1000,
  );
  assert.match(paid.paymentWarning ?? "", /25000 cents before tax, but the order's price is 55000 cents/);
});

test("an expired cart session frees every line", async () => {
  const { sqlite, db } = createDb();
  const a = insertRecord(sqlite);
  const b = insertRecord(sqlite);
  const started = await createDropshipCartCheckoutSession({ db, stripe: fakeStripe(), gsIds: [a.gs_id, b.gs_id], origin: "https://g.example", now: NOW });
  await expireDropshipSession(db, { id: started.sessionId, metadata: { gearswipe_dropship_order_id: started.order.id } }, NOW + 1000);
  assert.deepEqual(cartRows(sqlite).map((row) => row.status), ["expired", "expired"]);
});

test("a new cart checkout in the same browser closes that browser's earlier cart", async () => {
  const { sqlite, db } = createDb();
  const a = insertRecord(sqlite);
  const b = insertRecord(sqlite);
  const holdOwner = await checkoutHoldOwner("0123456789abcdef0123456789abcdef");
  const stripe = fakeStripe();
  const first = await createDropshipCartCheckoutSession({ db, stripe, gsIds: [a.gs_id, b.gs_id], origin: "https://g.example", now: NOW, holdOwner });
  await createDropshipCartCheckoutSession({ db, stripe, gsIds: [a.gs_id, b.gs_id], origin: "https://g.example", now: NOW + 1000, holdOwner });
  assert.ok(stripe.expired.includes(first.sessionId));
  const firstLines = cartRows(sqlite).filter((row) => row.checkout_id === first.order.checkout_id);
  assert.deepEqual(firstLines.map((row) => row.status), ["expired", "expired"]);
});

test("purchase controls use only fresh, listed stock and existing Stripe readiness", async () => {
  const { sqlite, db } = createDb();
  const fresh = insertRecord(sqlite, { qty_on_hand: 1 });
  const held = insertRecord(sqlite, { qty_on_hand: 1 });
  const stale = insertRecord(sqlite, { availability_checked_at: NOW - 8 * DAY });
  const invalidLink = insertRecord(sqlite, { external_purchase_url: "not-a-cleared-link" });
  const hidden = insertRecord(sqlite, { state: "needs_review" });
  const linked = insertRecord(sqlite, { external_purchase_url: "https://www.amazon.com/dp/B000000001" });
  await createDropshipCheckoutSession({ db, stripe: fakeStripe(), gsId: held.gs_id, origin: "https://example.test", now: NOW });
  const options = {
    dropshipCheckout: true, now: NOW,
    stripeEnv: { STRIPE_SECRET_KEY: "sk_test_fixture", STRIPE_WEBHOOK_SECRET: "whsec_fixture" },
  };
  const lookup = async (overrides = {}, database = db) =>
    new Map((await loadListedInventoryProducts(database, { ...options, ...overrides })).map(p => [p.id, p]));
  const counted = [];
  const observed = { prepare(sql) { counted.push(sql); return db.prepare(sql); } };
  const byId = await lookup({}, observed);
  assert.equal(counted.length, 2, "one listing query and one aggregated availability query, not a query per product");
  assert.equal(byId.get(fresh.gs_id).checkoutAvailable, true);
  for (const row of [held, stale, invalidLink]) {
    assert.equal(byId.get(row.gs_id).checkoutAvailable, false, row.gs_id);
  }
  assert.equal(byId.get(hidden.gs_id), undefined);
  assert.equal(byId.get(linked.gs_id).actionType, "external");
  assert.equal(byId.get(linked.gs_id).checkoutAvailable, undefined);
  assert.equal((await lookup({ stripeEnv: { STRIPE_SECRET_KEY: "sk_test_fixture" } })).get(fresh.gs_id).checkoutAvailable, false);
  assert.equal((await lookup({ stripeEnv: { STRIPE_SECRET_KEY: "sk_live_fixture", STRIPE_WEBHOOK_SECRET: "whsec_fixture" }, liveModeEnabled: false })).get(fresh.gs_id).checkoutAvailable, false);
  assert.equal((await lookup({ dropshipCheckout: false })).get(fresh.gs_id).actionType, "external");

  // A cart cannot reserve more stock while the preview has a held unit, but
  // test holds never block the separately configured live pool.
  const live = await lookup({ stripeEnv: { STRIPE_SECRET_KEY: "sk_live_fixture", STRIPE_WEBHOOK_SECRET: "whsec_fixture" }, liveModeEnabled: true });
  assert.equal(live.get(held.gs_id).checkoutAvailable, true);
});

test("catalog keeps browse and external links when the checkout lookup fails", async () => {
  const { sqlite, db } = createDb();
  const local = insertRecord(sqlite);
  const external = insertRecord(sqlite, { external_purchase_url: "https://www.amazon.com/dp/B000000001" });
  const broken = {
    prepare(sql) {
      if (sql.includes("GROUP BY gs_id")) throw new Error("fixture checkout DB failure");
      return db.prepare(sql);
    },
  };
  const byId = new Map((await loadListedInventoryProducts(broken, {
    dropshipCheckout: true, now: NOW,
    stripeEnv: { STRIPE_SECRET_KEY: "sk_test_fixture", STRIPE_WEBHOOK_SECRET: "whsec_fixture" },
  })).map(p => [p.id, p]));
  assert.equal(byId.get(local.gs_id).checkoutAvailable, false);
  assert.equal(byId.get(external.gs_id).externalPurchaseUrl, external.external_purchase_url);
});
