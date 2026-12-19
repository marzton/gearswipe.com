import assert from "node:assert/strict";
import test from "node:test";

import { storeProducts } from "../lib/store-catalog.ts";

/**
 * Lane 2: /shop/[slug] generateMetadata + /shop index metadata, verified
 * end-to-end against the built worker's rendered HTML (same harness as
 * tests/rendered-html.test.mjs). In the test env there is no D1 binding, so
 * findShopProduct resolves from the static catalog only — which is exactly
 * the data these assertions derive their expectations from.
 */

async function render(path) {
  // @cloudflare/vite-plugin 2.x emits the built Worker bundle in its Build
  // Output directory instead of dist/server (the 1.x location).
  const workerUrl = new URL(
    "../.cloudflare/output/v1/workers/default/bundle/index.js",
    import.meta.url,
  );
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}-${path}`);
  const { default: worker } = await import(workerUrl.href);

  return worker.fetch(
    new Request(`http://localhost${path}`, {
      headers: { accept: "text/html" },
    }),
    {
      ASSETS: {
        fetch: async () => new Response("Not found", { status: 404 }),
      },
    },
    {
      waitUntil() {},
      passThroughOnException() {},
    },
  );
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Returns the content="" of the <meta> tag carrying the given name/property, or null. */
function metaContent(html, attr, key) {
  const tagPattern = /<meta\b[^>]*>/gi;
  for (const match of html.matchAll(tagPattern)) {
    const tag = match[0];
    if (tag.includes(`${attr}="${key}"`)) {
      const content = tag.match(/\bcontent="([^"]*)"/);
      return content ? content[1] : null;
    }
  }
  return null;
}

function skipIfCloudflareModules(error, t) {
  if (
    error &&
    error.code === "ERR_UNSUPPORTED_ESM_URL_SCHEME" &&
    typeof error.message === "string" &&
    error.message.includes("cloudflare:")
  ) {
    t.skip("Cloudflare modules not available in Node.js test environment");
    return true;
  }
  return false;
}

const plainProduct = storeProducts.find((product) => product.id === "windows-11-pro-key");
const imageProduct = storeProducts.find((product) => product.imageUrl);

test("product page renders generateMetadata title, description, and product OG tags", async (t) => {
  assert.ok(plainProduct, "fixture product windows-11-pro-key exists in the static catalog");
  let response;
  try {
    response = await render(`/shop/${plainProduct.id}`);
  } catch (error) {
    if (skipIfCloudflareModules(error, t)) return;
    throw error;
  }
  assert.equal(response.status, 200);
  const html = await response.text();

  const expectedTitle = `${plainProduct.name} | GearSwipe`;
  assert.match(html, new RegExp(`<title>${escapeRegExp(expectedTitle)}</title>`));
  assert.equal(metaContent(html, "name", "description"), plainProduct.description);
  assert.equal(metaContent(html, "property", "og:title"), expectedTitle);
  assert.equal(metaContent(html, "property", "og:description"), plainProduct.description);
  assert.equal(metaContent(html, "property", "og:type"), "product");
});

test("og:image follows product.imageUrl (present only when the product has one)", async (t) => {
  let response;
  try {
    response = await render(`/shop/${plainProduct.id}`);
  } catch (error) {
    if (skipIfCloudflareModules(error, t)) return;
    throw error;
  }
  assert.equal(response.status, 200);
  const html = await response.text();
  // windows-11-pro-key has no imageUrl, so no og:image may be emitted.
  assert.equal(metaContent(html, "property", "og:image"), null);

  if (!imageProduct) {
    t.skip("no static catalog product with imageUrl; positive og:image branch unexercised");
    return;
  }
  const imageResponse = await render(`/shop/${imageProduct.id}`);
  assert.equal(imageResponse.status, 200);
  const imageHtml = await imageResponse.text();
  assert.equal(metaContent(imageHtml, "property", "og:image"), imageProduct.imageUrl);
});

test("unknown slug gets no product metadata (generateMetadata returns {})", async (t) => {
  let response;
  try {
    response = await render("/shop/no-such-product-lane2");
  } catch (error) {
    if (skipIfCloudflareModules(error, t)) return;
    throw error;
  }
  assert.equal(response.status, 404);
  const html = await response.text();
  assert.doesNotMatch(html, /<title>[^<]*\| GearSwipe<\/title>/);
  assert.equal(metaContent(html, "property", "og:type"), null);
});

test("shop index renders its static metadata", async (t) => {
  let response;
  try {
    response = await render("/shop");
  } catch (error) {
    if (skipIfCloudflareModules(error, t)) return;
    throw error;
  }
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<title>Shop \| GearSwipe<\/title>/);
  assert.match(metaContent(html, "name", "description") ?? "", /clean catalog/i);
  assert.equal(metaContent(html, "property", "og:title"), "Shop | GearSwipe");
  assert.equal(metaContent(html, "property", "og:type"), "website");
});
