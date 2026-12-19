import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

const templateRoot = new URL("../", import.meta.url);
const pagePath = new URL("../app/page.tsx", import.meta.url);
const mailFormsPath = new URL("../components/mail-forms.tsx", import.meta.url);

async function render() {
  // @cloudflare/vite-plugin 2.x emits the built Worker bundle in its Build
  // Output directory instead of dist/server (the 1.x location).
  const workerUrl = new URL(
    "../.cloudflare/output/v1/workers/default/bundle/index.js",
    import.meta.url,
  );
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);

  return worker.fetch(
    new Request("http://localhost/", {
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

test("serves the GearSwipe landing page at /", async (t) => {
  try {
    const response = await render();
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

    const html = await response.text();
    assert.match(html, /<title>GearSwipe — Quality survives the swipe\.<\/title>/i);
    assert.match(html, /Quality survives the swipe\./i);
    assert.match(
      html,
      /We find products worth owning, test what marketing doesn't/i,
    );
    assert.match(html, /Current field test/i);
    assert.match(html, /Explore field tests/i);
    assert.doesNotMatch(html, /codex-preview|react-loading-skeleton|Your site is taking shape|instruction/i);
  } catch (error) {
    if (error.code === 'ERR_UNSUPPORTED_ESM_URL_SCHEME' && error.message.includes('cloudflare:')) {
      t.skip("Cloudflare modules not available in Node.js test environment");
      return;
    }
    throw error;
  }
});

test("keeps the current site free of starter skeleton fixtures", async () => {
  const [page, mailForms] = await Promise.all([
    readFile(pagePath, "utf8"),
    readFile(mailFormsPath, "utf8"),
  ]);

  assert.match(page, /Quality survives the swipe\./i);
  // The Phase 0 consolidation (docs/SHOP-UX-PLAN.md §3) retired the /store
  // page; the contact and subscribe forms the mail worker routes into now
  // live in the shared mail-forms component rendered on /shop.
  assert.match(mailForms, /Talk to Gearswipe/i);
  assert.match(mailForms, /\/api\/contact/);
  assert.match(mailForms, /\/api\/subscribe/);
  await assert.rejects(access(new URL("../app/_sites-preview", templateRoot)));
});
