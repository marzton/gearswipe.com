import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { getDigitalOfferDraft, stageDigitalOffer } from "../lib/digital-offers.ts";

function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  for (const migration of ["0010_stripe_checkout.sql", "0020_digital_offer_drafts.sql"]) {
    sqlite.exec(readFileSync(new URL(`../migrations/${migration}`, import.meta.url), "utf8"));
  }
  const db = {
    prepare(sql) {
      return {
        bind(...params) {
          return {
            async first() {
              return sqlite.prepare(sql).get(...params) ?? null;
            },
          };
        },
      };
    },
  };
  return { sqlite, db };
}

const draft = {
  gsId: "offer-example",
  checkoutProductId: "legacy-license-id",
  title: "Example license",
  category: "Digital licenses",
  description: "Operator review required",
  operatorId: "operator-fixture",
};

test("digital offer migration starts empty and leaves existing order/key schemas intact", () => {
  const { sqlite } = fixture();
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gearswipe_digital_offer_drafts").get().n, 0);
  assert.deepEqual(sqlite.prepare("PRAGMA table_info(gearswipe_orders)").all().map(({ name }) => name), [
    "id", "product_id", "key_id", "amount_cents", "stripe_session_id", "status", "buyer_email", "created_at", "updated_at",
  ]);
  assert.ok(sqlite.prepare("PRAGMA table_info(gearswipe_license_keys)").all().some(({ name }) => name === "product_id"));
});

test("staging preserves checkout identity, records operator provenance and does not assume a price", async () => {
  const { sqlite, db } = fixture();
  assert.equal(await getDigitalOfferDraft(db, draft.gsId), null);
  const saved = await stageDigitalOffer(db, draft);
  assert.equal(saved.ok, true);
  assert.deepEqual({ ...saved.offer }, {
    gs_id: draft.gsId, checkout_product_id: draft.checkoutProductId, title: draft.title,
    category: draft.category, description: draft.description, proposed_price_cents: null,
    staged_by: draft.operatorId,
  });
  assert.deepEqual({ ...await getDigitalOfferDraft(db, draft.gsId) }, { ...saved.offer });
  assert.throws(() => sqlite.prepare("SELECT state, approved_selling_price_cents FROM gearswipe_digital_offer_drafts").get(), /no such column/);
});

test("duplicate canonical or checkout identity cannot overwrite another draft", async () => {
  const { db } = fixture();
  const first = await stageDigitalOffer(db, { ...draft, proposedPriceCents: 975 });
  assert.equal(first.ok, true);
  assert.equal((await stageDigitalOffer(db, { ...draft, title: "Replacement", proposedPriceCents: 1500 })).code, "duplicate");
  assert.equal((await stageDigitalOffer(db, { ...draft, gsId: "another-offer", proposedPriceCents: 1500 })).code, "duplicate");
  assert.equal((await getDigitalOfferDraft(db, draft.gsId)).proposed_price_cents, 975);
});

test("draft validation fails closed before writing invalid identities, operator or prices", async () => {
  const { sqlite, db } = fixture();
  for (const bad of [
    { gsId: "../draft" }, { checkoutProductId: " " }, { operatorId: "" },
    { category: " " }, { proposedPriceCents: 0 }, { proposedPriceCents: -1 },
    { proposedPriceCents: 1.5 }, { proposedPriceCents: 100_000_000 },
  ]) {
    assert.equal((await stageDigitalOffer(db, { ...draft, ...bad })).code, "invalid_input");
  }
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gearswipe_digital_offer_drafts").get().n, 0);
});
