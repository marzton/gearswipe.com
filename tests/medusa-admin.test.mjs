import assert from "node:assert/strict";
import test from "node:test";

import { getMedusaAdminConfig, pushMedusaDraft } from "../lib/inventory/medusa-admin.ts";

function withEnv(vars, fn) {
  const previous = { ...process.env };
  for (const [key, value] of Object.entries(vars)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return fn();
  } finally {
    for (const key of Object.keys(vars)) delete process.env[key];
    Object.assign(process.env, previous);
  }
}

test("config: returns null when either env var is missing", () => {
  withEnv({ MEDUSA_STORE_ORIGIN: undefined, MEDUSA_ADMIN_SECRET_KEY: undefined }, () => {
    assert.equal(getMedusaAdminConfig(), null);
  });
  withEnv({ MEDUSA_STORE_ORIGIN: "https://store.example.com", MEDUSA_ADMIN_SECRET_KEY: undefined }, () => {
    assert.equal(getMedusaAdminConfig(), null);
  });
  withEnv({ MEDUSA_STORE_ORIGIN: undefined, MEDUSA_ADMIN_SECRET_KEY: "sk_test" }, () => {
    assert.equal(getMedusaAdminConfig(), null);
  });
});

test("config: rejects an origin with a path, query, credentials, or non-https (except localhost)", () => {
  const bad = [
    "https://store.example.com/admin",
    "https://store.example.com/?x=1",
    "https://user:pass@store.example.com",
    "http://store.example.com",
  ];
  for (const origin of bad) {
    withEnv({ MEDUSA_STORE_ORIGIN: origin, MEDUSA_ADMIN_SECRET_KEY: "sk_test" }, () => {
      assert.equal(getMedusaAdminConfig(), null, `expected ${origin} to be rejected`);
    });
  }
});

test("config: accepts a plain https origin, and http only for localhost", () => {
  withEnv({ MEDUSA_STORE_ORIGIN: "https://store.example.com", MEDUSA_ADMIN_SECRET_KEY: "sk_test" }, () => {
    assert.deepEqual(getMedusaAdminConfig(), { origin: "https://store.example.com", secretKey: "sk_test" });
  });
  withEnv({ MEDUSA_STORE_ORIGIN: "http://localhost:9000", MEDUSA_ADMIN_SECRET_KEY: "sk_test" }, () => {
    assert.deepEqual(getMedusaAdminConfig(), { origin: "http://localhost:9000", secretKey: "sk_test" });
  });
});

function fakeFetch(handler) {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url: url.toString(), init });
    return handler(url, init);
  };
  fetchFn.calls = calls;
  return fetchFn;
}

const config = { origin: "https://store.example.com", secretKey: "sk_live_abc" };

test("create: posts to /admin/products with Basic auth (the raw key, not Bearer), draft status, and the approved price in major units", async () => {
  const fetchFn = fakeFetch(async () =>
    new Response(JSON.stringify({ product: { id: "prod_new123" } }), { status: 200 }),
  );

  const result = await pushMedusaDraft(
    config,
    {
      gsId: "inv_42",
      title: "YubiKey 5 NFC",
      description: "Hardware security key.",
      approvedSellingPriceCents: 2599,
      existingMedusaProductId: null,
    },
    fetchFn,
  );

  assert.equal(result.medusaProductId, "prod_new123");
  assert.equal(fetchFn.calls.length, 1);
  const { url, init } = fetchFn.calls[0];
  assert.equal(url, "https://store.example.com/admin/products");
  assert.equal(init.method, "POST");
  assert.equal(init.headers.authorization, "Basic sk_live_abc");
  const body = JSON.parse(init.body);
  assert.equal(body.status, "draft");
  assert.equal(body.external_id, "inv_42");
  assert.equal(body.title, "YubiKey 5 NFC");
  assert.equal(body.variants[0].prices[0].amount, 25.99);
  assert.equal(body.variants[0].prices[0].currency_code, "usd");
});

test("re-push: posts to /admin/products/:id and returns the same id — never a second product", async () => {
  const fetchFn = fakeFetch(async () => new Response(JSON.stringify({ product: { id: "prod_existing" } }), { status: 200 }));

  const result = await pushMedusaDraft(
    config,
    {
      gsId: "inv_42",
      title: "YubiKey 5 NFC",
      description: null,
      approvedSellingPriceCents: 2599,
      existingMedusaProductId: "prod_existing",
    },
    fetchFn,
  );

  assert.equal(result.medusaProductId, "prod_existing");
  assert.equal(fetchFn.calls[0].url, "https://store.example.com/admin/products/prod_existing");
});

test("create: a non-ok response throws with Medusa's own error message, not a generic failure", async () => {
  const fetchFn = fakeFetch(
    async () => new Response(JSON.stringify({ message: "Invalid request: title is required" }), { status: 400 }),
  );

  await assert.rejects(
    () =>
      pushMedusaDraft(
        config,
        { gsId: "inv_1", title: "X", description: null, approvedSellingPriceCents: 100, existingMedusaProductId: null },
        fetchFn,
      ),
    /Invalid request: title is required/,
  );
});

test("create: a response with no product id throws rather than returning a falsy id", async () => {
  const fetchFn = fakeFetch(async () => new Response(JSON.stringify({ product: {} }), { status: 200 }));

  await assert.rejects(
    () =>
      pushMedusaDraft(
        config,
        { gsId: "inv_1", title: "X", description: null, approvedSellingPriceCents: 100, existingMedusaProductId: null },
        fetchFn,
      ),
    /returned no product id/,
  );
});
