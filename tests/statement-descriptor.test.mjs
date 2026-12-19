import assert from "node:assert/strict";
import test from "node:test";

import { buildDropshipCartSessionParams, buildDropshipSessionParams } from "../lib/dropship-checkout.ts";
import { GEARSWIPE_STATEMENT_DESCRIPTOR_SUFFIX } from "../lib/statement-descriptor.ts";

// The shared account prefix set in the Stripe Dashboard.
const ACCOUNT_PREFIX = "GOLDSHORE";

const product = {
  gs_id: "inv_x",
  gs_title: "Title",
  source_title: "Src",
  gs_description: null,
  source_provider: "petra",
  source_id: "SKU",
  approved_selling_price_cents: 12345,
  qty_on_hand: 1,
  availability_checked_at: Date.now(),
};

test("the suffix meets Stripe's rules and always fits after the prefix", () => {
  const suffix = GEARSWIPE_STATEMENT_DESCRIPTOR_SUFFIX;
  assert.match(suffix, /[A-Za-z]/, "needs at least one letter");
  assert.doesNotMatch(suffix, /[<>\\'"*]/, "no restricted characters");
  assert.match(suffix, /^[\x20-\x7E]+$/, "Latin characters only");
  // Stripe always reserves at least 10 characters for the suffix.
  assert.ok(suffix.length <= 10, "10 characters or fewer always fits");
  const full = `${ACCOUNT_PREFIX}* ${suffix}`;
  assert.equal(full, "GOLDSHORE* GEARSWIPE");
  assert.ok(full.length <= 22);
});

test("single-item and cart checkouts carry the suffix alongside metadata", () => {
  const single = buildDropshipSessionParams({ product, orderId: "dso_1", origin: "https://gearswipe.com", sessionExpiresAt: 1 });
  assert.equal(single.payment_intent_data.statement_descriptor_suffix, "GEARSWIPE");
  assert.equal(single.payment_intent_data.metadata.gearswipe_dropship_order_id, "dso_1");

  const cart = buildDropshipCartSessionParams({
    products: [product],
    checkoutId: "dsc_1",
    leadOrderId: "dso_1",
    origin: "https://gearswipe.com",
    sessionExpiresAt: 1,
  });
  assert.equal(cart.payment_intent_data.statement_descriptor_suffix, "GEARSWIPE");
});
