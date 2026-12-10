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

test("refuses to send Access credentials to an origin that is not approved", async () => {
  const headers = { "CF-Access-Client-Id": "test-id", "CF-Access-Client-Secret": "test-secret" };
  let calls = 0;
  await assert.rejects(
    verifyStagedCatalog({ ...input, headers }, async () => { calls += 1; return html("x"); }),
    /Refusing to send credential headers/,
  );
  await assert.rejects(
    verifyStagedCatalog({ ...input, headers, approvedOrigins: ["https://other-preview.example"] },
      async () => { calls += 1; return html("x"); }),
    /Refusing to send credential headers/,
  );
  assert.equal(calls, 0);
});

test("refuses to send a non-Access credential header to an unapproved origin", async () => {
  let calls = 0;
  const counting = async () => { calls += 1; return html("x"); };
  for (const headers of [
    { Authorization: "Bearer test-token" },
    { "X-Api-Key": "test-key" },
    { Cookie: "session=test" },
  ]) {
    await assert.rejects(
      verifyStagedCatalog({ ...input, headers }, counting),
      /Refusing to send credential headers/,
    );
    await assert.rejects(
      verifyStagedCatalog({ ...input, headers, approvedOrigins: ["https://other-preview.example"] }, counting),
      /Refusing to send credential headers/,
    );
  }
  assert.equal(calls, 0);
});

test("sends a non-Access credential header to an explicitly approved origin", async () => {
  const result = await verifyStagedCatalog(
    { ...input, headers: { Authorization: "Bearer test-token" }, approvedOrigins: ["https://catalog-preview.example"] },
    async (url, options) => {
      assert.equal(options.headers.Authorization, "Bearer test-token");
      if (url.pathname === "/shop") return html('<a href="/products/fixture-one">Updated sample</a>');
      if (url.pathname === "/products/fixture-one") return html("<h1>Updated sample</h1>");
      return html("Not found", 404);
    },
  );
  assert.equal(result.published, 200);
});

test("non-credential caller headers do not trip the origin guard", async () => {
  const result = await verifyStagedCatalog(
    { ...input, headers: { "X-Preview-Probe": "1" } },
    async (url) => {
      if (url.pathname === "/shop") return html('<a href="/products/fixture-one">Updated sample</a>');
      if (url.pathname === "/products/fixture-one") return html("<h1>Updated sample</h1>");
      return html("Not found", 404);
    },
  );
  assert.equal(result.published, 200);
});

test("sends Access credentials to an explicitly approved staging origin", async () => {
  const headers = { "CF-Access-Client-Id": "test-id", "CF-Access-Client-Secret": "test-secret" };
  const result = await verifyStagedCatalog(
    { ...input, headers, approvedOrigins: ["https://catalog-preview.example"] },
    async (url, options) => {
      assert.equal(options.headers["CF-Access-Client-Id"], "test-id");
      if (url.pathname === "/shop") return html('<a href="/products/fixture-one">Updated sample</a>');
      if (url.pathname === "/products/fixture-one") return html("<h1>Updated sample</h1>");
      return html("Not found", 404);
    },
  );
  assert.equal(result.published, 200);
});

test("fails when the title appears only inside a JSON-LD script block", async () => {
  const jsonLd = '<script type="application/ld+json">{"@type":"Product","name":"Updated sample"}</script>';
  await assert.rejects(
    verifyStagedCatalog(input, async (url) => {
      if (url.pathname === "/shop") {
        return html('<a href="/products/fixture-one">Updated sample</a>');
      }
      if (url.pathname === "/products/fixture-one") return html(jsonLd + "<h1>Something else</h1>");
      return html("Not found", 404);
    }),
    /missing or stale/,
  );
});

test("fails when the title appears only in page chrome (nav or footer)", async () => {
  await assert.rejects(
    verifyStagedCatalog(input, async (url) => {
      if (url.pathname === "/shop") {
        return html('<nav><a href="/products/fixture-one">Updated sample</a></nav><main><a href="/products/fixture-one">View the fixture</a></main>');
      }
      if (url.pathname === "/products/fixture-one") {
        return html("<h1>Fixture</h1><footer><h2>Updated sample</h2></footer>");
      }
      return html("Not found", 404);
    }),
    /missing or stale/,
  );
});

test("rejects a visible draft and a stale product title", async () => {
  const fake = (visibleDraft) => async (url) =>
    url.pathname === "/shop" ? html('<a href="/products/fixture-one">Updated sample</a>') :
      url.pathname.endsWith("fixture-one") ? html("<h1>Original sample</h1>") :
        html("Draft", visibleDraft ? 200 : 404);
  await assert.rejects(verifyStagedCatalog(input, fake(true)), /Draft route/);
  await assert.rejects(verifyStagedCatalog(input, fake(false)), /stale/);
});
