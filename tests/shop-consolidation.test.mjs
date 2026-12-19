import assert from "node:assert/strict";
import test from "node:test";

/**
 * Phase 0 shop consolidation proofs (docs/SHOP-UX-PLAN.md §3, §7 Phase 0),
 * exercised against the built worker the same way rendered-html.test.mjs
 * does. Live-domain verification waits on a production deploy; this file is
 * the local/build proof.
 */

async function loadWorker() {
  // @cloudflare/vite-plugin 2.x emits the built Worker bundle in its Build
  // Output directory instead of dist/server (the 1.x location).
  const workerUrl = new URL(
    "../.cloudflare/output/v1/workers/default/bundle/index.js",
    import.meta.url,
  );
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);
  return worker;
}

const env = {
  ASSETS: {
    fetch: async () => new Response("Not found", { status: 404 }),
  },
};
const ctx = {
  waitUntil() {},
  passThroughOnException() {},
};

async function withWorker(t, run) {
  try {
    const worker = await loadWorker();
    await run(worker);
  } catch (error) {
    if (
      error.code === "ERR_UNSUPPORTED_ESM_URL_SCHEME" &&
      error.message.includes("cloudflare:")
    ) {
      t.skip("Cloudflare modules not available in Node.js test environment");
      return;
    }
    throw error;
  }
}

function fetchPath(worker, path, init) {
  return worker.fetch(new Request(`http://localhost${path}`, init), env, ctx);
}

test("GET /store permanently redirects to /shop", async (t) => {
  await withWorker(t, async (worker) => {
    const response = await fetchPath(worker, "/store");
    assert.equal(response.status, 301);
    assert.equal(response.headers.get("location"), "http://localhost/shop");

    const withQuery = await fetchPath(worker, "/store?source=bookmark");
    assert.equal(withQuery.status, 301);
    assert.equal(
      withQuery.headers.get("location"),
      "http://localhost/shop?source=bookmark",
    );
  });
});

test("GET /store/checkout/success redirects to /shop/checkout/success keeping session_id", async (t) => {
  await withWorker(t, async (worker) => {
    const response = await fetchPath(
      worker,
      "/store/checkout/success?session_id=cs_test_123",
    );
    assert.equal(response.status, 301);
    assert.equal(
      response.headers.get("location"),
      "http://localhost/shop/checkout/success?session_id=cs_test_123",
    );
  });
});

test("GET /shop serves the catalog and the preserved subscribe form", async (t) => {
  await withWorker(t, async (worker) => {
    const response = await fetchPath(worker, "/shop", {
      headers: { accept: "text/html" },
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

    const html = await response.text();
    // The canonical catalog surface.
    assert.match(html, /The clean catalog\./);
    // The contact form moved to /contact (Gemini Clean Catalog transplant):
    // it must not come back to the shop page.
    assert.doesNotMatch(html, /Talk to Gearswipe/);
    assert.doesNotMatch(html, /Send message/);
    // The subscribe form that used to live on /store: heading, email field,
    // and its Turnstile verification container.
    assert.match(html, /Get 100 points on join/);
    assert.match(html, /name="email"/);
    assert.match(html, /Bot verification/);
    assert.match(html, /Join now/);
  });
});

test("GET /contact serves the preserved contact form", async (t) => {
  await withWorker(t, async (worker) => {
    const response = await fetchPath(worker, "/contact", {
      headers: { accept: "text/html" },
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

    const html = await response.text();
    // The contact form that used to live on /store, then /shop: heading,
    // fields, and the Turnstile-free submit path to /api/contact.
    assert.match(html, /Talk to Gearswipe/);
    assert.match(html, /name="name"/);
    assert.match(html, /name="subject"/);
    assert.match(html, /name="message"/);
    assert.match(html, /Send message/);
  });
});

test("GET /shop/checkout/success serves the moved success page", async (t) => {
  await withWorker(t, async (worker) => {
    const response = await fetchPath(worker, "/shop/checkout/success", {
      headers: { accept: "text/html" },
    });
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Payment received/);
    assert.match(html, /Back to the shop/);
  });
});

test("contact submissions still reach /api/contact with /store-era behavior", async (t) => {
  await withWorker(t, async (worker) => {
    const formData = new FormData();
    formData.set("workspace", "Gearswipe");
    formData.set("name", "Consolidation Test");
    formData.set("email", "shopper@example.com");
    formData.set("subject", "Phase 0 proof");
    formData.set("message", "Proving the contact form still routes.");

    // No RESEND_API_KEY in the test environment: the submission is stored
    // and the response must say so truthfully — saved, notification not
    // configured — instead of the old unconditional "routed" success.
    const savedKey = process.env.RESEND_API_KEY;
    delete process.env.RESEND_API_KEY;
    let response;
    try {
      response = await fetchPath(worker, "/api/contact", {
        method: "POST",
        body: formData,
      });
    } finally {
      if (savedKey !== undefined) process.env.RESEND_API_KEY = savedKey;
    }
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.ok, true);
    assert.equal(payload.notification, "not_configured");
    assert.match(payload.message, /has been saved/);
    assert.doesNotMatch(payload.message, /notification sent/);

    const invalid = new FormData();
    invalid.set("workspace", "Gearswipe");
    invalid.set("name", "X");
    invalid.set("email", "not-an-email");
    invalid.set("message", "short");
    const rejected = await fetchPath(worker, "/api/contact", {
      method: "POST",
      body: invalid,
    });
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).ok, false);
  });
});

test("subscribe submissions still reach /api/subscribe and forward to gs-api", async (t) => {
  await withWorker(t, async (worker) => {
    let forwarded = null;
    globalThis.__GEARSWIPE_ENV__ = {
      GS_API: {
        fetch: async (request) => {
          forwarded = {
            url: request.url,
            body: await request.json(),
          };
          return Response.json(
            { ok: true, message: "Check your inbox to confirm." },
            { status: 200 },
          );
        },
      },
    };
    try {
      const formData = new FormData();
      formData.set("workspace", "Gearswipe");
      formData.set("email", "reader@example.com");
      formData.set("cf-turnstile-response", "test-turnstile-token");

      const response = await fetchPath(worker, "/api/subscribe", {
        method: "POST",
        body: formData,
      });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).ok, true);

      assert.equal(
        forwarded.url,
        "https://gs-api.internal/v1/forms/newsletter/submissions",
      );
      assert.equal(forwarded.body.email, "reader@example.com");
      assert.equal(forwarded.body.source, "gearswipe-subscribe");
      assert.equal(forwarded.body.turnstileToken, "test-turnstile-token");
    } finally {
      delete globalThis.__GEARSWIPE_ENV__;
    }
  });
});

test("subscribe without the gs-api hop still hits the Turnstile gate", async (t) => {
  await withWorker(t, async (worker) => {
    const formData = new FormData();
    formData.set("workspace", "Gearswipe");
    formData.set("email", "reader@example.com");

    const response = await fetchPath(worker, "/api/subscribe", {
      method: "POST",
      body: formData,
    });
    assert.equal(response.status, 403);
    const payload = await response.json();
    assert.equal(payload.ok, false);
    assert.match(payload.message, /bot verification/i);
  });
});
