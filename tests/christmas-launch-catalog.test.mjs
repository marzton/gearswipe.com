import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { searchCatalog } from "../lib/catalog-search.ts";
import { summarizeCart } from "../lib/cart.ts";
import {
  createCheckoutSessionForProduct,
  isStripeCheckoutProduct,
  StripeCheckoutError,
} from "../lib/stripe-checkout.ts";
import {
  findPreviewStoreProduct,
  findStoreProduct,
  isStripeCheckoutProductId,
  previewStoreProducts,
  storeProducts,
} from "../lib/store-catalog.ts";

/**
 * Christmas Eve launch candidates (Petra physical goods), Dec 10, 2026.
 * Expectations below are pinned to the Petra dealer feed pulled
 * 2026-12-10 10:20 ET and the Petra→Amazon match of the same day.
 * List prices are Robert-approved; where Amazon's street price sat below
 * Petra MAP, the list price is MAP (hard floor). The one approved
 * exception is the DMH-W3050NEX ($429.99 against a $530 feed MAP),
 * approved by Robert with the match data in hand and flagged in the PR.
 */
const EXPECTED = {
  "pioneer-dmh-wt5000nex": { priceCents: 69999, mapCents: 0, sku: "PIODMHWT5000NEX", upc: "884938519021", asin: "B0F1PJXVWN" },
  "pioneer-dmh-w3050nex": { priceCents: 42999, mapCents: 53000, sku: "PIODMHW3050NEX", upc: "884938514743", asin: "B0DFZL6MBJ" },
  "pioneer-ts-wx1210a": { priceCents: 37000, mapCents: 37000, sku: "PIOTSWX1210A", upc: "884938379823", asin: "B0794XV3VN" },
  "pioneer-dmh-wt6000nex": { priceCents: 110000, mapCents: 110000, sku: "PIODMHWT6000NEX", upc: "884938518895", asin: "B0DH5PR24Y" },
  "pioneer-dmh-wt8000nex": { priceCents: 130000, mapCents: 130000, sku: "PIODMHWT8000NE", upc: "884938538053", asin: null },
  "pioneer-ts-a3000lb": { priceCents: 28000, mapCents: 28000, sku: "PIOTSA3000LB", upc: "884938446655", asin: null },
  "pioneer-ts-a2000lb": { priceCents: 20000, mapCents: 20000, sku: "PIOTSA2000LB", upc: "884938450447", asin: null },
  "hiboost-home-lite": { priceCents: 39999, mapCents: 34999, sku: "HBSF10GB5SBTW", upc: "199874723822", asin: null },
  "hiboost-15k-smart-link": { priceCents: 89999, mapCents: 89999, sku: "HBSF20G5SIOT", upc: "855671006796", asin: null },
};
const LAUNCH_IDS = Object.keys(EXPECTED);
const APPROVED_MAP_EXCEPTION = "pioneer-dmh-w3050nex";

test("the launch set is exactly the nine approved products, all in preview", () => {
  assert.deepEqual(
    previewStoreProducts.map((p) => p.id).sort(),
    [...LAUNCH_IDS].sort(),
  );
  for (const product of previewStoreProducts) {
    const expected = EXPECTED[product.id];
    assert.equal(product.actionType, "external", product.id);
    assert.equal(product.priceCents, expected.priceCents, product.id);
    assert.equal(
      product.priceLabel,
      new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(expected.priceCents / 100),
      product.id,
    );
    // Nothing is cleared in this build: no buy link may be populated.
    assert.equal(product.externalPurchaseUrl, undefined, product.id);
    // Provenance traces to the exact Petra feed row.
    assert.equal(product.source?.provider, "Petra Industries", product.id);
    assert.equal(product.source?.sku, expected.sku, product.id);
    assert.equal(product.source?.upc, expected.upc, product.id);
    assert.equal(product.source?.retrievedAt, "2026-12-10", product.id);
    // Image comes from the supplier's own feed image for that SKU.
    assert.equal(
      product.imageUrl,
      `http://petraimages.com.s3.amazonaws.com/600x600/${expected.sku}.jpg`,
      product.id,
    );
    // ASIN evidence recorded only where the match verified the exact model.
    assert.equal(product.amazonAsin ?? null, expected.asin, product.id);
    assert.ok(product.specs && product.specs.length >= 5, product.id);
    assert.equal(findPreviewStoreProduct(product.id), product, product.id);
  }
});

test("list prices respect the MAP floor, with one documented approved exception", () => {
  for (const product of previewStoreProducts) {
    const { mapCents } = EXPECTED[product.id];
    if (product.id === APPROVED_MAP_EXCEPTION) {
      assert.equal(product.priceCents, 42999);
      continue;
    }
    assert.ok(
      product.priceCents >= mapCents,
      `${product.id} lists at ${product.priceCents}, below MAP ${mapCents}`,
    );
  }
});

test("HiBoost Home Lite publishes no coverage-area claim (Robert's hold)", () => {
  const product = findPreviewStoreProduct("hiboost-home-lite");
  const copy = [product.description, ...(product.specs ?? []).map((s) => `${s.label} ${s.value}`)].join(" ");
  assert.doesNotMatch(copy, /sq\.?\s*ft|square feet|coverage/i);
});

test("launch copy is GearSwipe-written, not pasted supplier text", () => {
  for (const product of previewStoreProducts) {
    const copy = [product.description, ...(product.specs ?? []).map((s) => s.value)].join(" ");
    assert.doesNotMatch(copy, /&bull;|\(R\)|\(TM\)|HIBOOST\(|PIONEER\(/, product.id);
  }
});

test("preview products are invisible to every public catalog path", () => {
  for (const id of LAUNCH_IDS) {
    assert.equal(findStoreProduct(id), null, id);
    assert.equal(isStripeCheckoutProductId(id), false, id);
    assert.equal(isStripeCheckoutProduct(findStoreProduct(id)), false, id);
  }
  assert.ok(storeProducts.every((p) => !LAUNCH_IDS.includes(p.id)));
  for (const query of ["", "Pioneer", "HiBoost", "subwoofer", "booster"]) {
    const hits = searchCatalog(query).map((r) => r.id);
    assert.ok(hits.every((id) => !LAUNCH_IDS.includes(id)), `query ${query}`);
  }
});

test("preview products cannot enter a cart summary", () => {
  const summary = summarizeCart(
    LAUNCH_IDS.map((productId) => ({ productId, quantity: 2 })),
  );
  assert.equal(summary.lines.length, 0);
  assert.equal(summary.itemCount, 0);
  assert.equal(summary.subtotalCents, 0);
});

test("preview products can never start a Stripe checkout", async () => {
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
  for (const id of LAUNCH_IDS) {
    await assert.rejects(
      () =>
        createCheckoutSessionForProduct({
          db: {},
          stripe: fakeStripe,
          productId: id,
          origin: "https://gearswipe.example",
        }),
      (error) => error instanceof StripeCheckoutError && error.code === "unknown_product",
      id,
    );
  }
  assert.equal(stripeCalled, false);
});

test("cleared-state rendering exists in the shared templates (buy link vs not-yet-available)", () => {
  const catalog = readFileSync(new URL("../components/storefront-catalog.tsx", import.meta.url), "utf8");
  const objectPage = readFileSync(new URL("../app/shop/[slug]/page.tsx", import.meta.url), "utf8");
  for (const source of [catalog, objectPage]) {
    assert.match(source, /externalPurchaseUrl/);
    assert.match(source, /Not yet available/);
    assert.match(source, /Buy on Amazon|actionLabel/);
  }
  // No public file may carry a launch-date availability promise.
  for (const source of [catalog, objectPage]) {
    assert.doesNotMatch(source, /Dec 24|December 24|Available Dec/);
  }
});
