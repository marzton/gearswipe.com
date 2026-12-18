import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  DROPSHIP_STOCK_MAX_AGE_DAYS,
  findDropshipProduct,
  reserveDropshipOrder,
} from "../lib/dropship-checkout.ts";
import { createOrder, insertLicenseKeys } from "../lib/license-pool.ts";
import { resolveOfferAvailability } from "../lib/product-offer-availability.ts";

import {
  PRODUCT_DESCRIPTION_MAX,
  productIsSoldHere,
  productJsonLd,
  productMetaDescription,
  productPageUrl,
  serializeJsonLd,
} from "../lib/product-structured-data.ts";
import { listedRowToStoreProduct } from "../lib/shop-catalog.ts";
import { storeProducts } from "../lib/store-catalog.ts";

const listedRow = {
  gs_id: "inv_test_pioneer",
  gs_title: 'Pioneer DMH-W3050NEX 6.8" Touchscreen Car Stereo',
  source_title: "6.8IN BT MLTI MEDIA RCVR",
  gs_description: "Wireless CarPlay and Android Auto on a 6.8 inch screen.",
  category: "Car audio",
  approved_selling_price_cents: 53000,
  external_purchase_url: null,
  source_url: "http://petraimages.com.s3.amazonaws.com/example.jpg",
};

test("a dropship product gets Product markup with a USD offer at its verified availability", () => {
  const product = listedRowToStoreProduct(listedRow, { dropshipCheckout: true });
  const data = productJsonLd(product, "InStock");

  assert.equal(data["@type"], "Product");
  assert.equal(data.name, listedRow.gs_title);
  assert.equal(data.sku, "inv_test_pioneer");
  assert.equal(data.url, "https://gearswipe.com/shop/inv_test_pioneer");
  assert.deepEqual(data.image, ["https://gearswipe.com/api/store/image?id=inv_test_pioneer"]);
  assert.deepEqual(data.offers, {
    "@type": "Offer",
    url: "https://gearswipe.com/shop/inv_test_pioneer",
    priceCurrency: "USD",
    price: "530.00",
    availability: "https://schema.org/InStock",
  });
  assert.equal(
    productJsonLd(product, "OutOfStock").offers.availability,
    "https://schema.org/OutOfStock",
  );
});

test("no offer is emitted when availability is unverified", () => {
  const product = listedRowToStoreProduct(listedRow, { dropshipCheckout: true });
  assert.equal("offers" in productJsonLd(product), false);
  assert.equal("offers" in productJsonLd(product, null), false);
});

test("a listed product that is not yet sold here gets no offer", () => {
  const product = listedRowToStoreProduct(listedRow, { dropshipCheckout: false });
  assert.equal(product.actionType, "external");
  assert.equal(productIsSoldHere(product), false);
  assert.equal("offers" in productJsonLd(product, "InStock"), false);
});

test("a product sold on another site gets no offer", () => {
  const product = listedRowToStoreProduct(
    { ...listedRow, external_purchase_url: "https://www.amazon.com/dp/B000000000" },
    { dropshipCheckout: true },
  );
  assert.equal("offers" in productJsonLd(product, "InStock"), false);
});

test("quote-only products get no offer", () => {
  // The catalog has no quote product since the custom PC build was removed
  // (Rob, Dec 18, 2026); the rule still holds for any that is added.
  const quote = { ...storeProducts[0], id: "quote-only", actionType: "quote", priceCents: null };
  assert.equal("offers" in productJsonLd(quote, "InStock"), false);
});

test("product page URLs encode the id", () => {
  assert.equal(productPageUrl({ id: "a b/c" }), "https://gearswipe.com/shop/a%20b%2Fc");
});

test("the meta description is trimmed to a word boundary", () => {
  const long = "word ".repeat(80);
  const description = productMetaDescription({ name: "Name", description: long });
  assert.ok(description.length <= PRODUCT_DESCRIPTION_MAX);
  assert.ok(description.endsWith("…"));
  assert.equal(productMetaDescription({ name: "Name", description: "  " }), "Name");
});

test("serialized markup cannot close its script element", () => {
  const product = listedRowToStoreProduct(
    { ...listedRow, gs_description: "</script><script>alert(1)</script>" },
    { dropshipCheckout: true },
  );
  const json = serializeJsonLd(productJsonLd(product, "InStock"));
  assert.equal(json.includes("<"), false);
  assert.equal(JSON.parse(json).description, "</script><script>alert(1)</script>");
});

const availabilityMigrations = [
  "0010_stripe_checkout.sql",
  "0011_inventory_manager.sql",
  "0012_inventory_external_purchase_url.sql",
  "0013_dropship_orders.sql",
  "0014_dropship_order_notifications.sql",
  "0015_dropship_order_ops.sql",
  "0016_dropship_hold_owner.sql",
  "0017_dropship_order_tax.sql",
  "0018_dropship_checkout_groups.sql",
].map((name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"));

function createDb() {
  const sqlite = new DatabaseSync(":memory:");
  for (const sql of availabilityMigrations) sqlite.exec(sql);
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

const DAY = 24 * 60 * 60 * 1000;
// Placeholder key shapes only; no request ever reaches Stripe in these tests.
const TEST_STRIPE = { stripeEnv: { STRIPE_SECRET_KEY: "sk_test_placeholder", STRIPE_WEBHOOK_SECRET: "whsec_fixture" }, liveModeEnabled: false };
const LIVE_STRIPE = { stripeEnv: { STRIPE_SECRET_KEY: "sk_live_placeholder", STRIPE_WEBHOOK_SECRET: "whsec_fixture" }, liveModeEnabled: true };

function insertListed(sqlite, gsId, availabilityCheckedAt, overrides = {}) {
  const row = {
    gs_id: gsId,
    source_provider: "petra",
    source_id: `SKU-${gsId}`,
    source_title: "Source title",
    source_evidence_ref: "feed:2026-12-10",
    source_payload_hash: "sha256:x",
    source_license_attribution: "Petra feed",
    retrieved_at: availabilityCheckedAt,
    normalization_version: "1",
    confidence: "high",
    dealer_cost_cents: 10000,
    map_cents: 20000,
    qty_on_hand: 2,
    availability_checked_at: availabilityCheckedAt,
    dropship_eligible: "confirmed",
    gs_title: "Listed product",
    gs_description: "Approved copy.",
    category: "Car audio",
    approved_selling_price_cents: 25000,
    state: "listed",
    state_changed_at: availabilityCheckedAt,
    external_purchase_url: null,
    ...overrides,
  };
  const columns = Object.keys(row);
  sqlite
    .prepare(
      `INSERT INTO inventory_records (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    )
    .run(...columns.map((c) => row[c]));
}

test("a dropship product is in stock only while its stock check is fresh", async () => {
  const { sqlite, db } = createDb();
  const now = Date.UTC(2026, 11, 18, 14, 0, 0);
  insertListed(sqlite, "inv_fresh", now - DAY);
  insertListed(sqlite, "inv_stale", now - (DROPSHIP_STOCK_MAX_AGE_DAYS + 1) * DAY);
  insertListed(sqlite, "inv_empty", now - DAY, { qty_on_hand: 0 });

  const check = (id) => resolveOfferAvailability(db, { id, actionType: "dropship" }, { ...TEST_STRIPE, now });
  assert.equal(await check("inv_fresh"), "InStock");
  assert.equal(await check("inv_stale"), "OutOfStock");
  // A record that no longer passes the dropship gates can't be verified.
  assert.equal(await check("inv_empty"), null);
  assert.equal(await check("inv_missing"), null);
});

test("a license-key product is in stock only while an unreserved key remains", async () => {
  const { db } = createDb();
  const key = { id: "windows-11-pro-key", actionType: "buy" };
  assert.equal(await resolveOfferAvailability(db, key, TEST_STRIPE), "OutOfStock");

  await insertLicenseKeys(db, key.id, ["KEY-ONE"]);
  assert.equal(await resolveOfferAvailability(db, key, TEST_STRIPE), "InStock");

  await createOrder(db, { productId: key.id, amountCents: 549 });
  assert.equal(await resolveOfferAvailability(db, key, TEST_STRIPE), "OutOfStock");
});

test("availability is unverified without a database, on errors, and for email-form items", async () => {
  const { db } = createDb();
  const key = { id: "windows-11-pro-key", actionType: "buy" };
  await insertLicenseKeys(db, key.id, ["KEY-ONE"]);
  assert.equal(await resolveOfferAvailability(undefined, key, TEST_STRIPE), null);
  assert.equal(await resolveOfferAvailability(db, { id: "yubikey-5-nfc", actionType: "buy" }, TEST_STRIPE), null);
  assert.equal(await resolveOfferAvailability(db, { id: "custom-pc-build", actionType: "quote" }, TEST_STRIPE), null);

  const broken = { prepare() { throw new Error("no such table"); } };
  assert.equal(await resolveOfferAvailability(broken, key, TEST_STRIPE), null);
});

test("no offer while Stripe checkout would refuse the request", async () => {
  const { db } = createDb();
  const key = { id: "windows-11-pro-key", actionType: "buy" };
  await insertLicenseKeys(db, key.id, ["KEY-ONE"]);

  assert.equal(await resolveOfferAvailability(db, key, { stripeEnv: {}, liveModeEnabled: false }), null);
  assert.equal(
    await resolveOfferAvailability(db, key, { ...LIVE_STRIPE, liveModeEnabled: false }),
    null,
  );
  assert.equal(
    await resolveOfferAvailability(db, key, { stripeEnv: { STRIPE_SECRET_KEY: "pk_test_x" }, liveModeEnabled: true }),
    null,
  );
  assert.equal(await resolveOfferAvailability(db, key, LIVE_STRIPE), "InStock");
});

test("a dropship product is out of stock once every unit is sold or held, per Stripe mode", async () => {
  const { sqlite, db } = createDb();
  const now = Date.UTC(2026, 11, 18, 14, 0, 0);
  insertListed(sqlite, "inv_last_unit", now - DAY, { qty_on_hand: 1 });
  const product = { id: "inv_last_unit", actionType: "dropship" };

  assert.equal(await resolveOfferAvailability(db, product, { ...TEST_STRIPE, now }), "InStock");

  const record = await findDropshipProduct(db, "inv_last_unit");
  assert.ok(await reserveDropshipOrder(db, { product: record, now, livemode: false }));
  assert.equal(await reserveDropshipOrder(db, { product: record, now, livemode: false }), null);

  assert.equal(await resolveOfferAvailability(db, product, { ...TEST_STRIPE, now }), "OutOfStock");
  // A test-mode hold never takes live stock.
  assert.equal(await resolveOfferAvailability(db, product, { ...LIVE_STRIPE, now }), "InStock");
});
