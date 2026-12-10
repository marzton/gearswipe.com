import test from "node:test";
import assert from "node:assert/strict";
import { verifyStagedCatalog } from "../scripts/verify-staged-catalog.mjs";

const input = { url: "https://catalog-preview.example", published: "fixture-one", draft: "fixture-two", title: "Updated sample", oldTitle: "Original sample" };
const html = (body, status = 200) => new Response(body, { status, headers: { "content-type": "text/html" } });

test("checks the shop, published title and unpublished 404 using GET", async () => {
  const seen = [];
  const result = await verifyStagedCatalog(input, async (url, options) => {
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    seen.push(url.pathname);
    if (url.pathname === "/shop") return html('<a href="/products/fixture-one">Updated sample</a>');
    if (url.pathname === "/products/fixture-one") return html("<h1>Updated sample</h1>");
    return html("Not found", 404);
  });
  assert.equal(seen.length, 3);
  assert.deepEqual(result, { shop: 200, published: 200, draft: 404, expectedTitle: true });
});

test("rejects production and insecure origins before any network request", async () => {
  for (const url of ["https://gearswipe.com", "https://www.gearswipe.com.", "http://preview.example"]) {
    await assert.rejects(verifyStagedCatalog({ ...input, url }, () => assert.fail()), /dedicated HTTPS/);
  }
});

test("rejects a visible draft and a stale product title", async () => {
  const fake = (visibleDraft) => async (url) =>
    url.pathname === "/shop" ? html('<a href="/products/fixture-one">Updated sample</a>') :
      url.pathname.endsWith("fixture-one") ? html("<h1>Original sample</h1>") :
        html("Draft", visibleDraft ? 200 : 404);
  await assert.rejects(verifyStagedCatalog(input, fake(true)), /Draft route/);
  await assert.rejects(verifyStagedCatalog(input, fake(false)), /stale/);
});
