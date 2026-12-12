import assert from "node:assert/strict";
import test from "node:test";
import { fetchMedusaProducts, medusaPilotConfig } from "../lib/medusa-catalog.ts";

const cfg = { origin: "https://commerce.example", key: "pk_fixture" };

test("the Medusa catalog is off by default and barred on live domains", () => {
  const previous = globalThis.__GEARSWIPE_ENV__;
  try {
    globalThis.__GEARSWIPE_ENV__ = { GEARSWIPE_CATALOG_PROVIDER: "" };
    assert.equal(medusaPilotConfig("preview.example"), null);
    globalThis.__GEARSWIPE_ENV__ = {
      GEARSWIPE_CATALOG_PROVIDER: "medusa-preview",
      GEARSWIPE_CATALOG_PREVIEW_HOST: "preview.example",
      MEDUSA_STORE_ORIGIN: cfg.origin,
      MEDUSA_STORE_PUBLISHABLE_KEY: cfg.key,
    };
    assert.equal(medusaPilotConfig("random.example"), null);
    assert.deepEqual(medusaPilotConfig("preview.example"), cfg);
    for (const host of ["gearswipe.com", "www.gearswipe.com"]) {
      globalThis.__GEARSWIPE_ENV__.GEARSWIPE_CATALOG_PREVIEW_HOST = host;
      assert.equal(medusaPilotConfig(host), null);
    }
  } finally {
    globalThis.__GEARSWIPE_ENV__ = previous;
  }
});

test("reads the channel-scoped Store API and keeps only the requested handle", async () => {
  const product = { handle: "test-jacket", title: "Test jacket", description: "Test", variants: [{ title: "Medium" }] };
  const result = await fetchMedusaProducts(cfg, { handle: product.handle }, async (url, init) => {
    assert.equal(url.pathname, "/store/products");
    assert.equal(url.searchParams.get("handle"), "test-jacket");
    assert.equal(init.method, "GET");
    assert.equal(init.headers["x-publishable-api-key"], cfg.key);
    assert.equal(init.redirect, "error");
    return Response.json({ products: [product], count: 1 });
  });
  assert.deepEqual(result, { products: [{ handle: product.handle, title: product.title, description: product.description, thumbnail: null, variants: ["Medium"] }], more: false });
  const notFound = await fetchMedusaProducts(cfg, { handle: "draft" },
    async () => Response.json({ products: [product], count: 1 }));
  assert.deepEqual(notFound.products, []);
});

test("keeps an http(s) thumbnail and drops anything else", async () => {
  const withImage = { handle: "mug", title: "Mug", description: null, thumbnail: "https://cdn.example/mug.png", variants: [] };
  const result = await fetchMedusaProducts(cfg, {}, async () =>
    Response.json({ products: [withImage, { ...withImage, handle: "bad", thumbnail: "javascript:alert(1)" }], count: 2 }));
  assert.equal(result.products[0].thumbnail, "https://cdn.example/mug.png");
  assert.equal(result.products[1].thumbnail, null);
});

test("paginates, rejects invalid handles before sending requests, and fails closed", async () => {
  const list = await fetchMedusaProducts(cfg, { page: 2 }, async (url) => {
    assert.equal(url.searchParams.get("offset"), "24");
    return Response.json({ products: [], count: 51 });
  });
  assert.equal(list.more, true);
  assert.deepEqual(await fetchMedusaProducts(cfg, { handle: "../admin" }, () => assert.fail()), { products: [], more: false });
  await assert.rejects(fetchMedusaProducts(cfg, {}, async () => new Response("", { status: 503 })), /unavailable/);
  await assert.rejects(fetchMedusaProducts(cfg, {}, async () => Response.json({ objects: [] })), /Unexpected/);
});
